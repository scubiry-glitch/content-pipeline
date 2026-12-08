import { identifiableName } from '../../../meeting-notes/review/participantLane.js';
import { isLikelyNonPerson } from '../../../meeting-notes/parse/participantExtractor.js';
import { wsFilterClause } from '../../shared/wsFilter.js';
import type { DatabaseAdapter } from '../../types.js';
import { businessMeeting } from '../meetingEvidence.js';

export async function getAtlasEchoes(db: DatabaseAdapter, workspaceId: string | null) {
  const { rows } = await db.query(
    `SELECT e.id, l.name AS "lineName", e.hypothesis_text AS hypothesis,
            e.fact_text AS fact, e.fate, e.updated_at AS "updatedAt", m.id AS "meetingId"
       FROM ceo_strategic_echos e
       JOIN ceo_strategic_lines l ON l.id = e.line_id AND l.workspace_id = e.workspace_id
       LEFT JOIN v_mn_meeting m ON m.id = e.source_meeting_id::text AND m.workspace_id = e.workspace_id
      WHERE ${wsFilterClause(1, 'e.workspace_id')} AND ${businessMeeting('m')}
      ORDER BY e.updated_at DESC, e.id
      LIMIT 5`, [workspaceId],
  );
  return { items: rows };
}

const visibleTensions = `SELECT t.id, t.workspace_id, t.meeting_id, t.scope_id, t.between_ids,
                                t.topic, t.summary, m.title, m.meeting_date
                           FROM mn_tensions t
                           JOIN v_mn_meeting m ON m.id = t.meeting_id AND m.workspace_id = t.workspace_id
                          WHERE ${wsFilterClause(1, 't.workspace_id')} AND ${businessMeeting('m')}`;

// A direct project tag takes precedence over membership of the source meeting.
const projectLinks = `SELECT t.id, s.id AS project_id FROM visible t
                       JOIN mn_scopes s ON s.id = t.scope_id AND s.workspace_id = t.workspace_id AND s.kind = 'project'
                      UNION ALL
                      SELECT t.id, sm.scope_id FROM visible t
                       JOIN mn_scope_members sm ON sm.meeting_id::text = t.meeting_id AND sm.workspace_id = t.workspace_id
                       JOIN mn_scopes s ON s.id = sm.scope_id AND s.workspace_id = t.workspace_id AND s.kind = 'project'
                      WHERE NOT EXISTS (SELECT 1 FROM mn_scopes direct WHERE direct.id = t.scope_id
                                          AND direct.workspace_id = t.workspace_id AND direct.kind = 'project')`;

export async function getAtlasTensionGrid(db: DatabaseAdapter, workspaceId: string | null) {
  const { rows } = await db.query(
    `WITH visible AS (${visibleTensions}), links AS (${projectLinks})
     SELECT s.id AS "projectId", s.name AS "projectName", p.id AS "personId", p.canonical_name AS "personName",
            COUNT(*)::int AS count
       FROM links JOIN visible t ON t.id = links.id
       JOIN mn_scopes s ON s.id = links.project_id
       JOIN mn_people p ON p.id = ANY(t.between_ids) AND p.workspace_id = t.workspace_id
                        AND (p.metadata->>'is_person') IS DISTINCT FROM 'false'
      GROUP BY s.id, s.name, p.id, p.canonical_name
      ORDER BY count DESC, s.id, p.id`, [workspaceId],
  );
  // Older rosters can contain document headings and meeting-local speaker numbers.
  return { cells: rows.filter(row => identifiableName(row.personName) && !isLikelyNonPerson(row.personName)) };
}

export async function getAtlasTensionRecords(
  db: DatabaseAdapter, workspaceId: string | null, cell?: { projectId: string; personId: string },
) {
  const { rows } = await db.query(
    `WITH visible AS (${visibleTensions})${cell ? `, links AS (${projectLinks})` : ''}
     SELECT t.id, t.topic, t.summary, t.meeting_id AS "meetingId", t.title AS "meetingTitle",
            t.meeting_date AS "meetingDate", COUNT(*) OVER ()::int AS total
       FROM visible t
       ${cell ? `JOIN links ON links.id = t.id AND links.project_id = $2::uuid
                 JOIN mn_people p ON p.id = $3::uuid AND p.id = ANY(t.between_ids) AND p.workspace_id = t.workspace_id
                                  AND (p.metadata->>'is_person') IS DISTINCT FROM 'false'` : ''}
      ORDER BY t.meeting_date DESC NULLS LAST, t.meeting_id, t.id
      LIMIT 5`, cell ? [workspaceId, cell.projectId, cell.personId] : [workspaceId],
  );
  return { total: rows[0]?.total ?? 0, items: rows.map(({ total, ...record }) => record) };
}

export async function getAtlasMilestones(db: DatabaseAdapter, workspaceId: string | null) {
  const { rows } = await db.query(
    `WITH decisions AS (
       SELECT d.id, d.title, m.id AS meeting_id, m.meeting_date, s.id AS project_id, s.name AS project
       FROM mn_decisions d JOIN v_mn_meeting m ON m.id=d.meeting_id::text AND m.workspace_id=d.workspace_id
       JOIN mn_scopes s ON s.workspace_id=m.workspace_id AND s.kind='project'
        AND (s.id=d.scope_id OR (NOT EXISTS (SELECT 1 FROM mn_scopes direct WHERE direct.workspace_id=m.workspace_id AND direct.kind='project' AND direct.id=d.scope_id) AND EXISTS (
          SELECT 1 FROM mn_scope_members sm WHERE sm.workspace_id=m.workspace_id AND sm.scope_id=s.id AND sm.meeting_id::text=m.id)))
       WHERE ${wsFilterClause(1,'m.workspace_id')} AND ${businessMeeting('m')}
         AND d.retracted_at IS NULL AND m.meeting_date IS NOT NULL AND NULLIF(trim(d.title),'') IS NOT NULL
     ), recent_projects AS (
       SELECT project_id FROM decisions GROUP BY project_id ORDER BY max(meeting_date) DESC, project_id LIMIT 4
     ), ranked AS (
       SELECT d.*, row_number() OVER (PARTITION BY project_id ORDER BY meeting_date DESC,id) AS n
       FROM decisions d JOIN recent_projects USING(project_id)
     ) SELECT id,title,meeting_id AS "meetingId",meeting_date AS date,project_id AS "projectId",project
         FROM ranked WHERE n<=5 ORDER BY project,meeting_date,id`, [workspaceId]);
  return { items: rows };
}
