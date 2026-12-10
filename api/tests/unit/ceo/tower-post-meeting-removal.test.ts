/**
 * G-T5：会后判断移出 Tower（D-T2）。
 * 「会后 10 分钟卡」读的是 mn_judgments（会议判断），不是承诺，却挂在塔台首屏；
 * 塔台只回答「谁欠谁什么、卡在哪」。面板删除，接口保留（Boardroom rebuttal 同源）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

describe('G-T5 会后判断移出 Tower', () => {
  it('Tower 首屏不再请求 /tower/post-meeting', () => {
    const src = read('webapp/src/apps/ceo/rooms/Tower/index.tsx');
    expect(src).not.toContain('post-meeting');
    expect(src).not.toContain('PostMeeting');
  });

  it('接口保留：/post-meeting 与 getPostMeeting 仍注册（给 Boardroom rebuttal 用）', () => {
    expect(read('api/src/modules/ceo/rooms/tower/router.ts')).toContain("'/post-meeting'");
    expect(read('api/src/modules/ceo/rooms/tower/service.ts')).toContain('export async function getPostMeeting');
  });
});