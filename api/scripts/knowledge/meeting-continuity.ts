import { taskContinuity } from '../../src/modules/meeting-notes/scope/taskContinuity.js';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import {
  semanticProject,
  type SemanticMeeting,
} from '../../src/modules/meeting-notes/scope/projectSemantics.js';
import { encodeLocal } from './localEncoder.js';

type Action = { meeting: string; scope: string; reason: string };
export async function replayTasks(
  root: string,
  ws: string,
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  deny: Set<string>,
  history: { meetingId: string; scopeId: string; boundAt: string }[],
  corpus: SemanticMeeting[],
  first: Action[],
  back: Action[],
) {
  const projects = catalog.filter((s) => s.kind === 'project' && s.status === 'active');
  const allProjects = new Set(projects.map((s) => s.id));
  const norm = (t: string) => t.normalize('NFKC').trim().toLowerCase();
  const names = projects.map((s) =>
    [...new Set([s.name, ...(s.aliases ?? [])].map(norm))].filter(
      (n) =>
        n.length >= 2 &&
        !catalog.some((t) => t.id !== s.id && [t.name, ...(t.aliases ?? [])].map(norm).includes(n)),
    ),
  );
  const vectors = await encodeLocal(
    root,
    projects.map((s, i) => [...names[i], s.description ?? ''].join(' ')),
  );
  const sources = new Map(corpus.filter((c) => c.workspace === ws).map((c) => [c.id, c]));
  const visible = docs.filter((d) => sources.has(d.id));
  const bodies = new Map(visible.map((m) => [m.id, norm(m.text)]));
  const active = new Set(catalog.filter((s) => s.status === 'active').map((s) => s.id));
  function run(bindings: typeof history, base: Action[]) {
    const result = taskContinuity(visible, catalog, bindings, deny, (id, seeds) => {
      const target = sources.get(id)!;
      const body = bodies.get(id)!;
      const examples = [...bindings, ...seeds].flatMap((h) => {
        const s = sources.get(h.meetingId);
        return s && allProjects.has(h.scopeId) && !deny.has(h.meetingId + ':' + h.scopeId)
          ? [{ ...s, ...h }]
          : [];
      });
      return semanticProject(
        target,
        examples,
        [...allProjects],
        projects.map((s, i) => ({
          id: s.id,
          workspace: ws,
          vector: vectors[i][0] ?? [],
          mentions: Math.max(0, ...names[i].map((n) => body.split(n).length - 1)),
        })),
      );
    });
    const accepted = base.filter(
      (t) => bodies.has(t.meeting) && active.has(t.scope) && !deny.has(t.meeting + ':' + t.scope),
    );
    const keep = accepted.filter(
      (t) => allProjects.has(t.scope) || !result.nested.has(t.meeting + ':' + t.scope),
    );
    const additions = result.choices.filter(
      (r) =>
        !keep.some(
          (t) =>
            t.meeting === r.meeting &&
            (t.scope === r.scope || (allProjects.has(t.scope) && allProjects.has(r.scope))),
        ),
    );
    return {
      choices: [...keep, ...additions],
      ranks: result.ranks,
      stats: {
        nestedRemoved: accepted.length - keep.length,
        agenda: additions.filter((t) => t.reason === 'agenda').length,
        resumed: additions.filter((t) => t.reason === 'resumed').length,
        responsibility: additions.filter((t) => t.reason === 'responsibility').length,
      },
    };
  }
  return { arrival: run(history, first), cold: run([], back) };
}
