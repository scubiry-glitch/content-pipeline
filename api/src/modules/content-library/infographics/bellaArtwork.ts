import { evaluateEgressGate, type EgressDbLike } from '../../../kernel/egress/index.js';
import { artworkDigest, staticArtDestination } from '../remotePrompts.js';
import { configuredArtworkRenderer, DEFAULT_BELLA_INFOGRAPHIC_MODEL as model, type RasterImage } from './renderer.js';

// For static, public artwork only. A task can select a reviewed key; it cannot append source text.
// The approval covers the exact catalog, model, task and destination. A change invalidates it.
export function bellaArtwork<K extends string>(task: string, instructions: string, scenes: Record<K, string>) {
  const catalog = Object.freeze({ ...scenes });
  const digest = artworkDigest(task, instructions, catalog);

  function bind(
    env: NodeJS.ProcessEnv, approval: string | undefined, actor: string | undefined,
    remote?: (workspaceId: string, kind: K, attempt: number) => Promise<RasterImage>,
  ) {
    const confirmedBy = actor?.trim();
    if (approval !== digest || !confirmedBy) return null;
    const renderer = remote ? null : configuredArtworkRenderer(env);
    if (!remote && !renderer) return null;

    // Caller must commit the gate and claim together before invoking the returned function.
    return async (db: EgressDbLike, workspaceId: string, kind: K, attempt = 1) => {
      if (!Object.hasOwn(catalog, kind)) throw Error('画意未获确认');
      const scene = catalog[kind];
      const gate = await evaluateEgressGate(db, {
        workspaceId, channel: 'infographic', destination: staticArtDestination,
        items: [{ id: task + '/' + kind, confidentiality: 'public' }],
        payloadSummary: JSON.stringify({ model, prompt: instructions + '\n\n' + scene, response_format: 'b64_json', watermark: false }),
        actorId: confirmedBy, humanConfirmed: true, confirmedBy,
      });
      if (!gate.allowed || !gate.auditId) return null;
      return () => remote ? remote(workspaceId, kind, attempt) : renderer!.render(instructions, scene);
    };
  }
  return { digest, bind };
}
