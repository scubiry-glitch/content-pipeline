import { ContentSkeleton } from '../../shared/LoadingFrame';
import { useCallback, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { meetingDetailLink, projectAxisLink, useWorkspaceContext, ViewMetaBar } from '../../shared';
import { knowledgeApi, type CapabilityMatrix, type KnowledgePivot, type PivotSource } from './knowledgeApi';
import { PivotGrid, type AxisFilters, type GridData } from './PivotGrid';
import { useRead, Pending } from './useKnowledgeRead';
import './pivot.css';

type Preset = 'story' | 'capability';
/** 机制说明不再占版面，收进格子 title（悬停格子可见） */
const CELL_HINT: Record<Preset, string> = {
  story: '每个格子统计故事线与成员的配对；同一配对有多个维度值时会计入多个格子。',
  capability: '每个格子统计该项目下标注此能力的不同文档；点选格子可查看文档。',
};
const dimensions: Record<string, string> = {
  domain: '领域',
  subject: '主体',
  topic: '议题',
  storyline: '故事线',
  nodeType: '来源类型',
  signalTier: '信号等级',
  signalType: '信号类型',
  lineStatus: '线状态',
  month: '月份',
  quarter: '季度',
  people: '人物轴',
  projects: '项目轴',
  knowledge: '知识轴',
  program: '文档项目',
  party: '相关方',
  city: '城市',
  groupTag: '讨论群',
  confidential: '密级',
  pinned: '置顶状态',
};
const COMMON_DIMENSIONS = ['subject', 'topic', 'month', 'signalTier'];
const sourceNames: Record<PivotSource, string> = {
  document: '文档',
  discussion: '讨论',
  meeting_question: '会议问题',
  meeting_signal: '会议信号',
};
const valueNames: Record<string, Record<string, string>> = {
  nodeType: sourceNames,
  pinned: { pinned: '置顶', ordinary: '普通' },
  signalTier: { high: '高', mid: '中', low: '低' },
};

function storyGrid(pivot: KnowledgePivot): GridData {
  const labels = (axis: string, items: KnowledgePivot['rows']) =>
    items.map((v) => ({ ...v, label: valueNames[axis]?.[v.id] ?? v.label }));
  return { rows: labels(pivot.row, pivot.rows), cols: labels(pivot.col, pivot.cols), cells: pivot.cells };
}

function capabilityGrid(matrix: CapabilityMatrix, swapped: boolean): GridData {
  const capabilities = matrix.rows.map((r) => ({
    id: r.capabilityId,
    label: r.capabilityName,
    prefix: r.domainName ?? undefined,
    title: `该能力共覆盖 ${r.total} 份不同文档`,
  }));
  const projects = matrix.projects.map((p) => ({
    id: p.key,
    label: p.label,
    href: p.scopeId ? projectAxisLink(p.scopeId) : undefined,
  }));
  const cells = matrix.rows.flatMap((r) =>
    r.cells
      .filter((c) => c.documentCount > 0)
      .map((c) => ({
        row: swapped ? c.projectKey : r.capabilityId,
        col: swapped ? r.capabilityId : c.projectKey,
        count: c.documentCount,
      })),
  );
  return { rows: swapped ? projects : capabilities, cols: swapped ? capabilities : projects, cells };
}

function CellDocuments({
  workspaceId,
  capabilityId,
  projectKey,
  title,
  close,
}: {
  workspaceId: string;
  capabilityId: string;
  projectKey: string;
  title: string;
  close: () => void;
}) {
  const read = useCallback(
    (signal: AbortSignal) => knowledgeApi.getCell(capabilityId, projectKey, workspaceId, signal),
    [capabilityId, projectKey, workspaceId],
  );
  const result = useRead(read);
  const docs = result?.data?.documents;
  return (
    <section className="pivot-docs" aria-label="单元格文档">
      <header>
        <h2>{title}</h2>
        <button onClick={close}>关闭</button>
      </header>
      {!docs ? (
        <Pending error={result?.error} />
      ) : docs.length === 0 ? (
        <p>这个项目还没有该能力的材料。</p>
      ) : (
        <ul>
          {docs.map((d) => (
            <li key={d.id}>
              <Link to={d.is_meeting ? meetingDetailLink(d.id) : '/assets/' + encodeURIComponent(d.id)}>
                {d.title || d.id}
              </Link>
              <small>{d.is_meeting ? '会议' : '文档'}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Filters = { filters: AxisFilters; hideZero: boolean };

function CapabilityPreset({
  workspaceId,
  swapped,
  filters,
  hideZero,
  cellHint,
}: Filters & { workspaceId: string; swapped: boolean; cellHint: string }) {
  const read = useCallback(
    (signal: AbortSignal) => knowledgeApi.getCapabilityMatrix(workspaceId, signal),
    [workspaceId],
  );
  const result = useRead(read);
  const [params, setParams] = useSearchParams();
  const matrix = result?.data;
  const grid = useMemo(() => matrix && capabilityGrid(matrix, swapped), [matrix, swapped]);
  if (!matrix || !grid) return result?.error ? <Pending error={result.error} /> : <ContentSkeleton variant="list" rows={6} label="正在加载能力矩阵…" showBar />;
  const hitCells = matrix.rows.flatMap((r) => r.cells).filter((c) => c.documentCount > 0);
  const evidenceTotal = hitCells.reduce((n, c) => n + c.documentCount, 0);
  const project = params.get('project'),
    capability = params.get('capability');
  const selectedProject = matrix.projects.find((p) => p.key === project);
  const selectedRow = matrix.rows.find((r) => r.capabilityId === capability);
  function pick(row: string, col: string) {
    const next = new URLSearchParams(params);
    next.set('capability', swapped ? col : row);
    next.set('project', swapped ? row : col);
    setParams(next);
  }
  function close() {
    const next = new URLSearchParams(params);
    next.delete('capability');
    setParams(next);
  }
  return (
    <>
      <p className="pivot-summary">
        本表共 {evidenceTotal} 份证据 · 命中 {hitCells.length} 格
        {matrix.untaggedDocuments > 0 && (
          <span
            style={{
              marginLeft: 8,
              fontSize: 11,
              padding: '1px 6px',
              borderRadius: 999,
              background: 'var(--kb-amber-soft, #fffbeb)',
              color: 'var(--kb-amber, #b45309)',
              border: '1px solid var(--kb-amber-soft, #fde68a)',
            }}
          >
            {matrix.untaggedDocuments} 份文档未标注能力
          </span>
        )}
      </p>
      {!matrix.rows.length ? (
        <p role="status">当前工作区还没有能力节点。</p>
      ) : !matrix.projects.length ? (
        <p role="status">当前工作区还没有会议项目或文档项目标注。</p>
      ) : (
        <PivotGrid
          data={grid}
          rowLabel={swapped ? '项目' : '能力'}
          colLabel={swapped ? '能力' : '项目'}
          filters={filters}
          hideZero={hideZero}
          focusRow={swapped ? project : capability}
          focusCol={swapped ? capability : project}
          cellHint={cellHint}
          onPick={pick}
        />
      )}
      {selectedRow && selectedProject && (
        <CellDocuments
          workspaceId={workspaceId}
          capabilityId={selectedRow.capabilityId}
          projectKey={selectedProject.key}
          title={selectedRow.capabilityName + ' × ' + selectedProject.label}
          close={close}
        />
      )}
    </>
  );
}

function StoryPivot({
  workspaceId,
  row,
  col,
  source,
  filters,
  hideZero,
  cellHint,
}: Filters & {
  workspaceId: string;
  row: string;
  col: string;
  source: PivotSource | '';
  cellHint: string;
}) {
  const read = useCallback(
    (signal: AbortSignal) => knowledgeApi.getPivot(workspaceId, row, col, source, signal),
    [workspaceId, row, col, source],
  );
  const result = useRead(read);
  const pivot = result?.data?.data;
  const grid = useMemo(() => pivot && storyGrid(pivot), [pivot]);
  if (!pivot || !grid) return <Pending error={result?.error} />;
  return (
    <>
      <div className="pivot-stats">
        <p className="pivot-summary">
          本表共 {pivot.grandTotal} 份证据 · 命中 {pivot.countedPairs} 格
        </p>
        <ViewMetaBar meta={result!.data!.meta} compact />
      </div>
      <PivotGrid
        data={grid}
        rowLabel={dimensions[row]}
        colLabel={dimensions[col]}
        filters={filters}
        hideZero={hideZero}
        cellHint={cellHint}
      />
    </>
  );
}

function Controls({ workspaceId, preset }: { workspaceId: string; preset: Preset }) {
  const [row, setRow] = useState('subject'),
    [col, setCol] = useState('nodeType');
  const [source, setSource] = useState<PivotSource | ''>('');
  const [swapped, setSwapped] = useState(false);
  const [filters, setFilters] = useState<AxisFilters>({ row: '', col: '' });
  const [hideZero, setHideZero] = useState(true);
  const story = preset === 'story';
  function swap() {
    if (story) {
      setRow(col);
      setCol(row);
    } else setSwapped(!swapped);
    setFilters({ row: filters.col, col: filters.row });
  }
  // 17 维里常用 4 维置顶，其余收进「更多维度」
  const options = (
    <>
      <optgroup label="常用维度">
        {COMMON_DIMENSIONS.map((key) => (
          <option value={key} key={key}>
            {dimensions[key]}
          </option>
        ))}
      </optgroup>
      <optgroup label="更多维度">
        {Object.entries(dimensions)
          .filter(([key]) => !COMMON_DIMENSIONS.includes(key))
          .map(([key, name]) => (
            <option value={key} key={key}>
              {name}
            </option>
          ))}
      </optgroup>
    </>
  );
  return (
    <>
      <div className="pivot-controls">
        {story ? (
          <>
            <label>
              行维度
              <select
                aria-label="行维度"
                value={row}
                onChange={(e) => {
                  setRow(e.target.value);
                  setFilters({ ...filters, row: '' });
                }}
              >
                {options}
              </select>
            </label>
            <label>
              列维度
              <select
                aria-label="列维度"
                value={col}
                onChange={(e) => {
                  setCol(e.target.value);
                  setFilters({ ...filters, col: '' });
                }}
              >
                {options}
              </select>
            </label>
          </>
        ) : (
          <strong>{swapped ? '项目 × 能力' : '能力 × 项目'}</strong>
        )}
        <button
          type="button"
          aria-label="互换行列"
          onClick={swap}
          style={{
            background: 'transparent',
            border: '1px solid transparent',
            padding: '2px 8px',
            minHeight: 28,
            fontSize: 12,
            color: 'var(--kb-ink-2, #4b576a)',
          }}
        >
          互换行列
        </button>
        {story && (
          <label>
            来源类型
            <select
              aria-label="来源类型筛选"
              value={source}
              onChange={(e) => setSource(e.target.value as PivotSource | '')}
            >
              <option value="">全部来源</option>
              {Object.entries(sourceNames).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="pivot-controls">
        <label>
          筛选行
          <input
            type="search"
            aria-label="筛选行"
            value={filters.row}
            onChange={(e) => setFilters({ ...filters, row: e.target.value })}
          />
        </label>
        <label>
          筛选列
          <input
            type="search"
            aria-label="筛选列"
            value={filters.col}
            onChange={(e) => setFilters({ ...filters, col: e.target.value })}
          />
        </label>
        <label className="pivot-checkbox">
          <input
            type="checkbox"
            aria-label="隐藏零值"
            checked={hideZero}
            onChange={(e) => setHideZero(e.target.checked)}
          />
          隐藏零值
        </label>
      </div>
      {story ? (
        <StoryPivot
          workspaceId={workspaceId}
          row={row}
          col={col}
          source={source}
          filters={filters}
          hideZero={hideZero}
          cellHint={CELL_HINT.story}
        />
      ) : (
        <CapabilityPreset
          workspaceId={workspaceId}
          swapped={swapped}
          filters={filters}
          hideZero={hideZero}
          cellHint={CELL_HINT.capability}
        />
      )}
    </>
  );
}

export function PivotPage({ preset = 'story', embedded = false }: { preset?: Preset; embedded?: boolean }) {
  const { workspaceId, loading } = useWorkspaceContext();
  return (
    <div className="knowledge-pivot">
      {/* 被透视矩阵页内嵌时隐藏自身标题与导航，避免双层壳；导航只指向真实存在的 /kb 路由 */}
      {!embedded && (
        <>
          <h1>透视矩阵</h1>
          <nav aria-label="矩阵预设">
            <Link to="/kb/pivot" aria-current={preset === 'story' ? 'page' : undefined}>
              故事线透视
            </Link>
            <Link to="/kb/matrix" aria-current={preset === 'capability' ? 'page' : undefined}>
              能力 × 项目
            </Link>
          </nav>
        </>
      )}
      {loading ? (
        <ContentSkeleton variant="list" rows={6} label="正在加载能力矩阵…" showBar />
      ) : workspaceId ? (
        <Controls key={workspaceId + preset} workspaceId={workspaceId} preset={preset} />
      ) : (
        <p role="status">请选择工作区。</p>
      )}
    </div>
  );
}
