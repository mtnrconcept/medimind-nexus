import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

test('systematic research buys a second generation only for a real output budget increase', async t => {
  type Handler = (request: Request) => Promise<Response>;
  const globals = globalThis as typeof globalThis & { Deno?: unknown; __budgetHandler?: Handler };
  const previousDeno = globals.Deno;
  t.after(() => { globals.Deno = previousDeno; delete globals.__budgetHandler; });
  const env: Record<string, string> = { OPENAI_API_KEY: 'synthetic-key' };
  globals.Deno = { env: { get: (key: string) => env[key] } };

  const bundle = await build({
    entryPoints: ['supabase/functions/systematic-research/index.ts'], bundle: true,
    format: 'esm', platform: 'neutral', write: false,
    plugins: [{ name: 'local-services', setup(plugin) {
      plugin.onResolve({ filter: /^https:|\.\/(openfda|drugbank)-api\.ts$/ }, ({ path }) => ({ path, namespace: 'local' }));
      plugin.onLoad({ filter: /.*/, namespace: 'local' }, ({ path }) => {
        if (path.includes('/http/server')) return { contents: 'export const serve = h => {globalThis.__budgetHandler = h}' };
        if (path.includes('supabase-js')) return { contents: `
          const q = { select: () => q, or: () => q, ilike: () => q, limit: () => ({data: []}) };
          export const createClient = () => ({ from: () => q });` };
        if (path.includes('drugbank')) return { contents: 'export const getDrugBankComprehensiveData = () => ({found:false,searchResults:[]})' };
        if (path.includes('openfda')) return { contents: 'export const getOpenFDAComprehensiveData = () => ({drugs:[],adverseEvents:[],totalDrugs:0,totalAdverseEvents:0})' };
        throw new Error('Unexpected import: ' + path);
      });
    } }],
  });
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

  let novelty = 80;
  let failExpansion = false;
  const budgets: number[] = [];
  const report = (pass: number) => JSON.stringify({ novelty_score: novelty, pass });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const host = new URL(String(input)).hostname;
    if (host === 'eutils.ncbi.nlm.nih.gov' || host === 'clinicaltrials.gov') return Response.json({});
    assert.equal(host, 'api.openai.com');
    budgets.push(JSON.parse(String(init?.body)).max_output_tokens);
    if (failExpansion && budgets.length === 2) return Response.json({status: 'incomplete', output_text: 'partial'});
    return Response.json({status: 'completed', output_text: report(budgets.length)});
  });

  async function review(expected: number[], acceptedPass: number) {
    budgets.length = 0;
    const res = await globals.__budgetHandler!(new Request('https://fixture.invalid', {
      method: 'POST', body: JSON.stringify({ topic: 'Hémorragie (cas synthétique)' }),
    }));
    const events = (await res.text()).split('\n').filter(line => line.startsWith('data: '))
      .map(line => JSON.parse(line.slice(6)));
    assert.equal(events.at(-1)?.type, 'done');
    assert.deepEqual(budgets, expected);
    assert.equal(events.find(event => event.type === 'text')?.content, report(acceptedPass));
  }

  env.OPENAI_CLINICAL_CRITICAL_MODEL = 'gpt-5.5';
  await review([65_536], 1);
  delete env.OPENAI_CLINICAL_CRITICAL_MODEL;
  await review([32_768, 40_000], 2);
  failExpansion = true;
  await review([32_768, 40_000], 1);
  novelty = 20;
  await review([32_768], 1);
});
