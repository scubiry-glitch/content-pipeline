import { describe, expect, it } from 'vitest';
import { archiveDocument, type ArchiveRecord } from '../../../src/modules/content-library/sources/archive/document.js';

const row: ArchiveRecord = {
  id: '00000000-0000-4000-8000-000000000001', sha256: '1'.repeat(64), text_sha256: '2'.repeat(64),
  title: '预算', original_filename: '预算.MD', extracted_text: '第一段。\n\n第二段。\n\n' + '正文'.repeat(3500),
  source_domain: '98wiki', source_channel: 'feishu', source_path: 'feishu/预算.MD',
  document_id: 'doc-one', document_date: '2026-11-21', signal_score: '3.20', signal_tier: 'mid',
  confidential: true, confidentiality_reasons: ['内部', '商密'], document_enrichment: { fiveW2H: { when: '11月' } },
  updated_at: '2026-12-01 01:02:03.123456+00',
};
describe('归档全文映射', () => {
  it('保留全文、段落出处、预计算结果与日期，mid 映射为 medium', () => {
    const doc = archiveDocument(row);
    expect(doc.text).toBe(row.extracted_text);
    expect(doc.points[1]).toMatchObject({ unit: 'paragraph', index: 2, text: '第二段。' });
    expect(doc).toMatchObject({ format: 'md', embedding: [], quality: null, confidentiality: 'secret', signalTier: 'medium',
      metadata: { archive: { documentDate: row.document_date, signalScore: 3.2, signalTier: 'mid',
        enrichment: row.document_enrichment, textSha256: row.text_sha256 } } });
  });
  it.each([
    [false, [], 'public'], [true, ['仅限'], 'internal'], [true, [], 'internal'],
    [false, ['客户名单'], 'secret'], [true, ['内部','薪酬'], 'secret'],
  ] as const)('映射密级 %s %j', (confidential, reasons, expected) => {
    expect(archiveDocument({ ...row, confidential, confidentiality_reasons: [...reasons] }).confidentiality).toBe(expected);
  });
  it.each([{ extracted_text: '  ' }, { original_filename: 'doc.zip' }, { sha256: 'broken' }])('拒绝不可导入数据 %j', change => {
    expect(() => archiveDocument({ ...row, ...change })).toThrow();
  });
});
