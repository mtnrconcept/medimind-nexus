import { createClient } from 'npm:@supabase/supabase-js@2.86.2';
import { parseCellGemmaInput, parseCellGemmaResult } from './contract.ts';

const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers });
const auth = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const bearer = req.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer) return json({ error: 'Authentication required' }, 401);
  try {
    const { data, error } = await auth.auth.getUser(bearer);
    if (error || !data.user) return json({ error: 'Authentication required' }, 401);
  } catch { return json({ error: 'Authentication unavailable' }, 503); }
  const endpoint = Deno.env.get('CELLGEMMA_INFERENCE_URL');
  const token = Deno.env.get('CELLGEMMA_INFERENCE_TOKEN');
  if (!endpoint || !token || Deno.env.get('CELLGEMMA_RESEARCH_ENABLED') !== 'true')
    return json({ error: 'Research inference unavailable (disabled or unconfigured)' }, 503);
  let url: URL;
  try {
    url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error('Invalid inference URL');
  } catch { return json({ error: 'Invalid inference configuration' }, 503); }
  let input;
  try {
    if (Number(req.headers.get('content-length') || 0) > 150_000) throw Error('Payload too large');
    const body = await req.text();
    if (body.length > 150_000) throw Error('Payload too large');
    input = parseCellGemmaInput(JSON.parse(body));
  } catch { return json({ error: 'Invalid research data: only ranked gene lists and perturbation metadata are accepted; no patient information' }, 400); }
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'google/cellgemma-e4b', ...input }), signal: AbortSignal.timeout(90_000) });
    if (!res.ok) return json({ error: 'Research inference service failed', upstream_status: res.status }, 502);
    const result = parseCellGemmaResult(await res.json(), input);
    return json(result);
  } catch { return json({ error: 'Research inference failed or returned an invalid response' }, 502); }
});
