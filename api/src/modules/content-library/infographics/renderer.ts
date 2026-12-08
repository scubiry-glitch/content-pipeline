export type RasterImage = { mimeType: 'image/png' | 'image/jpeg'; data: string };
export interface InfographicRenderer {
  destination: string;
  render: (instructions: string, prompt: string) => Promise<RasterImage>;
}
const maxBytes = 8 * 1024 * 1024;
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
      const reader = response.body?.getReader();
      if (!reader) throw Error('出图端响应为空');
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 4 * Math.ceil(maxBytes / 3) + 256 * 1024) {
            await reader.cancel();
            throw Error('出图响应超出大小限制');
          }
          chunks.push(Buffer.from(part.value));
        }
      } finally {
        reader.releaseLock();
      }
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const parts = result?.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts)) throw Error('出图端未返回图片');
      return readRaster(parts.find((p) => p?.inlineData && !p.thought)?.inlineData);
    },
  };
}
export function configuredInfographicRenderer() {
  const model = process.env.CONTENT_INFOGRAPHIC_MODEL,
    key = process.env.GEMINI_API_KEY;
  return model && key ? createGeminiRenderer(model, key) : undefined;
}
