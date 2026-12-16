import { useCallback, useEffect, useState } from 'react';
import client, { BASE_URL } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import './research-products.css';

const root = '/research-products';
const names: Record<string, string> = { learning: '深度学习', 'credit-daily': '消费金融日报' };
const states: Record<string, string> = {
  queued: '等待处理',
  running: '生成中',
  awaiting_card: '等待立项确认',
  awaiting_final: '等待终稿确认',
  ready: '已验收',
  failed: '执行失败',
  sending: '发送中 / 待对账',
  uncertain: '发送结果待核对',
  delivered: '已送达',
  rejected: '发送被拒绝',
};
interface Config {
  enabled: boolean;
  owner: string;
  scope: string;
  rules: string;
  timezone: string;
  financeFeeds?: boolean;
  internalDiscovery?: boolean;
  scheduledAt: string | null;
  cutoff: string;
  channels: string[];
  delivery: { mode: 'shadow' | 'live'; account: string | null; chat: string | null };
  approverRoles: string[];
  [key: string]: unknown;
}
interface Product {
  product: string;
  config: Config;
  revision: number;
  schedule?: { day: string; at?: string; mode: 'manual' | 'disabled' | 'waiting' | 'due' };
  issue_date?: string;
  state?: string;
  attempts?: number;
  delivery_state?: string;
  has_receipt?: boolean;
  has_card_receipt?: boolean;
  destination_current?: boolean;
  topic_count?: number | null;
}
interface Run {
  id: string;
  issue_date: string;
  product: string;
  kind: string;
  version: number;
  state: string;
  error?: string;
}
interface Detail extends Run {
  result: any;
  news?: { links24: number; titles24: number; events24: number; links72: number };
  citationSummary?: string;
  decisions?: {stage:string; key:string; action:string; cardMessageId?:string | null}[];
  input: {
    config: Config;
    topic?: { title: string };
    evidence: { id: string; title: string; origin: string; quote: string; verification?: string }[];
    gaps?: string[];
  };
  artifacts: { name: string }[];
  receipts: { id: string; state: string; message_id: string | null }[];
}
type Action = (f: () => Promise<unknown>) => Promise<void>;
function ProductSettings({
  row,
  save,
  disabled,
}: {
  row: Product;
  save: (c: Config) => void;
  disabled: boolean;
}) {
  const [c, set] = useState(row.config);
  useEffect(() => set(row.config), [row.revision, row.product]);
  return (
    <details>
      <summary>产品设置</summary>
      <div className="research-fields">
        <label>
          负责人
          <input value={c.owner} onChange={(e) => set({ ...c, owner: e.target.value })} />
        </label>
        <label>
          业务范围
          <input value={c.scope} onChange={(e) => set({ ...c, scope: e.target.value })} />
        </label>
        <label>
          选题或编辑规则
          <textarea value={c.rules} onChange={(e) => set({ ...c, rules: e.target.value })} />
        </label>
        <label>
          采集方向（每行一项）
          <textarea
            value={c.channels.join('\n')}
            onChange={(e) => set({ ...c, channels: e.target.value.split('\n') })}
          />
        </label>
        <label>
          时区
          <input value={c.timezone} onChange={(e) => set({ ...c, timezone: e.target.value })} />
        </label>
        <label>
          截稿时间
          <input type="time" value={c.cutoff} onChange={(e) => set({ ...c, cutoff: e.target.value })} />
        </label>
        <label>
          <input type="checkbox" checked={c.financeFeeds === true}
            onChange={e => set({ ...c, financeFeeds:e.target.checked })} />
          订阅公开金融资讯并扩展行业检索（定时产品每 30 分钟采集）
        </label>
        {row.product === 'learning' && (
          <label>
            <input
              type="checkbox"
              checked={c.internalDiscovery !== false}
              onChange={(e) => set({ ...c, internalDiscovery: e.target.checked })}
            />
            从工作区发现内部关切（关闭后新一期仅评审外部三类）
          </label>
        )}
        <label>
          定时运行
          <input
            type="time"
            value={c.scheduledAt ?? ''}
            onChange={(e) => set({ ...c, scheduledAt: e.target.value || null })}
          />
        </label>
        <label>
          交付方式
          <select
            value={c.delivery.mode}
            onChange={(e) =>
              set({ ...c, delivery: { ...c.delivery, mode: e.target.value as 'shadow' | 'live' } })
            }
          >
            <option value="shadow">仅生成和验收</option>
            <option value="live">确认后投递</option>
          </select>
        </label>
        <label>
          飞书账号
          <input
            value={c.delivery.account ?? ''}
            onChange={(e) => set({ ...c, delivery: { ...c.delivery, account: e.target.value || null } })}
          />
        </label>
        <label>
          目标群 ID
          <input
            value={c.delivery.chat ?? ''}
            onChange={(e) => set({ ...c, delivery: { ...c.delivery, chat: e.target.value || null } })}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={c.enabled}
            onChange={(e) => set({ ...c, enabled: e.target.checked })}
          />
          启用产品
        </label>
        <button
          disabled={disabled}
          onClick={() => save({ ...c, channels: c.channels.map((s) => s.trim()).filter(Boolean) })}
        >
          保存设置
        </button>
      </div>
    </details>
  );
}
function Body({ r, action, select }: { r: Detail; action: Action; select: (id: string) => void }) {
  const [note, setNote] = useState('');
  const { currentWorkspace } = useAuth();
  const admin = currentWorkspace?.role !== 'member';
  const canDecide = r.input.config.approverRoles.includes(currentWorkspace?.role ?? '');
  const stage = r.state === 'awaiting_card' ? 'card' : 'final';
  const post = (s: string, body: unknown = {}) => client.post(root + '/runs/' + r.id + '/' + s, body);
  const decide = (accept: boolean) =>
    action(() => post('decision', { stage, accept, digest: r.result.approvalDigest, note }));
  return (
    <article>
      <h2>
        {r.input.topic?.title ?? names[r.product]} · {r.issue_date}
      </h2>
      <p>
        {states[r.state]} · v{r.version}
      </p>
      {r.news && <p>截稿前 24 小时 · {r.news.links24} 个链接，{r.news.titles24} 个不同标题，约 {r.news.events24} 个事件　近 72 小时 · {r.news.links72} 个链接</p>}
      {r.citationSummary && <p><strong>{r.citationSummary}</strong></p>}
      {r.error && <p role="alert">{r.error}</p>}
      {r.state === 'failed' && <button onClick={() => action(() => post('retry'))}>{r.result.renderPending ? '沿用已保存的评审，重试排版' : '重试本期'}</button>}
      {r.result.topics?.map((t: any) => (
        <section key={t.key}>
          <h3>
            {t.concern?.resonance ? '内外共振' : t.concern ? '内部关切' : '外部观察'} · {t.tier} · {t.title}
          </h3>
          {t.density?.S===0 && (!t.concern || t.concern.resonance) &&
            <p><strong>待核验 · 缺少已核验的外部原始来源，仅作研究线索</strong></p>}
          <p>{t.mechanism}</p>
          {t.incremental && <p>本期增量 · {t.incremental}</p>}
          {t.tier === '加速趋势' && t.trend?.points.map((point: { day:string; excerpt:string; evidenceId:string }, index:number) =>
            <p key={point.day}>{index ? '后续观测' : '基线'} · {t.trend.metric} · {point.day} · {point.excerpt}
              （{r.input.evidence?.find(e => e.id === point.evidenceId)?.title ?? '出处待核对'}）</p>)}
          {t.tier === '前瞻' && t.forecast && <>
            <p>未来 {t.forecast.months} 个月 · 复查日 {t.forecast.reviewOn}</p>
            <p>先行信号 · {t.forecast.signal}</p>
            <p>反证条件 · {t.forecast.disproof}</p>
          </>}
          {t.concern && <>
            <p>内部问题 · {t.concern.question}</p>
            {t.concern.whyNow && <p>为何现在看 · {t.concern.whyNow}</p>}
            <p>外部对标 · {t.concern.reference}</p>
            {r.input.evidence?.filter(e=>t.concern.leads?.includes(e.id)).map(e=>(
              <details key={e.id}>
                <summary>本地对标线索（待核对，未计入引用）· {e.title}</summary>
                <p>{e.origin}</p>
                <blockquote>{e.quote}</blockquote>
              </details>
            ))}
            {t.concern.reconsider && <p>何时改变判断 · {t.concern.reconsider}</p>}
            <details>
              <summary>工作区出处（{t.concern.evidenceIds.length}）</summary>
              {r.input.evidence?.filter(e=>t.concern.evidenceIds.includes(e.id)).map(e=>
                <blockquote key={e.id}>{e.title}<br/>{e.quote}</blockquote>)}
            </details>
          </>}
          <p>
            {t.responsible} · {t.action}
          </p>
          <details>
            <summary>选题依据</summary>
            {Object.entries(t.gates).map(([k, g]: [string, any]) => (
              <p key={k}>
                {k} {g.status} · {g.reason}
              </p>
            ))}
            <p>{t.incremental}</p>
          </details>
          <button
            disabled={r.state !== 'ready' || (!!t.concern && !canDecide)}
            onClick={() =>
              action(async () => {
                if (t.concern && !window.confirm('确认仅将以下通用问题用于公开检索和研究？\n'+t.concern.reference)) return;
                const task: any = await post('select', { key: t.key, confirmed:!!t.concern });
                select(task.id);
              })
            }
          >
            深度研究
          </button>
          {(['watch','dismiss'] as const).map(value=>{
            const current=r.decisions?.filter(d=>d.stage==='topic' && d.key===t.key).at(-1)?.action;
            return <button key={value} disabled={r.state!=='ready' || current===value} aria-pressed={current===value}
              onClick={()=>action(()=>post('feedback',{key:t.key,action:value}))}>
              {current===value?'✓ ':''}{value==='watch'?'持续观察':'暂不关注'}
            </button>;
          })}
        </section>
      ))}
      {r.result.rejected?.length > 0 && (
        <details>
          <summary>观察及淘汰记录</summary>
          {r.result.rejected.map((t: any, i: number) => (
            <p key={i}>
              {t.title} · {t.reason}
            </p>
          ))}
        </details>
      )}
      {r.result.card && (
        <section>
          <h3>立项论点卡</h3>
          <p>{r.result.card.claim}</p>
          <p>
            {r.result.card.decision} · {r.result.card.counterargument}
          </p>
          {r.result.card.figures.map((f: any, i: number) => (
            <p key={i}>
              {f.metric} · {f.basis}
            </p>
          ))}
          {r.result.card.gaps.map((g: string) => (
            <p key={g}>待补证 · {g}</p>
          ))}
        </section>
      )}
      {r.result.draft && (
        <section>
          <h3>{r.result.draft.title}</h3>
          <p>{r.result.draft.summary.text}</p>
          <details>
            <summary>评审记录</summary>
            {r.result.reviews.map((v: any) => (
              <section key={v.round}>
                <h4>第 {v.round} 轮</h4>
                {v.experts.flatMap((e: any) =>
                  e.questions.map((q: any, i: number) => (
                    <p key={e.role + i}>
                      {e.role} · {q.question} {q.suggestion}
                    </p>
                  )),
                )}
              </section>
            ))}
          </details>
        </section>
      )}
      {r.artifacts.map((a) => (
        <a
          key={a.name}
          href={BASE_URL.replace(/\/$/, '') + root + '/runs/' + r.id + '/files/' + a.name}
          download
        >
          {a.name}
        </a>
      ))}
      {canDecide && ['awaiting_card', 'awaiting_final'].includes(r.state) && (
        <section>
          <label>
            确认或修订意见
            <textarea value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button onClick={() => decide(true)}>{stage === 'card' ? '确认立项' : '确认终稿'}</button>
          <button disabled={!note.trim()} onClick={() => decide(false)}>
            退回修订
          </button>
        </section>
      )}
      {!!r.input.evidence?.length && (
        <details>
          <summary>本期证据（{r.input.evidence.length}）</summary>
          {r.input.evidence.map((e) => (
            <p key={e.id}>
              {e.verification==='pending' && <strong>待核验 · </strong>}{e.title} · {e.origin}
              <br />
              {e.quote}
            </p>
          ))}
        </details>
      )}
      {[...(r.input.gaps ?? []),...(r.result.candidateGaps ?? [])].map((g:string) => (
        <p key={g}>待核验 · {g}</p>
      ))}
      {r.receipts.map((row) => (
        <p key={row.id}>
          文件 · {row.state === 'delivered' && !row.message_id?.trim() ? '回执待核对' : states[row.state]} {row.message_id ?? ''}{' '}
          {admin && ['uncertain', 'sending'].includes(row.state) && (
            <button
              onClick={() => {
                const messageId = window.prompt('填入已核对的飞书消息 ID');
                if (messageId) void action(() => post('reconcile', { receipt: row.id, messageId }));
              }}
            >
              登记已核实回执
            </button>
          )}
        </p>
      ))}
      {r.receipts.some(row => row.state === 'delivered' && row.message_id?.trim()) && (
        <p>飞书卡片 · {r.decisions?.find(d => d.stage === 'delivery' && d.cardMessageId?.trim())?.cardMessageId ?? '暂无回执'}</p>
      )}
      {canDecide &&
        r.state === 'ready' &&
        r.input.config.delivery.mode === 'live' &&
        (!r.receipts.length || r.receipts.every((row) => row.state === 'rejected')) && (
          <button
            onClick={() => {
              if (window.confirm('确认此次投递的内容和目标群？'))
                void action(() => post('send', { confirmed: true }));
            }}
          >
            确认投递
          </button>
        )}
    </article>
  );
}
function deliveryStatus(p: Product) {
  if (p.delivery_state === 'delivered' && p.has_receipt) return p.has_card_receipt ? '文件和卡片均有回执' : '文件已送达，卡片暂无回执';
  if (p.delivery_state === 'rejected') return '投递失败';
  if (p.delivery_state) return '投递待核对';
  if (p.state !== 'ready') return '未投递';
  if (p.config.delivery.mode === 'shadow') return '预览未投递';
  if (!p.config.enabled || !p.destination_current) return '当前配置不可投递';
  return '等待人工确认';
}

function WorkspacePage({ role }: { role: string }) {
  const [products, setProducts] = useState<Product[]>([]),
    [runs, setRuns] = useState<Run[]>([]),
    [selected, select] = useState(()=>{
      const id=new URLSearchParams(window.location.search).get('run');
      return id && /^[a-f0-9-]{36}$/i.test(id) ? id : '';
    });
  const [detail, setDetail] = useState<Detail | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [version, refresh] = useState(0);
  const [day, setDay] = useState(new Date().toLocaleDateString('sv-SE'));
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [p, list, d]: any[] = await Promise.all([
          client.get(root + '/products'),
          client.get(root + '/runs'),
          selected ? client.get(root + '/runs/' + selected) : null,
        ]);
        if (!active) return;
        const all = [
          ...p.products,
          ...Object.entries(p.templates)
            .filter(([k]) => !p.products.some((x: Product) => x.product === k))
            .map(([product, config]) => ({ product, config, revision: 0 })),
        ];
        setProducts(all);
        setRuns(list);
        setDetail(d);
      } catch (e: any) {
        if (active) setError(e.response?.data?.message ?? e.message);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selected, version]);
  const action: Action = useCallback(async (f) => {
    setBusy(true);
    setError('');
    try {
      await f();
      refresh((n) => n + 1);
    } catch (e: any) {
      setError(e.response?.data?.message ?? e.message);
    } finally {
      setBusy(false);
    }
  }, []);
  return (
    <main className="research-products">
      <KnowledgeNavBar />
      <h1>研究产品</h1>
      {error && <p role="alert">{error}</p>}
      <label>
        报期 <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </label>
      <div className="research-configs">
        {products.map((p) => (
          <article key={p.product}>
            <h2>{names[p.product]}</h2>
            <p>
              {p.config.owner} · {!p.config.enabled ? '已停用' : !p.schedule?.at ? '仅手动生成' :
                '每日 ' + p.schedule.at + ' · ' + p.config.timezone}
              {' · '}{p.config.delivery.mode === 'shadow' ? '仅预览' : '确认后投递'}
            </p>
            {p.schedule?.mode === 'due' && p.issue_date !== p.schedule.day && <p>已到运行时间，今日尚无任务</p>}
            {p.issue_date && <p>最近报期 {p.issue_date} · {p.state === 'ready' ? (p.topic_count === 0 ? '本期无入选题' : '已生成') :
              p.state === 'failed' ? '生成失败' : p.state === 'running' ? '生成中' : '排队中'}
              {' · 尝试 '}{p.attempts} 次 · {deliveryStatus(p)}</p>}
            <button
              disabled={busy || !day || !p.config.enabled}
              onClick={() =>
                action(async () => {
                  const r: any = await client.post(root + '/runs', { product: p.product, date: day });
                  select(r.id);
                })
              }
            >
              生成本期
            </button>
            {role !== 'member' && (
              <ProductSettings
                row={p}
                disabled={busy}
                save={(config) =>
                  void action(() =>
                    client.put(root + '/products/' + p.product, { config, previous: p.revision }),
                  )
                }
              />
            )}
          </article>
        ))}
      </div>
      <div className="research-work">
        <aside>
          <h2>运行记录</h2>
          {runs.length === 0 && <p>当前工作区暂无记录</p>}
          {runs.map((r) => (
            <button
              key={r.id}
              aria-pressed={r.id === selected}
              onClick={() => {
                setDetail(null);
                select(r.id);
              }}
            >
              {r.issue_date} · {r.kind === 'study' ? '专题研究' : names[r.product]} · {states[r.state]}
            </button>
          ))}
        </aside>
        {detail && <Body key={detail.id} r={detail} select={select} action={action} />}
      </div>
    </main>
  );
}
export function ResearchProductsPage() {
  const { currentWorkspace } = useAuth();
  return currentWorkspace ? (
    <WorkspacePage key={currentWorkspace.id} role={currentWorkspace.role} />
  ) : (
    <p>请选择研究工作区。</p>
  );
}
