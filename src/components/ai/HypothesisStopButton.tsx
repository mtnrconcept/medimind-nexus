import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { aiTransport } from '@/integrations/supabase/client';

export function HypothesisStopButton({ jobId, owner }: { jobId: string | null; owner?: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function stop() {
    if (!jobId || !owner || busy) return;
    setBusy(true);
    try { setNotice(await aiTransport.stopHypothesis(jobId, owner)); }
    catch { setNotice('Arrêt non confirmé. Réessayez.'); }
    finally { setBusy(false); }
  }
  return <div className="space-y-1">
    <Button type="button" variant="destructive" size="sm" disabled={!jobId || !owner || busy} onClick={stop}>
      {busy ? 'Envoi de la demande…' : 'Arrêter l’analyse'}
    </Button>
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </div>;
}
