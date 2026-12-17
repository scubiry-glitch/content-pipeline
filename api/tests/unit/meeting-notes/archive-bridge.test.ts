import { describe, expect, it } from 'vitest';
import { bodyHash, isMeetingOriginal } from '../../../src/modules/meeting-notes/ingest/archiveBridge.js';
describe('meeting archive bridge', () => {
  it('recognizes meeting originals while excluding page fragments and unrelated documents', () => {
    expect(isMeetingOriginal('会议纪要.docx')).toBe(true);
    expect(isMeetingOriginal('会议讲话_第23页.jpg')).toBe(false);
    expect(isMeetingOriginal('年度预算.pdf')).toBe(false);
    expect(isMeetingOriginal('会议目录.md')).toBe(false);
    expect(isMeetingOriginal('20261216_产品迭代与能力建设会-文字记录.md')).toBe(true);
    expect(isMeetingOriginal('20261203_可信数据空间提报资料沟通会.md')).toBe(true);
    expect(isMeetingOriginal('20261113_贵阳旅居例会.md')).toBe(true);
  });
  it('deduplicates whitespace changes without conflating distinct text', () => {
    expect(bodyHash('甲\n乙')).toBe(bodyHash('甲 乙'));
    expect(bodyHash('甲乙')).not.toBe(bodyHash('甲丙'));
  });
});

import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { auditMeetingOriginals } from '../../../src/modules/meeting-notes/ingest/archiveBridge.js';
it('falls back to UTF-8 text when a .docx-named original is plain text', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'meeting-bridge-docx-'));
  const target = await mkdtemp(path.join(tmpdir(), 'meeting-target-docx-'));
  try {
    await writeFile(path.join(root, '20261201_沟通会.docx'), '会议记录甲方说明预算安排乙方确认交付日期'.repeat(20), 'utf8');
    const result = await auditMeetingOriginals({ domain: 'public-affairs', root, target, meetings: [], extracted: new Map<string,string>(), extractor: '/unused', apply: true });
    expect(result[0]?.state).toBe('copied');
  } finally { await rm(root, { recursive: true }); await rm(target, { recursive: true }); }
});
it('copies one original, reuses existing analysis, and retries idempotently', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'meeting-bridge-'));
  const target = await mkdtemp(path.join(tmpdir(), 'meeting-target-'));
  const original = '采购会议甲方讨论预算乙方讨论工期'.repeat(100);
  const known = '既有会议双方讨论资源配置'.repeat(100);
  try {
    await writeFile(path.join(root, '20261201_采购会议.md'), original);
    await writeFile(path.join(root, '20261202_既有会议.md'), known);
    const input = { domain: '98wiki', root, target, meetings: [{ id: 'known', content: known }], extracted: new Map<string,string>(), extractor: '/unused', apply: true };
    const first = await auditMeetingOriginals(input);
    expect(first.filter(e => e.state === 'copied')).toHaveLength(1);
    expect(first.find(e => e.meetingId === 'known')?.state).toBe('existing');
    expect(await readFile(first.find(e => e.state === 'copied')!.target!, 'utf8')).toBe(original);
    const second = await auditMeetingOriginals(input);
    expect(second.filter(e => e.state === 'copied')).toHaveLength(0);
    expect(second.filter(e => e.state === 'already_copied')).toHaveLength(1);
  } finally { await rm(root, { recursive: true }); await rm(target, { recursive: true }); }
});
