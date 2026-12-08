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
  dirtyReasons: strings,
  splitPeers: strings,
  okrMatches: list(object({ routeId: text, score: integer, krIds: strings })),
  signal: object({ count: integer, high: integer, score5: { type: 'number' }, tier: text }),
  content: object({ qualified: bool, reasons: strings }),
};
const member = object({ kind: kinds, id: text, title: text, origins: strings, memberIds: strings });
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
const timeEvent = object({
  key: text,
  id: text,
  kind: kinds,
  title: text,
  at: nullableText,
  lineKeys: strings,
});
const storyFilters = [...listing, query('tier', { type: 'string', enum: ['high', 'mid', 'low'] })];
const storyLabels = { topicLabel: nullableText, subjectNames: strings };
const brief = {
  key: text,
  kind: kinds,
  id: text,
  title: text,
  at: nullableText,
  signalTier: nullableText,
  pinned: bool,
};
const lineLink = object({ key: text, label: text });
const goalFields = { text, revision: integer, confirmedAt: nullableText };
const decision = object({ kind: kinds, id: text, included: bool });
const temporal = { const: 'temporal' };
const number = { type: 'number' };
const storyDetail = object({
  ...lineFields,
  ...storyLabels,
  members: list(object({ ...brief, origins: strings, memberIds: strings })),
  goal: object({ ...goalFields, confirmed: bool }),
  editable: bool,
  analysis: list(
    object({
      id: text,
      fiveW2H: { type: 'object', additionalProperties: text },
      consensus: strings,
      divergence: strings,
      tensions: strings,
      claims: list(object({ claim: text, status: text, evidence: text })),
    }),
  ),
  causality: object({
    steps: list(object({ at: text, eventIds: strings })),
    edges: list(object({ from: text, to: text, kind: text, lagDays: number, basis: temporal })),
    undated: strings,
    span: { anyOf: [object({ start: text, end: text }), { type: 'null' }] },
  }),
  handoffs: list(
    object({ from: text, to: text, fromLabel: text, toLabel: text, gapDays: number, basis: temporal }),
  ),
  relatedLines: list(object({ key: text, label: text, shared: integer })),
  documents: list(
    object({
      id: text,
      title: text,
      relation: { enum: ['member', 'shared', 'topic'] },
      lineKey: text,
      lineLabel: text,
    }),
  ),
});
const axis = object({ id: text, label: text, total: integer });

function readView(
  operationId: string,
  description: string,
  data: Schema,
  params: typeof listing = [],
  sourceParam = source,
) {
  return {
    get: {
      operationId,
      description,
      security: [{ bearerAuth: [] }, { cookieAuth: [] }],
      parameters: [workspace, scope, sourceParam, ...params],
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
const uuid = { type: 'string', format: 'uuid' };
const entry = object({ id: uuid, name: text });
function graphEdit(operationId: string, payload: Schema, response: Schema, scoped = false) {
  return {
    patch: {
      operationId,
      security: [{ bearerAuth: [] }, { cookieAuth: [] }],
      parameters: [
        { ...workspace, required: true },
        scoped ? id : { ...id, schema: uuid },
        ...(scoped ? [scope] : []),
      ],
      requestBody: { required: true, content: { 'application/json': { schema: payload } } },
      responses: {
        200: { description: 'Saved change', content: { 'application/json': { schema: response } } },
        400: { description: 'Invalid parameters' },
        401: { description: 'Authentication required' },
        403: { description: 'Workspace mismatch' },
        404: { description: 'Unknown record or scope' },
        409: { description: 'Name conflict, stale revision or pending migration' },
      },
    },
  };
}
const discussionOnly = query('source', { type: 'string', enum: ['discussion'], default: 'discussion' });
const timeFields = {
  events: list(timeEvent),
  undated: list(timeEvent),
  edges: list(object({ from: text, to: text, kind: text, basis: temporal, lagDays: number, lineKey: text })),
};
const ruleFields = {
  name: text,
  type: { type: 'string', enum: ['group-keyword', 'cross-group-keyword'] },
  groupIds: strings,
  keywords: strings,
  enabled: bool,
};
const storedRule = { ...ruleFields, id: uuid, createdAt: text, updatedAt: text, revision: integer };
const detailEvent = object({
  ordinal: integer,
  at: nullableText,
  event: text,
  summary: text,
  facts: strings,
  decisions: strings,
  actions: strings,
  viewpoints: list(object({ author: text, content: text, stance: text })),
  causedBy: strings,
  ledTo: strings,
  tension: text,
  perspectiveShift: text,
  expertReview: { anyOf: [object({ author: text, comment: text }), { type: 'null' }] },
  tracking: list(
    object({
      decision: text,
      rationale: text,
      expectedOutcome: text,
      actualOutcome: text,
      expectedDate: text,
      verifiedDate: text,
    }),
  ),
});
const putRule = graphEdit(
  'saveTimelineRule',
  object({ ...ruleFields, revision: { type: 'integer', minimum: 0 } }),
  object(storedRule),
).patch;
const { requestBody: _unusedRuleBody, ...deleteRule } = graphEdit(
  'deleteTimelineRule',
  {},
  object({ id: uuid, deleted: bool }),
).patch;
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
      editing: object({ subjects: list(entry), domains: list(entry), moveLine: bool, moveDomain: bool }),
    }),
  ),
  '/api/v1/knowledge/storylines': readView(
    'listKnowledgeStorylines',
    'Paged aggregate storylines with evidence counts',
    paged(object({ ...lineFields, ...storyLabels, lastAt: nullableText })),
    storyFilters,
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
      ...timeFields,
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
  '/api/v1/knowledge/subjects/{id}/name': graphEdit('renameGraphSubject', object({ name: text }), entry),
  '/api/v1/knowledge/subjects/{id}/domain': graphEdit(
    'moveGraphSubjectDomain',
    object({ domainId: uuid }),
    object({ id: uuid, domainId: uuid }),
  ),
  '/api/v1/knowledge/storylines/{id}/subject': graphEdit(
    'moveGraphStoryline',
    object({ subjectId: uuid }),
    object({ key: text, subjectId: uuid }),
    true,
  ),
  '/api/v1/knowledge/storylines/stream': readView(
    'getStorylineStream',
    'Visible sources in descending date order, including unassigned and undated sources',
    paged(object({ ...brief, lines: list(lineLink) })),
    storyFilters,
  ),
  '/api/v1/knowledge/storylines/{id}/detail': readView(
    'getStorylineDetail',
    'Effective members, confirmed goal and evidence for the eight detail views',
    storyDetail,
    [id],
  ),
  '/api/v1/knowledge/storylines/{id}/goal': graphEdit(
    'confirmStorylineGoal',
    object({
      text: { type: 'string', minLength: 1, maxLength: 2000 },
      revision: { type: 'integer', minimum: 0 },
    }),
    object(goalFields),
    true,
  ),
  '/api/v1/knowledge/storylines/{id}/members': graphEdit('decideStorylineMember', decision, decision, true),
  '/api/v1/knowledge/timeline/axis': readView(
    'getKnowledgeTimelineAxis',
    'Dated evidence by storyline, temporal candidates and cached, visible inter-line mechanisms',
    object({
      ...timeFields,
      lanes: list(
        object({
          key: text,
          label: text,
          subjects: list(entry),
          concepts: list(object({ id: text, name: text })),
          tier: text,
        }),
      ),
      lineEdges: list(
        object({ from: text, to: text, type: text, basis: { enum: ['cached', 'temporal'] }, mechanism: text }),
      ),
    }),
  ),
  '/api/v1/knowledge/timeline/chains': readView(
    'getDiscussionChains',
    'Source events grouped by discussion, with active matching rules',
    object({
      rules: list(entry),
      chains: list(
        object({
          id: text,
          title: text,
          groupId: nullableText,
          signalTier: nullableText,
          lineKeys: strings,
          lines: list(lineLink),
          ruleIds: strings,
          entries: list(detailEvent),
        }),
      ),
    }),
    [],
    discussionOnly,
  ),
  '/api/v1/knowledge/timeline/rules': readView(
    'listTimelineRules',
    'Workspace rules and matching discussions in the selected scope',
    object({
      editable: bool,
      groups: strings,
      rules: list(
        object({ ...storedRule, matches: list(object({ id: text, title: text, hasTimeline: bool })) }),
      ),
    }),
    [],
    discussionOnly,
  ),
  '/api/v1/knowledge/timeline/rules/{id}': {
    put: putRule,
    delete: {
      ...deleteRule,
      parameters: [...deleteRule.parameters, query('revision', { type: 'integer', minimum: 1 }, true)],
    },
  },
};
