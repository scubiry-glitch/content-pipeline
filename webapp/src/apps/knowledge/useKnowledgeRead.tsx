import { useEffect, useState } from 'react';

// 切换请求时在渲染阶段清除旧结果，晚到的响应也不能恢复旧工作区的内容。
export function useRead<T>(read: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{ read: typeof read; data?: T; error?: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ read, data });
      },
      (error) => {
        if (!controller.signal.aborted) setResult({ read, error: String(error?.message ?? error) });
      },
    );
    return () => controller.abort();
  }, [read]);
  return result?.read === read ? result : null;
}

export function Pending({ error }: { error?: string }) {
  return error ? <p role="alert">加载失败：{error}</p> : <p role="status">加载中…</p>;
}
