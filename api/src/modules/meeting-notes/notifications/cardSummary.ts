/** A bounded preview of already-persisted analysis; never includes transcript or extra generation. */
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
function short(v: unknown, limit: number): string {
  if (typeof v !== 'string') return '';
  const chars = [...v.replace(/\s+/gu, ' ').trim()];
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : chars.join('');
}
function rich(v: string): string {
  return v.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
    .replace(/[\\`*_{}\[\]()!#|~]/gu, '\\$&');
}
const markdown = (content: string) => ({ tag: 'markdown', content, text_size: 'normal' });
function pair(items: Array<{ label: string; text: string }>) {
  return { tag: 'column_set', horizontal_spacing: '16px', columns: items.map(item => ({
    tag: 'column', width: 'weighted', weight: 1, elements: [markdown(`**${item.label}**\n${rich(item.text)}`)],
  })) };
}
export function cardSummaryElements(raw: unknown, gate: unknown): Record<string, unknown>[] {
  const analysis = record(raw), summary = record(analysis.summary), scqa = record(summary.scqa);
  const elements: Record<string, unknown>[] = [];
  const tldr = short(summary.tldr, 110) || short(summary.decision, 110);
  if (tldr) elements.push(markdown('**一句话结论**\n> ' + rich(tldr)));
  const story = [
    { label: 'S · 背景', text: short(scqa.situation, 80) },
    { label: 'C · 阻碍', text: short(scqa.complication, 80) },
    { label: 'Q · 关键问题', text: short(scqa.question, 80) },
    { label: 'A · 回应', text: short(scqa.answer, 110) },
  ].filter(item => item.text);
  if (story.length) {
    elements.push({ tag: 'hr' }, markdown('**会议脉络 · SCQA**'));
    for (let i = 0; i < story.length; i += 2) elements.push(pair(story.slice(i, i + 2)));
  }
  const verified = record(record(record(gate).checks).tensions).state === 'passed';
  const tensions = (Array.isArray(analysis.tension) ? analysis.tension : []).map(record).flatMap(t => {
    const topic = short(t.topic, 36), detail = short(t.summary, 100) || short(t.conflict, 100);
    return topic && detail ? [{ topic, detail, pending: !verified || t.inferred === true }] : [];
  }).slice(0, 2);
  if (tensions.length) elements.push({ tag: 'hr' }, markdown('**张力线索**\n' + tensions.map((t, i) =>
    `${i + 1}. **${rich(t.topic)}**${t.pending ? ' · 待核对' : ''}\n${rich(t.detail)}`).join('\n\n')));
  return elements;
}
