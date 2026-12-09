export interface OwnershipDocument {
  id: string;
  title: string;
  paths: string[];
  contentLead: string;
  clearanceMarker: boolean;
  category: string | null;
  lineKeys: string[];
  confirmed: string[];
  excluded: string[];
}

export type OwnershipStatus = 'suggested' | 'insufficient' | 'ambiguous' | 'excluded' | 'clearance';
export interface OwnershipReviewItem {
  id: string;
  title: string;
  status: OwnershipStatus;
  reason: string;
  lineKey: string | null;
  examples: string[];
}

const reasons: Record<OwnershipStatus, string> = {
  suggested: '同一归档目录和系列，正文印证，至少两份已确认文档指向同一条线。',
  insufficient: '项目或系列缺少已确认先例或独立的正文印证。',
  ambiguous: '该系列的现有成员分属多条故事线。',
  excluded: '该文档有从候选故事线移出的人工记录。',
  clearance: '公开标记与来源目录或正文密级标记冲突。',
};

function normalized(text: string) {
  return text.normalize('NFKC').trim().toLowerCase();
}

const reportEnding = /(?:阶段性复盘报告|复盘报告|研究报告|发展汇报|报告|汇报|月报|季报|年报|周报|日报|简报)$/u;
const compact = (text: string) => normalized(text).replace(/[^\p{L}\p{N}]/gu, '');

function seriesTitle(title: string) {
  const stripped = normalized(title)
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/\.(?:pdf|docx?|pptx?|md|txt)$/i, '')
    .replace(/^(?:20\d{2}[-./年]?\d{2}(?:[-./月]?\d{2}日?)?)[\s_·-]+/, '')
    .replace(
      /(?:[\s_·(（-]+(?:v\d+(?:\.\d+)*|修订版|终稿|初稿|20\d{2}[-./年]?\d{2}(?:[-./月]?\d{2}日?)?月?)[)）]*)+$/i,
      '',
    );
  // A named report can have several audiences and versions. Keep embedded project numbers.
  const first = stripped.split(/[\s_·(]+/, 1)[0].replace(/(报告|汇报|[年月季周日简]报)\d{4,8}$/u, '$1');
  return first.length >= 6 && reportEnding.test(first) ? first : compact(stripped);
}

function seriesEvidence(doc: OwnershipDocument) {
  const dirs = [
    ...new Set(doc.paths.map((p) => p.replaceAll('\\', '/').split('/').slice(0, -1).join('/')).filter(Boolean)),
  ];
  const specific = dirs.filter((d) => d.includes('/') && !/(?:^|\/)(?:feishu|wechat)$/i.test(d));
  const directory = specific.length === 1 ? specific[0] : dirs.length === 1 ? dirs[0] : null;
  const stem = seriesTitle(doc.title);
  const namedReport = reportEnding.test(stem);
  if (!directory || stem.length < 5 || (!specific.length && !(namedReport && stem.length >= 7))) return;
  const subject = namedReport ? stem.replace(reportEnding, '') : stem;
  const titleText = compact(doc.title);
  // A title repeated at the start of parsed text supplies no independent evidence.
  const corroborated =
    subject.length >= 3 &&
    doc.contentLead.split(/[\r\n]+/).some((line) => {
      const text = compact(line);
      return text.length > subject.length && !titleText.includes(text) && text.includes(subject);
    });
  return { key: JSON.stringify([directory, stem]), corroborated };
}

function projectEvidence(doc: OwnershipDocument) {
  const names = new Set<string>();
  for (const path of doc.paths) {
    const match = /(?:^|\/)projects\/([^/]+)\//i.exec(path.replaceAll('\\', '/'));
    if (match) names.add(compact(match[1]));
  }
  if (names.size !== 1) return;
  const [name] = names;
  if (name.length < 5) return;
  const declarations = [
    ...doc.contentLead.matchAll(
      /^[ \t#*]*(?:所属项目|项目名称|工程名称|project name)[ \t*]*[:：][ \t]*(.{1,100})$/gim,
    ),
  ].map((match) => compact(match[1]));
  return {
    key: 'project:' + name,
    corroborated: declarations.includes(name),
    conflict: declarations.some((value) => value !== name),
  };
}

function clearanceConflict(doc: OwnershipDocument) {
  return doc.clearanceMarker || doc.paths.some((p) => normalized(p).split(/[/\\]/).includes('_sensitive_'));
}

export function reviewDocumentOwnership(docs: OwnershipDocument[]): OwnershipReviewItem[] {
  type Group = { lines: Set<string>; confirmed: Set<string> };
  const groups = new Map<string, Group>();
  const eligible = docs.filter((doc) => doc.category !== 'artifact' && doc.category !== 'personal');
  for (const doc of eligible) {
    if (!doc.lineKeys.length || clearanceConflict(doc)) continue;
    const project = projectEvidence(doc);
    const signals = [seriesEvidence(doc), project];
    for (const signal of signals) {
      if (!signal) continue;
      const group = groups.get(signal.key) ?? { lines: new Set<string>(), confirmed: new Set<string>() };
      for (const line of doc.lineKeys) group.lines.add(line);
      if (
        !project?.conflict &&
        signal.corroborated &&
        doc.lineKeys.length === 1 &&
        doc.confirmed.includes(doc.lineKeys[0])
      )
        group.confirmed.add(doc.id);
      groups.set(signal.key, group);
    }
  }
  return eligible
    .filter((doc) => !doc.lineKeys.length)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((doc) => {
      const item = (
        status: OwnershipStatus,
        reason = reasons[status],
        lineKey: string | null = null,
        examples: string[] = [],
      ) => ({ id: doc.id, title: doc.title, status, reason, lineKey, examples });
      if (clearanceConflict(doc)) return item('clearance');
      const project = projectEvidence(doc);
      if (project?.conflict) return item('ambiguous', '正文声明的项目名称与归档项目目录不一致。');
      const series = seriesEvidence(doc);
      const seriesGroup = series?.corroborated ? groups.get(series.key) : undefined;
      const projectGroup = project?.corroborated ? groups.get(project.key) : undefined;
      const targets = new Set([...(seriesGroup?.lines ?? []), ...(projectGroup?.lines ?? [])]);
      if (targets.size > 1) return item('ambiguous', '相同项目或系列的现有成员指向多个目标。');
      const [line] = targets;
      if (line && doc.excluded.includes(line)) return item('excluded');
      const confirmed = [seriesGroup, projectGroup].find((group) => group && group.confirmed.size >= 2);
      if (!line || !confirmed) return item('insufficient');
      const reason =
        confirmed === seriesGroup
          ? reasons.suggested
          : '正文声明的项目与归档目录一致，至少两份已确认项目文档指向同一条线。';
      return item('suggested', reason, line, [...confirmed.confirmed].sort().slice(0, 2));
    });
}
