import { useCallback, useState } from 'react';
import { newUuid } from '../../shared/newUuid';
import { ViewMetaBar } from '../../shared';
import type { StoryContext } from './storiesApi';
import { timelineApi, type Rule, type RuleFields } from './timelineApi';
import { Pending, useRead } from './useKnowledgeRead';
const defaults: RuleFields = { name: '', type: 'group-keyword', enabled: true, keywords: [], groupIds: [] };
function split(text: string) {
  return [
    ...new Set(
      text
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}
function RuleForm({
  initial,
  groups,
  save,
  cancel,
  busy,
}: {
  initial: RuleFields;
  groups: string[];
  save: (fields: RuleFields) => void;
  cancel: () => void;
  busy: boolean;
}) {
  const [name, setName] = useState(initial.name),
    [type, setType] = useState(initial.type),
    [keywords, setWords] = useState(initial.keywords.join('，')),
    [ids, setIds] = useState(initial.groupIds.join('，'));
  const fields = {
    name: name.trim(),
    type,
    keywords: split(keywords),
    groupIds: type === 'group-keyword' ? split(ids) : [],
    enabled: initial.enabled,
  };
  const valid =
    fields.name && fields.keywords.length && (type === 'cross-group-keyword' || fields.groupIds.length);
  return (
    <fieldset disabled={busy}>
      <legend>规则设置</legend>
      <label>
        规则名称{' '}
        <input aria-label="规则名称" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        规则类型{' '}
        <select
          aria-label="规则类型"
          value={type}
          onChange={(e) => setType(e.target.value as RuleFields['type'])}
        >
          <option value="group-keyword">指定群＋关键词</option>
          <option value="cross-group-keyword">跨群关键词</option>
        </select>
      </label>
      {type === 'group-keyword' && (
        <label>
          群 ID（多个以逗号分隔）{' '}
          <input
            aria-label="群 ID"
            value={ids}
            list="timeline-groups"
            onChange={(e) => setIds(e.target.value)}
          />
          <datalist id="timeline-groups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </label>
      )}
      <label>
        关键词（匹配任一，多个以逗号分隔）{' '}
        <input aria-label="关键词" value={keywords} onChange={(e) => setWords(e.target.value)} />
      </label>
      <button type="button" aria-label="保存规则" disabled={!valid} onClick={() => save(fields)}>
        保存规则
      </button>
      <button type="button" onClick={cancel}>
        取消
      </button>
    </fieldset>
  );
}
function fieldsOf(rule: Rule): RuleFields {
  const { name, type, enabled, groupIds, keywords } = rule;
  return { name, type, enabled, groupIds, keywords };
}
export function TimelineRules({
  ctx,
  openChain,
  openRule,
}: {
  ctx: StoryContext;
  openChain: (id: string) => void;
  openRule: (id: string) => void;
}) {
  const [version, setVersion] = useState(0),
    [edit, setEdit] = useState<{ id: string; revision: number; fields: RuleFields } | null>(null),
    [deleting, setDeleting] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const read = useCallback((s: AbortSignal) => timelineApi.rules(ctx, s), [ctx, version]);
  const result = useRead(read);
  async function change(job: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await job();
      setEdit(null);
      setDeleting('');
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  if (!result?.data) return <Pending error={result?.error} />;
  const { meta, data } = result.data;
  return (
    <>
      <ViewMetaBar meta={meta} compact />
      <p>规则归当前工作区，匹配数按所选范围计算。</p>
      {data.editable ? (
        <button
          type="button"
          aria-label="新增规则"
          disabled={busy}
          onClick={() => {
            setDeleting('');
            setError('');
            setEdit({ id: newUuid(), revision: 0, fields: defaults });
          }}
        >
          新增规则
        </button>
      ) : (
        <p>当前数据库仅支持查看规则。</p>
      )}
      {edit && (
        <RuleForm
          key={edit.id}
          initial={edit.fields}
          groups={data.groups}
          busy={busy}
          cancel={() => setEdit(null)}
          save={(fields) => change(() => timelineApi.save(ctx.workspaceId, edit.id, edit.revision, fields))}
        />
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            type="button"
            onClick={() => {
              setEdit(null);
              setDeleting('');
              setError('');
              setVersion((v) => v + 1);
            }}
          >
            重新读取
          </button>
        </p>
      )}
      {!data.rules.length && <p role="status">当前工作区暂无时间链规则。</p>}
      {data.rules.map((r) => (
        <section className="time-chain" key={r.id}>
          <h3>{r.name}</h3>
          <p>
            {r.enabled ? '已启用' : '已停用'} ·{' '}
            {r.type === 'group-keyword' ? '指定群 ' + r.groupIds.join('、') : '跨群'} · {r.keywords.join('、')}
          </p>
          <details>
            <summary>匹配讨论（{r.matches.length}）</summary>
            <ul>
              {r.matches.map((m) => (
                <li key={m.id}>
                  <>
                    {m.hasTimeline ? (
                      <button type="button" onClick={() => openChain(m.id)}>
                        {m.title}
                      </button>
                    ) : (
                      <span>{m.title} · 暂无事件</span>
                    )}
                  </>
                </li>
              ))}
            </ul>
          </details>
          {r.enabled && r.matches.some((m) => m.hasTimeline) && (
            <button type="button" onClick={() => openRule(r.id)}>
              查看匹配时间链
            </button>
          )}
          {data.editable && (
            <div className="axis-controls">
              <button
                aria-label={'编辑 ' + r.name}
                disabled={busy}
                onClick={() => {
                  setDeleting('');
                  setError('');
                  setEdit({ id: r.id, revision: r.revision, fields: fieldsOf(r) });
                }}
              >
                编辑
              </button>
              <button
                aria-label={(r.enabled ? '停用 ' : '启用 ') + r.name}
                disabled={busy}
                onClick={() =>
                  change(() =>
                    timelineApi.save(ctx.workspaceId, r.id, r.revision, {
                      ...fieldsOf(r),
                      enabled: !r.enabled,
                    }),
                  )
                }
              >
                {r.enabled ? '停用' : '启用'}
              </button>
              {deleting === r.id ? (
                <>
                  <button
                    aria-label={'确认删除 ' + r.name}
                    disabled={busy}
                    onClick={() => change(() => timelineApi.remove(ctx.workspaceId, r.id, r.revision))}
                  >
                    确认删除「{r.name}」
                  </button>
                  <button onClick={() => setDeleting('')}>取消</button>
                </>
              ) : (
                <button
                  aria-label={'删除 ' + r.name}
                  disabled={busy}
                  onClick={() => {
                    setEdit(null);
                    setDeleting(r.id);
                  }}
                >
                  删除
                </button>
              )}
            </div>
          )}
        </section>
      ))}
    </>
  );
}
