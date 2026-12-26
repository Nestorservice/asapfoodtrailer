// ASAP Food Trucks — trigger a GitHub Pages rebuild after admin edits
import { createClient } from 'jsr:@supabase/supabase-js@2'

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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  const auth = req.headers.get('authorization') || ''
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (!token) return json({ ok: false, error: 'missing_auth' }, 401)
  const { data: userData, error } = await sb.auth.getUser(token)
  if (error || !userData?.user) return json({ ok: false, error: 'invalid_auth' }, 401)
  const { data: admin } = await sb
    .from('admins')
    .select('user_id')
    .eq('user_id', userData.user.id)
    .maybeSingle()
  if (!admin) return json({ ok: false, error: 'forbidden' }, 403)

  const ghToken = Deno.env.get('GITHUB_TOKEN') || ''
  const repo = Deno.env.get('GITHUB_REPO') || 'Nestorservice/asapfoodtrailer'
  if (!ghToken) return json({ ok: false, reason: 'not_configured' })

  const resp = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ghToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'asap-food-trucks',
    },
    body: JSON.stringify({ event_type: 'content-updated' }),
  })
  if (!resp.ok) {
    return json({ ok: false, reason: 'github_error', status: resp.status }, 502)
  }
  return json({ ok: true })
})
