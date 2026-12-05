export const campaignId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export type CampaignCommand = {action:'status'} | {action:'discovery'} | {action:'set_discovery'; enabled:boolean}
  | {action: 'report' | 'cancel'; id: string}
  | {action: 'start'; id: string; profile: 'screen' | 'repeat'; minutes: number};

export function parseCampaign(body: unknown): CampaignCommand {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('invalid_command');
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b).sort().join(',');
  if (b.action === 'status' && keys === 'action') return {action: 'status'};
  if (b.action === 'discovery' && keys === 'action') return {action: 'discovery'};
  if (b.action === 'set_discovery' && keys === 'action,enabled' && typeof b.enabled === 'boolean')
    return {action:'set_discovery', enabled:b.enabled};
  if (typeof b.id !== 'string' || !campaignId.test(b.id)) throw Error('invalid_command');
  if ((b.action === 'report' || b.action === 'cancel') && keys === 'action,id') return {action: b.action, id: b.id};
  if (b.action === 'start' && keys === 'action,id,minutes,profile' && (b.profile === 'screen' || b.profile === 'repeat') &&
      typeof b.minutes === 'number' && Number.isInteger(b.minutes) && b.minutes >= 1 && b.minutes <= 20)
    return {action: 'start', id: b.id, profile: b.profile, minutes: b.minutes};
  throw Error('invalid_command');
}

async function boundedText(response: Response, max: number) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('empty response');
  const decoder = new TextDecoder();
  let text = '', size = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw Error('oversized response'); }
      text += decoder.decode(value, {stream: true});
    }
  } finally { reader.releaseLock(); }
}

export async function forwardCampaign(command: CampaignCommand, predict: URL, serverToken: string) {
  const url = new URL(predict);
  if (!url.pathname.endsWith('/predict')) throw Error('invalid endpoint');
  url.pathname = url.pathname.slice(0, -'predict'.length) + 'lab';
  url.search = '';
  const response = await fetch(url, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: {Authorization: 'Bearer ' + serverToken, 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': '1'},
    body: JSON.stringify(command)});
  if (!response.ok) {
    const body = await boundedText(response, 2048).catch(() => '');
    const detail = (() => {try {return JSON.parse(body).detail;} catch {return null;}})();
    const known: Record<string, [number, string]> = {
      campaign_active: [409, 'Une campagne est déjà en cours.'], request_id_conflict: [409, 'Identifiant déjà utilisé.'],
      unknown_campaign: [404, 'Campagne introuvable.'], archive_full: [507, 'Archive locale pleine.'],
    };
    const [status, error] = typeof detail === 'string' && Object.prototype.hasOwnProperty.call(known, detail) ? known[detail] : [503, 'Service de campagnes indisponible.'];
    return {status, body: {error}};
  }
  const body = JSON.parse(await boundedText(response, 750_000));
  if (command.action === 'discovery' || command.action === 'set_discovery') {
    if (body?.schema !== 'medicore.cellgemma.discovery.v1' || typeof body.enabled !== 'boolean' ||
        !(body.result === null || (Array.isArray(body.result?.candidates) && body.result.candidates.length <= 128)))
      throw Error('invalid notebook');
  } else if (command.action === 'status') {
    if (body?.schema !== 1 || !Array.isArray(body.campaigns) || body.campaigns.length > 200) throw Error('invalid status');
  } else if (command.action === 'start') {
    if (body?.id !== command.id) throw Error('invalid receipt');
    return {status: 200, body: {id: command.id}};
  } else if (body?.schema !== 'medicore.cellgemma.campaign.v1' || body.id !== command.id ||
      body.evidence_level !== 'retrospective_comparison' || !Array.isArray(body.trials) || body.trials.length > 6) {
    throw Error('invalid report');
  }
  return {status: 200, body};
}
