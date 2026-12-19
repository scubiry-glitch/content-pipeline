import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import type { SuggestDb } from '../../../src/modules/meeting-notes/scope/suggestRepository.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import { stageStatements } from './attribution.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Case = { 行动: string; 原话: string };
type Judge = (cases: Case[], mode: 'commission' | 'verify-role') => Promise<string[]>;
const roles = ['委', '收', '验', '供'] as const;
type Role = (typeof roles)[number];
export async function verifyRoles(cases: Case[], judge: Judge) {
  if (!cases.length) return [];
  const direct = await judge(cases, 'commission');
  const reverse = await judge(
    cases.map(({ 原话, 行动 }) => ({ 原话, 行动 })),
    'verify-role',
  );
  if (direct.length !== cases.length || reverse.length !== cases.length) throw Error('role count mismatch');
  return direct.map((code, i): Role | undefined => {
    if (!/^[ABCD]$/.test(code)) return;
    const role = roles['ABCD'.indexOf(code)];
    return 'SRQP'['ABCD'.indexOf(code)] === reverse[i] ? role : undefined;
  });
}

type Claim = {
  meeting: string;
  workspace: string;
  key: string;
  id: string;
  text: string;
  quote: string;
  agenda?: string;
  at?: string;
  turns?: number[];
};
export async function readAgendaClaims(db: SuggestDb, ws: string, ids: string[], includeVersion = false): Promise<Claim[]> {
  if (!ws || !ids.length) return [];
  const result = await db.query(
    `SELECT DISTINCT k.meeting_id::text AS meeting,k.workspace_id::text AS workspace,
 ${includeVersion ? `g.id::text AS agenda,k.anchor_turns AS turns,
 to_char(greatest(k.updated_at,k.created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,` : ''}
 k.id::text AS id,k.text,k.quote,'mn.'||n.node_type||':'||n.node_id::text AS key
 FROM mn_claims k JOIN assets a ON a.id=k.meeting_id::text AND a.workspace_id=$1
 JOIN mn_agenda_members c ON c.node_type='claim' AND c.node_id=k.id
 JOIN mn_agenda_items g ON g.id=c.agenda_item_id AND g.workspace_id=$1 AND g.meeting_id=k.meeting_id AND g.source='staged' AND g.run_id IS NOT DISTINCT FROM k.run_id
 JOIN mn_agenda_members n ON n.agenda_item_id=g.id AND n.node_type IN ('decision','commitment')
 WHERE k.workspace_id=$1 AND k.meeting_id::text=ANY($2::text[]) AND k.source='staged'
 AND k.origin IS DISTINCT FROM 'summary' AND k.summary_conflict IS NULL AND k.quote IS NOT NULL
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('internal','public')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY meeting,key,id`,
    [ws, ids],
  );
  return result.rows;
}
type Input = BusinessMeeting & { workspace: string };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (s: string) => norm(s).replace(/[\s。!?;，,]/gu, '');
const withdraw = /不再参与|不参与|不属于|不涉及|取消合作|终止合作|不归属|无关|未入选|已退出|不再负责/;
const context = /举例|比如|例如|参考|借鉴|备选|是否|尚未决定|只提及|未确定/;
type Evidence = {
  meeting: string;
  scope: string;
  key: string;
  statement: number;
  direct: boolean;
  claim?: string;
  terms: string[];
};
type Delivery = Evidence & { role: Role };
export type RoleResult = {
  links: Delivery[];
  stats: { cases: number; meetings: number; linkedClaims: number; verified: number; ambiguous: number };
};
export async function commissionRoles(
  ws: string,
  docs: Input[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  claims: Claim[],
  judge: Judge,
): Promise<RoleResult> {
  const dir = spokenDirectory(catalog, protectedNames);
  const parties = dir.parties.filter((p) => p.s.status === 'active');
  const strip = (s: string) => dir.labels.reduce((v, l) => v.replaceAll(l.n, ' '), s);
  const checks: { e: Evidence; data: Case }[] = [];
  const seen = new Set<string>();
  for (const d of docs) {
    if (!ws || d.workspace !== ws || !d.when || !d.text.trim()) continue;
    const raw = stageStatements(d);
    const actions = d.nodes.flatMap((n) =>
      n.key && n.sourceText && ['mn.commitment', 'mn.decision'].includes(n.kind)
        ? [{ key: n.key, text: norm(n.sourceText) }]
        : [],
    );
    if (!actions.length) continue;
    const focus = [d.title, ...d.goals].map(norm);
    const excluded = [...raw, ...focus, ...actions.map((t) => t.text)].filter((t) => withdraw.test(t));
    const candidates = parties.filter(
      (p) => !deny.has(d.id + ':' + p.s.id) && !excluded.some(p.locate) && p.locate(raw.join('。')),
    );
    const current = claims.filter(
      (c) => c.workspace === ws && c.meeting === d.id && c.quote && c.id && c.text,
    );
    for (const party of candidates) {
      const { s, locate } = party;
      const competing = (t: string) => dir.parties.some((o) => o.s.id !== s.id && o.locate(t));
      const mentions = raw.flatMap((t, statement) => {
        const found = locate(t);
        if (!found || context.test(t) || competing(t) || t.includes('青石公司')) return [];
        const from = Math.max(0, found.pos - 80);
        const text = t.slice(from, found.pos + found.name.length + 90);
        return [{ statement, text, masked: text.replaceAll(found.name, '青石公司'), plain: strip(text) }];
      });
      if (!mentions.length) continue;
      const focused = focus.some((t) => locate(t) && !competing(t) && !context.test(t));
      const options = actions
        .flatMap((a) => {
          if (
            context.test(a.text) ||
            withdraw.test(a.text) ||
            competing(a.text) ||
            a.text.includes('青石公司')
          )
            return [];
          const hit = locate(a.text);
          const masked = hit ? a.text.replaceAll(hit.name, '青石公司') : a.text;
          if (masked.length > 260) return [];
          const plain = strip(a.text);
          return mentions.flatMap((m) => {
            const terms = workTerms(plain, '_', m.plain);
            if (!terms.some((t) => t.length >= 3) && terms.length < 2) return [];
            const claim = current.find(
              (c) =>
                c.key === a.key &&
                locate(norm(c.text)) &&
                locate(norm(c.quote)) &&
                !context.test(norm(c.text)) &&
                !withdraw.test(norm(c.text)) &&
                compact(c.quote).length >= 6 &&
                compact(m.text).includes(compact(c.quote)) &&
                terms.some((w) => norm(c.text).includes(w) && norm(c.quote).includes(w)),
            );
            if (!hit && !claim && !focused) return [];
            const e = {
              meeting: d.id,
              scope: s.id,
              key: a.key,
              statement: m.statement,
              direct: !!hit,
              claim: claim?.id,
              terms,
            };
            return [{ e, data: { 行动: masked, 原话: m.masked } }];
          });
        })
        .sort(
          (a, b) =>
            Number(!!b.e.claim) - Number(!!a.e.claim) ||
            Number(b.e.direct) - Number(a.e.direct) ||
            b.e.terms.length - a.e.terms.length,
        );
      const used = new Set<string>();
      for (const option of options) {
        const k = JSON.stringify([d.id, s.id, option.data.原话]);
        if (seen.has(k) || used.has(option.data.行动)) continue;
        seen.add(k);
        used.add(option.data.行动);
        checks.push(option);
        if (used.size >= 3) break;
      }
    }
  }
  const results = await verifyRoles(
    checks.map((t) => t.data),
    judge,
  );
  const links: Delivery[] = [];
  for (const [i, t] of checks.entries()) {
    const role = results[i];
    if (role) links.push({ ...t.e, role });
  }
  const conflicts = new Set(
    links.filter((t) =>
      links.some(
        (o) => o.meeting === t.meeting && o.scope === t.scope && o.key === t.key && o.role !== t.role,
      ),
    ),
  );
  return {
    links: links.filter((l) => !conflicts.has(l)),
    stats: {
      cases: checks.length,
      meetings: new Set(checks.map((t) => t.e.meeting)).size,
      linkedClaims: checks.filter((t) => t.e.claim).length,
      verified: links.length - conflicts.size,
      ambiguous: conflicts.size,
    },
  };
}
