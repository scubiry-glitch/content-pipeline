import type { RegistryTx } from './index.js';

export async function registrySubjectDomainReady(tx: RegistryTx): Promise<boolean> {
  return (
    await tx.query(`SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='kernel_registry_entries'::regclass
    AND attname='domain_id' AND NOT attisdropped) AS ready`)
  ).rows[0].ready;
}

export async function registryGraphCatalog(tx: RegistryTx, ws: string) {
  // Resolve both ends through registry merges. An undo restores the stored original UUID.
  const { rows } = await tx.query(
    `WITH RECURSIVE entries AS (
    SELECT id,name,role,state,merged_into, to_jsonb(e)->>'domain_id' AS domain_id
    FROM kernel_registry_entries e WHERE workspace_id=$1 AND
      ((kind='entity' AND role='subject') OR (kind='axis' AND axis='knowledge' AND role='domain'))
  ), resolved(origin,id) AS (
    SELECT id,id FROM entries UNION SELECT r.origin,e.merged_into FROM resolved r JOIN entries e ON e.id=r.id WHERE e.state='merged'
  )
  SELECT e.id,e.name,e.role,d.id AS "domainId", ARRAY(
    SELECT n FROM (
      SELECT old.name AS n FROM resolved r JOIN entries old ON old.id=r.origin WHERE r.id=e.id
      UNION SELECT a.alias FROM resolved r JOIN kernel_registry_aliases a ON a.entry_id=r.origin
        WHERE r.id=e.id AND a.workspace_id=$1) names ORDER BY n) AS names
    FROM entries e LEFT JOIN (SELECT r.origin,t.id FROM resolved r JOIN entries t ON t.id=r.id
      WHERE t.role='domain' AND t.state='confirmed') d ON d.origin=e.domain_id::uuid
    WHERE e.state='confirmed' ORDER BY e.name,e.id`,
    [ws],
  );
  return rows as {
    id: string;
    name: string;
    role: 'domain' | 'subject';
    domainId: string | null;
    names: string[];
  }[];
}

export async function setRegistrySubjectDomain(tx: RegistryTx, ws: string, subject: string, domain: string) {
  return (
    await tx.query(
      `UPDATE kernel_registry_entries s SET domain_id=d.id FROM kernel_registry_entries d
    WHERE s.workspace_id=$1 AND s.id=$2 AND s.kind='entity' AND s.role='subject' AND s.state='confirmed'
      AND d.workspace_id=s.workspace_id AND d.id=$3 AND d.kind='axis' AND d.axis='knowledge' AND d.role='domain'
      AND d.state='confirmed' RETURNING s.id,s.domain_id AS "domainId"`,
      [ws, subject, domain],
    )
  ).rows[0];
}
