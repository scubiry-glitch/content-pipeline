// webapp/src/apps/ceo/planning/DailyPushSettingsPanel.tsx
// A5.3 每日焦点推送设置（Webhook 来源优先级展示、工作区 Webhook/Chat 保存、立即推送）
import { useEffect, useState } from 'react';
import { ceoPlanningApi, type DailyPushSettingsView } from './planningApi';

const SOURCE_LABEL: Record<DailyPushSettingsView['source'], string> = {
  request_override: '单次覆盖',
  workspace_setting: '工作区配置',
  env_default: '环境变量默认',
  none: '未配置（仅预演）',
};

export function DailyPushSettingsPanel({
  scopeId,
  onPushed,
}: {
  scopeId: string | null;
  onPushed?: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<DailyPushSettingsView | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [clearWebhook, setClearWebhook] = useState(false);
  const [chatId, setChatId] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    ceoPlanningApi
      .getPushSettings()
      .then((res) => {
        if (cancelled) return;
        setSettings(res);
        setChatId(res.chatId ?? '');
        setEnabled(res.enabled);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const next = await ceoPlanningApi.savePushSettings({
        webhookUrl: clearWebhook ? null : webhookUrl.trim() || undefined,
        ...(chatId !== (settings?.chatId ?? '') && { chatId: chatId.trim() || null }),
        enabled,
      });
      setSettings(next);
      setChatId(next.chatId ?? '');
      setWebhookUrl('');
      setClearWebhook(false);
      setStatusMsg(`推送设置已保存（当前生效来源：${SOURCE_LABEL[next.source]}）。`);
    } catch (e: any) {
      setStatusMsg(`保存失败：${e?.message ?? String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handlePushNow = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await ceoPlanningApi.pushNow({ scopeId });
      if (res.blocked) {
        setStatusMsg(`推送已被外发门禁拦截：${res.message}`);
      } else {
        const msg = res.delivered
          ? `已立即推送每日焦点（通道 ${res.mode}，来源 ${SOURCE_LABEL[res.destinationSource]}）。`
          : `未配置外部通道，已完成预演（dry_run，来源 ${SOURCE_LABEL[res.destinationSource]}）。`;
        setStatusMsg(msg);
        onPushed?.(msg);
      }
    } catch (e: any) {
      setStatusMsg(`立即推送失败：${e?.message ?? String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      style={{
        borderRadius: 12,
        border: '1px solid rgba(244,238,225,0.14)',
        background: 'rgba(20, 26, 36, 0.56)',
        padding: '12px 16px',
        fontSize: 12,
        color: '#f4eee1',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 13 }}>日报推送设置</strong>
          {settings && (
            <span style={{ padding: '2px 8px', borderRadius: 999, background: 'rgba(147,197,253,0.15)', color: '#93c5fd' }}>
              来源优先级：{SOURCE_LABEL[settings.source]}
            </span>
          )}
          {settings?.webhookMasked && (
            <span style={{ color: 'rgba(244,238,225,0.6)' }}>Webhook: {settings.webhookMasked}</span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            disabled={busy}
            onClick={handlePushNow}
            style={{ padding: '4px 10px', borderRadius: 6, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: 12 }}
          >
            {busy ? '处理中…' : '立即推送'}
          </button>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid rgba(244,238,225,0.2)', background: 'transparent', color: '#f4eee1', cursor: 'pointer', fontSize: 12 }}
          >
            {open ? '收起配置' : '配置通道'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div role="status" style={{ marginTop: 8, color: statusMsg.includes('失败') || statusMsg.includes('拦截') ? '#fca5a5' : '#6ee7b7' }}>
          {statusMsg}
        </div>
      )}

      {open && (
        <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="url"
            placeholder="工作区飞书 Webhook URL（覆盖环境变量）"
            value={webhookUrl}
            onChange={(e) => {
              setWebhookUrl(e.target.value);
              setClearWebhook(false);
            }}
            style={{ flex: 1, minWidth: 240, padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(244,238,225,0.25)', background: 'rgba(0,0,0,0.25)', color: '#fff', fontSize: 12 }}
          />
          {settings?.hasWorkspaceWebhook && (
            <label>
              <input
                type="checkbox"
                checked={clearWebhook}
                onChange={(event) => {
                  setClearWebhook(event.target.checked);
                  setWebhookUrl('');
                }}
              />
              清除已保存的 Webhook
            </label>
          )}
          <input
            type="text"
            placeholder="飞书群 Chat ID（可选，如 oc_xxx）"
            value={chatId}
            onChange={(e) => setChatId(e.target.value)}
            style={{ width: 190, padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(244,238,225,0.25)', background: 'rgba(0,0,0,0.25)', color: '#fff', fontSize: 12 }}
          />
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>启用</span>
          </label>
          <button
            type="button"
            disabled={busy || !settings}
            onClick={handleSave}
            style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid #d9b88e', background: 'rgba(217,184,142,0.18)', color: '#f4eee1', cursor: 'pointer', fontSize: 12 }}
          >
            保存配置
          </button>
        </div>
      )}
    </section>
  );
}
