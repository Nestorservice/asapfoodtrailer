/* ============================================================
   ASAP Food Trucks — Supabase chat client (Stream-compatible)
   - admin: Supabase Auth + RLS + Realtime postgres_changes
   - visitor: Supabase Edge Function `chat-api` with session token,
              polling every 2.5s while the chat is open
   Exposes Stream-like objects so the existing UI code keeps working.
   ============================================================ */
window.ASAPChat = (function () {
    'use strict';

    const ADMIN_ID = 'asap-admin';
    const POLL_MS = 2500;

    function uuid() {
        if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0; var v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    function api(action, payload) {
        return window.ASAP.callFunction('chat-api', Object.assign({ action: action }, payload || {}));
    }

    function computeReactions(rx, actorId) {
        var counts = {}, own = [], seen = {};
        (rx || []).forEach(function (r) {
            counts[r.emoji] = (counts[r.emoji] || 0) + 1;
            if (r.reactor_id === actorId && !seen[r.emoji]) {
                own.push({ type: r.emoji });
                seen[r.emoji] = true;
            }
        });
        return { counts: counts, own: own };
    }

    function reactionSig(m) {
        return JSON.stringify([m.reaction_counts || {}, m.own_reactions || []]);
    }

    function normalize(row, session, reactions, actorId) {
        var rx = reactions || row.reactions || [];
        var calc = computeReactions(rx, actorId);
        var isAdmin = row.sender === 'admin';
        var user = isAdmin
            ? { id: ADMIN_ID, name: 'Support ASAP' }
            : {
                id: (session && session.visitor_id) || 'visitor',
                name: row.sender_name || (session && session.visitor_name) || 'Visiteur'
            };
        var readByAdmin = !!row.read_by_admin;
        if (!readByAdmin && session && session.admin_last_read_at) {
            try {
                readByAdmin = new Date(row.created_at) <= new Date(session.admin_last_read_at);
            } catch (e) { }
        }
        return {
            id: row.id,
            text: row.body || '',
            created_at: row.created_at,
            user: user,
            attachments: Array.isArray(row.attachments) ? row.attachments : [],
            quoted_message_id: row.quoted_message_id || null,
            quoted_message: null,
            readByAdmin: readByAdmin,
            readByVisitor: !!row.read_by_visitor,
            deleted_at: row.deleted_at || null,
            reaction_counts: calc.counts,
            own_reactions: calc.own,
            _raw: row
        };
    }

    function attachQuotes(list) {
        var byId = {};
        list.forEach(function (m) { byId[m.id] = m; });
        list.forEach(function (m) {
            if (m.quoted_message_id) {
                m.quoted_message = byId[m.quoted_message_id] || m.quoted_message || null;
            }
        });
    }

    function sortMessages(list) {
        list.sort(function (a, b) { return new Date(a.created_at) - new Date(b.created_at); });
        return list;
    }

    // ─────────────────────────────────────────────────────────
    // Base channel
    // ─────────────────────────────────────────────────────────
    class BaseChannel {
        constructor(client, id) {
            this.client = client;
            this.id = id;
            this.cid = 'messaging:' + id;
            this.state = { messages: [], read: {}, watchers: {}, last_message_at: null };
            this.data = {};
            this.session = null;
            this.actorId = '';
            this._listeners = {};
        }
        on(evt, fn) {
            (this._listeners[evt] = this._listeners[evt] || []).push(fn);
            return {
                unsubscribe: function () {
                    var arr = this._listeners[evt] || [];
                    var i = arr.indexOf(fn);
                    if (i >= 0) arr.splice(i, 1);
                }.bind(this)
            };
        }
        _emitLocal(evt, payload) {
            (this._listeners[evt] || []).forEach(function (fn) {
                try { fn(payload); } catch (e) { console.error('[chat] listener', evt, e); }
            });
        }
        _byId(id) {
            return this.state.messages.find(function (m) { return m.id === id; });
        }
        _applyReadState() {
            if (!this.session) return;
            this.state.read = {
                'asap-admin': { last_read: this.session.admin_last_read_at ? new Date(this.session.admin_last_read_at) : new Date(0) },
                [(this.session.visitor_id || 'visitor')]: { last_read: this.session.visitor_last_read_at ? new Date(this.session.visitor_last_read_at) : new Date(0) }
            };
        }
        _applySingle(norm) {
            var idx = this.state.messages.findIndex(function (m) { return m.id === norm.id; });
            if (idx === -1) {
                this.state.messages.push(norm);
                sortMessages(this.state.messages);
            } else {
                var prev = this.state.messages[idx];
                if (!norm.reaction_counts || !Object.keys(norm.reaction_counts).length) {
                    norm.reaction_counts = prev.reaction_counts;
                    norm.own_reactions = prev.own_reactions;
                }
                norm.quoted_message = prev.quoted_message || norm.quoted_message;
                this.state.messages[idx] = norm;
            }
            attachQuotes(this.state.messages);
            return norm;
        }
    }

    // ─────────────────────────────────────────────────────────
    // Visitor side (Edge Function + polling)
    // ─────────────────────────────────────────────────────────
    class VisitorChannel extends BaseChannel {
        constructor(client, id, token, session) {
            super(client, id);
            this.role = 'visitor';
            this.token = token;
            this.session = session;
            this.actorId = session.visitor_id || 'visitor';
            this.data = {
                visitor_name: session.visitor_name || '',
                visitor_email: session.visitor_email || '',
                visitor_page: session.page || '/',
                visitor_page_url: session.page || '/',
                created_at: session.created_at,
                status: session.status
            };
            this._applyReadState();
            this._timer = null;
            this._polling = false;
            this._watching = false;
        }

        _setInitial(raws, session) {
            if (session) this.session = session;
            this.actorId = this.session.visitor_id || 'visitor';
            this._applyReadState();
            this.state.messages = (raws || []).map(function (r) {
                return normalize(r, this.session, r.reactions, this.actorId);
            }, this);
            attachQuotes(this.state.messages);
            var n = this.state.messages.length;
            this.state.last_message_at = n ? this.state.messages[n - 1].created_at : null;
        }

        async watch() {
            var d = await api('messages', { session_id: this.id, visitor_token: this.token });
            this._setInitial(d.messages, d.session);
            this._watching = true;
            this._startPolling();
        }

        _startPolling() {
            if (this._timer) return;
            var self = this;
            var tick = async function () {
                if (document.hidden || self._polling || !self._watching) return;
                self._polling = true;
                try {
                    var d = await api('messages', { session_id: self.id, visitor_token: self.token });
                    self._applyFromServer(d.messages, d.session);
                } catch (e) { /* offline / transient */ }
                finally { self._polling = false; }
            };
            this._timer = setInterval(tick, POLL_MS);
            document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
        }

        _applyFromServer(raws, session) {
            var prevMap = new Map();
            this.state.messages.forEach(function (m) { prevMap.set(m.id, m); });
            var prevSession = this.session;
            if (session) { this.session = session; this._applyReadState(); }
            var next = (raws || []).map(function (r) {
                return normalize(r, this.session, r.reactions, this.actorId);
            }, this);
            attachQuotes(next);
            this.state.messages = next;
            var n = next.length;
            this.state.last_message_at = n ? next[n - 1].created_at : null;

            var self = this;
            next.forEach(function (m) {
                var p = prevMap.get(m.id);
                if (!p) {
                    self._emitLocal('message.new', { user: m.user, message: m, cid: self.cid, channel: self });
                } else if (reactionSig(p) !== reactionSig(m)) {
                    self._emitLocal('reaction.new', { message: m, cid: self.cid, channel: self });
                } else if (p.deleted_at !== m.deleted_at || p.readByAdmin !== m.readByAdmin) {
                    self._emitLocal('message.updated', { message: m, cid: self.cid, channel: self });
                }
            });
        }

        async sendMessage(payload) {
            var d = await api('send', {
                session_id: this.id,
                visitor_token: this.token,
                text: payload.text || '',
                attachments: payload.attachments || [],
                quoted_message_id: payload.quoted_message_id || null
            });
            var m = normalize(d.message, this.session, d.message.reactions, this.actorId);
            var existing = this._byId(m.id);
            if (!existing) {
                this.state.messages.push(m);
                sortMessages(this.state.messages);
                attachQuotes(this.state.messages);
                this.state.last_message_at = m.created_at;
                this._emitLocal('message.new', { user: m.user, message: m, cid: this.cid, channel: this });
            } else {
                this._applySingle(m);
            }
            return { message: m };
        }

        async sendFile(file) {
            var url = await window.ASAPCloudinary.upload(file, {
                visitor: { session_id: this.id, visitor_token: this.token }
            });
            return { file: url };
        }

        async sendReaction(messageId, reaction) {
            var d = await api('react', {
                session_id: this.id, visitor_token: this.token,
                message_id: messageId, emoji: reaction.type
            });
            var m = this._applySingle(normalize(d.message, this.session, d.message.reactions, this.actorId));
            this._emitLocal('reaction.new', { message: m, cid: this.cid, channel: this });
        }

        async deleteReaction(messageId, emoji) {
            var d = await api('react', {
                session_id: this.id, visitor_token: this.token,
                message_id: messageId, emoji: emoji
            });
            var m = this._applySingle(normalize(d.message, this.session, d.message.reactions, this.actorId));
            this._emitLocal('reaction.new', { message: m, cid: this.cid, channel: this });
        }

        async deleteMessage(messageId) {
            var d = await api('delete_message', {
                session_id: this.id, visitor_token: this.token, message_id: messageId
            });
            var m = this._applySingle(normalize(d.message, this.session, d.message.reactions, this.actorId));
            this._emitLocal('message.updated', { message: m, cid: this.cid, channel: this });
        }

        async markRead() {
            await api('mark_read', { session_id: this.id, visitor_token: this.token });
        }

        keystroke() { /* polling mode: no typing indicator for visitors */ }
        stop() { this._watching = false; if (this._timer) { clearInterval(this._timer); this._timer = null; } }
    }

    class VisitorClient {
        constructor() {
            this.role = 'visitor';
            this.channel = null;
            this.channels = [];
        }
        async deleteMessage(messageId) {
            if (!this.channel) return;
            await this.channel.deleteMessage(messageId);
        }
    }

    async function startVisitor(name, email, page) {
        var saved = null;
        try { saved = JSON.parse(localStorage.getItem('asap_chat_session') || 'null'); } catch (e) { }
        var payload = { name: name, email: email, page: page || '/' };
        if (saved && saved.session_id && saved.visitor_token) {
            payload.session_id = saved.session_id;
            payload.visitor_token = saved.visitor_token;
        }
        var d = await api('start', payload);
        localStorage.setItem('asap_chat_session', JSON.stringify({
            session_id: d.session_id,
            visitor_token: d.visitor_token
        }));
        var client = new VisitorClient();
        var ch = new VisitorChannel(client, d.session_id, d.visitor_token, d.session);
        client.channel = ch;
        client.channels = [ch];
        ch._setInitial(d.messages, d.session);
        await ch.watch();
        return { client: client, channel: ch, created: !!d.created, session: d.session };
    }

    // ─────────────────────────────────────────────────────────
    // Admin side (Supabase Auth + RLS + Realtime)
    // ─────────────────────────────────────────────────────────
    class AdminChannel extends BaseChannel {
        constructor(client, id) {
            super(client, id);
            this.role = 'admin';
            this.actorId = ADMIN_ID;
            this._rt = null;
            this._reactions = new Map();
            this.deleted = false;
        }

        _makeMessage(raw) {
            return normalize(raw, this.session, this._reactions.get(raw.id) || [], ADMIN_ID);
        }

        _updateWatchers() {
            var seen = this.session && this.session.visitor_last_seen_at
                ? (Date.now() - new Date(this.session.visitor_last_seen_at).getTime()) : Infinity;
            var online = seen < 40000;
            var w = { 'asap-admin': 'admin' };
            if (online) w[this.session.visitor_id || 'visitor'] = 'visitor';
            this.state.watchers = w;
        }

        _emitLocal(evt, payload) {
            super._emitLocal(evt, payload);
            if (this.client && this.client._emitGlobal) {
                this.client._emitGlobal(evt, Object.assign({ cid: this.cid, channel: this }, payload));
            }
        }

        async watch() {
            var sb = this.client.sb;
            var res = await sb.from('chat_sessions').select('*').eq('id', this.id).maybeSingle();
            if (res.error) throw res.error;
            if (!res.data) throw new Error('session_not_found');
            this.session = res.data;
            this._applyReadState();
            this.data = {
                visitor_name: this.session.visitor_name || 'Visiteur',
                visitor_email: this.session.visitor_email || '',
                visitor_page: this.session.page || '/',
                visitor_page_url: this.session.page || '/',
                created_at: this.session.created_at,
                status: this.session.status
            };

            var mres = await sb.from('chat_messages').select('*').eq('session_id', this.id)
                .order('created_at', { ascending: true }).limit(500);
            var rows = mres.data || [];
            var ids = rows.map(function (m) { return m.id; });
            this._reactions = new Map();
            for (var i = 0; i < ids.length; i += 100) {
                var rres = await sb.from('chat_reactions').select('*').in('message_id', ids.slice(i, i + 100));
                (rres.data || []).forEach(function (r) {
                    if (!this._reactions.has(r.message_id)) this._reactions.set(r.message_id, []);
                    this._reactions.get(r.message_id).push(r);
                }, this);
            }
            this.state.messages = rows.map(this._makeMessage.bind(this));
            attachQuotes(this.state.messages);
            var n = this.state.messages.length;
            this.state.last_message_at = n ? this.state.messages[n - 1].created_at : this.session.created_at;
            this._updateWatchers();
            if (!this._rt) this._subscribe();
        }

        _subscribe() {
            var sb = this.client.sb;
            var self = this;
            this._rt = sb.channel('asap-admin-chat-' + this.id)
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: 'session_id=eq.' + this.id },
                    function (p) { self._onRealtimeInsert(p.new); })
                .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_messages', filter: 'session_id=eq.' + this.id },
                    function (p) { self._onRealtimeUpdate(p.new); })
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_reactions' },
                    function (p) { self._onReactionInsert(p.new); })
                .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_reactions' },
                    function (p) { self._onReactionDelete(p.old); })
                .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_sessions', filter: 'id=eq.' + this.id },
                    function (p) { self._onSessionUpdate(p.new); })
                .subscribe();
        }

        _onRealtimeInsert(row) {
            if (!row || row.session_id !== this.id) return;
            if (this._byId(row.id)) return; // already inserted locally
            var msg = this._makeMessage(row);
            this.state.messages.push(msg);
            sortMessages(this.state.messages);
            attachQuotes(this.state.messages);
            this.state.last_message_at = msg.created_at;
            this._emitLocal('message.new', { user: msg.user, message: msg });
        }

        _onRealtimeUpdate(row) {
            if (!row || row.session_id !== this.id) return;
            var prev = this._byId(row.id);
            var msg = this._makeMessage(row);
            if (prev) {
                msg.quoted_message = prev.quoted_message || null;
            }
            this._applySingle(msg);
            this._emitLocal('message.updated', { user: msg.user, message: msg });
        }

        _applyReactionChange(messageId) {
            if (!messageId) return;
            var m = this._byId(messageId);
            if (!m) return;
            var calc = computeReactions(this._reactions.get(messageId) || [], ADMIN_ID);
            m.reaction_counts = calc.counts;
            m.own_reactions = calc.own;
            this._emitLocal('reaction.new', { message: m });
        }

        _onReactionInsert(row) {
            if (!row || !row.message_id || !this._byId(row.message_id)) return;
            var list = this._reactions.get(row.message_id) || [];
            if (!list.some(function (r) { return r.id === row.id; })) list.push(row);
            this._reactions.set(row.message_id, list);
            this._applyReactionChange(row.message_id);
        }

        _onReactionDelete(row) {
            if (!row) return;
            var msgId = row.message_id;
            if (!msgId || !this._byId(msgId)) return;
            var list = (this._reactions.get(msgId) || []).filter(function (r) {
                if (row.id) return r.id !== row.id;
                return !(r.reactor_id === row.reactor_id && r.emoji === row.emoji);
            });
            this._reactions.set(msgId, list);
            this._applyReactionChange(msgId);
        }

        _onSessionUpdate(row) {
            if (!row) return;
            var prev = this.session || {};
            this.session = Object.assign({}, prev, row);
            this.data.visitor_name = this.session.visitor_name || this.data.visitor_name;
            this.data.visitor_email = this.session.visitor_email || this.data.visitor_email;
            this.data.visitor_page = this.session.page || this.data.visitor_page;
            this._updateWatchers();
            if (prev.admin_last_read_at !== row.admin_last_read_at || prev.visitor_last_read_at !== row.visitor_last_read_at) {
                this._applyReadState();
                var self = this;
                this.state.messages.forEach(function (m) {
                    if (m.user.id !== ADMIN_ID) {
                        m.readByAdmin = !!m.readByAdmin || !!(row.admin_last_read_at && new Date(m.created_at) <= new Date(row.admin_last_read_at));
                    }
                });
                var last = this.state.messages[this.state.messages.length - 1];
                if (last) this._emitLocal('message.updated', { user: last.user, message: last });
            }
        }

        async _refreshReactions(messageId) {
            var sb = this.client.sb;
            var r = await sb.from('chat_reactions').select('*').eq('message_id', messageId);
            this._reactions.set(messageId, r.data || []);
            this._applyReactionChange(messageId);
        }

        async sendMessage(payload) {
            var sb = this.client.sb;
            var row = {
                id: uuid(),
                session_id: this.id,
                sender: 'admin',
                sender_name: 'Support ASAP',
                body: payload.text || '',
                attachments: payload.attachments || [],
                quoted_message_id: payload.quoted_message_id || null,
                read_by_admin: true,
                read_by_visitor: false
            };
            var res = await sb.from('chat_messages').insert(row).select('*').single();
            if (res.error) throw res.error;
            var msg = this._makeMessage(res.data);
            var existing = this._byId(msg.id);
            if (!existing) {
                this.state.messages.push(msg);
                sortMessages(this.state.messages);
                attachQuotes(this.state.messages);
                this.state.last_message_at = msg.created_at;
                this._emitLocal('message.new', { user: msg.user, message: msg });
            }
            return { message: msg };
        }

        async sendFile(file) {
            var url = await window.ASAPCloudinary.upload(file, { folder: 'asap_chat' });
            return { file: url };
        }

        async sendReaction(messageId, reaction) {
            var sb = this.client.sb;
            var emoji = reaction.type;
            var res = await sb.from('chat_reactions').upsert(
                { message_id: messageId, reactor_id: ADMIN_ID, emoji: emoji },
                { onConflict: 'message_id,reactor_id,emoji', ignoreDuplicates: true }
            );
            if (res.error) throw res.error;
            await this._refreshReactions(messageId);
        }

        async deleteReaction(messageId, emoji) {
            var sb = this.client.sb;
            var res = await sb.from('chat_reactions').delete()
                .eq('message_id', messageId).eq('reactor_id', ADMIN_ID).eq('emoji', emoji);
            if (res.error) throw res.error;
            await this._refreshReactions(messageId);
        }

        async markRead() {
            var now = new Date().toISOString();
            var sb = this.client.sb;
            await sb.from('chat_sessions').update({ admin_last_read_at: now }).eq('id', this.id);
            await sb.from('chat_messages').update({ read_by_admin: true })
                .eq('session_id', this.id).eq('sender', 'visitor').eq('read_by_admin', false);
            this.session.admin_last_read_at = now;
            this._applyReadState();
            this.state.messages.forEach(function (m) { if (m.user.id !== ADMIN_ID) m.readByAdmin = true; });
        }

        async deleteMessage(messageId) {
            var sb = this.client.sb;
            var res = await sb.from('chat_messages')
                .update({ deleted_at: new Date().toISOString() }).eq('id', messageId);
            if (res.error) throw res.error;
        }

        countUnread() {
            return this.state.messages.filter(function (m) {
                return m.user.id !== ADMIN_ID && !m.deleted_at && !m.readByAdmin;
            }).length;
        }

        keystroke() { /* no-op in polling/realtime mode */ }

        async delete() {
            var sb = this.client.sb;
            if (this._rt) {
                try { await sb.removeChannel(this._rt); } catch (e) { }
                this._rt = null;
            }
            var res = await sb.from('chat_sessions').delete().eq('id', this.id);
            if (res.error) throw res.error;
            this.deleted = true;
        }
    }

    class AdminClient {
        constructor(sb) {
            this.role = 'admin';
            this.sb = sb;
            this.channels = [];
            this._listeners = {};
        }
        on(evt, fn) {
            (this._listeners[evt] = this._listeners[evt] || []).push(fn);
            return {
                unsubscribe: function () {
                    var arr = this._listeners[evt] || [];
                    var i = arr.indexOf(fn);
                    if (i >= 0) arr.splice(i, 1);
                }.bind(this)
            };
        }
        _emitGlobal(evt, payload) {
            (this._listeners[evt] || []).forEach(function (fn) {
                try { fn(payload); } catch (e) { console.error('[chat] global listener', evt, e); }
            });
        }
        channel(type, id) {
            return this.channels.find(function (c) { return c.id === id; }) || new AdminChannel(this, id);
        }
        async queryChannels() {
            var res = await this.sb.from('chat_sessions').select('*').order('created_at', { ascending: false });
            if (res.error) throw res.error;
            var list = (res.data || []).map(function (s) { return new AdminChannel(this, s.id); }, this);
            for (var i = 0; i < list.length; i++) {
                try { await list[i].watch(); } catch (e) { console.error('[chat] watch failed', list[i].id, e); }
            }
            this.channels = list;
            this._subscribeSessions();
            return list;
        }
        _subscribeSessions() {
            if (this._sessRt) return;
            var self = this;
            this._sessRt = this.sb.channel('asap-admin-sessions')
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_sessions' }, async function (p) {
                    var id = p && p.new ? p.new.id : null;
                    if (!id || self.channels.some(function (c) { return c.id === id; })) return;
                    var ch = new AdminChannel(self, id);
                    try { await ch.watch(); } catch (e) { console.error('[chat] new session watch', e); }
                    self.channels.push(ch);
                    self._emitGlobal('channel.new', { channel: ch, cid: ch.cid });
                })
                .subscribe();
        }
        async deleteMessage(id) {
            for (var i = 0; i < this.channels.length; i++) {
                if (this.channels[i]._byId(id)) {
                    await this.channels[i].deleteMessage(id);
                    return;
                }
            }
            throw new Error('message_not_found');
        }
    }

    async function createAdminClient() {
        var sb = await window.ASAP.ensureSupabase();
        var s = await sb.auth.getSession();
        if (!s || !s.data || !s.data.session) throw new Error('not_authenticated');
        return new AdminClient(sb);
    }

    return {
        startVisitor: startVisitor,
        createAdminClient: createAdminClient
    };
})();
