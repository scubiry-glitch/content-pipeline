import { logger } from '../../db/logger.js';
import { setTimeout as delay } from 'node:timers/promises';

// Retry only the failed call. Never replay collection, approval or delivery.
export async function recoverStage<T>(
  stage: 'model' | 'chrome',
  work: (attempt: number) => Promise<T>,
  wait: (ms: number) => Promise<void> = delay,
): Promise<T> {
  const delays = stage === 'model' ? [2000, 8000] : [1500];
  for (let attempt = 0; ; attempt++) {
    try {
      return await work(attempt);
    } catch (error) {
      if (!(error instanceof Error) || attempt >= delays.length) throw error;
      const { code, killed, signal } = error as Error & {
        code?: number | string;
        killed?: boolean;
        signal?: string;
      };
      const recoverable = stage === 'model'
        ? /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/i.test(error.message)
        : killed || typeof code === 'number' || signal === 'SIGABRT' || signal === 'SIGSEGV';
      if (!recoverable) throw error;
      logger.warn('[研究产品] 重试', stage, attempt + 1, code ?? signal ?? 'transport');
      await wait(delays[attempt]);
    }
  }
}
