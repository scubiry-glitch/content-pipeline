// Stage 3 can execute four branches in either two merged groups or four
// separate calls. Old four-call records predate the successful-branch list.
export function completeStage3(stage: 'staged' | 'r.stage' | "(r.metadata->'staged')") {
  const groups = stage + "#>>'{stage3,groups}'";
  const ok = stage + "#>'{stage3,okBranches}'";
  return `(${stage}#>>'{stage3,failedGroups}'='0' AND ${groups} IN ('2','4')
    AND CASE WHEN ${ok} IS NULL THEN ${groups}='4'
      WHEN jsonb_typeof(${ok})='array' THEN jsonb_array_length(${ok})=4
        AND ${ok} @> '["people","meta","knowledge","tension"]'::jsonb
      ELSE false END)`;
}
