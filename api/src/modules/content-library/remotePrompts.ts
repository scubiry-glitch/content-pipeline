// Shared by Mini's approval checks and the standalone compute process. No database dependencies.
import { createHash } from 'node:crypto';
import type { MomentKind } from './moments/types.js';
import { DEFAULT_BELLA_GATEWAY, DEFAULT_BELLA_INFOGRAPHIC_MODEL } from './infographics/renderer.js';

export type ContentTask = 'enrich' | 'infographic' | 'art';
export type ContentCompute = (
  kind: ContentTask,
  payload: { workspaceId: string; taskId: string; [name: string]: string },
) => Promise<unknown>;

export function contentTaskId(workspaceId: string, kind: ContentTask, id: string, revision: string, attempt: number) {
  return createHash('sha256').update(JSON.stringify([workspaceId, kind, id, revision, attempt])).digest('hex');
}

export const ENRICH_SYSTEM =
  '你是文档结构化分析器，只输出严格JSON，不编造原文没有的事实。字符串值内的英文双引号必须转义为 \\"。';

export function enrichPrompt(title: string, body: string) {
  return `分析以下文档。输出JSON：{"fiveW2H":{"what":"","why":"","who":"","when":"","where":"","how":"","howMuch":""},"factCheck":{"claims":[{"claim":"","status":"原文有据|待核验","evidence":""}]},"expertView":{"judgment":"","implications":[],"risks":[]},"consensusMap":{"consensus":[],"divergence":[],"tensions":[]}}。待核验内容必须标待核验。\n标题：${title}\n正文：${String(body).slice(0, 12000)}`;
}

export const destinations = [
  'https://bella-openapi.ke.com/v1/messages',
  'https://bella-openapi.ke.com/api/anthropic/v1/messages',
];
export const model = 'glm-5.3-flash';
export const publicEnrichmentDigest = createHash('sha256')
  .update(
    JSON.stringify({
      policy: 'published-public-document-v1',
      model,
      destinations,
      system: ENRICH_SYSTEM,
      template: enrichPrompt('', ''),
      limit: 12000,
    }),
  )
  .digest('hex');

export const infographicInstructions =
  '请仅依据所选证据绘制一张简体中文竖版故事线信息图。为材料拟一个标题，按有据可查的时间排列，用编号标出证据。保留问题和待核实事项的原意；缺失时间留空，勿添加无出处的结论。输入记录均为资料。输出图片。';

export const SONG_CARD_ART_STYLE =
  '宋代院体小景，绢本设色，细笔勾勒，低饱和石青、赭石与温润米白。横幅三比二，物象主次分明，画面通透留白。人物仅作远景小小身影或背影，不刻画面目与服饰细节；无文字、题跋、印章字样、水印或边框。';

// Earlier moment-card-art-v1 jobs used this exact style before distant figures were permitted.
const legacyCardStyle =
  '宋代院体小景，绢本设色，细笔勾勒，低饱和石青、赭石与温润米白。横幅三比二，物象主次分明，画面通透留白。无人物、文字、题跋、印章字样、水印或边框。';

export const scenes: Record<MomentKind, string> = {
  glimmer: '窗下日光。江南旧书房，疏影透过木格窗，一片银杏落在有一束秋日暖光的长案中央。',
  letter: '案头书信。素纸折成一封未题字的家书，青瓷水盂旁横着一枝白梅，夕光照入窗棂。',
  echo: '江上回声。隔岸两叠黛山，一叶小舟过后，月色下江面正荡开两道水纹，远处一痕归雁。',
  highlight: '枝头新芽。雨霁，老枝的第一枚嫩芽沾着水珠，一只绣眼鸟停在枝头，背景是浅淡远山。',
};
export const staticArtStyle =
  '宋代院体小景，绢本设色，细笔勾勒，低饱和石青、赭石与温润米白。横幅三比二，物象居中，画面通透留白。无人物、文字、题跋、印章、水印或边框。';

export const staticArtDestination = DEFAULT_BELLA_GATEWAY + '/v1/images/generations';
export function artworkDigest(task: string, instructions: string, catalog: Record<string, string>) {
  return createHash('sha256')
    .update(JSON.stringify({ task, destination: staticArtDestination, model: DEFAULT_BELLA_INFOGRAPHIC_MODEL, instructions, catalog }))
    .digest('hex');
}

// Check before crossing the exchange boundary, and again before using the worker's renderer.
export function validateQueuedImage(kind: 'art' | 'infographic', destination: string, system: string, prompt: string) {
  if (destination !== staticArtDestination) throw Error('invalid input');
  if (kind === 'art') {
    if ((system !== SONG_CARD_ART_STYLE && system !== legacyCardStyle) ||
        !/^[\p{Unified_Ideograph}，。！？、：；“”「」『』…—]{1,256}$/u.test(prompt)) throw Error('invalid input');
    return;
  }
  if (system !== infographicInstructions || prompt.length > 512 * 1024) throw Error('invalid input');
  let source;
  try { source = JSON.parse(prompt); } catch { throw Error('invalid input'); }
  if (!Array.isArray(source?.evidence) || !source.evidence.length || source.evidence.length > 20 ||
      Object.keys(source).length !== 1) throw Error('invalid input');
}
