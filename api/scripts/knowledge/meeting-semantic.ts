// Run from api/. The encoder receives only local text, never a connection or credentials.
import { factDecision, readProjectFacts } from '../../src/modules/meeting-notes/scope/projectFacts.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { titleAuditSample } from './meeting-history.js';
import { encodeLocal } from './localEncoder.js';
import { semanticProject } from '../../src/modules/meeting-notes/scope/projectSemantics.js';
import { planTags } from '../../src/modules/meeting-notes/scope/autoScope.js';
import { readGrowthInputs } from '../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { readProjectHistory } from '../../src/modules/meeting-notes/scope/projectHeading.js';
import { readProjectAgendas } from '../../src/modules/meeting-notes/scope/projectAgenda.js';

const fingerprint = (s: string) => createHash('sha256').update(s.replace(/\s+/g, '')).digest('hex');
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

export async function audit(db: Client, ws: string, modelRoot: string, exclude = new Set<string>()) {
  if ((await db.query("select current_setting('transaction_read_only')='on' as safe")).rows[0]?.safe !== true)
    throw Error('read-only required');
  const { meetings } = await readGrowthInputs(db, ws, null);
  const history = await readProjectHistory(db, ws);
  const scopes = (
    await db.query(
      "select id,kind,status,name,description from mn_scopes where workspace_id=$1 and kind in ('project','client')",
      [ws],
    )
  ).rows;
  const active = scopes.filter((s) => s.status === 'active' && s.kind === 'project');
  const valid = meetings.filter(
    (m) =>
      m.date &&
      m.ingestedAt &&
      m.text.trim() &&
      !exclude.has(fingerprint(m.text)) &&
      history.some((h) => h.meetingId === m.id && active.some((p) => p.id === h.scopeId)),
  );
  const unique = [...new Map(valid.map((m) => [fingerprint(m.text), m])).values()];
  const first = titleAuditSample(
    unique.map((m) => m.id),
    history,
  );
  const second = titleAuditSample(
    unique.filter((m) => !first.has(m.id)).map((m) => m.id),
    history,
  );
  const third = titleAuditSample(
    unique.filter((m) => !first.has(m.id) && !second.has(m.id)).map((m) => m.id),
    history,
  );
  const held = new Set([...first, ...second, ...third]);
  const agendas = await readProjectAgendas(db, ws, meetings);
  const excluded = (
    await db.query("select meeting_id,scope_id from mn_scope_suggestions where workspace_id=$1 and state='rejected'", [
      ws,
    ])
  ).rows;
  if ((await db.query("select to_regclass('mn_scope_tag_events') is not null as ready")).rows[0].ready)
    excluded.push(
      ...(
        await db.query(
          "select meeting_id,scope_id from mn_scope_tag_events where workspace_id=$1 and event='excluded'",
          [ws],
        )
      ).rows,
    );
  const blocked = (
    await db.query(
      "select name,role from kernel_registry_entries where workspace_id=$1 and kind='scope' and state in ('rejected','merged')",
      [ws],
    )
  ).rows;
  const allow = (id: string, t: ReturnType<typeof planTags>[number]) =>
    !excluded.some((r) => r.meeting_id === id && r.scope_id === t.id) &&
    !blocked.some((b) => b.role === t.kind && norm(b.name) === norm(t.name));
  const facts = await readProjectFacts(
    db,
    ws,
    unique.map((m) => m.id),
  );
  // Keep separate passages for voting. Each node occurs in only one passage.
  const passages = unique.map((m) => {
    const texts = facts.get(m.id)?.texts ?? [];
    const groups = Array.from({ length: Math.min(6, texts.length) }, () => [] as string[]);
    texts.forEach((text, i) => groups[i % groups.length].push(text));
    return groups.map((g) => g.join('。'));
  });
  const vectors = await encodeLocal(modelRoot, [
    ...unique.map((m) => m.text),
    ...active.map((s) => s.name + ' ' + (s.description ?? '')),
    ...passages.flat(),
  ]);
  const docs = unique.map((m, i) => ({
    id: m.id,
    workspace: ws,
    when: m.ingestedAt!,
    parts: vectors[i],
    fingerprint: fingerprint(m.text),
  }));
  const examples = docs.flatMap((m) =>
    held.has(m.id) ? [] : history.filter((h) => h.meetingId === m.id).map((h) => ({ ...m, ...h })),
  );
  let offset = unique.length + active.length;
  const structured = docs.map((doc, i) => {
    const parts = passages[i].map(() => vectors[offset++][0]).filter(Boolean);
    return { ...doc, parts };
  });
  const structuredHistory = structured.flatMap((m) =>
    held.has(m.id) ? [] : history.filter((h) => h.meetingId === m.id).map((h) => ({ ...m, ...h })),
  );
  const tally = () => ({
    total: 0,
    covered: 0,
    hit: 0,
    stagedHit: 0,
    wrong: 0,
    abstain: 0,
  });
  async function evaluate(sample: Set<string>) {
    const baseline = tally(),
      semantic = tally(),
      structuredOnly = tally(),
      combined = tally();
    let structuredFirst = 0,
      combinedFirst = 0,
      withFacts = 0,
      withStaged = 0,
      withLinks = 0;
    let vectorOnlyFirst = 0,
      retrieved = 0,
      noPrior = 0;
    for (const target of docs.filter((m) => sample.has(m.id))) {
      const m = unique.find((x) => x.id === target.id)!;
      const profiles = active.map((s, i) => ({
        id: s.id,
        workspace: ws,
        vector: vectors[unique.length + i][0] ?? [],
        mentions: norm(s.name).length >= 2 ? norm(m.text).split(norm(s.name)).length - 1 : 0,
      }));
      const prediction = semanticProject(
        target,
        examples,
        active.map((p) => p.id),
        profiles,
      );
      const ref = history.find((h) => h.meetingId === m.id)!.scopeId;
      if (prediction?.scopeId === ref) retrieved++;
      const vectorOnly = semanticProject(
        target,
        examples,
        active.map((p) => p.id),
        profiles.map((p) => ({ ...p, mentions: 0 })),
      );
      if (vectorOnly?.scopeId === ref) vectorOnlyFirst++;
      const factTarget = structured.find((d) => d.id === m.id)!;
      if (factTarget.parts.length) withFacts++;
      if (facts.get(m.id)?.staged) withStaged++;
      const linkedRows = examples.filter(
        (h) =>
          active.some((s) => s.id === h.scopeId) &&
          h.boundAt &&
          h.boundAt < target.when &&
          h.when &&
          h.when < target.when &&
          facts.get(m.id)?.links.has(h.id),
      );
      const linked = [...new Set(linkedRows.map((h) => h.id))].flatMap((id) => {
        const scopes = new Set(linkedRows.filter((h) => h.id === id).map((h) => h.scopeId));
        return scopes.size === 1 ? [...scopes] : [];
      });
      if (linked.length) withLinks++;
      const rawFact = factTarget.parts.length
        ? semanticProject(
            factTarget,
            structuredHistory,
            active.map((p) => p.id),
            profiles,
          )
        : undefined;
      const fact = rawFact && factDecision(rawFact, linked);
      if (fact?.scopeId === ref) structuredFirst++;
      // Do not count a transcript and its own extraction as independent sources.
      let blended = fact ?? prediction;
      if (prediction && fact) {
        if (prediction.scopeId === fact.scopeId) {
          blended = factDecision(fact.action === 'bind' ? fact : prediction, linked);
        } else {
          blended = { ...fact, action: 'review' };
        }
      }
      if (blended?.scopeId === ref) combinedFirst++;
      const allowedIds = new Set(
        meetings
          .filter((x) => x.ingestedAt && x.ingestedAt < target.when && !exclude.has(fingerprint(x.text)))
          .map((x) => x.id),
      );
      const prior = history.filter(
        (h) => allowedIds.has(h.meetingId) && !held.has(h.meetingId) && h.boundAt && h.boundAt < target.when,
      );
      if (!prior.some((h) => h.scopeId === ref)) noPrior++;
      allowedIds.add(m.id);
      const growth = await readGrowthInputs(db, ws, null, allowedIds);
      for (const [result, choice] of [
        [baseline, undefined],
        [semantic, prediction],
        [structuredOnly, fact],
        [combined, blended],
      ] as const) {
        const tags = planTags(
          growth.meetings,
          growth.profiles,
          scopes,
          prior,
          agendas,
          result !== baseline ? new Map([[m.id, choice]]) : undefined,
        ).filter((t) => t.meetings.includes(m.id) && allow(m.id, t));
        result.total++;
        if (tags.length) result.covered++;
        const selected = tags.filter((t) => t.kind === 'project');
        if (!selected.length) result.abstain++;
        else if (selected.length === 1 && selected[0].id === ref) {
          result.hit++;
          if (facts.get(m.id)?.staged) result.stagedHit++;
        } else result.wrong++;
      }
    }
    return {
      baseline,
      semantic,
      structuredOnly,
      combined,
      retrieved,
      structuredFirst,
      combinedFirst,
      withFacts,
      withStaged,
      withLinks,
      vectorOnlyFirst,
      noPrior,
    };
  }
  return {
    diagnostic: await evaluate(first),
    previous: await evaluate(second),
    holdout: await evaluate(third),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const [file, ws, root, excludedWs] = args.filter(arg => !arg.startsWith('--'));
  if (!file || !ws || !root) throw Error('arguments');
  const e = parse(readFileSync(file));
  if (!e.DB_HOST || !e.DB_USER || !e.DB_NAME || !e.DB_PORT || e.DB_PASSWORD === undefined)
    throw Error('database settings');
  const db = new Client({
    host: e.DB_HOST,
    user: e.DB_USER,
    database: e.DB_NAME,
    port: Number(e.DB_PORT),
    password: e.DB_PASSWORD,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000',
  });
  try {
    await db.connect();
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const dialogue=args.find(a=>a.startsWith('--dialogue-model='))?.slice('--dialogue-model='.length);
    if(args.some(a=>a.startsWith('--dialogue-model='))&&!dialogue)throw Error('dialogue requires a local model');
    const formation=args.find(a=>a.startsWith('--formation-model='))?.slice('--formation-model='.length);
    if(args.some(a=>a.startsWith('--formation-model='))&&!formation)throw Error('formation requires a local model');
    const forecast = args.find(a=>a.startsWith('--work-forecast='))?.slice('--work-forecast='.length);
    if (args.some(a=>a.startsWith('--work-forecast=')) && (!forecast || !args.includes('--validate'))) throw Error('work forecast requires validation and local model');
    const trials = new Map([
      ['--model-directory', 'directory'],
      ['--model-check', 'directory-check'],
      ['--name-check', 'name-check'],
      ['--stage-recall', 'stage-recall'],
      ['--work-cases', 'work-cases'],
      ['--work-review', 'work-review'],
      ['--project-ledger', 'project-ledger'],
      ['--party-ledger', 'party-ledger'],
      ['--obligations', 'obligations'],
      ['--mandate-proof', 'mandate-proof'],
      ['--captured', 'captured'],
      ['--evolution', 'evolution'],
      ['--parallel-actions', 'parallel-actions'],
      ['--intake', 'intake'],
      ['--snapshot-work', 'snapshot-work'],
      ['--work-transition', 'work-transition'],
      ['--business-memory', 'business-memory'],
      ['--memory-trial', 'memory-trial'],
      ['--memory-search', 'memory-search'],
      ['--memory-budget', 'memory-budget'],
      ['--memory-prediction', 'memory-prediction'],
      ['--open-recall', 'open-recall'],
      ['--commission-contrast', 'commission-contrast'],
      ['--relation-history', 'relation-history'],
      ['--clarify', 'clarify'],
      ['--feedback-free', 'feedback-free'],
      ['--unseen', 'unseen'],
      ['--original-clients', 'original-clients'],
      ['--material-link', 'material-link'],
      ['--action-control', 'action-control'],
      ['--assignment-control', 'assignment-control'],
      ['--followup', 'followup'],
      ['--witness-transfer', 'witness-transfer'],
      ['--reference-sources', 'reference-sources'],
      ['--activity-replay', 'activity-replay'],
      ['--activity-memory', 'activity-memory'],
      ['--project-recall', 'project-recall'],
      ['--project-residual', 'project-residual'],
      ['--project-language', 'project-language'],
      ['--project-witnesses', 'project-witnesses'],
      ['--branch-subjects', 'branch-subjects'],
      ['--intake-retrieval', 'intake-retrieval'],
      ['--conditional-ranking', 'conditional-ranking'],
      ['--work-cohorts', 'work-cohorts'],
      ['--dialogue-paths', 'dialogue-paths'],
      ['--masked-subjects', 'masked-subjects'],
      ['--stage-participation', 'stage-participation'],
      ['--emerging-names', 'emerging-names'],
      ['--fact-roles', 'fact-roles'],
      ['--role-evidence', 'role-evidence'],
      ['--story-logic', 'story-logic'],
    ] as const);
    const trial = [...trials].find(([flag]) => args.includes(flag))?.[1];
    const memory = args.filter(a => a.startsWith('--memory-model=')).map(a => a.slice('--memory-model='.length));
    const needsReader = trial === 'activity-memory' || trial === 'activity-replay' || trial === 'memory-trial' || trial === 'memory-search' || trial === 'memory-prediction';
    if (needsReader ? memory.length !== 1 || !memory[0] :
        memory.length > 0 && (trial !== 'memory-budget' || memory.length !== 1 || !memory[0]))
      throw Error('memory trial requires one local memory model');
    const peer = args.filter(a => a.startsWith('--fact-peer=')).map(a => a.slice('--fact-peer='.length));
    if (peer.length && (trial !== 'fact-roles' || peer.length !== 1 || !peer[0] || peer[0] === root))
      throw Error('fact peer requires fact roles and a different local encoder');
    if (trial && !args.includes('--validate')) throw Error('historical replay requires validation');
    const stack = args.includes('--scope-stack');
    const archive = args.includes('--work-archive');
    const search = args.includes('--decision-search');
    const intent = args.includes('--decision-intent');
    const transfer = args.includes('--source-transfer');
    const pairs = args.includes('--party-pairs');
    const evidence = args.includes('--evidence-study');
    const modes = args.filter(a => [...trials.keys()].some(flag => flag === a) || a === '--scope-stack' || a === '--work-archive' || a === '--decision-search' || a === '--decision-intent' || a === '--source-transfer' || a === '--party-pairs' || a.startsWith('--work-forecast=') || a === '--evidence-study' || a === '--turn-recovery' || a === '--project-charters' || a === '--responsibility' || a === '--project-affinity' || a === '--dialogue-reach' || a.startsWith('--dialogue-model=') || a.startsWith('--formation-model=') || a === '--contrast-check' || a === '--catalog-arrival' || a === '--judge' || a === '--methods' || a === '--three-pass' || a === '--project-neighbors' || /^--(speech|role|delivery|brief)-model=/.test(a));
    const attribution=args.find(a=>a.startsWith('--attribution-model='))?.slice('--attribution-model='.length);
    if(args.some(a=>a.startsWith('--attribution-model='))&&(!attribution||!modes.some(m=>m.startsWith('--speech-model=')))) throw Error('attribution requires speech baseline and offline model');
    if(args.includes('--project-contrast')&&!args.includes('--project-forest'))throw Error('contrast requires project forest');
    if(args.includes('--project-forest')&&!args.includes('--action-sources'))throw Error('project forest requires action sources');
    if(args.includes('--action-sources')&&!args.includes('--project-worklines'))throw Error('action sources require full worklines');
    if(args.includes('--project-dossiers')&&!args.includes('--commission-roles'))throw Error('project dossiers require commission roles');
    if(args.includes('--project-timeline')&&(!args.includes('--project-worklines')||!args.includes('--project-cards')))throw Error('timeline requires full worklines');
    if(args.includes('--project-boundaries')&&(!args.includes('--project-worklines')||!args.includes('--project-cards')))throw Error('boundaries require full worklines');
    if(args.includes('--project-progress')&&(!args.includes('--project-worklines')||!args.includes('--project-cards')))throw Error('progress requires full worklines');
    if(args.includes('--client-hierarchy')&&!args.includes('--commission-roles')&&!args.includes('--project-neighbors'))throw Error('client hierarchy requires commission roles or neighbors');
    if(args.includes('--commission-roles')&&(!args.includes('--project-worklines')||!args.includes('--project-cards')))throw Error('commission roles require full worklines');
    if(args.includes('--project-worklines')&&!args.includes('--project-definitions')&&!args.includes('--project-neighbors'))throw Error('worklines require project definitions or neighbors');
    if(args.includes('--project-definitions')&&!args.includes('--project-cards'))throw Error('definitions require project cards');
    const excludes=args.filter(a=>a.startsWith('--exclude-workspace=')).map(a=>a.slice('--exclude-workspace='.length));
    if(excludes.length&&((!trial&&!stack&&!archive&&!search&&!intent&&!transfer&&!pairs&&!forecast&&!evidence&&!args.includes('--turn-recovery')&&!args.includes('--project-charters')&&!args.includes('--responsibility')&&!args.includes('--project-affinity')&&!args.includes('--dialogue-reach')&&!dialogue&&!formation&&!args.includes('--contrast-check')&&!args.includes('--catalog-arrival')&&!args.includes('--project-definitions')&&!args.includes('--project-neighbors'))||excludes.some(id=>!id)))throw Error('additional exclusions require project definitions or neighbors');
    if(args.includes('--project-cards') && (!modes.some(m=>m.startsWith('--speech-model='))||attribution))throw Error('project cards require speech baseline');
    const brief = modes.find(a => a.startsWith('--brief-model='));
    const speech = modes.find(a => a.startsWith('--speech-model='));
    const delivery = modes.find(a => a.startsWith('--delivery-model='));
    if (modes.length > 1 || modes.some(a => a.endsWith('-model=')))
      throw Error('expected exactly one offline evaluation mode');
    if (trial || stack || archive || search || intent || transfer || pairs || forecast || evidence || args.includes('--turn-recovery') || args.includes('--project-charters') || args.includes('--responsibility') || args.includes('--project-affinity') || args.includes('--dialogue-reach') || dialogue || formation || args.includes('--contrast-check') || args.includes('--catalog-arrival') || args.includes('--project-neighbors') || args.includes('--three-pass') || args.includes('--methods') || brief || speech || delivery || ['--business','--judge','--profiles','--subject-facts','--continuity','--discovery'].some(flag => args.includes(flag))) {
      const { auditBusiness } = await import('./meeting-business.js');
      const result = await auditBusiness(
        db, ws, [...(excludedWs?[excludedWs]:[]),...excludes], args.includes('--validate'), root, args.includes('--judge'), args.includes('--profiles'),
        args.includes('--subject-facts'), args.includes('--continuity'), args.includes('--discovery'),
        args.find(a => a.startsWith('--role-model='))?.slice('--role-model='.length),
        delivery?.slice('--delivery-model='.length),
        speech?.slice('--speech-model='.length),
        brief?.slice('--brief-model='.length),
        trial ?? (stack ? 'stack' : archive ? 'archive' : search ? 'search' : intent ? 'intent' : transfer ? 'transfer' : pairs ? 'pairs' : forecast ? 'forecast' : evidence ? 'evidence' : args.includes('--turn-recovery') ? 'turns' : args.includes('--project-charters') ? 'charters' : args.includes('--responsibility') ? 'responsibility' : args.includes('--project-affinity') ? 'affinity' : args.includes('--dialogue-reach') ? 'reach' : dialogue ? 'dialogue' : formation ? 'formation' : args.includes('--contrast-check') ? 'contrast' : args.includes('--catalog-arrival') ? 'arrival' : args.includes('--project-neighbors') ? 'neighbors' : args.includes('--three-pass') ? 'three' : args.includes('--methods') ? 'rank' : false),
        memory[0] ?? forecast ?? dialogue ?? formation ?? attribution,
        args.includes('--project-cards'),
        args.includes('--project-definitions'),
        args.includes('--project-worklines'),
        args.includes('--commission-roles'),
        args.includes('--client-hierarchy'),
        args.includes('--project-progress'),
        args.includes('--project-boundaries'),
        args.includes('--project-timeline'),
        args.includes('--project-dossiers'),
        args.includes('--action-sources'),
        args.includes('--project-forest'),
        args.includes('--project-contrast'),
        peer[0],
      );
      console.log(JSON.stringify(result));
      return;
    }
    const excluded = new Set<string>();
    if (excludedWs) {
      if (
        !(
          await db.query(
            'SELECT 1 FROM workspaces a JOIN workspaces b ON b.owner_id=a.owner_id WHERE a.id=$1 AND b.id=$2',
            [ws, excludedWs],
          )
        ).rowCount
      )
        throw Error('owner');
      for (const m of (await readGrowthInputs(db, excludedWs, null)).meetings) excluded.add(fingerprint(m.text));
    }
    const result = await audit(db, ws, root, excluded);
    console.log(JSON.stringify(result));
  } finally {
    await db.end();
  }
}
if (process.argv[1]?.endsWith('meeting-semantic.ts'))
  main().catch(() => {
    console.error('本地语义复测未完成，请核对模型、只读连接和工作区。');
    process.exitCode = 1;
  });
