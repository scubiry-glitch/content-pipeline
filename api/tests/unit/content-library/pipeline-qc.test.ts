import { describe, expect, it } from 'vitest';
import { QC_DIMENSIONS, buildCard, evaluateDimension, scoreValue } from '../../../src/modules/content-library/qc/dimensions.js';

const dim = (key: string) => QC_DIMENSIONS.find((d) => d.key === key)!;
const ev = (key: string, raw: any) => evaluateDimension(dim(key), raw);

describe('评分曲线', () => {
  it('越高越好：ok 处 100、warn 处 60、两段线性、截断到 [0,100]', () => {
    const d = { direction: 'higher' as const, ok: 0.9, warn: 0.7 };
    expect(scoreValue(d, 0.95)).toEqual({ score: 100, status: 'ok' });
    expect(scoreValue(d, 0.8)).toEqual({ score: 80, status: 'warn' });
    expect(scoreValue(d, 0.7)).toEqual({ score: 60, status: 'warn' });
    expect(scoreValue(d, 0.6)).toEqual({ score: 40, status: 'fail' });
    expect(scoreValue(d, 0)).toEqual({ score: 0, status: 'fail' });
    expect(scoreValue(d, null)).toEqual({ score: null, status: 'na' });
  });
});

describe('7 个维度', () => {
  it('run_success 运行成功率', () => {
    expect(ev('run_success', { num: 95, den: 100 })).toMatchObject({ value: 0.95, status: 'ok', score: 100 });
    expect(ev('run_success', { num: 70, den: 100 })).toMatchObject({ status: 'fail' });
    expect(ev('run_success', { num: 0, den: 0 })).toMatchObject({ status: 'na', score: null });
  });

  it('freshness 数据新鲜度（小时，越低越好）', () => {
    expect(ev('freshness', { value: 12 })).toMatchObject({ status: 'ok', score: 100 });
    expect(ev('freshness', { value: 108 })).toMatchObject({ status: 'warn', score: 80 });
    expect(ev('freshness', { value: 500 })).toMatchObject({ status: 'fail' });
    expect(ev('freshness', { value: null })).toMatchObject({ status: 'na' });
  });

  it('relation_backlog 关系复核积压（越低越好）', () => {
    expect(ev('relation_backlog', { num: 56, den: 3743 })).toMatchObject({ status: 'ok' });
    expect(ev('relation_backlog', { num: 10, den: 100 })).toMatchObject({ status: 'warn', score: 80 });
    expect(ev('relation_backlog', { num: 30, den: 100 })).toMatchObject({ status: 'fail' });
  });

  it('relation_evidence 关系证据覆盖', () => {
    expect(ev('relation_evidence', { num: 9, den: 10 })).toMatchObject({ status: 'ok' });
    expect(ev('relation_evidence', { num: 6, den: 10 })).toMatchObject({ status: 'warn' });
    expect(ev('relation_evidence', { num: 1, den: 10 })).toMatchObject({ status: 'fail' });
  });

  it('commitment_clarity 承诺状态明确率', () => {
    expect(ev('commitment_clarity', { num: 1345, den: 1345 })).toMatchObject({ status: 'ok', score: 100 });
    expect(ev('commitment_clarity', { num: 8, den: 10 })).toMatchObject({ status: 'warn', score: 80 });
  });

  it('storyline_integrity 故事线引用完整性（0 为满分）', () => {
    expect(ev('storyline_integrity', { num: 0, den: 1021 })).toMatchObject({ status: 'ok', score: 100 });
    expect(ev('storyline_integrity', { num: 1, den: 100 })).toMatchObject({ status: 'warn', score: 80 });
    expect(ev('storyline_integrity', { num: 10, den: 100 })).toMatchObject({ status: 'fail', score: 0 });
  });

  it('document_structuring 文档结构化覆盖', () => {
    expect(ev('document_structuring', { num: 7, den: 10 })).toMatchObject({ status: 'ok' });
    expect(ev('document_structuring', { num: 45, den: 100 })).toMatchObject({ status: 'warn', score: 80 });
    expect(ev('document_structuring', { num: 1, den: 100 })).toMatchObject({ status: 'fail' });
  });
});

describe('2026-12-08 新增维度（让 QC 不再给假绿灯）', () => {
  it('commitment_overdue 承诺逾期率（越低越好）', () => {
    expect(ev('commitment_overdue', { num: 3, den: 100 })).toMatchObject({ status: 'ok' });
    expect(ev('commitment_overdue', { num: 10, den: 100 })).toMatchObject({ status: 'warn', score: 80 });
    expect(ev('commitment_overdue', { num: 210, den: 1000 })).toMatchObject({ status: 'fail' });
  });

  it('commitment_unowned 承诺无负责人比例（越低越好）', () => {
    expect(ev('commitment_unowned', { num: 5, den: 100 })).toMatchObject({ status: 'ok' });
    expect(ev('commitment_unowned', { num: 449, den: 1788 })).toMatchObject({ status: 'fail' });
  });

  it('mention_backlog L0 人名待解析积压（越低越好）', () => {
    expect(ev('mention_backlog', { num: 10, den: 100 })).toMatchObject({ status: 'ok' });
    expect(ev('mention_backlog', { num: 279, den: 299 })).toMatchObject({ status: 'fail' });
  });

  it('ceo_room_freshness CEO 房间生成项新鲜度（小时，越低越好）', () => {
    const d = QC_DIMENSIONS.find((x) => x.key === 'ceo_room_freshness')!;
    expect(d.app).toBe('app3');
    expect(ev('ceo_room_freshness', { value: 24 })).toMatchObject({ status: 'ok' });
    expect(ev('ceo_room_freshness', { value: 200 })).toMatchObject({ status: 'warn' });
    expect(ev('ceo_room_freshness', { value: 5000 })).toMatchObject({ status: 'fail' });
  });

  it('commitment_clarity 的描述说明「已过期仍显示进行中」不算明确', () => {
    expect(QC_DIMENSIONS.find((x) => x.key === 'commitment_clarity')!.describe).toMatch(/已过截止日仍为 on_track/);
  });
});

describe('体检卡', () => {
  it('总分取有数据维度的均分，总状态取最差，全 na 为 na', () => {
    const card = buildCard({
      run_success: { num: 95, den: 100 },
      freshness: { value: 108 },
      relation_backlog: { num: 0, den: 0 },
    });
    expect(card.dimensions).toHaveLength(11);
    expect(card.overall).toBe(90);
    expect(card.status).toBe('warn');
    expect(buildCard({})).toMatchObject({ overall: null, status: 'na' });
  });
});
