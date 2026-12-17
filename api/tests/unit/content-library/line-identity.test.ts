import { expect, it } from 'vitest';
import { lineId, resolveLine, mergedLineKeys } from '../../../src/modules/content-library/storylines/identity.js';
const line = (key: string, ...origins: string[]) => ({ key, label: '同名', members: [{ origins }] });
it('身份不读名称、排序、范围，同名不同目标或工作区不混', () => {
  const original = line('route:a');
  const renamed = { ...original, label: '更名' };
  expect(lineId('w', original.key)).toEqual(lineId('w', renamed.key));
  expect(lineId('w', original.key)).not.toEqual(lineId('x', original.key));
  expect(resolveLine('w', [line('route:b'), renamed], lineId('w', original.key))).toEqual({ line: renamed });
  expect(resolveLine('w', [original], lineId('x', 'route:a'))).toEqual({ choices: [] });
});
it('旧键和稳定链接都能解析合并线，拆分不猜目标', () => {
  const first = line('agg:a', 'agg:old'),
    second = line('agg:b', 'agg:old');
  expect(resolveLine('w', [first], 'agg:old')).toEqual({ line: first });
  expect(resolveLine('w', [first], lineId('w', 'agg:old'))).toEqual({ line: first });
  expect(resolveLine('w', [second, first], 'agg:old')).toEqual({ choices: ['agg:a', 'agg:b'] });
  expect(resolveLine('w', [first, line('agg:old')], 'agg:old')).toEqual({ line: line('agg:old') });
});
it('旧目标只读解析到同范围内有效终点，不跨不可见线、不跟随环', () => {
  const aliases = mergedLineKeys([
    { id: '1', topic_key: 'old', merged_into: '2' },
    { id: '2', topic_key: 'middle', merged_into: '3' },
    { id: '3', topic_key: 'current', merged_into: null },
    { id: '4', topic_key: 'elsewhere', merged_into: '5' },
    { id: '6', topic_key: 'loop', merged_into: '6' },
  ]);
  expect(resolveLine('w', [line('current')], 'old', aliases)).toEqual({ line: line('current') });
  expect(resolveLine('w', [], 'old', aliases)).toEqual({ choices: [] });
  expect([...aliases.keys()]).toEqual(['old', 'middle']);
});
