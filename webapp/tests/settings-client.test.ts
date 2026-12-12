import { expect, it } from 'vitest';
import client, { archiveSettingsApi } from '../src/api/client';

it('归档设置使用拦截器解包后的原始响应，保存传递当前版本并采用新版本', async () => {
  const original = client.defaults.adapter;
  const view = { revision: 4, settings: { holds: [] }, workspaces: [], history: [] };
  const calls: string[] = [];
  client.defaults.adapter = async config => {
    calls.push(config.method + ' ' + config.url);
    if (config.method === 'put') expect(JSON.parse(config.data)).toEqual({ revision: 4, settings: view.settings });
    return { data: { ...view, revision: config.method === 'put' ? 5 : 4 }, status: 200, statusText: 'OK', headers: {}, config };
  };
  try {
    const response = await archiveSettingsApi.get();
    expect(response).toEqual(view);
    expect((await archiveSettingsApi.save(response.revision, response.settings)).revision).toBe(5);
    expect(calls).toEqual(['get /knowledge/archive/settings', 'put /knowledge/archive/settings']);
  } finally {
    client.defaults.adapter = original;
  }
});
