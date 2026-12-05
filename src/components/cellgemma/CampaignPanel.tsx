import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import type { CampaignCommand } from '../../../supabase/functions/cellgemma-research/campaign';

import {parseReport, saveJSON, type Report} from './report-file';
import ResearchNotebook from './ResearchNotebook';

type Status = 'queued' | 'running' | 'failed' | 'stopped' | 'completed';
type Dashboard = {gpu: {gpu_available: boolean; loaded: boolean; enabled: boolean; revision: string} | null;
  campaigns: {id: string; state: Status; created: number; profile: string}[]};
const stateNames: Record<string, string> = {queued: 'En attente', running: 'En cours', completed: 'Terminée', failed: 'Échec',
  stopped: 'Arrêtée', pending: 'En attente', skipped: 'Non exécuté', interrupted: 'Interrompu'};
const methodNames: Record<string, string> = {cellgemma: 'CellGemma', training_mean: 'Moyenne Tahoe',
  six_hour_persistence: 'Effet à 6 h prolongé à 24 h'};
const reasons: Record<string, string> = {gpu_unavailable: 'GPU indisponible', gpu_busy: 'GPU occupé',
  revision_mismatch: 'Version du modèle incompatible', time_budget: 'Temps maximal atteint',
  cancelled: 'Arrêt demandé', decoder_disagreement: 'Désaccord entre les deux décodages',
  worker_interrupted_or_expired: 'Service interrompu ou délai dépassé'};
const active = (s?: string) => s === 'queued' || s === 'running';
const date = (s: string | number) => new Date(s).toLocaleString('fr-CH');
const number = (n: number | null) => n == null ? 'Indéfini' : n.toLocaleString('fr-CH', {maximumFractionDigits: 3});

async function command<T>(body: CampaignCommand): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>('cellgemma-research', {body});
  if (error) {
    const detail = error.context instanceof Response ? await error.context.clone().json().catch(() => null) : null;
    throw Error(detail?.error || 'Le service de campagnes est indisponible.');
  }
  if (!data) throw Error('Réponse du laboratoire vide.');
  return data;
}

export default function CampaignPanel() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [liveReport, setReport] = useState<Report | null>(null);
  const [opened, setOpened] = useState<Report | null>(null);
  const [fileError, setFileError] = useState('');
  const report = opened || liveReport;
  const [selected, setSelected] = useState('');
  const [profile, setProfile] = useState<'screen' | 'repeat'>('screen');
  const [minutes, setMinutes] = useState('10');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef<{id: string; profile: string; minutes: string} | null>(null);
  const refresh = useCallback(() => setRevision(v => v + 1), []);
  const polling = active(liveReport?.status) || Boolean(dashboard?.campaigns.some(c => active(c.state)));
  useEffect(() => {
    let live = true;
    async function read() {
      try {
        const d = await command<Dashboard>({action: 'status'});
        if (!live) return;
        setDashboard(d);
        const id = selected || d.campaigns[0]?.id;
        if (id) {
          const r = parseReport(await command<unknown>({action: 'report', id}));
          if (!live) return;
          setReport(r);
        } else setReport(null);
        setError('');
      } catch (e) {
        if (live) { setDashboard(null); setError(e instanceof Error ? e.message : 'Lecture impossible.'); }
      }
    }
    void read();
    return () => {live = false;};
  }, [selected, revision]);
  useEffect(() => {
    if (!polling || error) return;
    const timer = window.setTimeout(refresh, 7000);
    return () => window.clearTimeout(timer);
  }, [polling, revision, error, refresh]);
  const ready = dashboard?.gpu?.gpu_available && dashboard.gpu.loaded && dashboard.gpu.enabled;
  async function act(action: 'start' | 'cancel') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'start') {
        // Keep the same submission id if a reply is lost.
        if (!pending.current || pending.current.profile !== profile || pending.current.minutes !== minutes)
          pending.current = {id: crypto.randomUUID(), profile, minutes};
        const {id} = await command<{id: string}>({action: 'start', id: pending.current.id, profile, minutes: Number(minutes)});
        pending.current = null;
        setOpened(null);
        setSelected(id);
      } else if (liveReport && !opened) {
        setReport(parseReport(await command<unknown>({action: 'cancel', id: liveReport.id})));
      }
      refresh();
    } catch (e) {setError(e instanceof Error ? e.message : 'Commande indisponible.');}
    finally {setBusy(false);}
  }
  return <Card>
    <CardHeader><CardTitle>Campagnes autonomes</CardTitle>
      <CardDescription>Comparez les prédictions de CellGemma à des mesures publiques sur la lignée A549. La campagne continue sur le poste GPU quand vous fermez cette page.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      <ResearchNotebook request={command}/>
      <div className="flex flex-wrap items-center gap-3">
        <strong className="text-sm">{!dashboard ? 'État du GPU inconnu' : ready ? 'GPU prêt' : 'GPU indisponible'}</strong>
        <Button size="sm" variant="outline" onClick={refresh}>Actualiser</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_auto] sm:items-end">
        <div><Label htmlFor="campaign-profile">Protocole · Vorinostat</Label>
          <select id="campaign-profile" className="mt-1 block h-10 w-full rounded-md border bg-background px-2"
            value={profile} onChange={e => setProfile(e.target.value as 'screen' | 'repeat')}>
            <option value="screen">2 essais · deux concentrations</option>
            <option value="repeat">6 essais · répétitions et seconde cellule témoin</option>
          </select></div>
        <div><Label htmlFor="campaign-time">Budget (minutes)</Label>
          <Input id="campaign-time" className="mt-1" type="number" min="1" max="20" value={minutes} onChange={e => setMinutes(e.target.value)}/></div>
        <Button disabled={!ready || busy || polling || !Number.isInteger(Number(minutes)) || +minutes < 1 || +minutes > 20}
          onClick={() => void act('start')}>Lancer la campagne</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {Boolean(dashboard?.campaigns.length) && <div><Label htmlFor="campaign-archive">Historique du laboratoire</Label>
        <select id="campaign-archive" className="ml-2 max-w-full rounded-md border bg-background p-2"
          value={selected || dashboard?.campaigns[0]?.id} onChange={e => {setOpened(null); setSelected(e.target.value); setReport(null);}}>
          {dashboard?.campaigns.map(c => <option key={c.id} value={c.id}>{date(c.created * 1000)} · {stateNames[c.state]}</option>)}
        </select></div>}
      <div>
        <Label htmlFor="campaign-file">Ouvrir un rapport JSON enregistré</Label>
        <Input id="campaign-file" className="mt-1 max-w-lg" type="file" accept=".json,application/json" onChange={async e => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (!file) return;
          try {
            if (file.size > 750_000) throw Error('Fichier trop volumineux.');
            setOpened(parseReport(JSON.parse(await file.text()))); setFileError('');
          } catch (err) {setFileError(err instanceof Error ? err.message : 'Fichier illisible.');}
        }}/>
        {fileError && <p role="alert" className="text-sm text-destructive">{fileError}</p>}
        {opened && <p className="mt-2 text-sm">Rapport lu sur cet appareil. <Button size="sm" variant="outline" onClick={()=>setOpened(null)}>Revenir au laboratoire</Button></p>}
      </div>
      {report && <div className="space-y-3 rounded-md border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong aria-live="polite">{stateNames[report.status]} · {report.trials.filter(t=>t.status === 'completed').length}/{report.trials.length} essais</strong>
          <span className="flex gap-2">{!opened && active(report.status) && <Button size="sm" variant="outline" disabled={busy || report.cancel_requested}
            onClick={() => void act('cancel')}>{report.cancel_requested ? 'Arrêt demandé' : 'Arrêter après le calcul en cours'}</Button>}
          <Button size="sm" variant="outline" onClick={() => saveJSON('cellgemma-' + report.id + '.json', report)}>Exporter le rapport JSON</Button></span>
        </div>
        {report.stop_reason && <p className="text-sm">{reasons[report.stop_reason] || report.stop_reason}</p>}
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <caption className="pb-2 text-left">{report.reference.series} · {report.reference.gene_count} gènes · mesures à 24 h</caption>
          <thead><tr>{['Essai', 'Méthode', 'Même sens', 'Corrélation de rang'].map(h => <th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{report.trials.map((t,i) => t.comparison ? Object.entries(t.comparison.metrics).map(([m,v]) =>
            <tr className="border-t" key={i + m}><td className="p-2">{i+1} · {t.input.perturbation.concentration_um} µM · cellule {t.input.control_cell_index}</td>
              <td className="p-2">{methodNames[m] || m}</td><td className="p-2">{v.same_direction}/{v.eligible_direction}</td><td className="p-2">{number(v.spearman)}</td></tr>)
              : <tr key={i} className="border-t"><td className="p-2">{i+1}</td><td colSpan={3}>{stateNames[t.status] || t.status}</td></tr>)}</tbody>
        </table></div>
        <p className="text-xs text-muted-foreground">Le sens est comparé pour les écarts mesurés d’au moins 0,25 unité RMA en valeur absolue. La corrélation de rang va de −1 à 1. Un seul échantillon a été mesuré par condition et la durée d’exposition est inconnue du modèle.</p>
        {report.repeatability.map(r=><p key={r.control_cell_index+'-'+r.concentration_um} className="text-sm">Répétitions · cellule {r.control_cell_index}, {r.concentration_um} µM · écart absolu moyen entre prédictions {number(r.mean_absolute_difference)}.</p>)}
        <a className="text-sm underline" href="https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE116451" target="_blank" rel="noreferrer">Consulter les mesures originales du NCI</a>
      </div>}
    </CardContent>
  </Card>;
}
