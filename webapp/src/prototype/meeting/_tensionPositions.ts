import { momentBody, momentSpeaker } from './_atoms';
import { identifiableName } from '../../../../api/src/modules/meeting-notes/review/participantLane';

type Party = { id?: string; name?: string; ref?: string } | null;
const clean = (s: string) => s.normalize('NFKC').trim();
const escapeName = (s: string) => s.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&');

/** Each column needs an explicit attribution in the summary or a labelled moment. */
export function tensionPositions(summary: string, moments: string[], parties: [Party, Party]): [string, string] {
  const texts: [string, string] = ['', ''];
  const markers: Array<{ i: 0 | 1; start: number; body: number }> = [];
  const labels = parties.map(p => new Set([p?.id, p?.name, p?.ref].filter((s): s is string => !!s).map(clean)));
  const source = clean(summary);
  for (const i of [0, 1] as const) {
    const name = identifiableName(parties[i]?.name);
    if (!name || labels[1 - i].has(name) || /^(?:参会人\(待确认\)|待确认|\?)$/.test(name)) continue;
    const matcher = new RegExp('(?:^|[；;。\\n，,])\\s*' + escapeName(name) +
      '\\s*(?=[:：]|认为|指出|主张|提出|表示|坚持|倾向|建议|担忧|强调|反对|赞同|希望|要求|偏向|质疑|回应|解释)', 'gu');
    for (const match of source.matchAll(matcher)) {
      markers.push({ i, start: match.index!, body: match.index! + match[0].length });
    }
    for (const moment of moments) {
      const label = clean(momentSpeaker(moment)).replace(/\s*\(#t\d+\)\s*$/i,'').trim();
      if (!labels[i].has(label) || labels[1 - i].has(label)) continue;
      const body = momentBody(moment).trim();
      if (body) { texts[i] = body; break; }
    }
  }
  markers.sort((a,b) => a.start - b.start);
  for (const [k, marker] of markers.entries()) {
    if (texts[marker.i]) continue;
    const statement = source.slice(marker.body, markers[k+1]?.start).split(/[;；。！？\n]/u, 1)[0].replace(/^[:：]\s*/, '').trim();
    if (statement) texts[marker.i] = statement;
  }
  const quoteKey = (s: string) => clean(s).replace(/^转述[:：]\s*/u, '').replace(/[\s\p{P}]+/gu, '');
  if (texts[0] && quoteKey(texts[0]) === quoteKey(texts[1])) return ['', ''];
  return texts;
}
