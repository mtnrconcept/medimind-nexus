type Study = {pmid:string; population:string; endpoint:string; result:string; risk:string};
type Paper = {pmid:string; title:string};
type Question = {id:string; title:string; plausibility?:string; evidence?:string; risk?:string; interpretation:string; question:string; studies:Study[]; to_review:Paper[]};
type Report = {schema:string; controls?:Record<string,Record<string,number>>; checked:string; questions:Question[]; errors:string[]; missing_anchors:string[]};
const obj = (v:unknown): v is Record<string,unknown> => !!v && typeof v === 'object';
const text = (v:unknown): v is string => typeof v === 'string' && v.length <= 800;
const pmid = (v:unknown) => text(v) && /^[1-9]\d{0,8}$/.test(v);
function valid(raw:unknown): raw is Report {
  if (!obj(raw) || raw.schema !== 'medimind.renal.v1' || !text(raw.checked) || !Number.isFinite(Date.parse(raw.checked))) return false;
  if (raw.controls !== undefined && (!obj(raw.controls) || Object.entries(raw.controls).length > 3 ||
    !Object.entries(raw.controls).every(([k,v]) => ['vina','boltz','qdk'].includes(k) && obj(v) &&
      Object.values(v).length <= 4 && Object.values(v).every(n => typeof n === 'number' && Number.isFinite(n))))) return false;
  return Array.isArray(raw.errors) && raw.errors.length <= 12 && raw.errors.every(text) &&
    Array.isArray(raw.missing_anchors) && raw.missing_anchors.length <= 4 && raw.missing_anchors.every(pmid) &&
    Array.isArray(raw.questions) && raw.questions.length <= 3 && raw.questions.every(q =>
      obj(q) && [q.plausibility,q.evidence,q.risk].every(v => v === undefined || text(v)) && [q.id,q.title,q.interpretation,q.question].every(text) &&
      Array.isArray(q.studies) && q.studies.length <= 4 && q.studies.every(s => obj(s) && pmid(s.pmid) &&
        [s.population,s.endpoint,s.result,s.risk].every(text)) &&
      Array.isArray(q.to_review) && q.to_review.length <= 12 && q.to_review.every(p => obj(p) && pmid(p.pmid) && text(p.title)));
}
function source(id:string, label:string) {
  return <a href={'https://pubmed.ncbi.nlm.nih.gov/'+id+'/'} target="_blank" rel="noreferrer">{label}</a>;
}

export default function RenalNotebook({report}:{report:unknown}) {
  if (!valid(report)) return <p>Le carnet rénal local est indisponible.</p>;
  return <section className="space-y-3 rounded-md border p-4" aria-label="Veille rénale">
    <h3 className="font-semibold">Syndrome néphrotique de l’enfant</h3>
    <p>Dernière veille le {new Date(report.checked).toLocaleString('fr-CH')}. Les questions sont classées par priorité de recherche.</p>
    {!!report.errors.length && <p role="status">Sources indisponibles · {report.errors.join(', ')}. Le carnet conserve les données précédentes.</p>}
    {!!report.missing_anchors.length && <p>Références à revérifier · {report.missing_anchors.join(', ')}</p>}
    {report.controls && <details><summary>Contrôles de calcul locaux</summary>
      {report.controls.vina && <p>AutoDock Vina · écart de pose sur 1IEP · {report.controls.vina.heavy_atom_rmsd_angstrom?.toFixed(2)} Å.</p>}
      {report.controls.boltz && <p>Boltz-2 · écart du ligand sur 1FKF · {report.controls.boltz.ligand_rmsd_angstrom?.toFixed(2)} Å.</p>}
      {report.controls.qdk && <p>QDK simulé · écart absolu à la solution exacte · {report.controls.qdk.absolute_error?.toPrecision(3)}.</p>}
    </details>}
    {report.questions.map(q=><details key={q.id}>
      <summary>{q.title} · {q.interpretation}</summary>
      <p>{q.question}</p>
      {q.evidence && <p>{q.evidence} · {q.plausibility} · {q.risk}</p>}
      <ul>{q.studies.map(s=><li key={s.pmid}>
        {source(s.pmid, s.population)} · {s.endpoint}. {s.result} {s.risk}
      </li>)}</ul>
      {!!q.to_review.length && <details><summary>{q.to_review.length} publications à examiner</summary>
        <ul>{q.to_review.map(p=><li key={p.pmid}>{source(p.pmid,p.title)}</li>)}</ul>
      </details>}
    </details>)}
  </section>;
}
