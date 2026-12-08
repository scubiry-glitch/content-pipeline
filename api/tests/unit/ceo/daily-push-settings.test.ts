import { it, expect } from 'vitest';
import {
  boundDestinations,
  resolveDailyDestination,
} from '../../../src/modules/ceo/planning/dailyPushSettings.js';
const source = {
  a: {
    once: { webhookUrl: 'https://example.test/one' },
    env: { webhookUrl: 'https://example.test/env' },
    override: { chatId: 'chat-1' },
    base: { webhookUrl: 'https://example.test/base' },
  },
  b: { bank: { webhookUrl: 'https://example.test/bank' } },
};
const local = boundDestinations('a', JSON.stringify(source)),
  refs = { overrideRef: 'override', defaultRef: 'base' },
  env = { webhookUrl: source.a.env.webhookUrl };
it('明确指定、已绑定环境、日报覆盖、默认依次生效；环境地址不属于当前区时跳过', () => {
  const resolve = (request = {}, settings = refs, environment = {}) =>
    resolveDailyDestination(local, settings, request, environment);
  expect(resolve({ destinationRef: 'once' }, refs, env)).toMatchObject({ ref: 'once', source: 'explicit' });
  expect(resolve({}, refs, env)).toMatchObject({ ref: 'env', source: 'environment' });
  expect(resolve({}, refs, source.b.bank)).toMatchObject({ ref: 'override', source: 'override' });
  expect(resolve({}, { overrideRef: '', defaultRef: 'base' })).toMatchObject({
    ref: 'base',
    source: 'default',
  });
  expect(resolveDailyDestination(local, {}, {}, {})).toBeNull();
});
it('未绑定的本次指定拒绝；原 URL 也必须精确绑定；多区共用的地址拒绝', () => {
  expect(() => resolveDailyDestination(local, refs, { destinationRef: 'bank' }, env)).toThrow();
  expect(() => resolveDailyDestination(local, refs, source.b.bank, env)).toThrow();
  expect(resolveDailyDestination(local, refs, source.a.once, env)?.ref).toBe('once');
  expect(() => boundDestinations('a', JSON.stringify({ ...source, b: { bank: source.a.once } }))).toThrow();
});
