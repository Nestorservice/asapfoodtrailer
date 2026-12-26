// ASAP Food Trucks — signed Cloudinary upload for authenticated admins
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

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  const auth = req.headers.get('authorization') || ''
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (!token) return json({ ok: false, error: 'missing_auth' }, 401)

  const { data: userData, error: userErr } = await sb.auth.getUser(token)
  const user = userData?.user
  if (userErr || !user) return json({ ok: false, error: 'invalid_auth' }, 401)

  const { data: admin } = await sb
    .from('admins')
    .select('user_id')
    .eq('user_id', user.id)
    .maybeSingle()
  if (!admin) return json({ ok: false, error: 'forbidden' }, 403)

  let body: any = {}
  try {
    body = await req.json()
  } catch (_e) {
    body = {}
  }
  const folder = String(body.folder || 'asap_uploads').replace(/[^a-z0-9_/-]/gi, '')
  if (!folder || !/^asap_[a-z0-9_/-]+$/i.test(folder)) {
    return json({ ok: false, error: 'invalid_folder' }, 400)
  }

  const cloud = Deno.env.get('CLOUDINARY_CLOUD_NAME') || ''
  const key = Deno.env.get('CLOUDINARY_API_KEY') || ''
  const secret = Deno.env.get('CLOUDINARY_API_SECRET') || ''
  if (!cloud || !key || !secret) return json({ ok: false, error: 'cloudinary_not_configured' }, 503)

  const timestamp = Math.floor(Date.now() / 1000)
  const digest = await crypto.subtle.digest(
    'SHA-1',
    new TextEncoder().encode(`folder=${folder}&timestamp=${timestamp}${secret}`),
  )
  return json({
    ok: true,
    cloudName: cloud,
    apiKey: key,
    timestamp,
    signature: hex(digest),
    folder,
  })
})
