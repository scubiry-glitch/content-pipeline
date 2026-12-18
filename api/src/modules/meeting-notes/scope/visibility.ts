// SQL fragments only receive aliases from source code. Membership alone never grants access.
export const visibleAsset = (a: string) => `${a}.is_hidden IS NOT TRUE AND ${a}.is_deleted IS NOT TRUE
 AND ${a}.metadata->>'archived' IS DISTINCT FROM 'true' AND ${a}.confidentiality IN ('public','internal')`;
export const visibleMeeting = (id: string, ws = '$1') => `EXISTS (
 SELECT FROM v_mn_meeting vm JOIN assets va ON va.id=vm.id AND va.workspace_id=vm.workspace_id
 WHERE vm.workspace_id=${ws} AND vm.id=${id}::text AND ${visibleAsset('va')})`;
export const visibleSources = `NOT EXISTS(SELECT FROM jsonb_array_elements(g.reasons) reason,
 LATERAL jsonb_array_elements_text(reason->'sources') src(mid)
 WHERE NOT ${visibleMeeting('src.mid', 'g.workspace_id')} OR NOT EXISTS(SELECT FROM mn_scope_members ref
 WHERE ref.workspace_id=g.workspace_id AND ref.scope_id=g.scope_id AND ref.meeting_id::text=src.mid))`;
export const visibleSuggestion = `${visibleMeeting('g.meeting_id', 'g.workspace_id')}
 AND ${visibleSources} AND EXISTS (SELECT FROM mn_scopes target WHERE target.workspace_id=g.workspace_id AND target.id=g.scope_id
 AND target.kind=g.scope_kind AND target.status='active')`;

// Extracted fields cannot bridge an HTML comment. A preview may end inside one.
// Keep the original content for Stage turn numbers and source fingerprints.
export function visibleFields(text: string) {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/gu, '\n');
}

// Legacy batches were fingerprinted before comment removal. Keep that hash,
// but recheck each literal against the exact preview the extractor received.
// Aliases v (meeting), a (asset) and x (extraction) are bound by the caller.
export const visibleExtractionNames = `(
  SELECT coalesce(jsonb_agg(item ORDER BY ordinal), '[]'::jsonb)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.names)='array' THEN x.names ELSE '[]'::jsonb END)
       WITH ORDINALITY AS extracted(item,ordinal)
  WHERE jsonb_typeof(item->'name')='string'
    AND (item->>'name') !~ '[[:cntrl:]]'
    AND position((item->>'name') in regexp_replace(
      concat_ws(chr(10),v.title,left(a.content,1600)), '<!--.*?(-->|$)', chr(10), 'gs'))>0
)`;
