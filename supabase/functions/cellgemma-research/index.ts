import { createClient } from 'npm:@supabase/supabase-js@2.86.2';
import { CELLGEMMA_MODEL, parseCellGemmaInput, parseCellGemmaResult } from './contract.ts';

import { forwardCampaign, parseCampaign } from './campaign.ts';

const headers = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const token = req.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return json({ error: 'Authentication required' }, 401);

  // Use the caller's actual JWT for both authentication and the RLS-protected admin lookup.
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: 'Bearer ' + token } },
  });
  let userId: string;
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user || data.user.is_anonymous) return json({ error: 'Authentication required' }, 401);
    userId = data.user.id;
  } catch { return json({ error: 'Authentication unavailable' }, 503); }
  try {
    const { data, error } = await supabase.from('user_roles').select('role')
      .eq('user_id', userId).eq('role', 'admin').limit(1);
    if (error) return json({ error: 'Authorization unavailable' }, 503);
    if (!data?.length) return json({ error: 'Restricted to researchers with administrator access' }, 403);
  } catch { return json({ error: 'Authorization unavailable' }, 503); }

  const endpoint = Deno.env.get('CELLGEMMA_INFERENCE_URL');
  const serverToken = Deno.env.get('CELLGEMMA_INFERENCE_TOKEN');
  if (!endpoint || !serverToken || Deno.env.get('CELLGEMMA_RESEARCH_ENABLED') !== 'true')
    return json({ error: 'CellGemma is not activated or an inference server is not configured' }, 503);
  let url: URL;
  try {
    url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash)
      return json({ error: 'Invalid inference endpoint configuration' }, 503);
  } catch { return json({ error: 'Invalid inference endpoint configuration' }, 503); }

  let input;
  let command;
  try {
    if (Number(req.headers.get('content-length') || 0) > 4096) throw new Error('Invalid length');
    const body = await req.text();
    if (body.length > 4096) throw new Error('Invalid length');
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && 'action' in parsed) command = parseCampaign(parsed);
    else input = parseCellGemmaInput(parsed);
  } catch {
    return json({ error: 'Expected a public experimental control index and drug or CRISPR metadata only; never patient records' }, 400);
  }

  try {
    if (command) {
      const reply = await forwardCampaign(command, url, serverToken);
      return json(reply.body, reply.status);
    }
    if (!input) return json({error: 'Invalid input'}, 400);
    const reply = await fetch(url, {
      redirect: 'error',
      method: 'POST',
      headers: { Authorization: 'Bearer ' + serverToken, 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': '1' },
      body: JSON.stringify({ model: CELLGEMMA_MODEL, ...input }),
      signal: AbortSignal.timeout(110_000),
    });
    if (!reply.ok) return json({ error: 'CellGemma inference is unavailable', upstream_status: reply.status }, 502);
    const raw = await reply.text();
    if (raw.length > 100_000) throw new Error('Oversized result');
    return json(parseCellGemmaResult(JSON.parse(raw), input));
  } catch {
    return json({ error: 'CellGemma inference timed out or returned an invalid experimental result' }, 502);
  }
});