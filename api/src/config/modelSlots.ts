import { readBellaMaster } from '../kernel/operations/bellaVault.js';
import { isAbsolute, basename } from 'node:path';

export function bellaClaudeWrapper(env: NodeJS.ProcessEnv = process.env) {
  const file = env.MN_BELLA_CLAUDE_WRAPPER?.trim();
  if (!file) return;
  if (!isAbsolute(file) || basename(file) !== 'claude-cli-wrapper.sh') throw Error('Invalid Bella wrapper');
  return file;
}

export function modelSlotSettings(env: NodeJS.ProcessEnv = process.env) {
  const account = env.MN_MODEL_ACCOUNT?.trim();
  const file = env.MN_BELLA_KEY_FILE?.trim();
  if (!account && !file) return;
  const limit = Number(env.MN_MODEL_ACCOUNT_LIMIT ?? 2);
  if (!account || !Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid model account configuration');
  if (!file || account !== 'bella') return { account, limit };
  const baseUrl = env.BELLA_API_BASE?.trim() || 'http://127.0.0.1:18900';
  return { account, limit, vault: { master: readBellaMaster(file), baseUrl } };
}
