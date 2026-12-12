import { describe, it, expect } from 'vitest';
import { deriveUploadTitle } from '../../../src/modules/meeting-notes/ingest/uploadTitle.js';

describe('deriveUploadTitle —— 剥离飞书导出文件名的哈希前缀', () => {
  it('剥 16 位十六进制哈希 + 连字符前缀（会议档案占位 md）', () => {
    expect(deriveUploadTitle('2f22c1d03e2de6f3-20260701_银联青雁卡宠物卡交流会_原始转写.md')).toBe(
      '20260701_银联青雁卡宠物卡交流会_原始转写.md',
    );
  });

  it('剥哈希前缀（快速会议逐字稿，空格分隔）', () => {
    expect(deriveUploadTitle('66c158eb92ef7c06-20261125 赵一濛(千丈松)的快速会议.md')).toBe(
      '20261125 赵一濛(千丈松)的快速会议.md',
    );
  });

  it('无哈希前缀的文件名原样保留', () => {
    expect(deriveUploadTitle('2026-09-04 贵阳旅居业务模式与落地分工（v7）.md')).toBe(
      '2026-09-04 贵阳旅居业务模式与落地分工（v7）.md',
    );
  });

  it('16 位非十六进制字符不剥（避免误伤正常文件名）', () => {
    expect(deriveUploadTitle('meeting-notesxyz-2026-07-01.md')).toBe('meeting-notesxyz-2026-07-01.md');
  });

  it('16 位十六进制但后面不是连字符不剥', () => {
    expect(deriveUploadTitle('2f22c1d03e2de6f3_20260701.md')).toBe('2f22c1d03e2de6f3_20260701.md');
  });

  it('前后空白先修剪再判断', () => {
    expect(deriveUploadTitle('  2f22c1d03e2de6f3-20260701_银联.md  ')).toBe('20260701_银联.md');
  });

  it('剥完为空则保留原名', () => {
    expect(deriveUploadTitle('2f22c1d03e2de6f3-')).toBe('2f22c1d03e2de6f3-');
  });

  it('空串返回空串', () => {
    expect(deriveUploadTitle('')).toBe('');
  });
});
