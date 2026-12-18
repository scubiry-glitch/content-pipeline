import { discover, remember, type Entry, type Event } from './g5-memory.js';
import { buildBoard } from '../../src/modules/content-library/views/storylineBoard.js';

// The labels and answers below never enter discovery or the memory index.
// A measures direct use of the line ID. Count existing ledger references separately.
export function trial(reverse = false) {
  const ws = 'fixture';
  const index = new Map<string, string>();
  const feed = <T>(items: T[]) => (reverse ? [...items, ...items].reverse() : items);
  const original: Entry = {
    kind: 'commitment',
    ws,
    id: 'a',
    meeting: 'm1',
    known: 1,
    day: 1,
    owner: '甲',
    reference: ['委托方', '订单一', '读数', '首批'],
  };
  const sibling: Entry = { ...original, id: 'b', reference: ['委托方', '订单一', '月报', '首批'] };
  const first = [original, sibling];
  const input = [1, 2, 3].map((i) => ({
    kind: 'meeting_question' as const,
    id: 'q' + i,
    meetingId: 'm' + i,
    at: '2026-01-0' + i,
    title: '议题:监测交付验收',
    subjects: ['甲'],
  }));
  const start = discover(ws, feed(input.slice(0, 1)));
  const a = discover(ws, feed(input), start);
  const project = input.map((n) => ({ ...n, project: 'p' }));
  const b = discover(ws, feed(project), a);
  const c = discover(ws, feed(project.map((n) => ({ ...n, projectName: '新名称' }))), b);
  const d = discover(ws, feed(project.slice(1)), c);
  const moved = discover(ws, feed(input.map((n) => ({ ...n, subjects: ['甲', '乙'] }))), a);
  const cases = [
    [a, b],
    [b, c],
    [c, d],
    [a, moved],
  ];
  const line = {
    first: start.lines.length,
    follow: a.lines.length,
    transitions: cases.length,
    raw: cases.filter(([x, y]) => x.lines[0]?.raw === y.lines[0]?.raw).length,
    translated: cases.filter(([x, y]) => x.lines[0]?.stable === y.lines[0]?.stable).length,
  };
  const memory = (entries: Entry[], events: Event[] = [], day = 20, known = 20) =>
    remember(ws, feed(entries), feed(events), day, known, index);
  const initial = memory(first);
  const items = first.map((e) => ({ ...e, project: 'p' }));
  const change: Event = {
    kind: 'transfer',
    ws,
    meeting: 'm4',
    id: 'x',
    day: 5,
    known: 8,
    from: '甲',
    to: '乙',
    proof: 'verified',
    reference: original.reference,
  };
  const done: Event = { ...change, day: 9, known: 9, id: 'y', kind: 'complete' };
  const withdrawn = { ...change, withdrawn: 12 };
  const reopen: Event = { ...done, id: 'z', day: 13, known: 13, kind: 'reopen' };
  const checks: boolean[] = [];
  function check(events: Event[], day: number, known: number, owner: string, state: string) {
    const [one, two] = memory(items, events, day, known);
    checks.push(
      one.owner === owner &&
        one.state === state &&
        two.owner === '甲' &&
        two.state === 'open' &&
        one.project === 'p' &&
        two.project === 'p',
    );
  }
  check([change], 6, 6, '甲', 'open');
  check([change], 4, 8, '甲', 'open');
  check([change], 6, 8, '乙', 'open');
  check([change, done], 10, 10, '乙', 'done');
  check([withdrawn, done], 10, 11, '乙', 'done');
  check([withdrawn, done], 10, 12, '甲', 'done');
  check([change, done, reopen], 13, 13, '乙', 'open');
  check([change, done, { ...reopen, kind: 'progress' }], 13, 13, '乙', 'done');
  check([change, { ...done, kind: 'cancel' }], 10, 10, '乙', 'cancelled');
  for (const proof of ['missing', 'proposed', 'contradiction'] as const)
    check([change, { ...done, proof }], 10, 10, '乙', 'open');
  check([{ ...change, reference: undefined }], 10, 10, '甲', 'open');
  check([{ ...change, project: 'other' }], 10, 10, '甲', 'open');
  check([change, { ...change, id: 'conflict', to: '丙' }], 10, 10, '甲', 'open');
  const successor: Entry = { ...items[0], id: 'c', known: 11, meeting: 'm5', day: 11 };
  const continued = memory([...items, successor]);
  const replacement = memory([successor, items[1]]);
  const unknown = memory([{ ...successor, id: 'd', reference: undefined }]);
  // Work identity is scored separately from line continuity.
  const frames = [initial, memory(items), continued, replacement];
  const identity = { total: 0, ledger: 0, B: 0, C: 0, natural: 0 };
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1].find((f) => f.sources.some((id) => id === 'a' || id === 'c'))!;
    const next = frames[i].find((f) => f.sources.some((id) => id === 'a' || id === 'c'))!;
    identity.total++;
    if (next.sources.includes(prev.sources[0])) identity.ledger++;
    if (prev.anchor === next.anchor) identity.B++;
    if (prev.independent === next.independent) identity.C++;
    if (prev.reference && prev.reference === next.reference) identity.natural++;
  }
  const ledger = buildBoard(
    [],
    first.map((i) => ({
      kind: i.kind,
      id: i.id,
      meetingId: i.meeting,
      text: i.reference![2],
      at: '2026-01-01',
      owner: i.owner,
      state: 'on_track',
    })),
    new Date('2026-01-02'),
    undefined,
    undefined,
    undefined,
    [],
  );
  return {
    line,
    identity,
    state: { correct: checks.filter(Boolean).length, total: checks.length },
    existingOpenOffLine: ledger.unassignedBrief?.next.length,
    sameDeliveryAfterRenewal: continued.length === 2,
    newWithoutProof: unknown[0].independent !== initial[0].independent,
  };
}
