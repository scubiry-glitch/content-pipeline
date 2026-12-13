import { createHash } from 'node:crypto';
import { evaluateEgressGate, type EgressDbLike } from '../../../kernel/egress/index.js';
import {
  createBellaSeedreamRenderer, DEFAULT_BELLA_GATEWAY, DEFAULT_BELLA_INFOGRAPHIC_MODEL, readClaudeSettingsBella,
} from './renderer.js';

const model = DEFAULT_BELLA_INFOGRAPHIC_MODEL;
const destination = DEFAULT_BELLA_GATEWAY + '/v1/images/generations';

// For static, public artwork only. A task can select a reviewed key; it cannot append source text.
// The approval covers the exact catalog, model, task and destination. A change invalidates it.
export function bellaArtwork<K extends string>(task: string, instructions: string, scenes: Record<K, string>) {
  const catalog = Object.freeze({ ...scenes });
  const digest = createHash('sha256')
    .update(JSON.stringify({ task, destination, model, instructions, catalog }))
    .digest('hex');

  function bind(env: NodeJS.ProcessEnv, approval: string | undefined, actor: string | undefined) {
    const confirmedBy = actor?.trim();
    if (approval !== digest || !confirmedBy) return null;
    const key = env.BELLA_API_KEY?.trim() || env.BELLA_AUTH_TOKEN?.trim()
      || (env.BELLA_DISABLE_CLAUDE_SETTINGS !== 'true' && readClaudeSettingsBella()?.apiKey);
    if (!key) return null;
    const renderer = createBellaSeedreamRenderer(model, key, DEFAULT_BELLA_GATEWAY);

    // Caller must commit the gate and claim together before invoking the returned function.
    return async (db: EgressDbLike, workspaceId: string, kind: K) => {
      if (!Object.hasOwn(catalog, kind)) throw Error('画意未获确认');
      const scene = catalog[kind];
      const gate = await evaluateEgressGate(db, {
        workspaceId, channel: 'infographic', destination: renderer.destination,
        items: [{ id: task + '/' + kind, confidentiality: 'public' }],
        payloadSummary: JSON.stringify({ model, prompt: instructions + '\n\n' + scene, response_format: 'b64_json', watermark: false }),
        actorId: confirmedBy, humanConfirmed: true, confirmedBy,
      });
      if (!gate.allowed || !gate.auditId) return null;
      return () => renderer.render(instructions, scene);
    };
  }
  return { digest, bind };
}
