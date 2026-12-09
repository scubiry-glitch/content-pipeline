import { describe, expect, it } from 'vitest';
import {
  buildStorylineIndex,
  mergeMemberDates,
  parseObjectiveLabel,
} from './storylinesModel';

describe('mergeMemberDates', () => {
  const detailMembers = [
    { kind: 'document', id: 'doc-1', title: '甲', at: null },
    { kind: 'document', id: 'doc-2', title: '乙', at: '2026-01-01' },
    { kind: 'meeting_question', id: 'q-1', title: '丙', at: undefined },
  ];
  const richMembers = [
    { kind: 'document', id: 'doc-1', at: '2026-03-15' },
    { kind: 'document', id: 'doc-2', at: '2026-02-02' },
    { kind: 'meeting_question', id: 'q-9', at: '2026-05-05' },
  ];

  it('用 richDetail 的日期补齐 detail 成员缺失的 at', () => {
    const merged = mergeMemberDates(detailMembers, richMembers);
    expect(merged[0].at).toBe('2026-03-15');
    expect(merged[2].at).toBeUndefined(); // rich 里没有 q-1，保持缺失
  });

  it('不覆盖 detail 已有的 at', () => {
    const merged = mergeMemberDates(detailMembers, richMembers);
    expect(merged[1].at).toBe('2026-01-01');
  });

  it('richMembers 为空时原样返回（浅拷贝）', () => {
    const merged = mergeMemberDates(detailMembers, null);
    expect(merged).toHaveLength(3);
    expect(merged[0].at).toBeNull();
    expect(merged).not.toBe(detailMembers);
  });

  it('rich 里全无日期时不改动成员', () => {
    const merged = mergeMemberDates(detailMembers, [{ kind: 'document', id: 'doc-1', at: null }]);
    expect(merged[0].at).toBeNull();
    expect(merged).toEqual(detailMembers);
  });

  it('同一成员多种 id 形态各自映射', () => {
    const merged = mergeMemberDates(detailMembers, [
      { kind: 'document', id: 'doc-1', at: 'A' },
      { kind: 'meeting_question', id: 'q-1', at: 'B' },
    ]);
    expect(merged.map((m) => m.at)).toEqual(['A', '2026-01-01', 'B']);
  });
});

describe('parseObjectiveLabel', () => {
  it('解析 O 前缀与总览前缀', () => {
    expect(parseObjectiveLabel('O1 房+人 · KR1 南京保租房')).toBe('O1 房+人');
    expect(parseObjectiveLabel('O2 金融 · 结构设计与风控合规')).toBe('O2 金融');
    expect(parseObjectiveLabel('总览·关键节点')).toBe('总览');
  });

  it('普通线名与无间隔号线名返回 null', () => {
    expect(parseObjectiveLabel('美租')).toBeNull();
    expect(parseObjectiveLabel('装修贷金融+信托')).toBeNull();
    expect(parseObjectiveLabel('合作 · 非目标前缀')).toBeNull();
  });
});

describe('buildStorylineIndex', () => {
  const cards = [
    { key: 'k1', label: '美租', subjectNames: ['贝壳租房'], memberCount: 400, status: 'active' },
    { key: 'k2', label: '装修贷金融+信托', subjectNames: ['贝壳租房'], memberCount: 189, status: 'stable' },
    { key: 'k3', label: '总览·关键节点', subjectNames: ['公共事务'], memberCount: 91, status: 'stable' },
    { key: 'k4', label: 'O1 房+人 · KR1 南京保租房', subjectNames: ['公共事务'], memberCount: 123, status: 'stable' },
    { key: 'k5', label: 'O3 数据 · KR1 政研通', subjectNames: ['公共事务'], memberCount: 36, status: 'active' },
    { key: 'k6', label: 'O1 房+人 · KR5 成都（成华区）', subjectNames: ['公共事务'], memberCount: 17, status: 'stable' },
  ];

  it('按主体分组且主体按证据总量降序', () => {
    const groups = buildStorylineIndex(cards);
    expect(groups.map((g) => g.subject)).toEqual(['贝壳租房', '公共事务']);
    expect(groups[0].total).toBe(589);
    expect(groups[1].total).toBe(267);
  });

  it('目标前缀线归入 O 组，总览组置顶、O 组按序、组内按证据数降序', () => {
    const g = buildStorylineIndex(cards)[1];
    expect(g.objectiveGroups.map((o) => o.label)).toEqual(['总览', 'O1 房+人', 'O3 数据']);
    expect(g.objectiveGroups[1].entries.map((e) => e.key)).toEqual(['k4', 'k6']);
    expect(g.directEntries).toEqual([]);
  });

  it('无目标前缀的线进 directEntries 且按证据数降序', () => {
    const g = buildStorylineIndex(cards)[0];
    expect(g.objectiveGroups).toEqual([]);
    expect(g.directEntries.map((e) => e.key)).toEqual(['k1', 'k2']);
  });

  it('无主体的线归入「未归属」', () => {
    const groups = buildStorylineIndex([{ key: 'k7', label: '孤线', subjectNames: [], memberCount: 3, status: 'new' }]);
    expect(groups[0].subject).toBe('未归属');
  });
});
