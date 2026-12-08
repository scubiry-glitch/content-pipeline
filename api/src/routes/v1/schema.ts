import { knowledgeViewPaths } from './knowledgeSchema.js';

// api/src/routes/v1/schema.ts
// /api/v1 稳定契约 OpenAPI 3.1 定义（ADR-006 P1.7，由快照测试锁定结构）

export const V1_LEDGER_KINDS = [
  'commitments',
  'decisions',
  'assumptions',
  'questions',
  'risks',
  'judgments',
] as const;

export const V1_CEO_ROOMS = [
  'compass',
  'boardroom',
  'tower',
  'war-room',
  'situation',
  'balcony',
  'panorama',
] as const;

export const V1_OPENAPI_SPEC = {
  openapi: '3.1.0',
  info: {
    title: 'Atelier Cognitive Workspace API',
    version: '1.0.0',
  },
  security: [{ bearerAuth: [] }, { cookieAuth: [] }, { apiKeyAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer' },
      cookieAuth: { type: 'apiKey', in: 'cookie', name: 'cp_session' },
      apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
    schemas: {
      ViewMeta: {
        type: 'object',
        required: ['source', 'freshness', 'display_state'],
        properties: {
          source: { type: 'string', enum: ['staged', 'legacy', 'mixed', 'unknown'] },
          freshness: { type: ['string', 'null'], format: 'date-time' },
          display_state: { type: 'string', enum: ['ok', 'degraded', 'empty'] },
          quote_hit_rate: { type: ['number', 'null'] },
          proposed_relation_count: { type: 'integer', minimum: 0 },
        },
      },
      MeetingSummary: {
        type: 'object',
        required: ['id', 'title', 'meeting_date', 'created_at'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          meeting_date: { type: ['string', 'null'] },
          source: { type: ['string', 'null'] },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      ErrorEnvelope: {
        type: 'object',
        required: ['error', 'code'],
        properties: {
          error: { type: 'string' },
          message: { type: 'string' },
          code: { type: 'string' },
        },
      },
    },
  },
  paths: {
    '/api/v1/meetings': {
      get: {
        operationId: 'listMeetingsV1',
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, minimum: 1, maximum: 100 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', default: 0, minimum: 0 } },
        ],
        responses: {
          200: {
            description: 'Meeting list with ViewMeta',
            schema: {
              type: 'object',
              required: ['items', 'total', 'meta'],
              properties: {
                items: { type: 'array', items: { $ref: '#/components/schemas/MeetingSummary' } },
                total: { type: 'integer' },
                meta: { $ref: '#/components/schemas/ViewMeta' },
              },
            },
          },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/meetings/{id}': {
      get: {
        operationId: 'getMeetingV1',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'Meeting detail with ViewMeta',
            schema: {
              type: 'object',
              required: ['meeting', 'meta'],
              properties: {
                meeting: { $ref: '#/components/schemas/MeetingSummary' },
                meta: { $ref: '#/components/schemas/ViewMeta' },
              },
            },
          },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
          404: { description: 'Not Found', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/meetings/{id}/topics': {
      get: {
        operationId: 'getMeetingTopicsV1',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'Topic-first briefs aggregated from L1/L2 + L3 views (zero LLM)',
            schema: {
              type: 'object',
              required: ['targetKind', 'targetId', 'topics', 'meta'],
              properties: {
                targetKind: { type: 'string', enum: ['meeting'] },
                targetId: { type: 'string' },
                title: { type: ['string', 'null'] },
                topics: { type: 'array', items: { type: 'object' } },
                pendingProposedCount: { type: 'integer' },
                pendingUnownedCount: { type: 'integer' },
                meta: { $ref: '#/components/schemas/ViewMeta' },
              },
            },
          },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
          404: { description: 'Not Found', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/scopes/{id}/topics': {
      get: {
        operationId: 'getScopeTopicsV1',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'Scope topic-first briefs aggregated from L1/L2 + L3 views (zero LLM)',
            schema: {
              type: 'object',
              required: ['targetKind', 'targetId', 'topics', 'meta'],
              properties: {
                targetKind: { type: 'string', enum: ['scope'] },
                targetId: { type: 'string' },
                title: { type: ['string', 'null'] },
                topics: { type: 'array', items: { type: 'object' } },
                pendingProposedCount: { type: 'integer' },
                pendingUnownedCount: { type: 'integer' },
                meta: { $ref: '#/components/schemas/ViewMeta' },
              },
            },
          },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
          404: { description: 'Not Found', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/people': {
      get: {
        operationId: 'listPeopleV1',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 } },
        ],
        responses: {
          200: { description: 'People list with ViewMeta' },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/people/{id}/dossier': {
      get: {
        operationId: 'getPersonDossierV1',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'meetingId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'days', in: 'query', schema: { type: 'integer', minimum: 1 } },
        ],
        responses: {
          200: { description: 'Person dossier with reliability, topics, stance evolution, commitment ledger, meetings, and ViewMeta' },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
          404: { description: 'Not Found', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/ledger/{kind}': {
      get: {
        operationId: 'readLedgerV1',
        parameters: [
          { name: 'kind', in: 'path', required: true, schema: { type: 'string', enum: [...V1_LEDGER_KINDS] } },
          { name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 500 } },
        ],
        responses: {
          200: {
            description: 'L3 ledger items with ViewMeta',
            schema: {
              type: 'object',
              required: ['kind', 'items', 'meta'],
              properties: {
                kind: { type: 'string', enum: [...V1_LEDGER_KINDS] },
                items: { type: 'array', items: { type: 'object' } },
                meta: { $ref: '#/components/schemas/ViewMeta' },
              },
            },
          },
          400: { description: 'Invalid ledger kind', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/ceo/rooms/{room}/summary': {
      get: {
        operationId: 'getCeoRoomSummaryV1',
        parameters: [
          { name: 'room', in: 'path', required: true, schema: { type: 'string', enum: [...V1_CEO_ROOMS] } },
          { name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          200: {
            description: 'CEO room read summary with dirty indicators and ViewMeta',
            schema: {
              type: 'object',
              required: ['room', 'dirty', 'items', 'meta'],
              properties: {
                room: { type: 'string', enum: [...V1_CEO_ROOMS] },
                dirty: { type: 'array', items: { type: 'object' } },
                items: { type: 'array', items: { type: 'object' } },
                meta: { $ref: '#/components/schemas/ViewMeta' },
              },
            },
          },
          400: { description: 'Invalid room', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/ceo/planning': {
      get: {
        operationId: 'getCeoPlanningV1',
        parameters: [
          { name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'refresh', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: {
          200: { description: 'Daily focus (3-5 items) and weekly review draft with memberHash, dependsOnIds, and ViewMeta' },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/ceo/planning/goal-board': {
      get: {
        operationId: 'getCeoPlanningGoalBoardV1',
        parameters: [
          { name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          200: { description: 'Storyline goal board and global aggregate (unresolved tensions and pending fact checks) via App 2 public interface' },
          401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/ceo/planning/daily-focus/v2': {
      get: {
        operationId: 'getCeoDailyFocusV2',
        parameters: [
          { name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'refresh', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: {
          200: { description: 'Versioned ceo.daily_focus.v2 report with per-item synthesis, rule fallback, and confidence' },
        },
      },
    },
    '/api/v1/ceo/planning/push/settings': {
      get: {
        operationId: 'getCeoDailyPushSettingsV1',
        responses: { 200: { description: 'Masked daily push settings; a workspaceId query selects the bound destination references' } },
      },
      put: {
        operationId: 'saveCeoDailyPushSettingsV1',
        responses: { 200: { description: 'Updated workspace daily push configuration' } },
      },
    },
    '/api/v1/ceo/planning/push/now': {
      post: {
        operationId: 'pushCeoDailyFocusNowV1',
        responses: {
          200: { description: 'Immediate push via resolved source priority and egress gate' },
          403: { description: 'Blocked by secret egress gate' },
        },
      },
    },
    '/api/v1/ceo/okr/coverage': {
      get: {
        operationId: 'getCeoOkrCoverageV1',
        parameters: [{ name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'OKR coverage by concept-anchored storylines and needs-evidence KR list' } },
      },
    },
    '/api/v1/ceo/okr/config': {
      post: {
        operationId: 'importCeoOkrConfigV1',
        responses: {
          200: { description: 'Idempotent OKR config upsert with kernel concept resolution' },
          400: { description: 'Invalid OKR payload' },
        },
      },
    },
    '/api/v1/ceo/okr/krs/{id}/preferred-line': {
      patch: {
        operationId: 'setCeoOkrPreferredLineV1',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Updated preferred storyline override for a KR' },
          404: { description: 'KR not found' },
        },
      },
    },
    '/api/v1/ceo/planning/daily-focus': {
      post: {
        operationId: 'generateDailyFocusReport',
        requestBody: { required: true, content: { 'application/json': { schema: {
          type:'object', required:['workspaceId'], properties:{workspaceId:{type:'string',format:'uuid'},scopeId:{type:['string','null'],format:'uuid'}},
        } } } },
        responses: { 200:{description:'Versioned daily focus report with source keys, method and confidence'},403:{description:'Workspace mismatch'},404:{description:'Scope unavailable'} },
      },
    },
    '/api/v1/commitments/{id}/status': {
      patch: {
        operationId: 'setCommitmentStatus',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['status'], properties: {
            status: { type: 'string', enum: ['done', 'cancelled', 'on_track', 'slipped'] },
            newDue: { type: 'string', format: 'date' }, note: { type: 'string' },
          },
        } } } },
        responses: { 200: { description: 'Updated (derived state)' }, 400: { description: 'Invalid status or due date' },
          403: { description: 'Workspace required' }, 404: { description: 'Commitment not found' }, 422: { description: 'Workspace mismatch' } },
      },
    },
    '/api/v1/ceo/planning/commitments/triage': {
      get: {
        operationId: 'getCommitmentTriage',
        parameters: [
          { name: 'scopeId', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 50 } },
        ],
        responses: { 200: { description: 'Overdue and no-due commitment queues with counts' }, 403: { description: 'Workspace required' } },
      },
    },
    '/api/v1/ceo/planning/items/{key}': {
      put: {
        operationId: 'saveCeoPlanningItem',
        parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['state'], properties: {
            state: { type: 'string', enum: ['planned', 'delegated', 'done'] }, title: { type: 'string' },
            owner: { type: 'string' }, reviewOn: { type: 'string', format: 'date' }, nextStep: { type: 'string' },
            revision: { type: 'string', format: 'uuid' }, basisVersion: { type: 'string' }, scopeId: { type: 'string', format: 'uuid' },
          },
        } } } },
        responses: { 200: { description: 'Saved' }, 400: { description: 'Invalid planning action' },
          403: { description: 'Workspace required' }, 404: { description: 'Item unavailable' }, 409: { description: 'Item changed' } },
      },
    },
    '/api/v1/ceo/planning/export': {
      post: {
        operationId: 'exportCeoPlanningV1',
        responses: {
          200: { description: 'Weekly review Markdown export passing kernel/egress gate' },
          403: { description: 'Blocked: secret content requires human confirmation', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    '/api/v1/ceo/planning/push/feishu': {
      post: {
        operationId: 'pushCeoPlanningFeishuV1',
        requestBody: { content:{'application/json':{schema:{type:'object',properties:{
          workspaceId:{type:'string',format:'uuid'},scopeId:{type:['string','null'],format:'uuid'},
          destinationRef:{type:'string'},expectedRef:{type:'string'},dryRun:{type:'boolean'},useModelReport:{type:'boolean'},
          humanConfirmed:{type:'boolean'},confirmationHash:{type:'string'},confirmationReason:{type:'string'},
        }}}}},
        responses: {
          200: { description: 'Feishu daily focus push or dry-run passing kernel/egress gate' },
          409: { description: 'No bound destination or changed confirmation' },
          422: { description: 'Explicit destination is not bound to this workspace' },
          502: { description: 'Receiver did not acknowledge delivery' },
          403: { description: 'Blocked: secret content requires human confirmation', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
        },
      },
    },
    ...knowledgeViewPaths,
  },
} as const;
