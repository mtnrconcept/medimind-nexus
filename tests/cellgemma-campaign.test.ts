import assert from 'node:assert/strict';
import test from 'node:test';
import {parseCampaign, forwardCampaign} from '../supabase/functions/cellgemma-research/campaign.ts';
import {parseReport} from '../src/components/cellgemma/report-file.ts';
const id='00529b54-b778-4e1c-a466-25127421cf61';
test('only closed campaign commands can leave the authenticated gateway',()=>{
  assert.deepEqual(parseCampaign({action:'set_discovery',enabled:false}),{action:'set_discovery',enabled:false});
  assert.deepEqual(parseCampaign({action:'discovery'}),{action:'discovery'});
  assert.throws(()=>parseCampaign({action:'set_discovery',enabled:'yes'}));
  assert.throws(()=>parseCampaign({action:'discovery',url:'https://example.com'}));
  assert.deepEqual(parseCampaign({action:'start',id,profile:'repeat',minutes:10}),{action:'start',id,profile:'repeat',minutes:10});
  for(const body of [{action:'report',id,url:'https://example.com'}, {action:'cancel',id:'../../'},
    {action:'start',id,profile:'screen',minutes:0},{action:'start',id,profile:'screen',minutes:21},
    {action:'start',id,profile:'adaptive',minutes:9},{action:'status',patient:'123'}])assert.throws(()=>parseCampaign(body));
});
test('campaign uses configured origin, rejects redirects, returns bounded and matched reports',async t=>{
  const url=new URL('https://worker.example/private/predict?old=1');
  let response:unknown={id};
  const f=t.mock.method(globalThis,'fetch',async(input:URL,options:RequestInit)=>{
    assert.equal(input.href,'https://worker.example/private/lab');
    assert.equal(options.redirect,'error');
    return Response.json(response);
  });
  assert.equal((await forwardCampaign({action:'start',id,profile:'repeat',minutes:10},url,'test')).status,200);
  response={id:'somewhere-else'}; await assert.rejects(()=>forwardCampaign({action:'report',id},url,'test'));
  response='x'.repeat(750001);await assert.rejects(()=>forwardCampaign({action:'status'},url,'test'),/oversized/);
  assert.equal(f.mock.callCount(),3);
});
test('local report reader refuses malformed metrics and accepts an archived failed run',()=>{
  const sample={schema:'medicore.cellgemma.campaign.v1',id,status:'failed',evidence_level:'retrospective_comparison',
    reference:{series:'GSE116451',gene_count:128},repeatability:[],trials:[{status:'failed',input:{control_cell_index:0,perturbation:{concentration_um:1}}}]};
  assert.equal(parseReport(sample).status,'failed');
  assert.throws(()=>parseReport({...sample,trials:[{...sample.trials[0],status:'completed',comparison:{metrics:{cellgemma:{spearman:2}}}}]}));
});

test('RDKit interprets the real vorinostat structure and rejects a mismatched molecular name',async ()=>{
  const {createRequire}=await import('node:module');
  const rd=await createRequire(import.meta.url)('@rdkit/rdkit')();
  const {inspectCompound}=await import('../src/lib/cellgemma/compound.ts');
  const s=inspectCompound(rd,'Vorinostat','O=C(CCCCCCC(=O)Nc1ccccc1)NO');
  assert.equal(s.reference_identity,'catalog_match');assert.ok(Math.abs(s.molecular_weight_g_mol-264.32)<0.02);
  assert.equal(s.hydrogen_donors,3);assert.throws(()=>inspectCompound(rd,'Vorinostat','CCO'));
  assert.throws(()=>inspectCompound(rd,'Example','ZZZ'));
});
