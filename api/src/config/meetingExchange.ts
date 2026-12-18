export function exchangeTarget(env: NodeJS.ProcessEnv = process.env) {
  return env.WORKER_EXCHANGE_TARGET?.trim();
}

export function meetingApproval(worker: string, env: NodeJS.ProcessEnv = process.env) {
  if (worker !== exchangeTarget(env) || env.WORKER_ID !== 'local-mac' ||
      env.MN_MODEL_ACCOUNT !== 'bella' || env.MN_STAGED_LLM?.trim() !== 'claude-cli' ||
      env.MN_STAGED_CLAUDE_MODEL?.trim() !== 'glm-5.3-flash' ||
      !/^https:\/\/bella-openapi\.ke\.com(?::443)?(?:\/|$)/.test(env.ANTHROPIC_BASE_URL?.trim() || '')) {
    return;
  }
  return env.MEETING_EXCHANGE_APPROVED_BY?.trim() || undefined;
}
