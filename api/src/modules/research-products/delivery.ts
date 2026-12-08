import JSZip from 'jszip';
import { evaluateEgressGate } from '../../kernel/egress/gate.js';
import { fail } from './contracts.js';
import { getProduct, getRun, requireIsolatedDeliveryRole, type DB, type Tx } from './store.js';

export type FileSender = (input: {
  account: string;
  chat: string;
  id: string;
  name: string;
  bytes: Buffer;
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
export const sendFile: FileSender = async ({ account, chat, id, name, bytes }) => {
  const prefix = 'RESEARCH_FEISHU_' + account.toUpperCase().replaceAll('-', '_');
  const appId = process.env[prefix + '_APP_ID'],
    secret = process.env[prefix + '_APP_SECRET'];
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
export async function deliver(
  tx: Tx,
  ws: string,
  id: string,
  actor?: { id: string; role: string; confirmed: boolean },
  sender = sendFile,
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
    return {
      receipt: receipt.id as string,
      pdfs,
      account: current.account,
      chat: current.chat,
      filename: run.issue_date + '-' + run.kind + '-v' + run.version,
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
  return { state: 'delivered', message_id: messageId };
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
