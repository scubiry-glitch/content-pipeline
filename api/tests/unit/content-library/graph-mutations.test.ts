// A3.3 图谱人工操作单元测试（ADR-006 吸收计划）
// 验收：改主体走 kernel/registry 公开接口 renameEntry；移领域写 content_dashboard_config override；移线走 storyline assignStorylineTopic('manual')
import { describe, it, expect, vi } from 'vitest';
import {
  createSubjectEntry,
  moveSubjectToDomain,
  renameSubjectEntry,
} from '../../../src/modules/content-library/views/mutations.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const SUBJ_ID = '11111111-1111-4111-8111-111111111111';

describe('A3.3 人工操作：改主体（走 kernel/registry）', () => {
  it('校验主体属于当前工作区并经 renameEntry 改名', async () => {
    const renameFn = vi.fn().mockResolvedValue({ id: SUBJ_ID, name: '江苏银行（新）' });
    const db: any = {
      async query(sql: string) {
        if (/FROM kernel_registry_entries/i.test(sql)) {
          return { rows: [{ id: SUBJ_ID, name: '江苏银行', kind: 'entity' }] };
        }
        return { rows: [] };
      },
    };
    const res = await renameSubjectEntry(db, WS, SUBJ_ID, '江苏银行（新）', renameFn);
    expect(renameFn).toHaveBeenCalledWith(db, WS, SUBJ_ID, '江苏银行（新）');
    expect(res).toEqual({ id: SUBJ_ID, name: '江苏银行（新）' });
  });

  it('主体不存在或不属于当前工作区时返回 undefined（404）且不调用 renameEntry', async () => {
    const renameFn = vi.fn();
    const db: any = { async query() { return { rows: [] }; } };
    const res = await renameSubjectEntry(db, WS, SUBJ_ID, '新名', renameFn);
    expect(res).toBeUndefined();
    expect(renameFn).not.toHaveBeenCalled();
  });
});

describe('A3.3 人工操作：移领域（写 content_dashboard_config override）', () => {
  it('校验主体与目标领域后写入 kind=override 映射', async () => {
    const writes: any[] = [];
    const db: any = {
      async query(sql: string, params: any[] = []) {
        if (/FROM kernel_registry_entries/i.test(sql)) {
          return { rows: [{ id: SUBJ_ID, name: '江苏银行' }] };
        }
        if (/FROM content_dashboard_config/i.test(sql)) {
          return { rows: [{ external_id: 'fintech', data: { name: '金融科技' } }] };
        }
        if (/INSERT INTO content_dashboard_config/i.test(sql)) {
          writes.push(params);
          return { rows: [{ external_id: params[1], data: JSON.parse(params[2]), subject_id: params[3] }] };
        }
        return { rows: [] };
      },
    };
    const res = await moveSubjectToDomain(db, WS, SUBJ_ID, 'fintech');
    expect(res).toEqual({ subjectId: SUBJ_ID, subjectName: '江苏银行', domainId: 'fintech', domainName: '金融科技' });
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(WS);
    expect(writes[0][1]).toBe('江苏银行');
    expect(JSON.parse(writes[0][2])).toEqual({ domainId: 'fintech' });
    expect(writes[0][3]).toBe(SUBJ_ID);
  });

  it('目标领域不存在时返回 undefined（不写库）', async () => {
    const db: any = {
      async query(sql: string) {
        if (/FROM kernel_registry_entries/i.test(sql)) return { rows: [{ id: SUBJ_ID, name: '江苏银行' }] };
        return { rows: [] };
      },
    };
    expect(await moveSubjectToDomain(db, WS, SUBJ_ID, 'missing-domain')).toBeUndefined();
  });
});

describe('A3.3 人工操作：新建主体（走 kernel/registry createEntry）', () => {
  it('同名主体不存在时以 confirmed 创建 entity/subject', async () => {
    const createFn = vi.fn().mockResolvedValue({ id: SUBJ_ID, name: '长租公寓' });
    const matchFn = vi.fn().mockResolvedValue([]);
    const res = await createSubjectEntry({} as any, WS, '长租公寓', createFn, matchFn);
    expect(matchFn).toHaveBeenCalledWith({}, WS, { kind: 'entity', role: 'subject', name: '长租公寓' });
    expect(createFn).toHaveBeenCalledWith({}, WS, { kind: 'entity', role: 'subject', name: '长租公寓', state: 'confirmed' });
    expect(res).toEqual({ id: SUBJ_ID, name: '长租公寓' });
  });

  it('同名（含别名）confirmed 主体已存在时返回 undefined 且不创建', async () => {
    const createFn = vi.fn();
    const matchFn = vi.fn().mockResolvedValue([{ id: '99999999-9999-4999-8999-999999999999', name: '长租公寓' }]);
    const res = await createSubjectEntry({} as any, WS, '长租公寓', createFn, matchFn);
    expect(res).toBeUndefined();
    expect(createFn).not.toHaveBeenCalled();
  });
});
