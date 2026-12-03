type Metric = { genes: number; same_direction: number; eligible_direction: number; spearman: number | null };
export type Trial = {
  status: string; input: {control_cell_index: number; perturbation: {concentration_um: number}};
  attempts: number; comparison?: { metrics: Record<string, Metric> };
};
export type Report = {
  schema: 'medicore.cellgemma.campaign.v1'; id: string; status: 'queued' | 'running' | 'failed' | 'stopped' | 'completed';
  stop_reason?: string; created_at: string; question: string; trials: Trial[]; cancel_requested: boolean;
  reference: {series: string; gene_count: number};
  repeatability: {control_cell_index: number; concentration_um: number; mean_absolute_difference: number}[];
};
const record = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const count = (v: unknown): v is number => finite(v) && Number.isInteger(v) && v>=0 && v<=128;
const status = ['queued','running','failed','stopped','completed'];

export function parseReport(raw: unknown): Report {
  if (!record(raw) || raw.schema !== 'medicore.cellgemma.campaign.v1' || raw.evidence_level !== 'retrospective_comparison' ||
      typeof raw.id !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(raw.id) ||
      typeof raw.status !== 'string' || !status.includes(raw.status) || (raw.stop_reason != null && typeof raw.stop_reason !== 'string') ||
      !record(raw.reference) || raw.reference.series !== 'GSE116451' || raw.reference.gene_count !== 128 ||
      !Array.isArray(raw.trials) || raw.trials.length < 1 || raw.trials.length > 6 || !Array.isArray(raw.repeatability) ||
      raw.repeatability.length > 6 || !raw.repeatability.every(x=>record(x)&&count(x.control_cell_index)&&finite(x.concentration_um)&&finite(x.mean_absolute_difference)))
    throw Error('Fichier de campagne incompatible.');
  for (const trial of raw.trials) {
    if (!record(trial) || typeof trial.status !== 'string' || !record(trial.input) ||
        !count(trial.input.control_cell_index) || !record(trial.input.perturbation) ||
        !finite(trial.input.perturbation.concentration_um)) throw Error('Paramètres d’essai invalides.');
    if (trial.status !== 'completed' && trial.comparison === undefined) continue;
    if (!record(trial.comparison) || !record(trial.comparison.metrics) ||
        Object.keys(trial.comparison.metrics).sort().join() !== 'cellgemma,six_hour_persistence,training_mean' ||
        !Object.values(trial.comparison.metrics).every(m=>record(m) && m.genes === 128 && count(m.same_direction) &&
          count(m.eligible_direction) && m.same_direction<=m.eligible_direction &&
          (m.spearman===null || (finite(m.spearman) && Math.abs(m.spearman)<=1)))) throw Error('Mesures de comparaison invalides.');
  }
  return raw as unknown as Report;
}

export function saveJSON(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
