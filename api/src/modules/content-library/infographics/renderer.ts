import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type RasterImage = { mimeType: 'image/png' | 'image/jpeg'; data: string };
export interface InfographicRenderer {
  destination: string;
  render: (instructions: string, prompt: string) => Promise<RasterImage>;
}
const maxBytes = 8 * 1024 * 1024;
const maxResponseBytes = 4 * Math.ceil(maxBytes / 3) + 256 * 1024;
export const DEFAULT_BELLA_GATEWAY = 'https://bella-openapi.ke.com';
export const DEFAULT_BELLA_INFOGRAPHIC_MODEL = 'doubao-seedream-5.0-pro-gen';

export function readRaster(value: unknown): RasterImage {
  const v = value as Partial<RasterImage> | null;
  if (
    !v ||
    (v.mimeType !== 'image/png' && v.mimeType !== 'image/jpeg') ||
    typeof v.data !== 'string' ||
    !v.data.length ||
    v.data.length > 4 * Math.ceil(maxBytes / 3) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(v.data)
  )
    throw Error('出图端未返回有效的 PNG 或 JPEG');
  const bytes = Buffer.from(v.data, 'base64'),
    signature = v.mimeType === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff';
  if (
    bytes.length > maxBytes ||
    bytes.toString('base64') !== v.data ||
    !bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))
  )
    throw Error('出图文件格式无效');
  if (v.mimeType === 'image/png') {
    if (
      bytes.length < 45 ||
      bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      !bytes.readUInt32BE(16) ||
      !bytes.readUInt32BE(20) ||
      bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND'
    )
      throw Error('出图端返回的 PNG 文件不完整');
  } else if (bytes.length < 4 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
    throw Error('出图端返回的 JPEG 文件不完整');
  }
  return { mimeType: v.mimeType, data: v.data };
}

async function readBoundedBody(response: Response, limit = maxResponseBytes): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw Error('出图端响应为空');
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw Error('出图响应超出大小限制');
      }
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function decodeBase64Raster(raw: string): RasterImage {
  const cleaned = raw.trim().replace(/^data:image\/(?:png|jpeg|jpg);base64,/i, '');
  if (!cleaned) throw Error('出图端未返回有效的 PNG 或 JPEG');
  const head = Buffer.from(cleaned.slice(0, 24), 'base64');
  const isPng = head.length >= 8 && head.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const isJpeg = head.length >= 3 && head.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  if (!isPng && !isJpeg) throw Error('出图端未返回有效的 PNG 或 JPEG');
  return readRaster({ mimeType: isPng ? 'image/png' : 'image/jpeg', data: cleaned });
}

function normalizeBellaImagesUrl(baseUrl: string): string {
  const raw = baseUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw Error('无效的 Bella 网关地址');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw Error('Bella 网关地址必须使用 HTTPS 且不含凭证');
  }
  const cleanPath = parsed.pathname
    .replace(/\/api\/anthropic\/?$/i, '')
    .replace(/\/v1\/images\/generations\/?$/i, '')
    .replace(/\/v1\/?$/i, '')
    .replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}/v1/images/generations`;
}

// The destination, credentials and model are controlled by the server. No redirect or fallback.
export function createBellaSeedreamRenderer(
  model: string,
  apiKey: string,
  baseUrl: string = DEFAULT_BELLA_GATEWAY,
  transport: typeof fetch = fetch,
  size?: string,
): InfographicRenderer {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(model)) throw Error('无效的出图模型名称');
  const destination = normalizeBellaImagesUrl(baseUrl);
  const gatewayOrigin = new URL(destination).origin;
  return {
    destination,
    async render(instructions, prompt) {
      const payload: Record<string, unknown> = {
        model,
        prompt: `${instructions}\n\n${prompt}`,
        response_format: 'b64_json',
        watermark: false,
      };
      if (size && /^[A-Za-z0-9x:_-]{1,32}$/.test(size)) {
        payload.size = size;
      }
      const response = await transport(destination, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(120000),
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw Error('Bella 出图网关返回 HTTP ' + response.status);
      const body = await readBoundedBody(response);
      const result = JSON.parse(body.toString('utf8'));
      const first = Array.isArray(result?.data) ? result.data[0] : null;
      if (typeof first?.b64_json === 'string' && first.b64_json.trim()) {
        return decodeBase64Raster(first.b64_json);
      }
      if (typeof first?.url === 'string' && first.url.trim()) {
        let imgUrl: URL;
        try {
          imgUrl = new URL(first.url);
        } catch {
          throw Error('出图端返回了无效的图片地址');
        }
        if (imgUrl.protocol !== 'https:' || imgUrl.origin !== gatewayOrigin) {
          throw Error('出图端返回了非同源图片地址，已拒绝拉取（请配置网关返回 b64_json）');
        }
        const imgRes = await transport(imgUrl.toString(), {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(60000),
          headers: { authorization: `Bearer ${apiKey}` },
        });
        if (!imgRes.ok) throw Error('拉取生成图片失败：HTTP ' + imgRes.status);
        const bytes = await readBoundedBody(imgRes, maxBytes);
        return decodeBase64Raster(bytes.toString('base64'));
      }
      throw Error('Bella 出图网关未返回图片');
    },
  };
}

// The destination, credentials and model are controlled by the server. No redirect or fallback.
export function createGeminiRenderer(
  model: string,
  apiKey: string,
  transport: typeof fetch = fetch,
): InfographicRenderer {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(model)) throw Error('无效的出图模型名称');
  const destination = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
  return {
    destination,
    async render(instructions, prompt) {
      const response = await transport(destination, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(120000),
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: instructions }, { text: prompt }] }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        }),
      });
      if (!response.ok) throw Error('出图端返回 HTTP ' + response.status);
      const body = await readBoundedBody(response);
      const result = JSON.parse(body.toString('utf8'));
      const parts = result?.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts)) throw Error('出图端未返回图片');
      return readRaster(parts.find((p) => p?.inlineData && !p.thought)?.inlineData);
    },
  };
}

function isBellaGatewayUrl(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' && parsed.hostname === 'bella-openapi.ke.com';
  } catch {
    return false;
  }
}

export function readClaudeSettingsBella(
  settingsPath: string = join(homedir(), '.claude', 'settings.json'),
): { baseUrl: string; apiKey: string } | null {
  try {
    if (!existsSync(settingsPath)) return null;
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      env?: Record<string, unknown>;
    };
    const baseUrl = typeof raw?.env?.ANTHROPIC_BASE_URL === 'string' ? raw.env.ANTHROPIC_BASE_URL.trim() : '';
    const apiKey = typeof raw?.env?.ANTHROPIC_AUTH_TOKEN === 'string' ? raw.env.ANTHROPIC_AUTH_TOKEN.trim() : '';
    if (!apiKey || !isBellaGatewayUrl(baseUrl)) return null;
    return { baseUrl, apiKey };
  } catch {
    return null;
  }
}

export function configuredInfographicRenderer(
  env: NodeJS.ProcessEnv = process.env,
  opts: { claudeSettingsPath?: string } = {},
): InfographicRenderer | undefined {
  const provider = env.CONTENT_INFOGRAPHIC_PROVIDER?.trim().toLowerCase();
  const fromSettings =
    provider === 'gemini' || env.BELLA_DISABLE_CLAUDE_SETTINGS === 'true'
      ? null
      : readClaudeSettingsBella(opts.claudeSettingsPath);

  const bellaKey =
    env.BELLA_API_KEY?.trim() ||
    env.BELLA_AUTH_TOKEN?.trim() ||
    (isBellaGatewayUrl(env.ANTHROPIC_BASE_URL) ? env.ANTHROPIC_AUTH_TOKEN?.trim() : '') ||
    fromSettings?.apiKey ||
    '';
  const bellaBaseUrl =
    env.BELLA_BASE_URL?.trim() ||
    env.BELLA_API_BASE_URL?.trim() ||
    (isBellaGatewayUrl(env.ANTHROPIC_BASE_URL) ? env.ANTHROPIC_BASE_URL!.trim() : '') ||
    fromSettings?.baseUrl ||
    DEFAULT_BELLA_GATEWAY;
  const bellaModel =
    env.CONTENT_INFOGRAPHIC_MODEL?.trim() ||
    env.BELLA_INFOGRAPHIC_MODEL?.trim() ||
    DEFAULT_BELLA_INFOGRAPHIC_MODEL;
  const size = env.CONTENT_INFOGRAPHIC_SIZE?.trim() || undefined;

  if (provider !== 'gemini' && bellaKey) {
    return createBellaSeedreamRenderer(bellaModel, bellaKey, bellaBaseUrl, fetch, size);
  }
  const geminiModel = env.CONTENT_INFOGRAPHIC_MODEL?.trim();
  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiModel && geminiKey) {
    return createGeminiRenderer(geminiModel, geminiKey);
  }
  return undefined;
}

// This renderer is pinned to the reviewed catalog's model and gateway, independent of infographic overrides.
export function configuredArtworkRenderer(env: NodeJS.ProcessEnv): InfographicRenderer | null {
  const key = env.BELLA_API_KEY?.trim() || env.BELLA_AUTH_TOKEN?.trim()
    || (env.BELLA_DISABLE_CLAUDE_SETTINGS !== 'true' && readClaudeSettingsBella()?.apiKey);
  return key ? createBellaSeedreamRenderer(DEFAULT_BELLA_INFOGRAPHIC_MODEL, key, DEFAULT_BELLA_GATEWAY) : null;
}
