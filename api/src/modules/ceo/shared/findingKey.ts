// CEO finding 稳定身份（审计 §10 / §12 G-F1 / D-F1）
//
// finding_key = hash(房间, kind, 排序后的主体 id 集合)。文本不进 key：模型每次换措辞，身份不变；
// 主体集合变化（多了一场会、少了一条承诺）就是另一件事，身份随之变化。
// 房间级 key = hash(房间, 排序后的 finding_key 集合)：规划台"已办结"挂在它上面，
// 重算后 finding 集合不变则办结仍有效，出现新 finding 才重新浮出。

import { createHash } from 'node:crypto';

type Loose = Record<string, unknown> | null | undefined;

const ID_FIELDS: Array<[field: string, ns: string]> = [
  ['meetingId', 'meeting'],
  ['assetId', 'asset'],
  ['commitmentId', 'commitment'],
  ['personId', 'person'],
  ['decisionId', 'decision'],
  ['concernId', 'concern'],
];

const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);

/** finding 涉及的主体：evidence 里的会议 / 资料 / 承诺 / 人员 / 决策 / 关切 id，以及 lineIds。排序去重，带命名空间。 */
export function findingSubjectIds(f: Loose): string[] {
  const out = new Set<string>();
  const evidence = Array.isArray(f?.evidence) ? (f!.evidence as Loose[]) : [];
  for (const e of evidence) {
    for (const [field, ns] of ID_FIELDS) {
      const v = e?.[field];
      if (typeof v === 'string' && v) out.add(`${ns}:${v}`);
    }
  }
  const lineIds = Array.isArray(f?.lineIds) ? (f!.lineIds as unknown[]) : [];
  for (const id of lineIds) if (typeof id === 'string' && id) out.add(`line:${id}`);
  return [...out].sort();
}

export function findingKey(room: string, f: Loose): string {
  const kind = typeof f?.kind === 'string' ? f.kind : '';
  return sha([room, kind, findingSubjectIds(f)]);
}

/** 房间级身份；没有 finding 时为 null（调用方回退到结果行 id） */
export function roomFindingsKey(room: string, findings: Loose[]): string | null {
  if (!findings.length) return null;
  return sha([room, findings.map((f) => findingKey(room, f)).sort()]);
}

/** 结果 payload 里的 finding 列表：多数房间叫 findings，阳台叫 observations */
export function payloadFindings(payload: Loose): Loose[] {
  if (Array.isArray(payload?.findings)) return payload!.findings as Loose[];
  if (Array.isArray(payload?.observations)) return payload!.observations as Loose[];
  return [];
}
