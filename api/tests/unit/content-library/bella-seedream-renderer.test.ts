// api/tests/unit/content-library/bella-seedream-renderer.test.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BELLA_GATEWAY,
  DEFAULT_BELLA_INFOGRAPHIC_MODEL,
  configuredInfographicRenderer,
  createBellaSeedreamRenderer,
} from '../../../src/modules/content-library/infographics/renderer.js';

const VALID_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC';

describe('Bella 网关 Seedream 信息图出图器', () => {
  it('调用 Bella /v1/images/generations（Bearer 鉴权、watermark=false、redirect=error）并解析 PNG b64_json', async () => {
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://bella-openapi.ke.com/v1/images/generations');
      expect(init?.redirect).toBe('error');
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe('Bearer bella-test-token');
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe('doubao-seedream-5.0-pro-gen');
      expect(body.response_format).toBe('b64_json');
      expect(body.watermark).toBe(false);
      expect(body.prompt).toContain('绘制信息图');
      expect(body.prompt).toContain('江苏银行');
      return new Response(JSON.stringify({ data: [{ b64_json: VALID_PNG }] }), { status: 200 });
    });

    const renderer = createBellaSeedreamRenderer(
      DEFAULT_BELLA_INFOGRAPHIC_MODEL,
      'bella-test-token',
      'https://bella-openapi.ke.com/api/anthropic',
      transport as unknown as typeof fetch,
    );
    expect(renderer.destination).toBe('https://bella-openapi.ke.com/v1/images/generations');
    const img = await renderer.render('绘制信息图', '{"topic":"江苏银行"}');
    expect(img.mimeType).toBe('image/png');
    expect(img.data).toBe(VALID_PNG);
  });

  it('兼容 data:image/png;base64, 前缀并拦截非同源 URL', async () => {
    const withPrefix = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ b64_json: `data:image/png;base64,${VALID_PNG}` }] }), { status: 200 }),
    );
    const r1 = createBellaSeedreamRenderer(
      'doubao-seedream-4.0-gen',
      'tok',
      DEFAULT_BELLA_GATEWAY,
      withPrefix as unknown as typeof fetch,
    );
    const img = await r1.render('inst', 'prompt');
    expect(img.mimeType).toBe('image/png');

    const foreignUrl = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ url: 'https://evil.example.com/a.png' }] }), { status: 200 }),
    );
    const r2 = createBellaSeedreamRenderer(
      DEFAULT_BELLA_INFOGRAPHIC_MODEL,
      'tok',
      DEFAULT_BELLA_GATEWAY,
      foreignUrl as unknown as typeof fetch,
    );
    await expect(r2.render('inst', 'prompt')).rejects.toThrow(/非同源/);
  });

  it('configuredInfographicRenderer 支持 env 与 ~/.claude/settings.json 自动读取 Bella 凭证，且不误用非 Bella 网关', () => {
    const missingSettings = join(tmpdir(), 'nonexistent-claude-settings-xyz.json');
    const bella = configuredInfographicRenderer({ BELLA_API_KEY: 'bella-key' }, { claudeSettingsPath: missingSettings });
    expect(bella?.destination).toBe('https://bella-openapi.ke.com/v1/images/generations');

    const fromAnthropic = configuredInfographicRenderer(
      {
        ANTHROPIC_BASE_URL: 'https://bella-openapi.ke.com/api/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'bella-token',
      },
      { claudeSettingsPath: missingSettings },
    );
    expect(fromAnthropic?.destination).toBe('https://bella-openapi.ke.com/v1/images/generations');

    const bigmodelOnly = configuredInfographicRenderer(
      {
        ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'zhipu-key',
      },
      { claudeSettingsPath: missingSettings },
    );
    expect(bigmodelOnly).toBeUndefined();

    // 自动读取 ~/.claude/settings.json（laptop-worker 零配置直用）
    const dir = mkdtempSync(join(tmpdir(), 'bella-settings-'));
    try {
      const settingsFile = join(dir, 'settings.json');
      writeFileSync(
        settingsFile,
        JSON.stringify({
          env: {
            ANTHROPIC_BASE_URL: 'https://bella-openapi.ke.com',
            ANTHROPIC_AUTH_TOKEN: 'laptop-bella-token',
          },
        }),
      );
      const fromFile = configuredInfographicRenderer({}, { claudeSettingsPath: settingsFile });
      expect(fromFile?.destination).toBe('https://bella-openapi.ke.com/v1/images/generations');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const gemini = configuredInfographicRenderer(
      {
        CONTENT_INFOGRAPHIC_MODEL: 'gemini-2.5-flash-image',
        GEMINI_API_KEY: 'gem-key',
      },
      { claudeSettingsPath: missingSettings },
    );
    expect(gemini?.destination).toContain('generativelanguage.googleapis.com');
    expect(DEFAULT_BELLA_INFOGRAPHIC_MODEL).toBe('doubao-seedream-5.0-pro-gen');
  });
});
