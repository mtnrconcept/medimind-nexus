import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceHypothesisStop, claimBackgroundWorker, prepareBackgroundJobPayload, readBackgroundMonitorState,
  requestHypothesisStop, type BackgroundJobRow, type BackgroundJobStore,
} from '../supabase/functions/_shared/background-job-monitor.ts';

import { createAITransport } from '../src/lib/aiTransport.ts';

const now = Date.now();
function setup() {
  let row: BackgroundJobRow = { id: 'job', function_name: 'hypothesis-processor', requested_by: 'owner',
    analysis_mode: 'hypothesis_generation', public_token: 'private', created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(), status: 'queued', provider_response_id: null, provider_status: null,
    request_payload: prepareBackgroundJobPayload({}, now) };
  const store: BackgroundJobStore = { load: async () => row, compareAndSet: async (old, patch) => {
    if (row !== old) return null;
    return row = { ...row, ...patch };
  } };
  const tick = (cancel: (id: string) => Promise<string>) =>
    advanceHypothesisStop(row, readBackgroundMonitorState(row), store, cancel, now);
  return { store, tick, row: () => row, change: (patch: Partial<BackgroundJobRow>) => { row = { ...row, ...patch }; } };
}
test('only the owner can stop a hypothesis, and a queued stop issues no provider request', async () => {
  const x = setup();
  assert.equal((await requestHypothesisStop(x.store, 'job', 'other')).status, 404);
  assert.equal(readBackgroundMonitorState(x.row()).stopRequested, undefined);
  assert.equal((await requestHypothesisStop(x.store, 'job', 'owner')).status, 202);
  await x.tick(async () => assert.fail('unexpected provider call'));
  assert.equal(x.row().error_message, 'Analyse arrêtée à votre demande.');
  assert.equal((await requestHypothesisStop(x.store, 'job', 'owner')).status, 200);
});
test('a provider race preserves a completed report, and cancellation only targets its stored ID', async () => {
  for (const status of ['completed', 'cancelled', 'incomplete']) {
    const x = setup();
    x.change({ status: 'processing', provider_response_id: 'resp_test' });
    await requestHypothesisStop(x.store, 'job', 'owner');
    await x.tick(async id => { assert.equal(id, 'resp_test'); return status; });
    assert.equal(x.row().provider_status, status);
    assert.equal(x.row().status, status === 'completed' ? 'processing' : 'failed');
  }
});
test('pending creation keeps its lease, subsequent work cannot claim it, and an API error remains unconfirmed', async () => {
  const x = setup();
  const state = { ...readBackgroundMonitorState(x.row()), phase: 'starting', workerClaimed: true,
    workerUntil: now + 60000, workerLease: 'lease' };
  x.change({ status: 'processing', request_payload: { _background_monitor: state } });
  await requestHypothesisStop(x.store, 'job', 'owner');
  await x.tick(async () => assert.fail('no known ID'));
  assert.equal(x.row().status, 'processing');
  assert.equal(await claimBackgroundWorker(x.store, 'job', 'private', 'lease', now), null);
  x.change({ provider_response_id: 'resp_test' });
  await assert.rejects(x.tick(async () => { throw Error('timeout'); }));
  assert.equal(readBackgroundMonitorState(x.row()).stopRequested,true);
  await x.tick(async () => 'cancelled');
  assert.equal(x.row().provider_status, 'cancelled');
});

test('the button sends only its job ID to the owner-authenticated processor and cannot create a generation', async () => {
  let calls = 0;
  const transport = createAITransport({
    supabaseUrl: 'https://project.example', publicKey: 'public',
    getSession: async () => ({userId: 'owner', accessToken: 'session'}),
    fetcher: async (url, init) => {
      calls++;
      assert.equal(String(url), 'https://project.example/functions/v1/hypothesis-processor');
      assert.equal(init?.method, 'POST');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer session');
      assert.deepEqual(JSON.parse(String(init?.body)), {action: 'stop', jobId: 'job'});
      return Response.json({message: 'Arrêt demandé.'}, {status: 202});
    },
  });
  await assert.rejects(transport.stopHypothesis('job', 'other'));
  assert.equal(await transport.stopHypothesis('job', 'owner'), 'Arrêt demandé.');
  assert.equal(calls, 1);
});
