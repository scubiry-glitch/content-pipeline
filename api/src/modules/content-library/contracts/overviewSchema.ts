import { integer, list, object, readView, strings, text, workspace, type Schema } from './viewSchema.js';

function workspaceView(operationId: string, description: string, data: Schema) {
  const { get } = readView(operationId, description, data);
  return { get: { ...get, parameters: [workspace] } };
}
export const knowledgeOverviewPaths = {
  '/api/v1/knowledge/overview': workspaceView(
    'getKnowledgeOverview',
    'Workspace totals, up to three non-archived highlights, diagnostics and up to six subject groups',
    object({
      lineCount: integer,
      highlights: list(object({ key: text, label: text, score5: { type: 'number' }, memberCount: integer, flags: strings, subjectNames: strings })),
      subjects: list(object({ id: text, name: text, high: integer, mid: integer, low: integer, total: integer })),
      diagnostics: { type: 'object', additionalProperties: integer },
      reviewCount: integer,
    }),
  ),
  '/api/v1/knowledge/overview/qc': workspaceView(
    'getKnowledgeQcSnapshot',
    'Latest quality check and change from the previous scored check within thirty days',
    object({
      latest: { anyOf: [object({ day: text, status: text, overall: { type: ['number', 'null'] } }), { type: 'null' }] },
      deltaOverall: { type: ['number', 'null'] },
    }),
  ),
};
