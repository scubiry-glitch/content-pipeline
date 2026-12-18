// Standalone worker entry. Never import the content library barrel, queue handlers or a database client here.
import { configuredArtworkRenderer, DEFAULT_BELLA_GATEWAY, DEFAULT_BELLA_INFOGRAPHIC_MODEL } from './infographics/renderer.js';
import { createMomentWriter } from './moments/claude.js';
import {
  ENRICH_SYSTEM, artworkDigest, destinations, enrichPrompt, validateQueuedImage,
  model, publicEnrichmentDigest, scenes, staticArtStyle, type ContentTask,
} from './remotePrompts.js';

// Only the approved Bella route is available to exchanged jobs. A conflicting override
// makes the capability unavailable even if another provider or usable token exists.
function exchangeRenderer(env: NodeJS.ProcessEnv) {
  const provider = env.CONTENT_INFOGRAPHIC_PROVIDER?.trim().toLowerCase();
  if (provider && provider !== 'bella') return null;
  for (const name of [env.CONTENT_INFOGRAPHIC_MODEL, env.BELLA_INFOGRAPHIC_MODEL, env.MOMENTS_CARD_ART_MODEL]) {
    if (name?.trim() && name.trim() !== DEFAULT_BELLA_INFOGRAPHIC_MODEL) return null;
  }
  for (const base of [env.BELLA_BASE_URL, env.BELLA_API_BASE_URL, env.ANTHROPIC_BASE_URL]) {
    if (!base?.trim()) continue;
    const value = base.trim().replace(/\/+$/, '').replace(/:443(?=\/|$)/, '');
    if (!['', '/v1', '/api/anthropic', '/v1/images/generations'].some(path => value === DEFAULT_BELLA_GATEWAY + path)) {
      return null;
    }
  }
  return configuredArtworkRenderer(env);
}

export function contentCapabilities(env: NodeJS.ProcessEnv): ContentTask[] {
  const enabled: ContentTask[] = [];
  const writer = createMomentWriter(env);
  if (writer?.model === model && destinations.includes(writer.destination)) enabled.push('enrich');
  if (exchangeRenderer(env)) {
    enabled.push('art');
    if (env.CONTENT_INFOGRAPHIC_WORKER_ENABLED !== 'false') enabled.push('infographic');
  }
  return enabled;
}

function readPayload(input: unknown, fields: string[]) {
  const data = input as Record<string, string>;
  const keys = ['workspaceId', 'taskId', ...fields];
  if (!data || typeof data !== 'object' || Object.keys(data).length !== keys.length ||
      !keys.every(k => Object.hasOwn(data, k) && typeof data[k] === 'string' && data[k].length > 0) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(data.workspaceId) ||
      !/^[0-9a-f]{64}$/.test(data.taskId)) throw Error('invalid input');
  return data;
}

export async function computeContentTask(kind: string, input: unknown, env: NodeJS.ProcessEnv) {
  if (kind === 'enrich') {
    const job = readPayload(input, ['destination', 'digest', 'prompt']);
    const writer = createMomentWriter(env);
    const marker = '\n正文：';
    const bodyAt = job.prompt.indexOf(marker);
    if (!writer || writer.model !== model || writer.destination !== job.destination ||
        !destinations.includes(job.destination) || job.digest !== publicEnrichmentDigest ||
        job.prompt.length > 32_768 || !job.prompt.startsWith(enrichPrompt('', '').split(marker)[0]) ||
        bodyAt < 0 || job.prompt.length - bodyAt - marker.length > 12_000) throw Error('invalid input');
    return writer.write(ENRICH_SYSTEM, job.prompt);
  }

  if (kind === 'art' && (input as { subtype?: unknown } | null)?.subtype === 'catalog') {
    const job = readPayload(input, ['subtype', 'digest', 'scene']);
    if (job.digest !== artworkDigest('source-moments', staticArtStyle, scenes) ||
        !Object.hasOwn(scenes, job.scene)) throw Error('invalid input');
    const renderer = exchangeRenderer(env);
    if (!renderer) throw Error('disabled');
    return renderer.render(staticArtStyle, scenes[job.scene as keyof typeof scenes]);
  }

  if (kind !== 'art' && kind !== 'infographic') throw Error('invalid input');
  const fields = ['destination', 'system', 'prompt'];
  const job = readPayload(input, kind === 'art' ? [...fields, 'subtype'] : fields);
  if (kind === 'art' && job.subtype !== 'card') throw Error('invalid input');
  validateQueuedImage(kind, job.destination, job.system, job.prompt);

  // Never use a supplied URL as a network target. It must match the audited destination.
  const renderer = exchangeRenderer(env);
  if (env.CONTENT_INFOGRAPHIC_WORKER_ENABLED === 'false' || !renderer || renderer.destination !== job.destination) throw Error('invalid input');
  return renderer.render(job.system, job.prompt);
}
