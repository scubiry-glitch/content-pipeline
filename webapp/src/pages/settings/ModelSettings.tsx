import { useEffect, useState } from 'react';
import { Check, ChevronDown, CircleAlert, Cpu, Radio, RotateCcw } from 'lucide-react';
import { llmConfigApi, type ModelConfigResponse, type ModelRoutingRule } from '../../api/client';
import './ModelSettings.css';

const PROVIDERS: Record<string, string> = {
  siliconflow: 'SiliconFlow', 'volcano-engine': '火山引擎', kimi: 'Kimi', claude: 'Claude',
  openai: 'OpenAI', 'dashboard-llm': 'Dashboard LLM', 'claude-code': 'Claude Code',
};
const TASKS: Record<string, string> = {
  planning: '选题规划', analysis: '数据分析', blue_team_review: '蓝军评审', writing: '正文写作',
  content_library: '内容库解析', expert_library: '专家库生成', summarization: '摘要生成',
  tagging: '标签分类', embedding: '向量嵌入', health_check: '健康检查',
};
const PRIORITY = { quality: '质量优先', speed: '速度优先', cost: '成本优先' };
const TEST_PROMPT = '请用一句话回答：1+1等于几？';
const providerName = (id: string) => PROVIDERS[id] ?? id;

type Probe = 'idle' | 'confirm' | 'testing' | 'failed' | { model?: string; latencyMs?: number };

function ProviderRow({ id, models }: { id: string; models: string[] }) {
  const [probe, setProbe] = useState<Probe>('idle');
  const label = providerName(id);
  const confirming = probe === 'confirm';
  const pending = probe === 'testing';
  const result = typeof probe === 'object' ? probe : null;
  const details = result && [result.model, result.latencyMs != null && `${result.latencyMs} ms`].filter(Boolean).join(' · ');

  async function test() {
    if (!confirming) return;
    setProbe('testing');
    try {
      const response = await llmConfigApi.testProvider(id, TEST_PROMPT);
      setProbe(response?.success
        ? { model: response.model, latencyMs: response.latencyMs }
        : 'failed');
    } catch {
      setProbe('failed');
    }
  }

  return (
    <li className="pm-service" onKeyDown={event => {
      if (confirming && event.key === 'Escape') setProbe('idle');
    }}>
      <div className="pm-info">
        <div className="pm-name">
          <strong>{label}</strong>
          <span role="status" className={result ? 'pm-ok' : probe === 'failed' ? 'pm-error' : undefined}>
            {result ? '已连通' : pending ? '测试中…' : probe === 'failed' ? '测试失败' : !confirming && '未测试'}
          </span>
        </div>
        {models.length > 1 ? (
          <details>
            <summary>{models[0]} 等 {models.length} 个模型<ChevronDown size={13} aria-hidden /></summary>
            <p>{models.slice(1).join('、')}</p>
          </details>
        ) : <p>{models[0] || '未列出可用模型'}</p>}
        {details && <p className="pm-ok">{details}</p>}
      </div>
      <button type="button" className="pref-button" disabled={pending}
        aria-label={confirming ? `取消测试 ${label}` : `测试 ${label} 连通性`}
        aria-expanded={confirming}
        onClick={() => setProbe(confirming ? 'idle' : 'confirm')}>
        {!confirming && <Radio size={15} aria-hidden />}
        {confirming ? '取消' : pending ? '测试中…' : probe === 'failed' ? '重新测试' : '测试连通'}
      </button>
      {confirming && (
        <div className="pm-confirm" role="group" aria-label={`确认测试 ${label}`}>
          <div>将向 {label} 发送“{TEST_PROMPT}”<p>这会实际调用模型，可能产生费用。</p></div>
          <button type="button" className="pref-button is-primary" onClick={test}>确认测试</button>
        </div>
      )}
    </li>
  );
}

type SaveState = 'idle' | 'saving' | 'saved' | 'failed' | 'partial';
type ProviderField = 'preferredProvider' | 'fallbackProvider';

function changed(rule: ModelRoutingRule, saved: ModelRoutingRule) {
  return rule.preferredProvider !== saved.preferredProvider ||
    (rule.fallbackProvider ?? '') !== (saved.fallbackProvider ?? '');
}

function ProviderSelect({ providers, value, field, task, disabled, excluded, onChange }: {
  providers: string[];
  value: string;
  field: ProviderField;
  task: string;
  disabled: boolean;
  excluded?: string;
  onChange: (provider: string) => void;
}) {
  const optional = field === 'fallbackProvider';
  const label = optional ? '备用服务' : '主服务';
  const missing = !!value && !providers.includes(value);
  return (
    <label className="pm-select">
      <span>{label}</span>
      <select aria-label={`${task}的${label}`} value={value} disabled={disabled}
        onChange={event => onChange(event.target.value)}>
        {optional && <option value="">无</option>}
        {!optional && !value && <option value="" disabled>请选择服务</option>}
        {missing && <option value={value} disabled>{providerName(value)}（未注册）</option>}
        {providers.map(id => <option key={id} value={id} disabled={id === excluded}>{providerName(id)}</option>)}
      </select>
      <ChevronDown size={15} aria-hidden />
    </label>
  );
}

function ModelPanel({ config }: { config: ModelConfigResponse }) {
  const [rules, setRules] = useState(config.routingRules);
  const [saved, setSaved] = useState(config.routingRules);
  const [status, setStatus] = useState<SaveState>('idle');
  const providers = Object.keys(config.providers);
  const edits = rules.filter((row, i) => changed(row, saved[i]));
  const dirty = edits.length > 0;
  const saving = status === 'saving';
  const invalid = edits.some(row => !providers.includes(row.preferredProvider) ||
    (!!row.fallbackProvider && (!providers.includes(row.fallbackProvider) || row.preferredProvider === row.fallbackProvider)));

  function change(i: number, field: ProviderField, value: string) {
    if (saving) return;
    setRules(rows => rows.map((rule, index) => {
      if (index !== i) return rule;
      const next = { ...rule, [field]: value };
      // 选中原备用服务作主服务时，显式清空重复项。接口会忽略 undefined。
      if (next.preferredProvider === next.fallbackProvider) next.fallbackProvider = '';
      return next;
    }));
    setStatus('idle');
  }

  async function save() {
    if (!dirty || invalid || saving) return;
    setStatus('saving');
    try {
      const response = await llmConfigApi.updateConfig({
        routingRules: edits.map(({ taskType, preferredProvider, fallbackProvider, priority }) => ({
          taskType, preferredProvider, fallbackProvider: fallbackProvider ?? '', priority,
        })),
      });
      if (response?.status !== 'success' || response.data?.updatedRules !== edits.length) {
        setStatus('partial');
        return;
      }
      setSaved(rules);
      setStatus('saved');
    } catch {
      setStatus('failed');
    }
  }

  const problem = invalid ? '请为改动的任务选择已注册的服务。'
    : status === 'failed' ? '保存失败，已保留更改，请重试。'
    : status === 'partial' ? '部分更改未确认，请重新保存。' : null;

  return (
    <div className="pref-models" data-dirty={dirty ? 'true' : 'false'}>
      <h2>模型服务</h2>
      <section className="pref-card" aria-label="模型与服务商">
        <div className="pm-default">
          <span className="pm-symbol"><Cpu size={20} aria-hidden /></span>
          <div className="pm-info">
            <strong>全局默认模型</strong>
            <p>由服务器设置</p>
          </div>
          <code>{config.env.DEFAULT_LLM_MODEL || 'kimi-for-coding'}</code>
        </div>
        {providers.length ? (
          <ul aria-label="已注册服务">
            {providers.map(id => <ProviderRow id={id} models={config.providers[id].models} key={id} />)}
          </ul>
        ) : <p className="pm-empty">暂无已注册的模型服务。</p>}
      </section>

      <section aria-labelledby="pref-routing-title">
        <h3 id="pref-routing-title">任务路由</h3>
        <p className="pm-description">为不同任务选择主服务和备用服务。保存后对所有工作区生效，服务重启后还原。</p>
        <div className="pref-card">
          {rules.length ? (
            <>
              <div className="pm-grid pm-column-head" aria-hidden>
                <span>任务</span><span>主服务</span><span>备用服务</span>
              </div>
              <ul aria-label="任务路由">
                {rules.map((row, index) => {
                  const task = TASKS[row.taskType] ?? row.taskType;
                  const edited = changed(row, saved[index]);
                  const duplicate = !!row.fallbackProvider && row.fallbackProvider === row.preferredProvider;
                  return (
                    <li className={`pm-grid pm-task${edited ? ' is-edited' : ''}`} key={row.taskType}>
                      <div className="pm-task-label">
                        <strong>{task}</strong>
                        <span>{PRIORITY[row.priority] ?? row.priority}{edited && ' · 待保存'}</span>
                      </div>
                      <ProviderSelect task={task} field="preferredProvider" value={row.preferredProvider}
                        providers={providers} disabled={saving || !providers.length}
                        onChange={value => change(index, 'preferredProvider', value)} />
                      <ProviderSelect task={task} field="fallbackProvider" value={row.fallbackProvider ?? ''}
                        providers={providers} excluded={row.preferredProvider}
                        disabled={saving || !providers.length}
                        onChange={value => change(index, 'fallbackProvider', value)} />
                      {duplicate && <p className="pm-error">主服务与备用服务重复，请更换或清空备用服务。</p>}
                    </li>
                  );
                })}
              </ul>
              <div className="pm-actions">
                {problem ? <p role="alert" className="pm-error"><CircleAlert size={15} aria-hidden />{problem}</p>
                  : <p role="status" className={status === 'saved' ? 'pm-ok' : undefined}>
                    {status === 'saved' ? <><Check size={15} aria-hidden />已保存</>
                      : saving ? '正在保存…' : dirty ? `${edits.length} 项待保存` : '暂无更改'}
                  </p>}
                <div>
                  <button type="button" className="pref-button" disabled={!dirty || saving}
                    onClick={() => { setRules(saved); setStatus('idle'); }}>
                    <RotateCcw size={14} aria-hidden />撤销
                  </button>
                  <button type="button" className="pref-button is-primary" disabled={!dirty || invalid || saving} onClick={save}>
                    {saving ? '保存中…' : '保存更改'}
                  </button>
                </div>
              </div>
            </>
          ) : <p className="pm-empty">暂无任务路由。</p>}
        </div>
      </section>
    </div>
  );
}

export function ModelSettings() {
  const [config, setConfig] = useState<ModelConfigResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    llmConfigApi.getConfig().then(result => {
      if (!active) return;
      if (!result?.env || !result.providers || !Array.isArray(result.routingRules)) setFailed(true);
      else setConfig(result);
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt]);

  if (config) return <ModelPanel config={config} />;
  return (
    <div className="pref-models">
      <h2>模型服务</h2>
      <div className="pref-card pm-load">
        {failed ? <>
          <p role="alert">模型配置读取失败，请重试。</p>
          <button type="button" className="pref-button" onClick={() => {
            setFailed(false);
            setAttempt(n => n + 1);
          }}>重试</button>
        </> : <p role="status">正在读取模型配置…</p>}
      </div>
    </div>
  );
}
