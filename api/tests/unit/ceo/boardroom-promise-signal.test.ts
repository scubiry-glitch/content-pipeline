/**
 * G-B7：董事会厅 ④ 承诺面板收敛（P2）。
 * 现状两个问题：
 *   1. meta 写着「与塔台实时一致」——两侧口径不同（塔台有 7 天宽限、
 *      逾期只看有截止日的；这里没有宽限、也从不提逾期），这句话是假的。
 *   2. 面板把整个工作区的承诺都摊开，董事会厅最该先看到的「董事本人
 *      承担的那几条」淹没在几十条里。
 * 处理：后端按 ceo_directors 姓名标出 owner_is_director 并排在前面，
 * 面板显式统计「董事承担 M 条」并链接到塔台看逾期与责任分布；
 * 假表述删掉，改成真实分工说明。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => readFileSync(join(REPO, p), 'utf8');
const service = () => read('api/src/modules/ceo/rooms/boardroom/service.ts');
const promiseTable = () => read('webapp/src/apps/ceo/rooms/Boardroom/PromiseTable.tsx');
const index = () => read('webapp/src/apps/ceo/rooms/Boardroom/index.tsx');

describe('G-B7 · 董事承担的承诺可辨认且排在前面', () => {
  it('listPromises 用 ceo_directors 标出 owner_is_director', () => {
    const src = service();
    expect(src).toMatch(/owner_is_director/);
    expect(src).toMatch(/FROM ceo_directors/);
  });

  it('董事承担的排在前面，其余仍按截止日', () => {
    const src = service();
    expect(src).toMatch(/ORDER BY owner_is_director DESC[^`]*due_at NULLS LAST/);
  });

  it('返回董事承担的条数（全量，不是本页）', () => {
    const src = service();
    expect(src).toMatch(/director_owned_total/);
    expect(src).toMatch(/directorOwned/);
  });
});

describe('G-B7 · 不再声称与塔台实时一致', () => {
  it('service 注释不再写「实时一致」', () => {
    expect(service()).not.toMatch(/与塔台状态保持实时一致/);
  });

  it('面板 meta 说明分工而不是「一致」', () => {
    const src = index();
    expect(src).not.toMatch(/与塔台实时一致/);
    expect(src).toMatch(/逾期判定在塔台|塔台/);
  });
});

describe('G-B7 · 前端把董事子集与塔台入口摆出来', () => {
  it('PromiseTable 统计「董事承担」并标出董事行', () => {
    const src = promiseTable();
    expect(src).toMatch(/董事承担/);
    expect(src).toMatch(/owner_is_director/);
  });

  it('PromiseTable 有到塔台的链接', () => {
    const src = promiseTable();
    expect(src).toMatch(/ceoTowerLink/);
  });

  it('appLinks 提供 ceoTowerLink', () => {
    expect(read('webapp/src/shared/appLinks.ts')).toMatch(/export function ceoTowerLink/);
  });
});