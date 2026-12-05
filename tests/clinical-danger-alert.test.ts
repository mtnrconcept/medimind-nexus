import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clinicalDangerLabel, needsVaricellaWarning } from '../src/components/patient/crossDataDisplay.ts';
import { RELATION_ENGINE_VERSION } from '../supabase/functions/cross-data-analyzer/relation-contract.ts';

const cited = { validationVersion: RELATION_ENGINE_VERSION, relationKind: 'risk_factor', dangerLevel: 'high',
  citationVerification: 'provider_trace', evidenceSupport: 'contextual', webSources: ['https://www.cdc.gov/chickenpox/'] } as const;

test('an evidenced severe complication is explicit, with its applicability kept separate', () => {
  assert.equal(clinicalDangerLabel(cited), 'Danger élevé · contexte à vérifier');
  assert.equal(clinicalDangerLabel({ ...cited, relationKind: 'disease_worsening', dangerLevel: 'critical', evidenceSupport: 'direct' }), 'Danger critique');
  assert.equal(clinicalDangerLabel({ ...cited, relationKind: 'association' }), null);
  assert.equal(clinicalDangerLabel({ ...cited, dangerLevel: 'moderate' }), null);
  assert.equal(clinicalDangerLabel({ ...cited, webSources: [] }), null);
  assert.equal(clinicalDangerLabel({ ...cited, validationVersion: 0 }), null);
});

test('immunosuppression advisory recognises the saved disease pair without inferring medication use', () => {
  assert.ok(needsVaricellaWarning(['Nephrotic syndrome, IIa 26', 'Varicella (VZV) infection']));
  assert.ok(needsVaricellaWarning(['Syndrome néphrotique', 'Varicelle sans complication']));
  assert.ok(!needsVaricellaWarning(['Syndrome néphrotique', 'Vaccination contre la varicelle']));
  assert.ok(needsVaricellaWarning(['Syndrome néphrotique corticodépendant', 'Varicelle']));
  assert.ok(needsVaricellaWarning(['Steroid-resistant nephrotic syndrome', 'Varicella pneumonia']));
  assert.ok(!needsVaricellaWarning(['Varicelle']));
  assert.ok(!needsVaricellaWarning(['Nephrotic syndrome, other', 'Post-varicella encephalitis']));
});
