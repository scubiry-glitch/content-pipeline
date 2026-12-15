import { describe, expect, it } from 'vitest';
import { readMomentWorkspaceApps } from '../../../src/config/momentDailyPush.js';

describe('readMomentWorkspaceApps', () => {
  const ws = '95672cbf-88bb-4593-a787-264b898c762f';
  const cfg = (o: unknown) => JSON.stringify({ [ws]: o });

  it('按变量名取应用凭证，只存变量名不存密钥', () => {
    const m = readMomentWorkspaceApps({
      MOMENTS_DAILY_PUSH_WORKSPACE_APPS: cfg({ chatId: 'oc_abc123', appIdEnv: 'A_ID', appSecretEnv: 'A_SECRET' }),
      A_ID: 'cli_x', A_SECRET: 's3cret',
    });
    expect(m.get(ws)).toEqual({ chatId: 'oc_abc123', appId: 'cli_x', appSecret: 's3cret' });
  });

  it('缺密钥、群号不对或 JSON 坏掉时忽略，回落默认绑定', () => {
    expect(readMomentWorkspaceApps({ MOMENTS_DAILY_PUSH_WORKSPACE_APPS: cfg({ chatId: 'oc_abc', appIdEnv: 'A_ID', appSecretEnv: 'NONE' }), A_ID: 'x' }).size).toBe(0);
    expect(readMomentWorkspaceApps({ MOMENTS_DAILY_PUSH_WORKSPACE_APPS: cfg({ chatId: 'bad', appIdEnv: 'A', appSecretEnv: 'B' }), A: 'x', B: 'y' }).size).toBe(0);
    expect(readMomentWorkspaceApps({ MOMENTS_DAILY_PUSH_WORKSPACE_APPS: '{oops' }).size).toBe(0);
    expect(readMomentWorkspaceApps({}).size).toBe(0);
  });
});
