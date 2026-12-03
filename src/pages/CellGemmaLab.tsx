import { useState } from 'react';
import { AlertTriangle, Beaker, Cpu, Dna, Download, FlaskConical, Loader2, ShieldCheck } from 'lucide-react';
import AppLayout from '@/components/layout/AppLayout';
import CampaignPanel from '@/components/cellgemma/CampaignPanel';
import {saveJSON} from '@/components/cellgemma/report-file';
import {inspectCompound, loadChemistry} from '@/lib/cellgemma/compound';
import type {CellGemmaInput} from '../../supabase/functions/cellgemma-research/contract';
import { supabase } from '@/integrations/supabase/client';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

type Experiment = 'tahoe' | 'k562';
type CellGemmaResult = {
  model: string;
  dataset: Experiment;
  residual_genes: string[];
  expression_changes: Array<{ gene: string; predicted_expression: number; predicted_change: number }>;
  quantized_4bit: boolean;
  research_only: boolean;
  evidence_level: 'computational_hypothesis';
  warning: string;
  revision?: string | null;
  generation_seed?: number | null;
};
const example = {
  drug: 'Panobinostat',
  smiles: 'Cc1[nH]c2ccccc2c1CCNCc1ccc(/C=C/C(=O)NO)cc1',
  gene: 'MYC',
};
const trimError = (error: unknown): string => error instanceof Error ? error.message : 'Erreur de service';
const CellGemmaLab = () => {
  const [dataset, setDataset] = useState<Experiment>('tahoe');
  const [drug, setDrug] = useState(example.drug);
  const [smiles, setSmiles] = useState(example.smiles);
  const [concentration, setConcentration] = useState('0.5');
  const [gene, setGene] = useState(example.gene);
  const [sample, setSample] = useState('0');
  const [tokens, setTokens] = useState('50');
  const [chemistry, setChemistry] = useState<ReturnType<typeof inspectCompound> | null>(null);
  const [chemError, setChemError] = useState('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<CellGemmaResult | null>(null);
  const [receipt, setReceipt] = useState<{input: CellGemmaInput; submitted: string; received: string; chemistry: ReturnType<typeof inspectCompound> | null} | null>(null);
  const [mode, setMode] = useState('campaigns');
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);

  const handleDataset = (next: string) => {
    if (next !== 'tahoe' && next !== 'k562') return;
    setDataset(next);
    setResult(null);
    setError('');
  };
  const handleRun = async () => {
    if (running) return;
    setRunning(true);
    setError('');
    setResult(null);
    try {
      if (sample.trim() === '' || tokens.trim() === '' || (dataset === 'tahoe' && concentration.trim() === ''))
        throw new Error('Renseignez les paramètres numériques du contrôle et de la simulation.');
      const submitted = new Date().toISOString();
      const body: CellGemmaInput = {
        dataset,
        control_cell_index: Number(sample),
        max_new_tokens: Number(tokens),
        perturbation: dataset === 'tahoe'
          ? { type: 'small_molecule', target: drug.trim(), smiles: smiles.trim(), concentration_um: Number(concentration) }
          : { type: 'crispr', target: gene.trim().toUpperCase() },
      };
      const molecular = dataset === 'tahoe' ? inspectCompound(await loadChemistry(), drug, smiles) : null;
      setChemistry(molecular);
      const { data, error: invokeError } = await supabase.functions.invoke<CellGemmaResult>('cellgemma-research', { body });
      if (invokeError) {
        // The edge function is fail-closed when the external model is unavailable.
        const context = 'context' in invokeError ? invokeError.context : null;
        const response = context instanceof Response ? await context.clone().json().catch(() => null) : null;
        throw new Error(response?.error || trimError(invokeError));
      }
      if (!data || data.research_only !== true || data.evidence_level !== 'computational_hypothesis'
        || !Array.isArray(data.residual_genes) || !Array.isArray(data.expression_changes))
        throw new Error('Réponse non conforme du moteur CellGemma.');
      setReceipt({input: body, submitted, received: new Date().toISOString(), chemistry: molecular});
      setResult(data);
    } catch (e) {
      setError(trimError(e));
    } finally {
      setRunning(false);
    }
  };
  const exportResult = () => {
    if (result && receipt) saveJSON('cellgemma-simulation.json', {
      schema: 'medicore.cellgemma.single.v1', model_revision: result.revision ?? null,
      seed: result.generation_seed ?? null, ...receipt, prediction: result,
    });
  };

  return (
    <AppLayout>
      <main className="mx-auto max-w-6xl space-y-6 px-2 pb-24 sm:px-4" aria-label="Laboratoire CellGemma">
        <header className="rounded-2xl border border-cyan-500/25 bg-gradient-to-r from-cyan-500/10 via-background to-violet-500/10 p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-3">
              <Badge variant="secondary" className="gap-2"><Dna className="h-3.5 w-3.5" /> RECHERCHE CELLULAIRE</Badge>
              <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Laboratoire CellGemma</h1>
              <p className="max-w-2xl text-sm text-muted-foreground">
                Simulation de perturbations transcriptomiques sur cellules de contrôle publiques,
                avec le modèle expérimental CellGemma E4B de Google DeepMind.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline" className="gap-1"><Cpu className="h-3 w-3" /> E4B</Badge>
              <Badge variant="outline" className="gap-1"><ShieldCheck className="h-3 w-3" /> Réservé aux administrateurs</Badge>
            </div>
          </div>
        </header>

        <Alert className="border-amber-500/40 bg-amber-500/5">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Recherche uniquement – aucun dossier patient</AlertTitle>
          <AlertDescription>
            Les prédictions in silico ne sont pas des résultats d'essai clinique.
            Cet espace n'accepte que les cellules de contrôle et paramètres expérimentaux publics.
            Aucune recommandation thérapeutique, posologie ou probabilité de guérison n'est calculée.
            Les campagnes comparent les prédictions aux mesures publiques de référence.
          </AlertDescription>
        </Alert>

        <Tabs value={mode} onValueChange={setMode}>
          <TabsList><TabsTrigger value="campaigns">Campagnes et rapports</TabsTrigger>
            <TabsTrigger value="single">Simulation individuelle</TabsTrigger></TabsList>
        </Tabs>
        {mode === 'campaigns' ? <CampaignPanel/> : <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Beaker className="h-5 w-5" /> Expérience</CardTitle>
              <CardDescription>Choisir l'expérience prise en charge par le notebook officiel.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <Tabs value={dataset} onValueChange={handleDataset}>
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="tahoe" disabled={running || checking}>Molécule · Tahoe</TabsTrigger>
                  <TabsTrigger value="k562" disabled={running || checking}>CRISPR · K562</TabsTrigger>
                </TabsList>
              </Tabs>
              {dataset === 'tahoe' ? (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="cell-drug">Molécule étudiée</Label>
                    <Input id="cell-drug" value={drug} onChange={e => {setDrug(e.target.value); setChemistry(null); setChemError('');}} maxLength={80} disabled={running || checking} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="cell-smiles">Formule SMILES (obligatoire)</Label>
                    <Input id="cell-smiles" value={smiles} onChange={e => {setSmiles(e.target.value); setChemistry(null); setChemError('');}} maxLength={400}
                      className="font-mono text-xs" disabled={running || checking} />
                  </div>
                  <div className="space-y-2">
                    <Button variant="outline" size="sm" disabled={running || checking} onClick={async()=>{
                      setChecking(true); setChemError('');
                      try {const kit=await loadChemistry(); setChemistry(inspectCompound(kit, drug, smiles));}
                      catch(e){setChemistry(null);setChemError(trimError(e));}
                      finally {setChecking(false);}
                    }}>Examiner la structure avec RDKit</Button>
                    {chemError && <p role="alert" className="text-sm text-destructive">{chemError}</p>}
                    {chemistry && <p className="text-sm">Masse molaire {chemistry.molecular_weight_g_mol.toFixed(2)} g/mol · surface polaire {chemistry.surface_angstrom2.toFixed(2)} Å²
                      {' · '}{chemistry.hydrogen_donors} donneurs et {chemistry.hydrogen_acceptors} accepteurs de liaison hydrogène.</p>}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="cell-concentration">Concentration (µM)</Label>
                    <Input id="cell-concentration" type="number" min="0.000001" max="1000000" step="any"
                      value={concentration} onChange={e => setConcentration(e.target.value)} disabled={running || checking} />
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="cell-gene">Gène cible du knockdown</Label>
                  <Input id="cell-gene" value={gene} onChange={e => setGene(e.target.value)} maxLength={20}
                    disabled={running || checking} className="font-mono" placeholder="MYC" />
                  <p className="text-xs text-muted-foreground">Le gène doit être présent dans les annotations officielles CellGemma.</p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="cell-index">Cellule de contrôle (index)</Label>
                  <Input id="cell-index" type="number" min="0" max="99" step="1" value={sample}
                    onChange={e => setSample(e.target.value)} disabled={running || checking} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="cell-tokens">Limite de génération</Label>
                  <Input id="cell-tokens" type="number" min="16" max="256" step="1" value={tokens}
                    onChange={e => setTokens(e.target.value)} disabled={running || checking} />
                </div>
              </div>
              <Button className="w-full gap-2" onClick={handleRun} disabled={running || checking}>
                {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />}
                {running ? 'Calcul CellGemma…' : 'Lancer la simulation'}
              </Button>
              <p className="text-xs text-muted-foreground">
                Aucun résultat n'est inventé : sans modèle chargé, l'opération échoue explicitement.
              </p>
              {error && (
                <Alert variant="destructive" role="alert">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>Inférence indisponible</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle>Prédiction CellGemma</CardTitle>
                {result && <Button variant="outline" size="sm" className="gap-2" onClick={exportResult}>
                  <Download className="h-4 w-4" /> Exporter JSON
                </Button>}
              </div>
              <CardDescription>Variation relative au contrôle, sans interprétation clinique automatisée.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!result ? (
                <div className="flex min-h-56 flex-col items-center justify-center gap-3 rounded-xl border border-dashed text-center text-muted-foreground">
                  <Dna className="h-10 w-10 opacity-60" />
                  <p className="max-w-xs text-sm">Sélectionnez une expérience pour obtenir une prédiction réelle du moteur.</p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Badge variant="outline">Hypothèse computationnelle</Badge>
                    <Badge variant="outline">{result.dataset.toUpperCase()}</Badge>
                    {result.quantized_4bit && <Badge variant="outline">4 bits</Badge>}
                  </div>
                  {receipt && <p className="text-sm">Calcul du {new Date(receipt.received).toLocaleString('fr-CH')} · {receipt.input.perturbation.target}
                    {receipt.input.perturbation.type === 'small_molecule' && ` · ${receipt.input.perturbation.concentration_um} µM`}
                    {' · '}cellule {receipt.input.control_cell_index} · {receipt.input.max_new_tokens} jetons maximum</p>}
                  <h3 className="text-sm font-semibold">Écarts prédits à la réponse moyenne du jeu de données</h3>
                  <p className="text-xs text-muted-foreground">« + » et « − » situent le gène par rapport à la réponse moyenne attendue. Le tableau ci-dessous compare la prédiction à la cellule témoin initiale.</p>
                  <div className="flex max-h-48 flex-wrap gap-1.5 overflow-auto rounded-lg border p-3">
                    {result.residual_genes.map((g, i) => (
                      <Badge key={g + i} variant="secondary" className={g.startsWith('+') ? 'text-emerald-700' : 'text-rose-700'}>{g}</Badge>
                    ))}
                  </div>
                  <h3 className="text-sm font-semibold">Variations d'expression estimées</h3>
                  <div className="max-h-80 overflow-auto rounded-lg border">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 bg-muted/80"><tr className="text-left">
                        <th className="px-3 py-2">Gène</th><th className="px-3 py-2 text-right">Expression prédite</th>
                        <th className="px-3 py-2 text-right">Écart au contrôle</th>
                      </tr></thead>
                      <tbody>
                        {result.expression_changes.map(g => <tr key={g.gene} className="border-t">
                          <td className="px-3 py-2 font-mono">{g.gene}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{g.predicted_expression.toFixed(3)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{g.predicted_change.toFixed(3)}</td>
                        </tr>)}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-muted-foreground">{result.warning}</p>
                </>
              )}
            </CardContent>
          </Card>
        </div>}
        <p className="text-xs text-muted-foreground">
          Référence : <a className="underline" href="https://deepmind.google/models/gemma/cellgemma/"
          target="_blank" rel="noreferrer">CellGemma — Google DeepMind</a>.
          Les résultats nécessitent une vérification biologique indépendante.
        </p>
      </main>
    </AppLayout>
  );
};
export default CellGemmaLab;