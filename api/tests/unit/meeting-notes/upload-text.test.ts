import { describe, expect, it } from 'vitest';
import { textFromUploadBuffer } from '../../../src/modules/meeting-notes/ingest/routes.js';

describe('textFromUploadBuffer', () => {
  it('falls back to UTF-8 when a .docx-named upload is plain text', async () => {
    const buf = Buffer.from('会议记录甲方说明预算安排', 'utf8');
    await expect(textFromUploadBuffer(buf, '20260824_智见系统指标沟通会.docx')).resolves.toBe('会议记录甲方说明预算安排');
  });
  it('reads plain text uploads as UTF-8', async () => {
    const buf = Buffer.from(' 会议逐字稿内容 \n', 'utf8');
    await expect(textFromUploadBuffer(buf, '20261216_会议.txt')).resolves.toContain('会议逐字稿内容');
  });
});
