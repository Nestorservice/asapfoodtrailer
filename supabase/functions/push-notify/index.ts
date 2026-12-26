// ASAP Food Trucks — Web Push alerts (admin test + new lead notifications)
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

async function requireAdmin(req: Request): Promise<boolean> {
  const auth = req.headers.get('authorization') || ''
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (!token) return false
  const { data: userData, error } = await sb.auth.getUser(token)
  if (error || !userData?.user) return false
  const { data: admin } = await sb
    .from('admins')
    .select('user_id')
    .eq('user_id', userData.user.id)
    .maybeSingle()
  return !!admin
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

  try {
    // ── Admin test notification ─────────────────────────────
    if (body.test) {
      if (!(await requireAdmin(req))) return json({ ok: false, error: 'forbidden' }, 403)
      const result = await sendAdminPush({
        title: 'Test notification — ASAP',
        body: 'Push notifications are working on this device.',
        url: '/admin/settings',
        tag: 'asap-test',
        icon: '/assets/img/pwa/icon-192.png',
        badge: '/assets/img/logo/favicon-32x32.png',
      })
      return json(result)
    }

    // ── New lead notification (called after submit_lead RPC) ─
    if (body.lead_id) {
      const leadId = String(body.lead_id)
      // Only notify for a very recent lead that has not been notified yet.
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      const { data: lead, error } = await sb
        .from('leads')
        .update({ notified: true })
        .eq('id', leadId)
        .eq('notified', false)
        .gt('created_at', since)
        .select('id, name, email, phone, source, created_at')
        .maybeSingle()
      if (error || !lead) return json({ ok: false, reason: 'not_eligible' })

      const detail = `${lead.name || 'Nouveau contact'}${lead.source ? ' · ' + lead.source : ''}`
      const result = await sendAdminPush({
        title: 'New quote request — ASAP',
        body: detail.slice(0, 200),
        url: '/admin/leads',
        tag: 'asap-lead',
        icon: '/assets/img/pwa/icon-192.png',
        badge: '/assets/img/logo/favicon-32x32.png',
      })
      return json(result)
    }

    return json({ ok: false, error: 'unknown_action' }, 400)
  } catch (e: any) {
    console.error('[push-notify]', e)
    return json({ ok: false, reason: 'push_failed' }, 500)
  }
})
