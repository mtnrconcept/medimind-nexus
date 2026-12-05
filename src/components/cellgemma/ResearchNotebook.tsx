import {useCallback, useEffect, useRef, useState} from 'react';

import RenalNotebook from './RenalNotebook';

type Command = {action:'discovery'} | {action:'set_discovery'; enabled:boolean};
const labels: Record<string,string> = {replicated:'Retrouvé par deux équipes à 5 µM', one_exact:'Retrouvé dans une étude à 5 µM',
  cross_dose:'Concordant à une autre concentration', mixed:'Études discordantes', opposite:'Sens opposé', inconclusive:'Indécis'};
const outcomes: Record<string,string> = {supported:'même sens', opposite:'sens opposé', inconclusive:'indécis', missing:'mesure indisponible'};
type Candidate = {gene:string; direction:number; level:string; studies:{series:string;dose_um:number;outcome:string;
  lfc:number|null;padj:number|null;followup_48h?:string}[]};
type Notebook = {schema:string;renal?:unknown;enabled:boolean;checked:string|null;next_public_check:string|null;issue:string|null;snapshots:number;
  alerts?:{gene:string;level:string;recorded:number}[];
  result:null|{panel:number;counts:Record<string,number>;next_question:{text:string};model:{runs:number;campaign_ids:string[]};
    source_study:string; studies:{series:string;dose_um:number;pmid:string}[];candidates:Candidate[]};
  watch:{pending:string[];errors:Record<string,string>;literature:Record<string,{gene:string|null;count:number;items:{pmid:string;title:string}[]}>}};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const integer=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const txt=(v:unknown):v is string=>typeof v==='string'&&v.length<=2000;
const accession=(v:unknown)=>txt(v)&&/^GSE\d+$/.test(v);
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v);
const optionalNumber=(v:unknown)=>v===null||num(v);
const list=(v:unknown,limit:number,check:(x:unknown)=>boolean)=>Array.isArray(v)&&v.length<=limit&&v.every(check);
const known=(table:Record<string,string>,key:unknown)=>txt(key)&&Object.prototype.hasOwnProperty.call(table,key);

function parseNotebook(raw: unknown): Notebook {
  const fail=()=>{throw Error('Ce fichier ne contient pas un carnet scientifique compatible.');};
  if(!object(raw)||raw.schema!=='medicore.cellgemma.discovery.v1'||typeof raw.enabled!=='boolean'||
    (raw.alerts!==undefined&&!list(raw.alerts,100,v=>object(v)&&txt(v.gene)&&known(labels,v.level)&&num(v.recorded)))||
    ![raw.checked,raw.next_public_check,raw.issue].every(v=>v===null||txt(v))||!integer(raw.snapshots)||
    !object(raw.watch)||!list(raw.watch.pending,200,accession)||!object(raw.watch.errors)||
    !Object.values(raw.watch.errors).every(txt)||!object(raw.watch.literature)||
    !list(Object.values(raw.watch.literature),130,v=>object(v)&&(v.gene===null||txt(v.gene))&&integer(v.count)&&
      list(v.items,5,t=>object(t)&&txt(t.pmid)&&/^\d+$/.test(t.pmid)&&txt(t.title)))) return fail();
  const r=raw.result;
  if(r!==null&&(!object(r)||!integer(r.panel)||!object(r.next_question)||!txt(r.next_question.text)||
    !object(r.model)||!integer(r.model.runs)||!list(r.model.campaign_ids,200,txt)||!accession(r.source_study)||
    !object(r.counts)||!Object.keys(labels).every(k=>integer((r.counts as Record<string,unknown>)[k]))||
    !list(r.studies,21,s=>object(s)&&accession(s.series)&&num(s.dose_um)&&txt(s.pmid)&&/^\d+$/.test(s.pmid))||
    !list(r.candidates,128,c=>object(c)&&txt(c.gene)&&[1,-1].includes(Number(c.direction))&&known(labels,c.level)&&
      list(c.studies,21,s=>object(s)&&accession(s.series)&&num(s.dose_um)&&known(outcomes,s.outcome)&&
        optionalNumber(s.lfc)&&optionalNumber(s.padj)&&(s.followup_48h===undefined||known(outcomes,s.followup_48h)))))) return fail();
  return raw as unknown as Notebook;
}

const localTime=(t:string)=>new Date(t).toLocaleString('fr-CH');
const number=(n:number|null)=>n===null?'—':n.toLocaleString('fr-CH',{maximumSignificantDigits:3});
const geo=(s:string)=>'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc='+s;

export default function ResearchNotebook({request,exportLocal}:{request:(c:Command)=>Promise<unknown>;
  exportLocal?:()=>Promise<string>}) {
  const [live,setLive]=useState<Notebook|null>(null);
  const [opened,setOpened]=useState<Notebook|null>(null);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const version=useRef(0);
  const current=opened||live, r=current?.result;
  const update=useCallback(async(c:Command)=>{
    const seq=++version.current;
    setBusy(true);
    try{const n=parseNotebook(await request(c));if(seq===version.current){setLive(n);setError('');}}
    catch(e){if(seq===version.current)setError(e instanceof Error?e.message:'Carnet local indisponible.');}
    finally{if(seq===version.current)setBusy(false);}
  },[request]);
  const invalidate=useCallback(()=>{version.current++;},[]);
  useEffect(()=>{void update({action:'discovery'});return invalidate;},[update,invalidate]);
  useEffect(()=>{
    if(opened||!live?.enabled)return;
    const timer=window.setInterval(()=>void update({action:'discovery'}),live.result?60000:12000);
    return()=>window.clearInterval(timer);
  },[live?.enabled,live?.result,opened,update]);
  async function download(){
    if(!current)return;
    try{
      if(exportLocal&&!opened){setMessage('Carnet enregistré dans '+await exportLocal());return;}
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([JSON.stringify(current,null,2)],{type:'application/json'}));
      link.download='CellGemma-carnet-recherche.json';link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1500);
    }catch(e){setMessage(e instanceof Error?e.message:'Export indisponible.');}
  }
  return <section aria-label="Carnet de recherche" className="panel space-y-3 rounded-md border p-4">
    <h3 className="font-semibold">Carnet de recherche</h3>
    <p>Le moteur sélectionne les pistes sur les mesures A549 du NCI, puis les confronte aux résultats publiés par d’autres équipes.</p>
    {current&&<p role="status">{opened?'Carnet enregistré':current.enabled?'Veille active':'Veille en pause'}
      {current.checked&&' · Dernière évaluation le '+localTime(current.checked)}
      {!opened&&current.enabled&&current.next_public_check&&' · Prochaine vérification des sources le '+localTime(current.next_public_check)}</p>}
    <div className="flex flex-wrap gap-3">
      {!opened&&<button type="button" disabled={busy} onClick={()=>void update({action:'discovery'})}>Actualiser le carnet</button>}
      {live&&!opened&&<button type="button" disabled={busy} onClick={()=>void update({action:'set_discovery',enabled:!live.enabled})}>
        {live.enabled?'Mettre la veille en pause':'Activer la veille scientifique'}</button>}
      {current&&<button type="button" onClick={()=>void download()}>Exporter le carnet</button>}
      {opened&&<button type="button" onClick={()=>{setOpened(null);setMessage('');}}>Revenir à la veille locale</button>}
    </div>
    {!opened&&error&&<p role="status">{error}</p>}
    <label>Ouvrir un carnet JSON <input type="file" accept=".json,application/json" onChange={async e=>{
      const f=e.target.files?.[0];e.target.value='';if(!f)return;
      try{if(f.size>750000)throw Error('Fichier trop volumineux.');setOpened(parseNotebook(JSON.parse(await f.text())));setMessage('');}
      catch(err){setMessage(err instanceof Error?err.message:'Fichier illisible.');}
    }}/></label>
    {current && <RenalNotebook report={current.renal} />}
    {message&&<p role="status">{message}</p>}
    {current?.issue&&<p role="alert">{current.issue}</p>}
    {current&&Object.entries(current.watch.errors).map(([k,v])=><p role="status" key={k}>{k} · {v}</p>)}
    {r&&<>
      <p><strong>Prochaine question</strong> · {r.next_question.text}</p>
      <p>{r.model.runs} simulations archivées · {r.panel} gènes examinés · {r.candidates.length} pistes retenues sur les mesures initiales.</p>
      {current.alerts?.length?<div role="status"><strong>Alertes scientifiques à relire</strong>
        <ul>{current.alerts.slice(0,12).map(a=><li key={a.gene+a.recorded}>{a.gene} · {labels[a.level]} · {new Date(1000*a.recorded).toLocaleDateString('fr-CH')}</li>)}</ul></div>:
        <p>Aucune nouvelle alerte de réplication à dose identique ou de contradiction entre études externes.</p>}
      <ul>{Object.entries(labels).filter(([k])=>r.counts[k]>0||k==='replicated').map(([k,v])=><li key={k}>{v} · <strong>{r.counts[k]}</strong></li>)}</ul>
      <p>Chaque signal externe doit atteindre un facteur de variation de 1,5 et une valeur p ajustée ≤ 0,05. Le statut « retrouvé par deux équipes » exige deux séries externes admissibles à 5 µM et 24 h. La nouveauté scientifique reste à évaluer.</p>
      <details><summary>Voir les pistes et les résultats négatifs</summary>
        <div style={{overflowX:'auto'}}><table><caption>Comparaisons avec les mesures externes à 24 h</caption>
          <thead><tr>{['Gène','Étude et dose','Sens à 24 h','Variation log₂','p ajustée','Suivi à 48 h'].map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead>
          <tbody>{r.candidates.flatMap(c=>c.studies.map(s=><tr key={c.gene+s.series}>
            <th scope="row">{c.gene} {c.direction>0?'↑':'↓'}</th><td>{s.series} · {s.dose_um} µM</td><td>{outcomes[s.outcome]}</td>
            <td>{number(s.lfc)}</td><td>{number(s.padj)}</td><td>{s.followup_48h?outcomes[s.followup_48h]:'—'}</td></tr>))}</tbody></table></div>
      </details>
      <details><summary>Études et publications consultées</summary>
        <p><a href={geo(r.source_study)} target="_blank" rel="noreferrer">{r.source_study} · sélection initiale</a></p>
        {r.studies.map(s=><p key={s.series}><a href={geo(s.series)} target="_blank" rel="noreferrer">{s.series} · {s.dose_um} µM</a></p>)}
        <p>{current.watch.pending.length} séries en attente de qualification. Une référence bibliographique ne démontre pas à elle seule une réplication.</p>
        {Object.entries(current.watch.literature).map(([key,p])=><div key={key}><strong>{key} · {p.count} références pour la requête</strong><ul>
          {p.items.map(i=><li key={i.pmid}><a href={'https://pubmed.ncbi.nlm.nih.gov/'+i.pmid+'/'} target="_blank" rel="noreferrer">{i.title}</a></li>)}</ul></div>)}
      </details>
    </>}
  </section>;
}
