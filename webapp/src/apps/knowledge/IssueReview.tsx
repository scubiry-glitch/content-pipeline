import type { BoardData, Evidence } from './StorylineBoard';

const basisLabels = {
  relation: '已生效关系',
  semantic: '语义相近且有共同业务词',
  turn: '同段原文与共同业务词',
  agenda: '同一议程与共同业务词',
  object: '共同业务短语',
};
export type IssueBasis = keyof typeof basisLabels;
export function basisLabel(basis: IssueBasis[]) {
  return basis.map((key) => basisLabels[key]).join('、');
}

export function IssueReview({
  data,
  Rows,
}: {
  data: BoardData;
  Rows: React.ComponentType<{ facts: Evidence[] }>;
}) {
  const index = new Map(data.unassigned.map((f) => [f.kind + ':' + f.id, f]));
  const groups = (data.reviewIssues ?? []).flatMap((group) => {
    const facts = group.sources.flatMap((key) => index.get(key) ?? []);
    if (facts.length !== group.sources.length || facts.length < 2) return [];
    const lead =
      facts.find((f) => f.kind === 'question') ?? facts.find((f) => f.kind === 'decision') ?? facts[0];
    return [{ ...group, lead, facts }];
  });
  if (!groups.length) return null;
  return (
    <details className="sl-topics">
      <summary>未归线 · 待核对议题（{groups.length}）</summary>
      <small>这些来源可能在讨论同一件事。展开核对原文，归属、结论和行动状态均未改变。</small>
      {groups.map((group) => (
        <details key={group.key}>
          <summary>
            {group.lead.text}{' '}
            <small>
              · {group.facts.length} 条证据
              {group.meetingCount > 1 && ' · 跨 ' + group.meetingCount + ' 场会议'}
            </small>
          </summary>
          <small>组合依据为{basisLabel(group.basis)}</small>
          <Rows facts={group.facts} />
        </details>
      ))}
    </details>
  );
}
