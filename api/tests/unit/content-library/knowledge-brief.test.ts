import { describe, expect, it } from 'vitest';
import { assembleMatrix } from '../../../src/modules/content-library/matrix/capabilityMatrix.js';
import { baseModelName, deriveStrategicGaps } from '../../../src/modules/content-library/ceoBridge/knowledgeBrief.js';

const matrix = assembleMatrix({
  nodes: [
    { id: 'd', kind: 'domain', name: '金融', parent_id: null },
    { id: 'c1', kind: 'capability', name: '风控', parent_id: 'd' },
    { id: 'c2', kind: 'capability', name: '运营', parent_id: 'd' },
    { id: 'c3', kind: 'capability', name: '无人覆盖', parent_id: 'd' },
  ],
  scopes: [{ id: 's1', name: '甲项目' }, { id: 's2', name: '乙项目' }, { id: 's3', name: '丙项目' }],
  facets: [],
  scopeMembers: [{ scope_id: 's1', meeting_id: 'm1' }, { scope_id: 's2', meeting_id: 'm2' }, { scope_id: 's2', meeting_id: 'm3' }],
  links: [{ asset_id: 'm1', node_id: 'c1' }, { asset_id: 'm2', node_id: 'c1' }, { asset_id: 'm3', node_id: 'c2' }],
  assets: [],
});

describe('能力空洞', () => {
  it('只报"别处有、这里没有"；无人覆盖的能力不算；按覆盖项目数排序', () => {
    const gaps = deriveStrategicGaps(matrix);
    expect(gaps.map((g) => `${g.capabilityName}×${g.projectLabel}:${g.coveredProjects}`)).toEqual([
      '风控×丙项目:2', '运营×甲项目:1', '运营×丙项目:1',
    ]);
  });
  it('可限定到一个 scope', () => {
    expect(deriveStrategicGaps(matrix, { scopeId: 's1' }).map((g) => g.capabilityName)).toEqual(['运营']);
  });
});

describe('心智模型名归一', () => {
  it('去掉括注与英文别名', () => {
    expect(baseModelName('瓶颈分析（bottleneck analysis）')).toBe('瓶颈分析');
    expect(baseModelName('二阶效应 · Second-order thinking')).toBe('二阶效应');
    expect(baseModelName('路径依赖')).toBe('路径依赖');
  });
});
