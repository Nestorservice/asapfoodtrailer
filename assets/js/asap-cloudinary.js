/* ============================================================
   ASAP Food Trucks — direct Cloudinary uploads
   Signed uploads via Supabase Edge Functions:
   - admin: cloudinary-sign (JWT + admins table)
   - visitor chat: chat-api action sign_upload (session token)
   ============================================================ */
window.ASAPCloudinary = (function () {
    'use strict';

    function cloudName() {
        return (window.ASAP_CONFIG && window.ASAP_CONFIG.cloudinaryCloudName) || '';
    }

    function optimize(url, width) {
        if (!url) return '';
        width = width || 640;
        if (url.indexOf('res.cloudinary.com') !== -1 && url.indexOf('/image/upload/') !== -1) {
            if (url.indexOf('/image/upload/f_') !== -1 || url.indexOf('/image/upload/w_') !== -1) return url;
            var parts = url.split('/image/upload/');
            return parts[0] + '/image/upload/f_webp,q_auto,w_' + width + ',c_limit/' + parts[1];
        }
        return url;
    }

    async function getSignature(opts) {
        opts = opts || {};
        if (opts.visitor) {
            var d = await window.ASAP.callFunction('chat-api', {
                action: 'sign_upload',
                session_id: opts.visitor.session_id,
                visitor_token: opts.visitor.visitor_token
            });
            if (!d || !d.ok) throw new Error((d && d.error) || 'sign_failed');
            return d;
        }
        var sb = await window.ASAP.ensureSupabase();
        var sessionRes = await sb.auth.getSession();
        var session = sessionRes && sessionRes.data && sessionRes.data.session;
        if (!session || !session.access_token) throw new Error('not_authenticated');
        var sig = await window.ASAP.callFunction('cloudinary-sign', {
            folder: opts.folder || 'asap_uploads'
        }, session.access_token);
        if (!sig || !sig.ok) throw new Error((sig && sig.error) || 'sign_failed');
        return sig;
    }

    async function upload(file, opts) {
        opts = opts || {};
        if (!file) throw new Error('no_file');
        var sig = await getSignature(opts);
        var isImage = (file.type || '').indexOf('image/') === 0;
        var endpoint = isImage ? 'image' : 'auto';
        var fd = new FormData();
        fd.append('file', file);
        fd.append('api_key', sig.apiKey);
        fd.append('timestamp', String(sig.timestamp));
        fd.append('signature', sig.signature);
        fd.append('folder', sig.folder);

        var res = await fetch('https://api.cloudinary.com/v1_1/' + (sig.cloudName || cloudName()) + '/' + endpoint + '/upload', {
            method: 'POST',
            body: fd
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok || !data.secure_url) {
            throw new Error((data.error && data.error.message) || 'upload_failed');
        }
        return data.secure_url;
    }

    return { upload: upload, optimize: optimize, cloudName: cloudName };
})();
