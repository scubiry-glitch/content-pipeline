// 归档导入的资产 ID 必须是纯 UUID（会议分析契约）。
//
// 背景（2026-12-12）：归档导入曾用 'archive_' + randomUUID() 作为资产 ID，导致
// meeting-notes 模块无法分析这些资产 —— mn_runs.scope_id / mn_commitments.meeting_id
// 都是 uuid 列，staged 全链路按 assets.id（文本）定位会议。前缀让 12-11 之后
// 公共事务线的 3 篇会议永远无法入队分析（scope 被静默置空）。
// 出处信息由 metadata.archive 完整承载，ID 前缀是冗余的。
import { describe, expect, it } from 'vitest';
import { archiveDocument, newArchiveAssetId, DEFAULT_SECRET_REASONS } from '../../../src/modules/content-library/sources/archive/document.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeRow(overrides: Partial<Parameters<typeof archiveDocument>[0]> = {}) {
  return {
    id: 'row-1',
    sha256: 'a'.repeat(64),
    text_sha256: 'b'.repeat(64),
    title: '测试会议纪要',
    original_filename: 'meeting.txt',
    extracted_text: '正文内容',
    source_domain: 'public-affairs' as const,
    source_channel: 'feishu',
    source_path: '/Weekly/meeting.txt',
    document_id: 'doc-1',
    document_date: '2026-12-11',
    signal_score: '3.20',
    signal_tier: 'mid' as const,
    confidential: false,
    confidentiality_reasons: null,
    document_enrichment: null,
    updated_at: '2026-12-11T00:00:00Z',
    ...overrides,
  };
}

describe('归档导入资产 ID 契约（必须是纯 UUID）', () => {
  it('newArchiveAssetId 返回纯 UUID', () => {
    expect(newArchiveAssetId()).toMatch(UUID_RE);
  });

  it('archiveDocument 产出的文档 id 是纯 UUID，不带 archive_ 前缀', () => {
    const doc = archiveDocument(makeRow(), DEFAULT_SECRET_REASONS);
    expect(doc.id).toMatch(UUID_RE);
    expect(doc.id.startsWith('archive_')).toBe(false);
  });

  it('出处信息仍完整保留在 metadata.archive', () => {
    const doc = archiveDocument(makeRow(), DEFAULT_SECRET_REASONS);
    expect(doc.metadata?.archive).toMatchObject({ rawRecordId: 'row-1', documentId: 'doc-1', sourceDomain: 'public-affairs' });
  });
});
