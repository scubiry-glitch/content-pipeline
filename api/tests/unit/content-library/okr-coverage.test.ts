import { expect, it } from 'vitest';
import {
  buildOkrCoverage,
  type OkrRoute,
  type CoverageLine,
} from '../../../src/modules/content-library/views/okrCoverage.js';
import { routeKey } from '../../../src/modules/content-library/storylines/ruleRouting.js';

const route = (id: string, extra: Partial<OkrRoute> = {}): OkrRoute => ({
  id,
  label: id,
  subjectId: 'subject',
  topicId: id,
  lineId: '115-' + id,
  supportLineIds: [],
  reserved: false,
  ...extra,
});
const line = (
  key: string,
  topicId: string,
  count: number,
  extra: Partial<CoverageLine> = {},
): CoverageLine => ({
  key,
  label: key,
  topicId,
  subjectIds: ['subject'],
  memberCount: count,
  ...extra,
});
function kr(routeIds: string[], routes: OkrRoute[], lines: CoverageLine[]) {
  const result = buildOkrCoverage(
    [
      {
        id: 'o',
        title: '目标',
        groupTitle: '域',
        target: '年度',
        krs: [{ id: 'k', title: '交付', target: '达标', routeIds }],
      },
    ],
    routes,
    lines,
  );
  return result.objectives[0].krs[0];
}
it('同一锚点两条链接足以抵掉另一个有效锚点的空缺，仍列出缺线锚点', () => {
  const r = kr(['a', 'b'], [route('a'), route('b')], [line(routeKey('a'), 'a', 3), line('native', 'a', 1)]);
  expect(r).toMatchObject({ status: 'covered', activeAnchors: 2, linkCount: 2, strongLinks: 1 });
  expect(r.anchors.map((a) => a.links.length)).toEqual([2, 0]);
});
it('单条线至少三个证据才算强；证据数量不跨线累加；零链接未覆盖', () => {
  const routes = [route('a'), route('r', { reserved: true })];
  expect(kr(['a', 'r'], routes, [line('l', 'a', 2), line('m', 'a', 2)])).toMatchObject({
    status: 'partial',
    activeAnchors: 1,
    strongLinks: 0,
  });
  expect(kr(['r', 'unknown'], routes, [line(routeKey('r'), 'r', 5)])).toMatchObject({
    status: 'missing',
    activeAnchors: 0,
  });
  expect(kr(['a', 'r'], routes, [line('l', 'a', 3)])).toMatchObject({ status: 'covered', activeAnchors: 1 });
});
it('首选与辅助线按原 ID 对应；一线多种匹配理由仅计一次，同一线挂在不同锚点各计一条', () => {
  const routes = [route('a', { supportLineIds: ['115-b', '115-a'] }), route('b')];
  const result = kr(['a', 'b'], routes, [
    line(routeKey('b'), 'b', 4, { declaredRoute: 'b' }),
    line(routeKey('a'), 'a', 1, { declaredRoute: 'a' }),
  ]);
  expect(result).toMatchObject({ linkCount: 3, strongLinks: 2 });
  expect(result.anchors[0].links.map((l) => [l.key, l.preferred])).toEqual([
    [routeKey('a'), true],
    [routeKey('b'), false],
  ]);
});
it('原生线只按确认的主体和议题 UUID 匹配；未解析锚点保留缺口，重名不借线', () => {
  const r = kr(
    ['a', 'retired'],
    [route('a'), route('retired', { topicId: null })],
    [
      line('native', 'a', 4, { subjectIds: ['other'] }),
      line('else', 'a', 4, { declaredRoute: 'else' }),
      line('valid', 'a', 3),
    ],
  );
  expect(r).toMatchObject({ status: 'partial', activeAnchors: 2, linkCount: 1 });
  expect(r.anchors[1].state).toBe('unresolved');
});
