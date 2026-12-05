import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAutomaticPathologyGraph, restoreSnapshotGraphEntities, type GraphEntity } from '../src/components/patient/crossGraphGroups.ts';
import { reviewedOptions, proposedTreatmentGraph } from '../src/components/patient/proposedTreatmentGraph.ts';
import { matrixRelationWords } from '../src/components/patient/crossDataDisplay.ts';
import { CLINICAL_PREDICATES, compatiblePredicate, predicateWords } from '../supabase/functions/cross-data-analyzer/clinical-predicates.ts';
import { RELATION_ENGINE_VERSION } from '../supabase/functions/cross-data-analyzer/relation-contract.ts';
import type { AgentReview } from '../src/components/patient/AgentCrossAnalysisPanel.tsx';

test('saved renal selection groups each supported role and distinguishes an ocular formulation', () => {
  const entities: GraphEntity[] = [
    {id:'r', name:'Nephrotic syndrome, IIa 26', type:'pathology'}, {id:'v', name:'Varicelle', type:'pathology'},
    {id:'e', name:'Œdème des paupières', type:'symptom'},
    {id:'cs', name:'Ciclosporine orale', type:'medication'}, {id:'co', name:'ciclosporin', type:'medication', atcCode:'S01XA18'},
    {id:'p', name:'Prednisolone', type:'medication', atcCode:'H02AB06'}, {id:'u', name:'Ciclosporine', type:'medication'}];
  const restored = restoreSnapshotGraphEntities({jobId:'job', elements:entities.map(e => ({name:e.name,type:e.type,atcCode:e.atcCode})),
    selection:{medicationIds:['co','cs','p','u'],pathologyIds:['r','v'],symptomIds:['e']}}, entities);
  const graph = buildAutomaticPathologyGraph(restored, []);
  const group = graph.groups.find(g => g.pathologyName.includes('Nephrotic'))!;
  for (const [entityId, role] of Object.entries({e:'renal_symptom',co:'renal_local_form',cs:'renal_systemic',p:'renal_systemic',u:'renal_route_unknown'})) {
    const node = graph.instances.find(n => n.entityId === entityId)!;
    assert.equal(node.groupId, group.id);
    assert.deepEqual(node.membershipKinds,[role]);
  }
});

test('all supplemental predicates have readable wording and preserve role, applicability and direction', () => {
  for (const key of CLINICAL_PREDICATES) assert.ok(predicateWords(key,false).active.length > 3);
  assert.equal(compatiblePredicate('raises_concentration','association','pathology','pathology'), false);
  assert.equal(compatiblePredicate('suggests','association','medication','pathology'), false);
  const link = {relationKind:'indication', clinicalPredicate:'relapse_prevention', validationVersion:RELATION_ENGINE_VERSION,
    evidenceSupport:'direct', predicateBasis:'guideline', citationVerification:'provider_trace',
    webSources:['https://kdigo.org/guidelines/']} as const;
  assert.equal(matrixRelationWords(link).active,'Réduit le risque de rechute de');
  assert.equal(matrixRelationWords({...link,evidenceSupport:'contextual'}).active,'Peut réduire le risque de rechute de');
  assert.equal(matrixRelationWords({...link,webSources:[]}).active,'Lien à vérifier');
});

test('a sourced final option produces a distinct scenario, with no inherited interactions or accidental withdrawal', () => {
  const urls=['https://www.ema.europa.eu/'];
  const option={id:'o',title:'Option à discuter',rationale:'Test',expectedBenefits:['Bénéfice à vérifier'],residualRisks:['À revoir'],
    monitoring:[],requiredChecks:[],sourceUrls:urls,changes:[{action:'discuss_replace' as const,target:'Produit A',replacement:'Produit B',rationale:'Test',sourceUrls:urls}]};
  const review:AgentReview={stage:'completed',model:'test',coverage:{totalPairs:1,reviewedPairs:1,webSearchedPairs:1,uncertainPairs:0,candidatePairs:2,reviewedCandidatePairs:2},
    plan:{status:'review_required',summary:'Test',globalRisks:[],missingData:[],options:[option]}};
  assert.deepEqual(reviewedOptions(review),[option]);
  assert.deepEqual(reviewedOptions({...review, stage:'final'}),[]);
  assert.deepEqual(reviewedOptions({...review,coverage:{...review.coverage,reviewedCandidatePairs:1}}),[]);
  assert.deepEqual(reviewedOptions({...review,plan:{...review.plan!,status:'insufficient_context'}}),[]);
  const current=[{type:'medication' as const,name:'Produit A'},{type:'medication' as const,name:'Produit A LP'}];
  const scenario=proposedTreatmentGraph(option,current);
  assert.ok(scenario.nodes.some(n => String(n.data.label).includes('Alternative étudiée\nProduit B')));
  assert.ok(scenario.nodes.some(n => String(n.data.label).endsWith('Produit A LP')));
  assert.ok(scenario.edges.every(e => !e.data?.link));
  assert.equal(current[0].name,'Produit A');
});
