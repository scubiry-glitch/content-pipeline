import { pivotDimensions } from '../../modules/content-library/views/pivot.js';

type Schema = Record<string, unknown>;
const text = { type: 'string' },
  integer = { type: 'integer' },
  bool = { type: 'boolean' },
  nullableText = { type: ['string', 'null'] };
const list = (items: Schema) => ({ type: 'array', items });
const object = (properties: Record<string, Schema>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
});
const strings = list(text);
const kinds = { type: 'string', enum: ['document', 'meeting_question', 'discussion'] };
const query = (name: string, schema: Schema, required = false) => ({ name, in: 'query', required, schema });
const workspace = query('workspaceId', {
  type: 'string',
  format: 'uuid',
  description: 'Must match the workspace selected in the session',
});
const scope = query('scopeId', { type: 'string', format: 'uuid' });
const source = query('source', kinds);
const id = { name: 'id', in: 'path', required: true, schema: text };
const listing = [
  query('q', { type: 'string', maxLength: 200 }),
  query('offset', { type: 'integer', minimum: 0, default: 0 }),
  query('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 }),
];
const paged = (item: Schema) => object({ items: list(item), total: integer, limit: integer, offset: integer });
const lineFields = {
  key: text,
  label: text,
  subjectIds: strings,
  topicId: nullableText,
  fixed: bool,
  facet: nullableText,
  groupIds: strings,
  memberCount: integer,
  status: text,
  flags: strings,
  signal: object({ count: integer, high: integer, score5: { type: 'number' }, tier: text }),
  content: object({ qualified: bool, reasons: strings }),
};
const member = object({ kind: kinds, id: text, origins: strings, memberIds: strings });
const node = object({
  id: text,
  kind: kinds,
  title: text,
  at: nullableText,
  subjects: strings,
  signalTier: nullableText,
  pinned: bool,
  facets: strings,
  parties: strings,
  groupId: nullableText,
  confidentiality: nullableText,
  lineKeys: strings,
  reviewReason: nullableText,
});
const timeEvent = object({ key: text, id: text, kind: kinds, title: text, at: nullableText, lineKeys: strings });
const axis = object({ id: text, label: text, total: integer });

function readView(operationId: string, description: string, data: Schema, params: typeof listing = []) {
  return {
    get: {
      operationId,
      description,
      security: [{ bearerAuth: [] }, { cookieAuth: [] }],
      parameters: [workspace, scope, source, ...params],
      responses: {
        200: {
          description,
          content: {
            'application/json': { schema: object({ data, meta: { $ref: '#/components/schemas/ViewMeta' } }) },
          },
        },
        400: { description: 'Invalid query' },
        401: { description: 'Authentication required' },
        403: { description: 'A session in the requested workspace is required' },
        404: { description: 'Scope or record unavailable in this workspace' },
      },
    },
  };
}
export const knowledgeViewPaths = {
  '/api/v1/knowledge/graph': readView(
    'getKnowledgeGraph',
    'Confirmed subjects, topics, axes, storyline summaries and growth queues',
    object({
      domains: list(object({ id: text, name: text, subjectIds: strings })),
      subjects: list(object({ id: text, name: text })),
      topics: list(object({ id: text, label: text })),
      groups: list(object({ id: text, name: text, axis: text, lines: strings })),
      lines: list(object(lineFields)),
      diagnostics: { type: 'object', additionalProperties: integer },
      reviewCount: integer,
    }),
  ),
  '/api/v1/knowledge/storylines': readView(
    'listKnowledgeStorylines',
    'Paged aggregate storylines with evidence counts',
    paged(object(lineFields)),
    listing,
  ),
  '/api/v1/knowledge/storylines/{id}': readView(
    'getKnowledgeStoryline',
    'Aggregate storyline by key with typed members and stored origins',
    object({ ...lineFields, members: list(member), origins: list(object({ key: text, id: nullableText })) }),
    [id],
  ),
  '/api/v1/knowledge/pivot': readView(
    'getKnowledgePivot',
    'Count storyline–source pairs by row and column. Multi-valued axes may contribute to several cells.',
    object({
      row: text,
      col: text,
      dimensions: strings,
      rows: list(axis),
      cols: list(axis),
      cells: list(object({ row: text, col: text, count: integer })),
      pairCount: integer,
      countedPairs: integer,
      grandTotal: integer,
    }),
    ['row', 'col'].map((name, i) =>
      query(name, { type: 'string', enum: pivotDimensions, default: i ? 'nodeType' : 'subject' }),
    ),
  ),
  '/api/v1/knowledge/timeline': readView(
    'getKnowledgeTimeline',
    'Chronological evidence, undated nodes and temporal edges by storyline',
    object({
      lanes: list(object({ key: text, label: text })),
      events: list(timeEvent),
      undated: list(timeEvent),
      edges: list(
        object({
          from: text,
          to: text,
          kind: text,
          basis: { const: 'temporal' },
          lagDays: { type: 'number' },
          lineKey: text,
        }),
      ),
    }),
  ),
  '/api/v1/knowledge/nodes': readView(
    'listKnowledgeNodes',
    'Paged visible evidence including unassigned nodes',
    paged(node),
    listing,
  ),
  '/api/v1/knowledge/nodes/{id}': readView(
    'getKnowledgeNode',
    'Single visible node identified by source kind and ID',
    node,
    [id, query('kind', kinds, true)],
  ),
};
