// React.lazy 会复用已拒绝的加载结果。只对只读总览自动重载一次，成功挂载后再解除限制。
const recoveryKey = 'kb.overview.module-reload';

export function isModuleLoadFailure(error: Error | null) {
  return error?.name === 'TypeError' &&
    /^(Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module)/i.test(error.message);
}

export function recoverOverview(error: Error) {
  if (!isModuleLoadFailure(error) || typeof window === 'undefined' ||
      !/^\/kb\/?$/.test(window.location.pathname) || window.navigator.onLine === false) return;
  try {
    if (window.sessionStorage.getItem(recoveryKey)) return;
    window.sessionStorage.setItem(recoveryKey, '1');
    window.location.reload();
  } catch {
    // 无法持久化标记时保留手动重试，避免循环刷新。
  }
}

export function overviewMounted() {
  try {
    window.sessionStorage.removeItem(recoveryKey);
  } catch { /* 禁用存储不影响总览。 */ }
}
