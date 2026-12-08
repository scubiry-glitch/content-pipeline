import { z } from 'zod';
import type { Run } from './store.js';
import { assertCitations, fail, type Study } from './contracts.js';

const short = z.string().trim().min(1).max(180);
const refs = z.array(z.string().uuid()).min(1);
export const fullCover = z.object({
  metrics: z
    .array(z.object({ label: short, value: short, basis: short, evidenceId: z.string().uuid() }))
    .length(4),
});
export const fullChapter = z.object({
  title: short,
  paragraphs: z
    .array(z.object({ text: z.string().trim().min(20).max(750), evidenceIds: refs }))
    .min(2)
    .max(7),
  visual: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('table'),
      title: short,
      columns: z.array(short).min(2).max(4),
      rows: z.array(z.array(short).min(2).max(4)).min(2).max(6),
      evidenceIds: refs,
    }),
    z.object({
      kind: z.literal('mechanism'),
      title: short,
      steps: z.array(short).min(3).max(5),
      evidenceIds: refs,
    }),
    z.object({
      kind: z.literal('model'),
      title: short,
      formula: short,
      parameters: z.array(short).min(2).max(5),
      evidenceIds: refs,
    }),
    z.object({
      kind: z.literal('decision'),
      title: short,
      branches: z
        .array(z.object({ condition: short, action: short }))
        .min(2)
        .max(5),
      evidenceIds: refs,
    }),
  ]),
});
export type FullReport = {
  metrics: z.infer<typeof fullCover>['metrics'];
  chapters: z.infer<typeof fullChapter>[];
};
const plan = [
  ['决策问题', 'table'],
  ['证据与口径', 'table'],
  ['关键假设', 'mechanism'],
  ['机制传导', 'mechanism'],
  ['单位经济', 'model'],
  ['敏感性', 'model'],
  ['反方检验', 'decision'],
  ['基准情景', 'mechanism'],
  ['乐观与悲观情景', 'table'],
  ['行动选择', 'decision'],
  ['验证协议', 'decision'],
] as const;
type Ask = <S extends z.ZodTypeAny>(schema: S, instructions: string, data: unknown) => Promise<z.infer<S>>;
export async function expandFullReport(run: Run, study: Study, ask: Ask): Promise<FullReport> {
  const evidence = run.input.evidence ?? [],
    data = { study, evidence, scope: run.input.config.scope };
  const cover = await ask(
    fullCover,
    '为完整专题封面提取四个可追溯 KPI。输出 {metrics:[{label,value,basis,evidenceId}]}，保留数字口径和来源。',
    data,
  );
  assertCitations(
    cover.metrics.map((m) => m.evidenceId),
    evidence,
  );
  const chapters: FullReport['chapters'] = [];
  for (const [heading, kind] of plan) {
    const chapter = await ask(
      fullChapter,
      '撰写完整专题的指定单页章节，约 950–1100 个汉字，分 3–5 段，逐段引证。输出 {title,paragraphs:[{text,evidenceIds}],visual}。visual 含 kind,title,evidenceIds。table 另含 columns 和 rows 二维数组，mechanism 含 steps，model 含 formula 和 parameters，decision 含 branches:[{condition,action}]。不具备真实参数时给符号公式并说明缺口。',
      { ...data, heading, kind },
    );
    if (chapter.visual.kind !== kind) fail(422, '专题章节图型与研究框架不符');
    if (chapter.visual.kind === 'table') {
      const table = chapter.visual;
      if (table.rows.some((row) => row.length !== table.columns.length)) fail(422, '专题表格列数不齐');
    }
    assertCitations(
      [...chapter.paragraphs.flatMap((p) => p.evidenceIds), ...chapter.visual.evidenceIds],
      evidence,
    );
    chapters.push(chapter);
  }
  const paragraphs = chapters.flatMap((c) => c.paragraphs.map((p) => p.text));
  if (
    new Set(paragraphs).size !== paragraphs.length ||
    new Set(chapters.map((c) => c.title)).size !== chapters.length
  )
    fail(422, '完整专题包含重复章节或段落');
  if ((paragraphs.join('').match(/\p{Script=Han}/gu) ?? []).length < 10000)
    fail(422, '完整专题主文未达一万汉字');
  return { ...cover, chapters };
}
export function fullBody(
  report: FullReport,
  title: string,
  esc: (v: unknown) => string,
  cite: (ids: string[]) => string,
) {
  const cover =
    '<h1>' +
    esc(title) +
    '</h1><div class="stats">' +
    report.metrics
      .map(
        (m) =>
          '<div data-kpi><b>' +
          esc(m.value) +
          '</b><small>' +
          esc(m.label) +
          ' · ' +
          esc(m.basis) +
          ' ' +
          esc(cite([m.evidenceId])) +
          '</small></div>',
      )
      .join('') +
    '</div>';
  const pages = [
    cover,
    ...report.chapters.map((c) => {
      const v = c.visual;
      let graphic: string;
      if (v.kind === 'table')
        graphic =
          '<table><thead><tr>' +
          v.columns.map((k) => '<th>' + esc(k) + '</th>').join('') +
          '</tr></thead><tbody>' +
          v.rows
            .map((row) => '<tr>' + row.map((k) => '<td>' + esc(k) + '</td>').join('') + '</tr>')
            .join('') +
          '</tbody></table>';
      else if (v.kind === 'mechanism')
        graphic = '<ol class="flow">' + v.steps.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ol>';
      else if (v.kind === 'model')
        graphic =
          '<strong>' +
          esc(v.formula) +
          '</strong><ul>' +
          v.parameters.map((p) => '<li>' + esc(p) + '</li>').join('') +
          '</ul>';
      else
        graphic =
          '<dl>' +
          v.branches
            .map((b) => '<dt>' + esc(b.condition) + '</dt><dd>→ ' + esc(b.action) + '</dd>')
            .join('') +
          '</dl>';
      return (
        '<h2>' +
        esc(c.title) +
        '</h2>' +
        c.paragraphs
          .map((p) => '<p>' + esc(p.text) + ' <small>' + esc(cite(p.evidenceIds)) + '</small></p>')
          .join('') +
        '<figure class="topic-visual"><figcaption>' +
        esc(v.title) +
        ' ' +
        esc(cite(v.evidenceIds)) +
        '</figcaption>' +
        graphic +
        '</figure>'
      );
    }),
  ];
  return pages
    .map(
      (p, i) =>
        '<article class="page full"><main>' +
        p +
        '</main><footer>完整专题 · P.' +
        (i + 1) +
        '</footer></article>',
    )
    .join('');
}
