// 知识视图的 OpenAPI 基础类型、查询参数及工作区响应封装。
export type Schema = Record<string, unknown>;
export const text = { type: 'string' },
  integer = { type: 'integer' },
  bool = { type: 'boolean' },
  nullableText = { type: ['string', 'null'] };
export const list = (items: Schema) => ({ type: 'array', items });
export const object = (properties: Record<string, Schema>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
});
export const strings = list(text);
export const kinds = { type: 'string', enum: ['document', 'meeting_question', 'discussion', 'meeting_signal'] };
export const query = (name: string, schema: Schema, required = false) => ({ name, in: 'query', required, schema });
export const workspace = query('workspaceId', {
  type: 'string',
  format: 'uuid',
  description: 'Must match the workspace selected in the session',
});
export const scope = query('scopeId', { type: 'string', format: 'uuid' });
export const source = query('source', kinds);
export const id = { name: 'id', in: 'path', required: true, schema: text };
export const listing = [
  query('q', { type: 'string', maxLength: 200 }),
  query('offset', { type: 'integer', minimum: 0, default: 0 }),
  query('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 }),
];
export const paged = (item: Schema) => object({ items: list(item), total: integer, limit: integer, offset: integer });

export function readView(
  operationId: string,
  description: string,
  data: Schema,
  params: typeof listing = [],
  sourceParam: typeof source | null = source,
) {
  return {
    get: {
      operationId,
      description,
      security: [{ bearerAuth: [] }, { cookieAuth: [] }],
      parameters: [workspace, scope, ...(sourceParam ? [sourceParam] : []), ...params],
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

export function workspaceRead(operationId: string, description: string, schema: Schema, params: typeof listing = []) {
  const base = readView(operationId, description, schema).get;
  return {
    get: {
      ...base,
      parameters: [workspace, ...params],
      responses: { ...base.responses, 200: { description, content: { 'application/json': { schema } } } },
    },
  };
}
