const expectedWorkspace = {
  name: 'expectedWorkspaceId', in: 'query', schema: { type: 'string', format: 'uuid' },
  description: 'When supplied, must match the authenticated workspace.',
} as const;

export const planningReadContract = {
  get: {
    operationId: 'getCeoPlanningV1',
    parameters: [
      expectedWorkspace,
      { name: 'scopeId', in: 'query', schema: { type: 'string', format: 'uuid' } },
      { name: 'refresh', in: 'query', schema: { type: 'boolean' } },
    ],
    responses: {
      200: { description: 'Daily focus (3-5 items) and weekly review draft with memberHash, dependsOnIds, and ViewMeta' },
      409: { description: 'Active workspace changed' },
      401: { description: 'Unauthorized', schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
    },
  },
} as const;

export const planningItemContract = {
  put: {
    operationId: 'saveCeoPlanningItem',
    parameters: [{ name: 'key', in: 'path', required: true, schema: { type: 'string' } }, expectedWorkspace],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object', required: ['state'], properties: {
        state: { type: 'string', enum: ['planned', 'delegated', 'done'] }, title: { type: 'string' },
        owner: { type: 'string' }, reviewOn: { type: 'string', format: 'date' }, nextStep: { type: 'string' },
        revision: { type: 'string', format: 'uuid' }, basisVersion: { type: 'string' }, scopeId: { type: 'string', format: 'uuid' },
      },
    } } } },
    responses: { 200: { description: 'Saved' }, 400: { description: 'Invalid planning action' },
      403: { description: 'Workspace required' }, 404: { description: 'Item unavailable' }, 409: { description: 'Item or active workspace changed' } },
  },
} as const;
