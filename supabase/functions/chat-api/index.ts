// ASAP Food Trucks — public chat API (visitor side)
// Visitor never talks to Postgres directly: this function validates a
// per-session token and uses the service role key internally.
import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const sb = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })

const tx = (s: unknown) => new TextEncoder().encode(String(s))

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes)
  crypto.getRandomValues(a)
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function clientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for') || ''
  return xff.split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'unknown'
}

async function sha1Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', tx(input))
  return hex(digest)
}

function publicSession(s: any) {
  return {
    id: s.id,
    visitor_id: s.visitor_id,
    visitor_name: s.visitor_name,
    visitor_email: s.visitor_email,
    page: s.page,
    status: s.status,
    created_at: s.created_at,
    admin_last_read_at: s.admin_last_read_at,
    visitor_last_read_at: s.visitor_last_read_at,
  }
}

async function validateSession(sessionId: unknown, token: unknown) {
  if (typeof sessionId !== 'string' || typeof token !== 'string' || !sessionId || !token) return null
  const { data, error } = await sb.from('chat_sessions').select('*').eq('id', sessionId).maybeSingle()
  if (error || !data) return null
  if (!data.visitor_token || data.visitor_token !== token) return null
  return data
}

async function attachReactions(messages: any[]) {
  if (!messages.length) return []
  const ids = messages.map((m) => m.id)
  const reactions: any[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const { data } = await sb.from('chat_reactions').select('*').in('message_id', chunk)
    if (data) reactions.push(...data)
  }
  const byMsg = new Map<string, any[]>()
  for (const r of reactions) {
    if (!byMsg.has(r.message_id)) byMsg.set(r.message_id, [])
    byMsg.get(r.message_id)!.push(r)
  }
  return messages.map((m) => ({ ...m, reactions: byMsg.get(m.id) || [] }))
}

async function loadMessages(sessionId: string) {
  const { data, error } = await sb
    .from('chat_messages')
    .select('*')
    .eq('session_id', sessionId)
    .order('created_at', { ascending: true })
    .limit(500)
  if (error) throw error
  return attachReactions(data || [])
}

async function getMessageWithReactions(messageId: string) {
  const { data } = await sb.from('chat_messages').select('*').eq('id', messageId).maybeSingle()
  if (!data) return null
  const [m] = await attachReactions([data])
  return m
}

// ─── Web Push to admin devices ────────────────────────────────
function configureVapid(): boolean {
  const pub = Deno.env.get('VAPID_PUBLIC_KEY') || ''
  const priv = Deno.env.get('VAPID_PRIVATE_KEY') || ''
  const subject = Deno.env.get('VAPID_CLAIMS_EMAIL') || 'mailto:admin@asapfoodtrucks.site'
  if (!pub || !priv) return false
  try {
    webpush.setVapidDetails(subject, pub, priv)
    return true
  } catch (_e) {
    return false
  }
}

async function sendAdminPush(payload: Record<string, unknown>) {
  if (!configureVapid()) return { ok: false, reason: 'vapid_not_configured' }
  const { data: subs } = await sb
    .from('push_subscriptions')
    .select('endpoint, p256dh, auth')
    .eq('user_type', 'admin')
  const list = subs || []
  let sent = 0
  const stale: string[] = []
  for (const s of list) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
      )
      sent++
    } catch (e: any) {
      const status = e?.statusCode || 0
      if (status === 404 || status === 410 || status === 401 || status === 403) stale.push(s.endpoint)
    }
  }
  for (const ep of stale) {
    await sb.from('push_subscriptions').delete().eq('endpoint', ep)
  }
  return { ok: true, sent, total: list.length, cleaned: stale.length }
}

function previewOf(body: string, attachments: any[]): string {
  const text = (body || '').trim()
  if (text) return text.slice(0, 140)
  const a = Array.isArray(attachments) && attachments.length ? attachments[0] : null
  if (!a) return 'Nouveau message'
  if (a.type === 'image') return '📷 Photo'
  if (a.type === 'audio') return '🎤 Message vocal'
  return '📎 Fichier'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  let body: any = {}
  try {
    body = await req.json()
  } catch (_e) {
    return json({ ok: false, error: 'invalid_json' }, 400)
  }
  const action = String(body.action || '')

  try {
    // ── START / RESUME SESSION ──────────────────────────────
    if (action === 'start') {
      const name = String(body.name || '').trim().slice(0, 120)
      const email = String(body.email || '').trim().slice(0, 200)
      const page = String(body.page || '/').slice(0, 300)
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
        return json({ ok: false, error: 'name_and_valid_email_required' }, 400)
      }

      const existing = await validateSession(body.session_id, body.visitor_token)
      if (existing) {
        await sb
          .from('chat_sessions')
          .update({
            visitor_name: name,
            visitor_email: email,
            page,
            visitor_last_seen_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
        const messages = await loadMessages(existing.id)
        const { data: fresh } = await sb.from('chat_sessions').select('*').eq('id', existing.id).maybeSingle()
        return json({
          ok: true,
          created: false,
          session_id: existing.id,
          visitor_token: existing.visitor_token,
          session: publicSession(fresh || existing),
          messages,
        })
      }

      // Rate limit: 5 new conversations / 10 min / IP
      const ip = clientIp(req)
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const { count } = await sb
        .from('chat_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('ip', ip)
        .gt('created_at', since)
      if ((count || 0) >= 5) return json({ ok: false, error: 'rate_limited' }, 429)

      const id = 'support-' + crypto.randomUUID()
      const token = randomHex(32)
      const row = {
        id,
        visitor_id: 'visitor-' + randomHex(8),
        visitor_name: name,
        visitor_email: email,
        channel_id: id,
        status: 'active',
        page,
        visitor_token: token,
        ip,
        visitor_last_seen_at: new Date().toISOString(),
      }
      const { data: created, error } = await sb.from('chat_sessions').insert(row).select().single()
      if (error) throw error
      return json({
        ok: true,
        created: true,
        session_id: id,
        visitor_token: token,
        session: publicSession(created),
        messages: [],
      })
    }

    // ── POLL MESSAGES ───────────────────────────────────────
    if (action === 'messages') {
      const session = await validateSession(body.session_id, body.visitor_token)
      if (!session) return json({ ok: false, error: 'invalid_session' }, 401)
      const now = new Date()
      const updates: Record<string, string> = {}
      const { count: unreadAdmin } = await sb
        .from('chat_messages')
        .select('id', { count: 'exact', head: true })
        .eq('session_id', session.id)
        .eq('sender', 'admin')
        .eq('read_by_visitor', false)
      if ((unreadAdmin || 0) > 0) {
        updates.visitor_last_read_at = now.toISOString()
        await sb
          .from('chat_messages')
          .update({ read_by_visitor: true })
          .eq('session_id', session.id)
          .eq('sender', 'admin')
          .eq('read_by_visitor', false)
      }
      // Presence heartbeat at most every 15s (avoids realtime update storms)
      const lastSeen = session.visitor_last_seen_at ? new Date(session.visitor_last_seen_at).getTime() : 0
      if (!lastSeen || now.getTime() - lastSeen > 15000) {
        updates.visitor_last_seen_at = now.toISOString()
      }
      if (Object.keys(updates).length) {
        await sb.from('chat_sessions').update(updates).eq('id', session.id)
      }
      const messages = await loadMessages(session.id)
      const { data: fresh } = await sb.from('chat_sessions').select('*').eq('id', session.id).maybeSingle()
      return json({ ok: true, messages, session: publicSession(fresh || session) })
    }

    // ── SEND MESSAGE ────────────────────────────────────────
    if (action === 'send') {
      const session = await validateSession(body.session_id, body.visitor_token)
      if (!session) return json({ ok: false, error: 'invalid_session' }, 401)
      if (session.status !== 'active') return json({ ok: false, error: 'conversation_closed' }, 403)

      const text = String(body.text || '').trim().slice(0, 4000)
      let attachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 5) : []
      attachments = attachments.filter((a: any) => a && typeof a === 'object')
      if (!text && !attachments.length) return json({ ok: false, error: 'empty_message' }, 400)
      if (JSON.stringify(attachments).length > 20000) {
        return json({ ok: false, error: 'attachments_too_large' }, 413)
      }

      // Rate limit: 30 visitor messages / minute / session
      const since = new Date(Date.now() - 60 * 1000).toISOString()
      const { count } = await sb
        .from('chat_messages')
        .select('id', { count: 'exact', head: true })
        .eq('session_id', session.id)
        .eq('sender', 'visitor')
        .gt('created_at', since)
      if ((count || 0) >= 30) return json({ ok: false, error: 'rate_limited' }, 429)

      let quoted: string | null = null
      if (body.quoted_message_id) {
        const { data: q } = await sb
          .from('chat_messages')
          .select('id')
          .eq('id', String(body.quoted_message_id))
          .eq('session_id', session.id)
          .maybeSingle()
        quoted = q?.id || null
      }

      const msgId = crypto.randomUUID()
      const now = new Date().toISOString()
      const { data: inserted, error } = await sb
        .from('chat_messages')
        .insert({
          id: msgId,
          session_id: session.id,
          sender: 'visitor',
          sender_name: session.visitor_name || 'Visiteur',
          body: text,
          attachments,
          quoted_message_id: quoted,
          read_by_visitor: true,
        })
        .select('*')
        .single()
      if (error) throw error

      await sb
        .from('chat_sessions')
        .update({ visitor_last_seen_at: now })
        .eq('id', session.id)

      const message = await getMessageWithReactions(msgId)

      // Push alert to admin devices (never blocks the visitor response)
      // @ts-ignore EdgeRuntime is available in Supabase Edge Functions
      EdgeRuntime.waitUntil((async () => {
        try {
          const { count: unread } = await sb
            .from('chat_messages')
            .select('id', { count: 'exact', head: true })
            .eq('sender', 'visitor')
            .eq('read_by_admin', false)
            .is('deleted_at', null)
          const payload = {
            title: `💬 ${String(session.visitor_name || 'Visiteur').slice(0, 60)}`,
            body: previewOf(text, attachments),
            url: '/admin/chat',
            channelId: session.id,
            tag: `chat-${session.id}`,
            icon: '/assets/img/pwa/icon-192.png',
            badge: '/assets/img/logo/favicon-32x32.png',
            unreadCount: unread ?? null,
          }
          const result = await sendAdminPush(payload)
          if (result.ok) await sb.from('chat_messages').update({ notified: true }).eq('id', msgId)
        } catch (_e) { /* push is best-effort */ }
      })())

      return json({ ok: true, message, session: publicSession(session) })
    }

    // ── REACTIONS ───────────────────────────────────────────
    if (action === 'react') {
      const session = await validateSession(body.session_id, body.visitor_token)
      if (!session) return json({ ok: false, error: 'invalid_session' }, 401)
      const messageId = String(body.message_id || '')
      const emoji = String(body.emoji || '').slice(0, 16)
      if (!messageId || !emoji) return json({ ok: false, error: 'invalid_payload' }, 400)
      const { data: msg } = await sb
        .from('chat_messages')
        .select('id')
        .eq('id', messageId)
        .eq('session_id', session.id)
        .maybeSingle()
      if (!msg) return json({ ok: false, error: 'message_not_found' }, 404)

      const reactor = session.visitor_id
      const { data: existing } = await sb
        .from('chat_reactions')
        .select('id')
        .eq('message_id', messageId)
        .eq('reactor_id', reactor)
        .eq('emoji', emoji)
        .maybeSingle()
      if (existing) {
        await sb.from('chat_reactions').delete().eq('id', existing.id)
      } else {
        await sb.from('chat_reactions').insert({ message_id: messageId, reactor_id: reactor, emoji })
      }
      const message = await getMessageWithReactions(messageId)
      return json({ ok: true, message })
    }

    // ── DELETE OWN MESSAGE ──────────────────────────────────
    if (action === 'delete_message') {
      const session = await validateSession(body.session_id, body.visitor_token)
      if (!session) return json({ ok: false, error: 'invalid_session' }, 401)
      const messageId = String(body.message_id || '')
      await sb
        .from('chat_messages')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', messageId)
        .eq('session_id', session.id)
        .eq('sender', 'visitor')
      const message = await getMessageWithReactions(messageId)
      return json({ ok: true, message })
    }

    // ── MARK READ ───────────────────────────────────────────
    if (action === 'mark_read') {
      const session = await validateSession(body.session_id, body.visitor_token)
      if (!session) return json({ ok: false, error: 'invalid_session' }, 401)
      await sb
        .from('chat_sessions')
        .update({ visitor_last_read_at: new Date().toISOString() })
        .eq('id', session.id)
      await sb
        .from('chat_messages')
        .update({ read_by_visitor: true })
        .eq('session_id', session.id)
        .eq('sender', 'admin')
        .eq('read_by_visitor', false)
      return json({ ok: true })
    }

    // ── SIGNED CLOUDINARY UPLOAD FOR CHAT ATTACHMENTS ───────
    if (action === 'sign_upload') {
      const session = await validateSession(body.session_id, body.visitor_token)
      if (!session) return json({ ok: false, error: 'invalid_session' }, 401)
      const cloud = Deno.env.get('CLOUDINARY_CLOUD_NAME') || ''
      const key = Deno.env.get('CLOUDINARY_API_KEY') || ''
      const secret = Deno.env.get('CLOUDINARY_API_SECRET') || ''
      if (!cloud || !key || !secret) return json({ ok: false, error: 'cloudinary_not_configured' }, 503)
      const folder = 'asap_chat'
      const timestamp = Math.floor(Date.now() / 1000)
      const signature = await sha1Hex(`folder=${folder}&timestamp=${timestamp}${secret}`)
      return json({ ok: true, cloudName: cloud, apiKey: key, timestamp, signature, folder })
    }

    return json({ ok: false, error: 'unknown_action' }, 400)
  } catch (e: any) {
    console.error('[chat-api]', action, e)
    const msg = String(e?.message || e)
    if (msg.includes('rate_limited')) return json({ ok: false, error: 'rate_limited' }, 429)
    return json({ ok: false, error: 'server_error' }, 500)
  }
})
