// webapp/src/shared/WorkspaceAccessNotice.tsx
// 当页面加载因 403/404 失败时，自动检查当前用户已加入的其他工作区是否有该页面权限：
//   - 有权限 → 提示所属工作区并提供一键切换按钮
//   - 无权限 → 清晰告知没有权限，替代生硬的 "API 请求失败 / 记录不存在"

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeftRight, Lock, RefreshCw } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  locateResourceWorkspace,
  type ResourceAccessKind,
  type WorkspaceAccessLocateResult,
  type WorkspaceAccessSummary,
} from './workspaceAccessApi';
import './WorkspaceAccessNotice.css';

function useSafeAuth() {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

export interface WorkspaceAccessNoticeProps {
  /** 要检查的资源类型；当 directDenied=true 时可省略 */
  kind?: ResourceAccessKind;
  /** 资源标识（如会议 id、人物 id、节点 id、故事线 key 等） */
  resourceId?: string | null;
  /** 仅 kind='knowledge_node' 时传入（document / discussion / meeting_question / meeting_signal） */
  sourceKind?: string;
  /** 用于提示文案的资源名称（默认“内容”） */
  resourceLabel?: string;
  /** 原始请求的 HTTP 状态码；非 403/404 的 5xx 等错误不误判为无权限 */
  httpStatus?: number | null;
  /** 非权限错误时的兜底错误文案 */
  fallbackError?: string | null;
  /** 直接展示无权限态（例如 /settings/workspaces/:id 非成员访问），不调用 /locate */
  directDenied?: boolean;
  /** directDenied 时的自定义说明 */
  directMessage?: string;
  /** 返回按钮目标路径 */
  backTo?: string;
  /** 返回按钮文案（默认“首页”） */
  backLabel?: string;
  /** 发生非权限类错误时的重试回调 */
  onRetry?: () => void;
  /** 切换工作区成功后的回调（对未包在 WorkspaceScreen 内的旧页面尤为有用） */
  onSwitched?: (workspace: WorkspaceAccessSummary) => void;
  /** 深色皮肤（如 CEO War Room） */
  tone?: 'light' | 'dark';
  /** 紧凑模式（用于内嵌区域而非整页居中） */
  compact?: boolean;
  /** 仅在检测到其他工作区有权限时渲染切换提示（适合已有内联空态提示的侧栏场景） */
  onlySwitchPrompt?: boolean;
}

function shouldCheckWorkspaceAccess(httpStatus?: number | null): boolean {
  if (httpStatus == null) return true;
  return httpStatus === 403 || httpStatus === 404;
}

export function WorkspaceAccessNotice({
  kind,
  resourceId,
  sourceKind,
  resourceLabel = '页面',
  httpStatus,
  fallbackError,
  directDenied = false,
  directMessage,
  backTo,
  backLabel = '首页',
  onRetry,
  onSwitched,
  tone = 'light',
  compact = false,
  onlySwitchPrompt = false,
}: WorkspaceAccessNoticeProps) {
  const auth = useSafeAuth();
  const knownWorkspaces = Array.isArray(auth?.workspaces) ? auth.workspaces : null;
  const currentWsId = auth?.currentWorkspace?.id ?? null;
  const hasOtherWorkspaces = knownWorkspaces === null
    ? true
    : knownWorkspaces.some((w) => w.id !== currentWsId);
  const canProbe = !directDenied
    && Boolean(kind && resourceId)
    && shouldCheckWorkspaceAccess(httpStatus)
    && hasOtherWorkspaces;

  const [checking, setChecking] = useState(canProbe);
  const [result, setResult] = useState<WorkspaceAccessLocateResult | null>(null);
  const [probeFailed, setProbeFailed] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  useEffect(() => {
    if (!canProbe || !kind || !resourceId) {
      setChecking(false);
      setResult(null);
      setProbeFailed(false);
      return;
    }
    const controller = new AbortController();
    setChecking(true);
    setProbeFailed(false);
    setSwitchError(null);
    locateResourceWorkspace(kind, resourceId, { sourceKind, signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setResult(res);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setResult(null);
        setProbeFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [canProbe, kind, resourceId, sourceKind, currentWsId]);

  const handleSwitch = async (target: WorkspaceAccessSummary) => {
    if (!auth || switchingId) return;
    setSwitchingId(target.id);
    setSwitchError(null);
    try {
      await auth.switchWorkspace(target.id);
      onSwitched?.(target);
    } catch {
      setSwitchError(`切换到工作区「${target.name}」失败，请稍后重试。`);
      setSwitchingId(null);
    }
  };

  const wrapClass = `ws-access-wrap${compact ? ' ws-access-wrap--compact' : ''}`;
  const cardClass = `ws-access-card${tone === 'dark' ? ' ws-access-card--dark' : ''}`;
  const backLink = backTo ? (
    <Link to={backTo} className="ws-access-btn ws-access-btn--secondary">
      返回{backLabel}
    </Link>
  ) : (
    <Link to="/" className="ws-access-btn ws-access-btn--secondary">
      返回首页
    </Link>
  );

  // 1) 正在检测其他工作区权限
  if (checking) {
    if (onlySwitchPrompt) return null;
    return (
      <div className={wrapClass}>
        <div className={cardClass} role="status" aria-live="polite">
          <div className="ws-access-checking">
            正在检查你所在工作区的访问权限…
          </div>
        </div>
      </div>
    );
  }

  // 2) 直接判定无权限（如访问未加入的工作区设置页）
  if (directDenied) {
    if (onlySwitchPrompt) return null;
    return (
      <div className={wrapClass}>
        <div className={cardClass} role="alert">
          <div className="ws-access-head">
            <span className="ws-access-icon" aria-hidden="true"><Lock size={18} /></span>
            <div>
              <h2 className="ws-access-title">没有此{resourceLabel}的访问权限</h2>
              <p className="ws-access-desc">
                {directMessage ?? `你暂无权限访问此${resourceLabel}。如需查看，请联系对应工作区管理员为你开通权限。`}
              </p>
            </div>
          </div>
          <div className="ws-access-actions">{backLink}</div>
        </div>
      </div>
    );
  }

  // 3) 发现当前用户在其他工作区有权限 → 提示并支持一键切换
  if (result?.status === 'switch_workspace' && result.targetWorkspace) {
    const candidates = result.candidateWorkspaces.length > 0
      ? result.candidateWorkspaces
      : [result.targetWorkspace];
    const currentName = result.currentWorkspace?.name ?? auth?.currentWorkspace?.name ?? null;
    const targetName = result.targetWorkspace.name;
    const isMulti = candidates.length > 1;

    return (
      <div className={wrapClass}>
        <div className={cardClass} role="alert" data-workspace-access="switch_workspace">
          <div className="ws-access-head">
            <span className="ws-access-icon ws-access-icon--switch" aria-hidden="true">
              <ArrowLeftRight size={18} />
            </span>
            <div>
              <h2 className="ws-access-title">
                {isMulti
                  ? `当前工作区无权访问此${resourceLabel}`
                  : `此${resourceLabel}属于「${targetName}」工作区`}
              </h2>
              <p className="ws-access-desc">
                {isMulti
                  ? `${currentName ? `你当前位于工作区「${currentName}」，` : ''}你在以下工作区拥有此${resourceLabel}的访问权限，切换后即可查看：`
                  : currentName
                    ? `你当前位于工作区「${currentName}」，你在「${targetName}」工作区拥有此${resourceLabel}的访问权限，切换后即可查看。`
                    : `你当前尚未选择工作区，你在「${targetName}」工作区拥有此${resourceLabel}的访问权限，切换后即可查看。`}
              </p>
              {switchError && <p className="ws-access-error">{switchError}</p>}
            </div>
          </div>
          <div className="ws-access-actions">
            {candidates.map((ws) => (
              <button
                key={ws.id}
                type="button"
                className="ws-access-btn ws-access-btn--primary"
                disabled={Boolean(switchingId)}
                onClick={() => { void handleSwitch(ws); }}
              >
                <ArrowLeftRight size={15} aria-hidden="true" />
                {switchingId === ws.id
                  ? `正在切换到「${ws.name}」…`
                  : `切换到「${ws.name}」并查看`}
              </button>
            ))}
            {backLink}
          </div>
        </div>
      </div>
    );
  }

  if (onlySwitchPrompt) return null;

  // 4) 用户尚未加入任何工作区（后端判定或本地已知 workspaces 为空）
  const localNoWorkspace = knownWorkspaces !== null && knownWorkspaces.length === 0 && shouldCheckWorkspaceAccess(httpStatus);
  if (result?.status === 'no_workspace' || localNoWorkspace) {
    return (
      <div className={wrapClass}>
        <div className={cardClass} role="alert" data-workspace-access="no_workspace">
          <div className="ws-access-head">
            <span className="ws-access-icon" aria-hidden="true"><Lock size={18} /></span>
            <div>
              <h2 className="ws-access-title">尚未加入任何工作区</h2>
              <p className="ws-access-desc">
                你的当前账号未加入任何工作区，无法访问此{resourceLabel}。请联系管理员邀请你加入对应工作区。
              </p>
            </div>
          </div>
          <div className="ws-access-actions">{backLink}</div>
        </div>
      </div>
    );
  }

  // 5) 非权限类错误（5xx / 网络异常 / 资源就在当前工作区却加载失败 / 诊断接口异常）
  const isAccessStatus = shouldCheckWorkspaceAccess(httpStatus);
  if (!isAccessStatus || probeFailed || result?.status === 'in_current_workspace') {
    return (
      <div className={wrapClass}>
        <div className={cardClass} role="alert" data-workspace-access="load_error">
          <div className="ws-access-head">
            <span className="ws-access-icon ws-access-icon--error" aria-hidden="true">
              <AlertCircle size={18} />
            </span>
            <div>
              <h2 className="ws-access-title">暂时无法加载此{resourceLabel}</h2>
              <p className="ws-access-desc">
                {fallbackError || '服务暂时不可用或请求异常，请稍后重试。'}
              </p>
            </div>
          </div>
          <div className="ws-access-actions">
            {onRetry && (
              <button type="button" className="ws-access-btn ws-access-btn--primary" onClick={onRetry}>
                <RefreshCw size={14} aria-hidden="true" />
                重试
              </button>
            )}
            {backLink}
          </div>
        </div>
      </div>
    );
  }

  // 6) 当前工作区及其他所有已加入工作区均无权限（或内容不存在/已删除）
  const currentId = result?.currentWorkspace?.id ?? auth?.currentWorkspace?.id ?? null;
  const otherWorkspaceCount = auth?.workspaces
    ? auth.workspaces.filter((w) => w.id !== currentId).length
    : 0;

  return (
    <div className={wrapClass}>
      <div className={cardClass} role="alert" data-workspace-access="no_access">
        <div className="ws-access-head">
          <span className="ws-access-icon" aria-hidden="true"><Lock size={18} /></span>
          <div>
            <h2 className="ws-access-title">没有此{resourceLabel}的访问权限</h2>
            <p className="ws-access-desc">
              {otherWorkspaceCount > 0
                ? `已检查当前工作区及你所在的其他 ${otherWorkspaceCount} 个工作区，均无此${resourceLabel}的访问权限（或内容不存在、已被删除）。如需查看，请联系对应工作区管理员开通权限。`
                : `当前工作区没有此${resourceLabel}的访问权限（或内容不存在、已被删除）。如需查看，请联系对应工作区管理员开通权限。`}
            </p>
          </div>
        </div>
        <div className="ws-access-actions">{backLink}</div>
      </div>
    </div>
  );
}
