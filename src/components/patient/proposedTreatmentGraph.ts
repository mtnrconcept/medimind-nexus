import type { Node, Edge } from '@xyflow/react';
import type { AgentReview } from './AgentCrossAnalysisPanel';
import { clinicalSourceUrls } from './crossDataDisplay';
import { normalizeMedicalName, type MedicalEntityType } from '../../../supabase/functions/cross-data-analyzer/analysis-utils';

type Option = NonNullable<AgentReview['plan']>['options'][number];
const actions: Record<Option['changes'][number]['action'], string> = {
  discuss_replace: 'Remplacement à discuter', discuss_add: 'Ajout à discuter', discuss_adjust: 'Ajustement à discuter',
  discuss_withdraw: 'Retrait à discuter', maintain: 'Maintien à vérifier', monitor: 'Surveillance à discuter',
};

export function reviewedOptions(review?: AgentReview): Option[] {
  const c = review?.coverage;
  if (review?.stage !== 'completed' || review.plan?.status !== 'review_required' || !c ||
      !c.totalPairs || c.reviewedPairs !== c.totalPairs || c.webSearchedPairs !== c.totalPairs || c.reviewedCandidatePairs !== c.candidatePairs) return [];
  if (!Array.isArray(review.plan.options)) return [];
  const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(s => typeof s === 'string');
  return review.plan.options.filter(option => option && typeof option.title === 'string' &&
    texts(option.expectedBenefits) && option.expectedBenefits.some(s => s.trim()) &&
    texts(option.residualRisks) && option.residualRisks.some(s => s.trim()) &&
    texts(option.monitoring) && texts(option.requiredChecks) && clinicalSourceUrls(option.sourceUrls).length &&
    Array.isArray(option.changes) && option.changes.length && option.changes.every(change =>
      change && Object.prototype.hasOwnProperty.call(actions, change.action) && typeof change.target === 'string' &&
      clinicalSourceUrls(change.sourceUrls).length && (change.action !== 'discuss_replace' ||
        (typeof change.replacement === 'string' && change.replacement.trim() && c.candidatePairs > 0))));
}

/** Edges in this view are proposed actions. A candidate never inherits the replaced medicine's interactions. */
export function proposedTreatmentGraph(option: Option, selection: {name:string; type:MedicalEntityType}[]) {
  const nodes: Node[] = [], edges: Edge[] = [];
  const add = (id: string, label: string, column: number, row: number) => {
    nodes.push({ id, data: {label}, position: {x:column * 300, y:row * 100}, style:{width:235, whiteSpace:'pre-line'}, connectable:false });
    return id;
  };
  const root = add('option', option.title, 0, 0);
  const connect = (from:string, to:string) => edges.push({id:from+'-'+to,source:from,target:to,selectable:false});
  const seen = new Set<string>();
  option.changes.forEach((change, i) => {
    const target = add('action-'+i, actions[change.action]+'\n'+change.target, 1, i);
    seen.add(normalizeMedicalName(change.target));
    connect(root, target);
    if (change.action === 'discuss_replace' && change.replacement) {
      connect(target, add('candidate-'+i, 'Alternative étudiée\n'+change.replacement, 2, i));
    }
  });
  let row = option.changes.length;
  for (const entity of selection) {
    if (!['medication','treatment'].includes(entity.type) || seen.has(normalizeMedicalName(entity.name))) continue;
    seen.add(normalizeMedicalName(entity.name));
    add('unchanged-'+row, 'Dans la sélection · hors modification proposée\n'+entity.name, 1, row++);
  }
  return { nodes, edges };
}
