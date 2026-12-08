// api/src/kernel/events/types.ts
// 事务性 Outbox 公共契约（ADR-006 P0.4）
// 规则：所有事件载荷强制携带 workspaceId；kernel 层不得 import 任何业务 modules/*。

export interface OutboxQueryResult<T = Record<string, unknown>> {
  rows: T[];
}

export interface OutboxQueryClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<OutboxQueryResult<T>>;
}

export interface OutboxPoolClient extends OutboxQueryClient {
  release(err?: Error | boolean): void;
  on?(event: 'notification', listener: (msg: { channel: string; payload?: string }) => void): void;
  on?(event: 'error', listener: (err: Error) => void): void;
  off?(event: string, listener: (...args: any[]) => void): void;
  removeListener?(event: string, listener: (...args: any[]) => void): void;
}

export interface OutboxPool {
  connect(): Promise<OutboxPoolClient>;
}

/** 强制带 workspaceId 的事件发布入参 */
export interface PublishEventInput<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  workspaceId: string;
  type: string;
  payload: TPayload;
  maxAttempts?: number;
  availableAt?: Date;
}

export interface PublishedOutboxEvent {
  id: string;
  workspaceId: string;
  type: string;
  createdAt: string;
}

export interface OutboxEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  workspaceId: string;
  type: string;
  payload: TPayload;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
}

export interface OutboxHandlerContext {
  tx: OutboxQueryClient;
  workspaceId: string;
  consumer: string;
}

export type OutboxHandler<TPayload extends Record<string, unknown> = Record<string, unknown>> = (
  event: OutboxEvent<TPayload>,
  ctx: OutboxHandlerContext,
) => Promise<void> | void;

export interface OutboxClaimOptions {
  workspaceId?: string;
  eventId?: string;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export interface OutboxSubscribeOptions extends OutboxClaimOptions {
  pollIntervalMs?: number;
  enableListen?: boolean;
  onError?: (err: unknown) => void;
}

export interface OutboxSubscription {
  stop(): Promise<void>;
}
