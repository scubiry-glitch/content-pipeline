import { citationSummary } from './citationSummary.js';
import JSZip from 'jszip';
import { evaluateEgressGate } from '../../kernel/egress/gate.js';
import { fail } from './contracts.js';
import { getProduct, getRun, requireIsolatedDeliveryRole, type DB, type Run, type Tx } from './store.js';

export type FileSender = (input: {
  account: string;
  chat: string;
  id: string;
  name: string;
  bytes: Buffer;
}) => Promise<string>;
export type CardSender = (input: {
  account: string;
  chat: string;
  id: string;
  card: Record<string, unknown>;
}) => Promise<string>;
class FeishuRejection extends Error {}
async function checked(response: Response) {
  const value = (await response.json()) as {
    code?: number;
    msg?: string;
    data?: Record<string, string>;
    tenant_access_token?: string;
  };
  if (!response.ok || value.code !== 0) {
    if (response.status >= 500) throw new Error('飞书服务端返回结果不明');
    throw new FeishuRejection(
      '飞书拒绝请求，状态 ' + response.status + '，代码 ' + String(value.code ?? 'unknown'),
    );
  }
  return value;
}
// 账号专属凭证优先；未配置时回退共享飞书应用（与 CEO 每日推送同一应用）。
function feishuCredentials(account: string) {
  const prefix = 'RESEARCH_FEISHU_' + account.toUpperCase().replaceAll('-', '_');
  const appId =
    process.env[prefix + '_APP_ID'] ?? process.env.FEISHU_APP_ID ?? process.env.LARK_APP_ID;
  const secret =
    process.env[prefix + '_APP_SECRET'] ??
    process.env.FEISHU_APP_SECRET ??
    process.env.LARK_APP_SECRET;
  return { appId, secret };
}
export const sendFile: FileSender = async ({ account, chat, id, name, bytes }) => {
  const { appId, secret } = feishuCredentials(account);
  if (!appId || !secret) throw new FeishuRejection('该账号缺少飞书凭证');
  const base = 'https://open.feishu.cn/open-apis';
  const json = { 'Content-Type': 'application/json' };
  const signal = () => AbortSignal.timeout(30000);
  const token = await checked(
    await fetch(base + '/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ app_id: appId, app_secret: secret }),
      signal: signal(),
    }),
  );
  if (!token.tenant_access_token) throw new FeishuRejection('未取得账号令牌');
  const headers = { Authorization: 'Bearer ' + token.tenant_access_token };
  const form = new FormData();
  form.set('file_type', name.endsWith('.pdf') ? 'pdf' : 'stream');
  form.set('file_name', name);
  form.set('file', new Blob([new Uint8Array(bytes)]), name);
  const file = await checked(
    await fetch(base + '/im/v1/files', { method: 'POST', headers, body: form, signal: signal() }),
  );
  if (!file.data?.file_key) throw new FeishuRejection('文件上传未取得标识');
  const sent = await checked(
    await fetch(base + '/im/v1/messages?receive_id_type=chat_id', {
      method: 'POST',
      headers: { ...headers, ...json },
      body: JSON.stringify({
        receive_id: chat,
        msg_type: 'file',
        content: JSON.stringify({ file_key: file.data.file_key }),
        uuid: id,
      }),
      signal: signal(),
    }),
  );
  if (!sent.data?.message_id) throw new Error('飞书缺少消息回执');
  return sent.data.message_id;
};
export const sendCard: CardSender = async ({ account, chat, id, card }) => {
  const { appId, secret } = feishuCredentials(account);
  if (!appId || !secret) throw new FeishuRejection('该账号缺少飞书凭证');
  const base = 'https://open.feishu.cn/open-apis';
  const json = { 'Content-Type': 'application/json' };
  const signal = () => AbortSignal.timeout(30000);
  const token = await checked(
    await fetch(base + '/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ app_id: appId, app_secret: secret }),
      signal: signal(),
    }),
  );
  if (!token.tenant_access_token) throw new FeishuRejection('未取得账号令牌');
  const sent = await checked(
    await fetch(base + '/im/v1/messages?receive_id_type=chat_id', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token.tenant_access_token, ...json },
      body: JSON.stringify({
        receive_id: chat,
        msg_type: 'interactive',
        content: JSON.stringify(card.card ?? card),
        uuid: id,
      }),
      signal: signal(),
    }),
  );
  if (!sent.data?.message_id) throw new FeishuRejection('卡片发送未取得回执');
  return sent.data.message_id;
};

const KIND_LABELS: Record<Run['kind'], string> = { topics: '选题单', daily: '日报', study: '专题' };
function clip(s: unknown, n: number) {
  const t = String(s ?? '').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
/** 本期速览卡片：PDF 正本发出后跟随推送；只读 result，不引入新密级。 */
const TIER_ICONS: Record<string, string> = { 当期高热: '🔥', 加速趋势: '📈', 前瞻: '🔭' };

/** issue_date 兼容 Date 与字符串，按本地时区输出 YYYY-MM-DD（pg 会把 date 解析成本地零点 Date）。 */
function formatCardDay(v: unknown): string {
  if (v instanceof Date) {
    const m = String(v.getMonth() + 1).padStart(2, '0');
    const d = String(v.getDate()).padStart(2, '0');
    return `${v.getFullYear()}-${m}-${d}`;
  }
  return String(v ?? '').slice(0, 10);
}

export function issueCard(run: Run, workspaceName?: string | null, appUrl?: string): Record<string, unknown> {
  const result = run.result ?? {};
  const elements: Array<Record<string, unknown>> = [];
  let note = '';
  let template = 'blue';
  let icon = '📊';
  if (run.kind === 'daily') {
    if (result.dateNote) elements.push({ tag: 'div', text: { tag: 'lark_md', content: clip(result.dateNote, 120) } });
    const keyData = (result.keyData ?? []).slice(0, 4);
    if (keyData.length)
      elements.push({
        tag: 'div',
        fields: keyData.map((k: { label: string; value: string }) => ({
          is_short: true,
          text: { tag: 'lark_md', content: '**' + clip(k.label, 24) + '**\n' + clip(k.value, 36) },
        })),
      });
    for (const s of (result.sections ?? []).slice(0, 4)) {
      elements.push({ tag: 'hr' });
      const items = (s.items ?? [])
        .slice(0, 3)
        .map((i: { title: string; fact: string; interpretation?: string }) =>
          '- **' + clip(i.title, 40) + '**：' + clip(i.interpretation ?? i.fact, 110),
        );
      elements.push({
        tag: 'div',
        text: { tag: 'lark_md', content: ['**▍' + clip(s.title, 40) + '**', ...items].join('\n') },
      });
    }
    const insights = (result.insights ?? []).slice(0, 3);
    if (insights.length) {
      elements.push({ tag: 'hr' });
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: ['**💡 对我行启示**', ...insights.map((i: { text: string }, n: number) => n + 1 + '. ' + clip(i.text, 120))].join('\n'),
        },
      });
    }
    note = '证据快照 ' + (run.input.evidence ?? []).length + ' 条';
    if (result.gaps?.length) note += ' · 待核缺口 ' + result.gaps.length + ' 项';
  } else if (run.kind === 'topics') {
    template = 'violet';
    icon = '🧭';
    const topics = (result.topics ?? []).slice(0, 5);
    // 空期也要有内容：观察池前列条目 + 简短理由，替代之前只有一句「另有 N 项候选继续观察」的空洞卡片。
    if (!topics.length && result.rejected?.length) {
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content:
            '**本期无满足门控的新题**\n' +
            (result.rejected as Array<{ title: string; reason?: string }>)
              .slice(0, 5)
              .map((t, i) => (i ? '\n' : '') + (i + 1) + '. **' + clip('internal' in t ? '内部观察' : t.title, 34) + '**：' + clip(t.reason, 52))
              .join('') +
            ((result.rejected as unknown[]).length > 5
              ? '\n…… 其余 ' + ((result.rejected as unknown[]).length - 5) + ' 项详见 PDF 附页'
              : ''),
        },
      });
    }
    topics.forEach((t: import('./contracts.js').Topic, idx: number) => {
      if (idx) elements.push({ tag: 'hr' });
      if (t.concern && !t.concern.resonance) {
        elements.push({ tag:'div',text:{tag:'plain_text',content:
          '内部关切 · '+t.concern.kind+'\n'+t.concern.reference+'\n出处与分歧请在工作区查看'} });
        return;
      }
      if (t.concern?.resonance) elements.push({tag:'div',text:{tag:'plain_text',content:'内外共振 · '+t.concern.reference}});
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content:
            '**' + (TIER_ICONS[t.tier] ?? '📌') + ' ' + clip(t.tier, 8) + '｜' + clip(t.title, 60) + '**\n' +
            (t.density?.S===0 ? '待核验 · 仅作研究线索\n' : '') + clip(t.mechanism, 110),
        },
      });
      elements.push({
        tag: 'div',
        fields: [
          { is_short: true, text: { tag: 'lark_md', content: '**责任部门**\n' + clip(t.responsible ?? '—', 30) } },
          { is_short: true, text: { tag: 'lark_md', content: '**行动与验证**\n' + clip(t.action ?? '—', 30) } },
        ],
      });
    });
    if (result.rejected?.length)
      elements.push({
        tag: 'note',
        elements: [{ tag: 'plain_text', content: '另有 ' + result.rejected.length + ' 项候选继续观察，详见 PDF 附页' }],
      });
    note = '入选 ' + topics.length + ' 题 · 证据快照 ' + (run.input.evidence ?? []).length + ' 条';
  } else {
    template = 'turquoise';
    icon = '📑';
    const draft = result.draft;
    if (draft?.title) elements.push({ tag: 'div', text: { tag: 'lark_md', content: '**' + clip(draft.title, 60) + '**' } });
    if (draft?.summary?.text) elements.push({ tag: 'div', text: { tag: 'lark_md', content: clip(draft.summary.text, 200) } });
    note = '蓝军评审 ' + (result.reviews ?? []).length + ' 轮 · 证据快照 ' + (run.input.evidence ?? []).length + ' 条';
  }
  const summary = citationSummary(run);
  if (summary) elements.unshift({tag:'div',text:{tag:'plain_text',content:summary}});
  if (!elements.length) elements.push({ tag: 'div', text: { tag: 'lark_md', content: '本期正文为空，请查看 PDF 归档。' } });
  elements.push({ tag: 'hr' });
  elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: note + ' · 密级：内部' }] });
  const base = (appUrl ?? process.env.APP_PUBLIC_BASE_URL ?? process.env.APP_BASE_URL ?? '').replace(/\/$/, '');
  if (base)
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '打开研究产品 →' },
          type: 'primary',
          url: base + '/kb/research-products' + (run.id ? '?run='+encodeURIComponent(run.id) : ''),
        },
      ],
    });
  // 标题 = 账号名 + 日期 + 本期内容摘要；workspaceName 查询失败时由调用方兜底传账号名，绝不显示 UUID。
  let headline = '';
  if (run.kind === 'topics') {
    const picked = (result.topics ?? []) as import('./contracts.js').Topic[];
    headline = picked.length
      ? '入选 ' + picked.length + ' 题：' + picked.slice(0, 2).map((t) => clip(t.concern && !t.concern.resonance ? t.concern.kind : t.title, 16)).join('／')
      : (result.rejected as unknown[] | undefined)?.length
        ? '空窗 · 观察 ' + result.rejected.length + ' 项'
        : '空窗';
  }
  const titleName = workspaceName?.trim() || '本期' + KIND_LABELS[run.kind];
  const titleText = [formatCardDay(run.issue_date), KIND_LABELS[run.kind], headline]
    .filter(Boolean)
    .join(' · ');
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: (icon + ' ' + titleName).trim() + '｜' + clip(titleText, 48) },
        template,
      },
      elements,
    },
  };
}
export async function deliver(
  tx: Tx,
  ws: string,
  id: string,
  actor?: { id: string; role: string; confirmed: boolean },
  sender = sendFile,
  cardSender: CardSender = sendCard,
) {
  const item = await tx(ws, async (db) => {
    await requireIsolatedDeliveryRole(db);
    const run = await getRun(db, ws, id, true);
    const { config } = await getProduct(db, ws, run.product, true);
    const old = run.input.config.delivery,
      current = config.delivery;
    if (
      run.state !== 'ready' ||
      !config.enabled ||
      old.mode !== 'live' ||
      current.mode !== 'live' ||
      !current.account ||
      !current.chat ||
      old.account !== current.account ||
      old.chat !== current.chat
    )
      fail(409, '本期未获得当前目的地的发送权');
    if (actor && !config.approverRoles.includes(actor.role as 'owner')) fail(403, '本工作区角色无投递权限');
    if ((run.input.concerns?.length || run.result.topics?.some((t: {concern?:unknown})=>t.concern)) && !actor?.confirmed)
      fail(409,'含内部议题的报告需要人工确认');
    const existing = (
      await db.query(
        'SELECT state,message_id FROM research_deliveries WHERE workspace_id=$1 AND run_id=$2 AND account=$3 AND destination=$4',
        [ws, id, current.account, current.chat],
      )
    ).rows[0];
    if (existing && !(actor?.confirmed && existing.state === 'rejected')) return { existing } as const;
    const newer = await db.query(
      'SELECT 1 FROM research_runs WHERE workspace_id=$1 AND product=$2 AND kind=$3 AND business_key=$4 AND version>$5 LIMIT 1',
      [ws, run.product, run.kind, run.business_key, run.version],
    );
    if (newer.rowCount) fail(409, '已有更新的业务版本');
    const pending = await db.query(
      `SELECT 1 FROM research_deliveries d JOIN research_runs s ON s.id=d.run_id AND s.workspace_id=d.workspace_id
      WHERE s.workspace_id=$1 AND s.product=$2 AND s.kind=$3 AND s.business_key=$4 AND s.id<>$5 AND d.state IN ('sending','uncertain') LIMIT 1`,
      [ws, run.product, run.kind, run.business_key, id],
    );
    if (pending.rowCount) fail(409, '同一期仍有待核对的投递');
    const pdfs = (
      await db.query(
        "SELECT name,content,digest FROM research_artifacts WHERE workspace_id=$1 AND run_id=$2 AND name IN ('report.pdf','annex.pdf') ORDER BY name",
        [ws, id],
      )
    ).rows;
    if (
      !pdfs.some((p) => p.name === 'report.pdf') ||
      (run.kind === 'study' && run.input.config.fullPackage && !pdfs.some((p) => p.name === 'annex.pdf'))
    )
      fail(409, '归档成品不完整');
    const evidence = run.input.evidence ?? [];
    const gate = await evaluateEgressGate(db, {
      workspaceId: ws,
      channel: 'feishu',
      destination: current.account + '/' + current.chat,
      items: [
        { id: run.id, confidentiality: 'internal' },
        ...evidence.map((e) => ({ id: e.id, confidentiality: e.confidentiality })),
      ],
      payloadSummary: pdfs.map((p) => p.digest).join('/'),
      actorId: actor?.id,
      humanConfirmed: actor?.confirmed,
      confirmedBy: actor?.id,
    });
    if (!gate.allowed) return { blocked: true } as const;
    const receipt = (
      await db.query(
        `INSERT INTO research_deliveries(workspace_id,run_id,account,destination,state) VALUES($1,$2,$3,$4,'sending')
      ON CONFLICT(workspace_id,run_id,account,destination) DO UPDATE SET state='sending',updated_at=now() WHERE research_deliveries.state='rejected' RETURNING id`,
        [ws, id, current.account, current.chat],
      )
    ).rows[0];
    // 工作区显示名仅用于卡片标题；research_app 角色可能无 workspaces 权限（测试库无 name 列）。
    // 必须用 SAVEPOINT 隔离失败，否则权限错误会把整个投递事务置于 aborted，COMMIT 被静默降级为 ROLLBACK。
    let workspaceName: string | null = null;
    try {
      await db.query('SAVEPOINT workspace_name');
      workspaceName =
        ((await db.query('SELECT name FROM workspaces WHERE id=$1', [ws])).rows[0]?.name as string) ?? null;
      await db.query('RELEASE SAVEPOINT workspace_name');
    } catch {
      await db.query('ROLLBACK TO SAVEPOINT workspace_name').catch(() => {});
    }
    return {
      receipt: receipt.id as string,
      pdfs,
      account: current.account,
      chat: current.chat,
      // 文件名中文化：{工作区名}{中文标签} {日期} v{N}（卡片同源，不得落到 UUID）。
      filename:
        (workspaceName?.trim() || current.account) + KIND_LABELS[run.kind] + ' ' +
        formatCardDay(run.issue_date) + ' v' + run.version,
      // workspaceName 查询失败（如角色无权限）时用发件账号名兜底，标题绝不落到 workspace UUID。
      card: issueCard(run, workspaceName ?? current.account),
    } as const;
  });
  if ('existing' in item) return item.existing;
  if ('blocked' in item) fail(403, '出站检查要求本区授权人确认');
  let messageId: string;
  try {
    let bytes: Buffer = item.pdfs[0].content,
      name = item.filename + '.pdf';
    if (item.pdfs.length > 1) {
      const zip = new JSZip();
      for (const f of item.pdfs) zip.file(f.name, f.content);
      bytes = await zip.generateAsync({ type: 'nodebuffer' });
      name = item.filename + '.zip';
    }
    messageId = await sender({ account: item.account, chat: item.chat, id: item.receipt, name, bytes });
  } catch (e) {
    const status = e instanceof FeishuRejection ? 'rejected' : 'uncertain';
    await tx(ws, (db) =>
      db.query(
        "UPDATE research_deliveries SET state=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND state='sending'",
        [ws, item.receipt, status],
      ),
    );
    return { state: status };
  }
  await tx(ws, (db) =>
    db.query(
      "UPDATE research_deliveries SET state='delivered',message_id=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND state='sending'",
      [ws, item.receipt, messageId],
    ),
  );
  // PDF 正本送达后跟随推送本期速览卡片；卡片失败不影响投递结论，只记录待查。
  let cardMessageId: string | null = null,
    cardError: string | null = null;
  try {
    cardMessageId = await cardSender({
      account: item.account,
      chat: item.chat,
      id: item.receipt + '-card',
      card: item.card,
    });
  } catch (e) {
    cardError = (e instanceof FeishuRejection ? '飞书拒绝：' : '发送未确认：') + (e instanceof Error ? e.message : String(e));
  }
  await tx(ws, (db) =>
    db.query('UPDATE research_runs SET decisions=decisions||$3::jsonb WHERE workspace_id=$1 AND id=$2', [
      ws,
      id,
      JSON.stringify([{ stage: 'delivery', cardMessageId, cardError, at: new Date().toISOString() }]),
    ]),
  ).catch(() => undefined);
  return {
    state: 'delivered',
    message_id: messageId,
    cardMessageId,
    ...(cardError ? { cardError } : {}),
  };
}
export async function reconcile(
  db: DB,
  ws: string,
  runId: string,
  receipt: string,
  messageId: string,
  actor: string,
) {
  await getRun(db, ws, runId, true);
  const r = await db.query(
    `UPDATE research_deliveries SET state='delivered',message_id=$4,updated_at=now()
    WHERE workspace_id=$1 AND run_id=$2 AND id=$3 AND (state='uncertain' OR (state='sending' AND updated_at<now()-interval '3 minutes'))
    RETURNING state,message_id`,
    [ws, runId, receipt, messageId],
  );
  if (!r.rowCount) fail(409, '仅可核对结果待查的发送记录');
  await db.query('UPDATE research_runs SET decisions=decisions||$3::jsonb WHERE workspace_id=$1 AND id=$2', [
    ws,
    runId,
    JSON.stringify([{ stage: 'delivery', receipt, messageId, actor, at: new Date().toISOString() }]),
  ]);
  return r.rows[0];
}
export async function deliverReady(tx: Tx, ws: string) {
  const rows = await tx(ws, (db) =>
    db.query(
      `SELECT r.id FROM research_runs r JOIN research_products p USING(workspace_id,product)
    WHERE r.workspace_id=$1 AND r.state='ready' AND r.input->'config'->'delivery'->>'mode'='live'
    AND coalesce(jsonb_array_length(r.input->'concerns'),0)=0
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(r.result->'topics') t WHERE t ? 'concern')
    AND r.issue_date=(now() AT TIME ZONE (r.input->'config'->>'timezone'))::date
    AND (p.config->>'enabled')::boolean AND p.config->'delivery'=r.input->'config'->'delivery'
    AND NOT EXISTS(SELECT FROM research_deliveries d WHERE d.workspace_id=r.workspace_id AND d.run_id=r.id)
    AND NOT EXISTS(SELECT FROM research_runs n WHERE n.workspace_id=r.workspace_id AND n.product=r.product AND n.kind=r.kind AND n.business_key=r.business_key AND n.version>r.version)
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(r.input->'evidence') e WHERE e->>'confidentiality'='secret')
    ORDER BY r.created_at LIMIT 5`,
      [ws],
    ),
  );
  for (const r of rows.rows) await deliver(tx, ws, r.id);
}
