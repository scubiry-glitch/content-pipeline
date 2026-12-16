import { meetingJoin, visible, revision } from './sources.js';
import { enforceEgressGate } from '../../../kernel/egress/gate.js';
import type { MomentSource, MomentDb, MomentDraft } from './types.js';
import { momentKindLabels } from './types.js';

// Called only with the public, cited, non-meeting candidates from loadMomentSources.
export async function publicDrafts(db: MomentDb, workspaceId:string, sources:MomentSource[],
  exchange:(payload:string)=>Promise<unknown>): Promise<(MomentDraft|null)[]> {
  if (!sources.length) return [];
  if (sources.some(s=>s.sourceType!=='document' || s.passages.some(p=>p.turn!==null))) throw Error('private-source');
  const checked = await db.query(
    `SELECT a.id::text AS id, ${revision} AS revision FROM assets a ${meetingJoin}
     WHERE ${visible} AND m.id IS NULL AND a.id::text=ANY($2::text[]) FOR SHARE OF a`,
    [workspaceId,sources.map(s=>s.sourceId)]);
  if (sources.some(s=>!s.sourceRevision || !checked.rows.some(r=>r.id===s.sourceId && r.revision===s.sourceRevision)))
    throw Error('private-source');
  const payload = JSON.stringify(sources.map(s=>s.passages.map(({text})=>({text,turn:null}))));
  if (Buffer.byteLength(payload)>1024*1024) throw Error('document-batch-too-large');
  const {result} = await enforceEgressGate(db,{
    workspaceId,channel:'document_enrichment',destination:'vm46:public-excerpt',
    items:sources.map(s=>({id:s.sourceId,confidentiality:'public'})),payloadSummary:payload,
    humanConfirmed:true,confirmedBy:'operator-g1-public-only',
  },async gate=>{
    if (!gate.auditId) throw Error('missing-audit');
    return exchange(payload);
  });
  if (!Array.isArray(result)||result.length!==sources.length) throw Error('invalid-result');
  for(const [i,d] of result.entries()) {
    if(d===null)continue;
    if(!d || !Object.hasOwn(momentKindLabels,d.kind) || d.turn!==null ||
      ![d.title,d.body,d.quote].every(v=>typeof v==='string'&&v.trim()&&v.length<2048) ||
      !sources[i].passages.some(p=>p.text.includes(d.quote))) throw Error('invalid-draft');
  }
  return result;
}
