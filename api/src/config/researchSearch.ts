/** A second provider is available only when Bella is primary and DeepSeek is configured. */
export function researchSearchFallbackAvailable(env = process.env) {
  return Boolean(env.BELLA_API_KEY && env.BELLA_API_BASE && env.DEEPSEEK_API_KEY);
}
