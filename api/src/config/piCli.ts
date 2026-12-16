// pi CLI（pi -p）provider 的配置读取 —— 集中在 src/config/（棘轮 G4.1：process.env 读取收敛到配置层）
// 变量：
//   PI_CLI_BIN               pi 可执行文件（默认 pi）
//   PI_CLI_PROVIDER / PI_PROVIDER   pi 的 provider（默认 bella）
//   MN_STAGED_PI_MODEL       staged 用 pi 时的模型回退（默认 PI_MODEL，再默认 GLM-5.3-Flash）
//   MN_STAGED_PI_THINKING    透传 --thinking（不设置 = 不传；glm-5.3-flash 关思考会返回空正文）
//   MN_STAGED_PI_TIMEOUT_MS  单次调用超时（默认 600000；pi 对部分错误形态会挂住，必须硬超时）
export function piCliBin(): string {
  return process.env.PI_CLI_BIN?.trim() || 'pi';
}

export function piCliProvider(): string {
  return process.env.PI_CLI_PROVIDER?.trim() || process.env.PI_PROVIDER?.trim() || 'bella';
}

/** 非 glm 系请求模型（如 sonnet）时的回退模型；glm 系由 provider 原样透传 */
export function piCliFallbackModel(): string {
  return process.env.MN_STAGED_PI_MODEL?.trim()
    || process.env.PI_MODEL?.trim()
    || 'GLM-5.3-Flash';
}

/** 显式设置时返回透传值（如 off/minimal/low/...），未设置返回 null（不传 --thinking） */
export function piCliThinking(): string | null {
  const v = process.env.MN_STAGED_PI_THINKING?.trim();
  return v ? v : null;
}

export function piCliTimeoutMs(): number {
  const n = Number(process.env.MN_STAGED_PI_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 600_000;
}

/** 子进程环境快照（浅拷贝）：pi 用自己的 auth.json 鉴权，不剥网关变量 */
export function piCliChildEnv(): NodeJS.ProcessEnv {
  return { ...process.env };
}

/** 每个 worker 进程的 pi 子进程上限，独立于会议并发。 */
export function piCliConcurrency(): number {
  const n = Number(process.env.MN_STAGED_PI_CONCURRENCY);
  return Number.isSafeInteger(n) && n > 0 ? n : 2;
}
