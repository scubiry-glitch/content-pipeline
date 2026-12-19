export type SubjectIdentity = {
  workspaceId: string;
  kind: 'person' | 'organization' | 'project' | 'company';
  id: string;
  origin: 'roster' | 'scope' | 'registry';
  graph?: { resolution: 'confirmed' | 'candidate' | 'ambiguous'; ids: string[] };
};

export function graphStatus(identity?: SubjectIdentity) {
  if (!identity?.graph) return '';
  switch (identity.graph.resolution) {
    case 'confirmed':
      return '已关联图谱主体';
    case 'candidate':
      return '图谱同名待核';
    case 'ambiguous':
      return '图谱名称冲突';
  }
}
