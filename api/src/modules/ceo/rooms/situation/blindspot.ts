// Situation · 盲区雷达（CEO 房间标志 AI 功能 P5-2，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 核心问题：外部资料（App 2 知识库）里有大量沉淀或正在升温、但你的会议（L5 议题 + 近 N 周会议）里几乎没出现过的议题是什么？
// 本文件只放纯函数：词面基准碰撞、解析模型语义比对结果、确定性发现与排序、输入指纹。查库与调用模型在 blindspotRun.ts。

import { createHash } from 'node:crypto';
import type { KbAssetRef, KbExternalTopic } from '../../../content-library/index.js';

export interface BlindspotMeeting {
  id: string;
  title: string;
  date: string;
  scopes: string[];
}

export interface BlindspotL5Topic {
  id: string;
  topic: string;
  mentionCount: number;
  lastActiveAt: string;
}

export interface BlindspotStrategicLine {
  name: string;
  kind: 'main' | 'branch' | 'drift' | string;
}

export interface BlindspotFacts {
  windowWeeks: number;
  asOfDate: string;
  kbCorpus: {
    uniqueExternalDocs: number;
    totalExternalFacts: number;
    latestExternalDate: string | null;
  };
  kbTopics: KbExternalTopic[];
  meetings: BlindspotMeeting[];
  l5Topics: BlindspotL5Topic[];
  /** 当前工作区激活的战略主线/支线，用于校准外部议题相关度 */
  strategicLines?: BlindspotStrategicLine[];
}

export type CoverageStatus = 'blindspot' | 'underdiscussed' | 'covered';
export type RelevanceLevel = 'high' | 'medium' | 'low';

export interface TopicAssessment {
  status: CoverageStatus;
  relevance: RelevanceLevel;
  reason: string;
}

export interface BlindspotTopicItem {
  topic: string;
  kind: 'kb_topic' | 'kb_entity';
  status: CoverageStatus;
  relevance: RelevanceLevel;
  kbDocs: number;
  kbFacts: number;
  latestKbDate: string;
  meetingHits: number;
  l5Hits: number;
  reason: string;
  evidence: KbAssetRef[];
}

export type BlindspotFindingKind =
  | 'zero_meeting_blindspot'
  | 'entity_benchmark_ignored'
  | 'underdiscussed_depth_gap'
  | 'kb_freshness_gap';

export interface BlindspotFinding {
  kind: BlindspotFindingKind;
  severity: 'high' | 'medium' | 'low';
  text: string;
  topics: string[];
  evidence: KbAssetRef[];
}

export interface BlindspotRadar {
  windowWeeks: number;
  totals: {
    uniqueExternalDocs: number;
    totalExternalFacts: number;
    kbTopicsAnalyzed: number;
    meetingsAnalyzed: number;
    l5TopicsAnalyzed: number;
    highRelevanceBlindspots: number;
    totalBlindspots: number;
    coveredTopics: number;
    latestExternalDate: string | null;
  };
  blindspots: BlindspotTopicItem[];
  covered: BlindspotTopicItem[];
  findings: BlindspotFinding[];
}

const VALID_STATUS = new Set<CoverageStatus>(['blindspot', 'underdiscussed', 'covered']);
const VALID_RELEVANCE = new Set<RelevanceLevel>(['high', 'medium', 'low']);
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const RELEVANCE_ORDER = { high: 0, medium: 1, low: 2 } as const;
const STATUS_ORDER = { blindspot: 0, underdiscussed: 1, covered: 2 } as const;

/** 确定性词面碰撞：统计外部议题在近 N 周会议标题/项目与 L5 议题里的直接命中次数 */
export function computeLexicalHits(
  topic: string,
  facts: Pick<BlindspotFacts, 'meetings' | 'l5Topics'>,
): { meetingHits: number; l5Hits: number } {
  const needle = topic.trim().toLowerCase();
  if (!needle) return { meetingHits: 0, l5Hits: 0 };
  let meetingHits = 0;
  for (const m of facts.meetings) {
    const hay = `${m.title} ${m.scopes.join(' ')}`.toLowerCase();
    if (hay.includes(needle)) meetingHits += 1;
  }
  let l5Hits = 0;
  for (const s of facts.l5Topics) {
    if (s.topic.toLowerCase().includes(needle)) l5Hits += 1;
  }
  return { meetingHits, l5Hits };
}

/**
 * 解析模型语义差集结果：
 * {"m":[[议题序号(1 起), "blindspot"|"underdiscussed"|"covered", "high"|"medium"|"low", "简短理由"], ...]}
 */
export function parseTopicAssessments(
  text: string,
  facts: Pick<BlindspotFacts, 'kbTopics'>,
): Map<string, TopicAssessment> {
  const out = new Map<string, TopicAssessment>();
  const s = String(text ?? '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return out;
  let obj: any;
  try {
    obj = JSON.parse(s.slice(i, j + 1));
  } catch {
    return out;
  }
  const rows = Array.isArray(obj?.m) ? obj.m : [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 3) continue;
    const idx = Number(r[0]);
    const status = String(r[1] ?? '').trim() as CoverageStatus;
    const relevance = String(r[2] ?? '').trim() as RelevanceLevel;
    const reason = typeof r[3] === 'string' ? r[3].trim().slice(0, 80) : '';
    if (!Number.isInteger(idx) || idx < 1 || idx > facts.kbTopics.length) continue;
    if (!VALID_STATUS.has(status) || !VALID_RELEVANCE.has(relevance)) continue;
    const key = facts.kbTopics[idx - 1].topic;
    if (out.has(key)) continue;
    out.set(key, { status, relevance, reason });
  }
  return out;
}

function dedupeEvidence(items: BlindspotTopicItem[], max = 6): KbAssetRef[] {
  const seen = new Set<string>();
  const out: KbAssetRef[] = [];
  for (const it of items) {
    for (const ev of it.evidence) {
      if (seen.has(ev.assetId)) continue;
      seen.add(ev.assetId);
      out.push(ev);
      if (out.length >= max) return out;
    }
  }
  return out;
}

export function buildBlindspotRadar(
  facts: BlindspotFacts,
  assessments: Map<string, TopicAssessment>,
): BlindspotRadar {
  const items: BlindspotTopicItem[] = facts.kbTopics.map((t) => {
    const lex = computeLexicalHits(t.topic, facts);
    const a = assessments.get(t.topic);
    const lexicalTotal = lex.meetingHits + lex.l5Hits;
    const status: CoverageStatus = a?.status ?? (lexicalTotal === 0 ? 'blindspot' : lexicalTotal <= 2 ? 'underdiscussed' : 'covered');
    const relevance: RelevanceLevel = a?.relevance ?? 'medium';
    const reason = a?.reason || (lexicalTotal === 0
      ? `知识库有 ${t.docCount} 份外部资料，近 ${facts.windowWeeks} 周会议未提及`
      : `近 ${facts.windowWeeks} 周会议直接命中 ${lex.meetingHits} 场`);
    return {
      topic: t.topic,
      kind: t.kind,
      status,
      relevance,
      kbDocs: t.docCount,
      kbFacts: t.factCount,
      latestKbDate: t.latestDate,
      meetingHits: lex.meetingHits,
      l5Hits: lex.l5Hits,
      reason,
      evidence: t.evidence.slice(0, 4),
    };
  });

  const relevantGaps = items
    .filter((it) => it.status !== 'covered' && it.relevance !== 'low')
    .sort((a, b) =>
      RELEVANCE_ORDER[a.relevance] - RELEVANCE_ORDER[b.relevance]
      || STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
      || b.kbDocs - a.kbDocs
      || b.kbFacts - a.kbFacts,
    );

  const covered = items
    .filter((it) => it.status === 'covered')
    .sort((a, b) => (b.meetingHits + b.l5Hits) - (a.meetingHits + a.l5Hits) || b.kbDocs - a.kbDocs);

  const findings: BlindspotFinding[] = [];

  // 1. 高相关外部议题在会议里零/极少出现
  const highBlinds = relevantGaps.filter((it) => it.status === 'blindspot' && it.relevance === 'high');
  const zeroPool = highBlinds.length > 0 ? highBlinds : relevantGaps.filter((it) => it.status === 'blindspot');
  if (zeroPool.length > 0) {
    const top = zeroPool.slice(0, 4);
    const docSum = top.reduce((n, x) => n + x.kbDocs, 0);
    findings.push({
      kind: 'zero_meeting_blindspot',
      severity: highBlinds.length > 0 ? 'high' : 'medium',
      text: `${zeroPool.length} 个与你业务相关的外部议题在近 ${facts.windowWeeks} 周会议里几乎缺席，重点包括${top.map((x) => `「${x.topic}」（${x.kbDocs} 份资料）`).join('、')}，合计 ${docSum} 份外部材料未被带上会桌。`,
      topics: top.map((x) => x.topic),
      evidence: dedupeEvidence(top, 6),
    });
  }

  // 2. 外部同行/监管主体对标盲区
  const ignoredEntities = relevantGaps.filter((it) => it.kind === 'kb_entity' && it.status === 'blindspot' && it.kbDocs >= 4);
  if (ignoredEntities.length > 0) {
    const top = ignoredEntities.slice(0, 4);
    findings.push({
      kind: 'entity_benchmark_ignored',
      severity: top.some((x) => x.relevance === 'high') ? 'high' : 'medium',
      text: `知识库沉淀了大量外部同行/监管实体材料，但近 ${facts.windowWeeks} 周会议没有对标它们：${top.map((x) => `「${x.topic}」（${x.kbDocs} 份资料/${x.kbFacts} 条事实）`).join('、')}。`,
      topics: top.map((x) => x.topic),
      evidence: dedupeEvidence(top, 6),
    });
  }

  // 3. 谈过但深度远低于知识库储备
  const under = relevantGaps.filter((it) => it.status === 'underdiscussed');
  if (under.length > 0) {
    const top = under.slice(0, 3);
    findings.push({
      kind: 'underdiscussed_depth_gap',
      severity: 'medium',
      text: `${under.length} 个外部议题会上只是顺带提及，讨论深度明显落后于知识库已有储备：${top.map((x) => `「${x.topic}」（${x.kbDocs} 份资料，会议命中 ${x.meetingHits} 场）`).join('、')}。`,
      topics: top.map((x) => x.topic),
      evidence: dedupeEvidence(top, 5),
    });
  }

  // 4. 诚实提示外部资料本身的新鲜度
  if (facts.kbCorpus.latestExternalDate) {
    const daysOld = Math.floor(
      (new Date(facts.asOfDate).getTime() - new Date(facts.kbCorpus.latestExternalDate).getTime()) / 86_400_000,
    );
    if (daysOld > 30) {
      findings.push({
        kind: 'kb_freshness_gap',
        severity: 'low',
        text: `知识库最新一份非会议外部资料停在 ${facts.kbCorpus.latestExternalDate}（距今 ${daysOld} 天）；当前盲区基于 ${facts.kbCorpus.uniqueExternalDocs} 份存量研报比对，若要捕捉近月外部变化，需补充新研报或开启情报采集。`,
        topics: [],
        evidence: [],
      });
    }
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  return {
    windowWeeks: facts.windowWeeks,
    totals: {
      uniqueExternalDocs: facts.kbCorpus.uniqueExternalDocs,
      totalExternalFacts: facts.kbCorpus.totalExternalFacts,
      kbTopicsAnalyzed: facts.kbTopics.length,
      meetingsAnalyzed: facts.meetings.length,
      l5TopicsAnalyzed: facts.l5Topics.length,
      highRelevanceBlindspots: highBlinds.length,
      totalBlindspots: relevantGaps.filter((x) => x.status === 'blindspot').length,
      coveredTopics: covered.length,
      latestExternalDate: facts.kbCorpus.latestExternalDate,
    },
    blindspots: relevantGaps.slice(0, 14),
    covered: covered.slice(0, 8),
    findings,
  };
}

/** 输入指纹：外部议题集、近 N 周会议 id、L5 议题 id、战略主线不变 → 跳过模型调用 */
export function blindspotMemberHash(facts: BlindspotFacts): string {
  const canon = JSON.stringify({
    k: facts.kbTopics.map((t) => `${t.topic}:${t.docCount}:${t.latestDate}`).sort(),
    m: facts.meetings.map((m) => m.id).sort(),
    l: facts.l5Topics.map((s) => `${s.id}:${s.mentionCount}`).sort(),
    s: (facts.strategicLines ?? []).map((x) => `${x.kind}:${x.name}`).sort(),
    w: facts.windowWeeks,
  });
  return createHash('sha256').update(canon).digest('hex');
}

export interface BlindspotQuestionsPayload {
  headline: string | null;
  questions: Array<{ q: string; finding: string }>;
}

/**
 * 确定性守卫：防止 LLM 在 headline / questions 中夸大盲区数量（例如实际 totalBlindspots=2 却写成 "12+ 个议题零讨论"）
 * 或编造不存在的外部议题。返回所有违规描述；空数组表示通过。
 */
export function validateBlindspotOutput(
  parsed: BlindspotQuestionsPayload | null,
  radar: BlindspotRadar,
): string[] {
  if (!parsed) return ['输出不是合法 JSON'];
  const errors: string[] = [];
  const headline = (parsed.headline ?? '').trim();
  if (!headline) {
    errors.push('缺少 headline');
  } else if (headline.length > 60) {
    errors.push(`headline 超过 60 字（实际 ${headline.length} 字）`);
  }

  const maxClaimedBlindspots = Math.max(radar.totals.totalBlindspots, radar.blindspots.length);
  // 检测 "12+个议题零讨论" / "15个盲区" / "10个零讨论议题" 等夸大表述
  const countPatterns = [
    /(\d+)\s*\+?\s*(?:个|项)\s*(?:外部|高相关|关键)?(?:议题|盲区|方向|主题)[^，。；]{0,10}(?:零讨论|未讨论|缺席|空白|盲区)/g,
    /(\d+)\s*\+?\s*(?:个|项)\s*(?:外部|高相关)?盲区/g,
  ];
  const textsToCheck = [headline, ...parsed.questions.map((x) => x.q)];
  for (const txt of textsToCheck) {
    for (const pat of countPatterns) {
      pat.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = pat.exec(txt)) !== null) {
        const claimed = Number(m[1]);
        if (Number.isFinite(claimed) && claimed > maxClaimedBlindspots) {
          errors.push(
            `文本声称 "${m[0]}"（${claimed}），但实际检出的相关盲区/偏浅议题仅 ${radar.totals.totalBlindspots} 项盲区 / ${radar.blindspots.length} 项合计`,
          );
        }
      }
    }
  }

  if (parsed.questions.length === 0) {
    errors.push('至少需要 1 个尖锐问题');
  } else {
    const topicNames = radar.blindspots.map((b) => b.topic.toLowerCase()).filter(Boolean);
    for (let i = 0; i < parsed.questions.length; i++) {
      const q = parsed.questions[i].q;
      const lower = q.toLowerCase();
      const hasTopic = topicNames.some((t) => lower.includes(t));
      const hasDigit = /\d/.test(q);
      if (!hasTopic && !hasDigit) {
        errors.push(`第 ${i + 1} 个问题缺少具体盲区议题名或量化数字锚点`);
      }
    }
  }

  return errors;
}

/** 当 LLM 校验二次失败时的确定性真实标题兜底（100% 源自 radar.totals） */
export function buildDeterministicHeadline(radar: BlindspotRadar): string {
  const topNames = radar.blindspots.slice(0, 2).map((b) => `「${b.topic}」`).join('、');
  const blindCnt = radar.totals.totalBlindspots;
  const gapCnt = radar.blindspots.length;
  if (blindCnt > 0 && topNames) {
    return `${radar.totals.uniqueExternalDocs}份研报对照${radar.totals.meetingsAnalyzed}场会：${blindCnt}项相关盲区（${topNames}）未上会桌`;
  }
  if (gapCnt > 0 && topNames) {
    return `${radar.totals.uniqueExternalDocs}份研报对照${radar.totals.meetingsAnalyzed}场会：${gapCnt}项议题（${topNames}）讨论深度不足`;
  }
  return `近${radar.windowWeeks}周${radar.totals.meetingsAnalyzed}场会已基本覆盖知识库高相关议题`;
}
