// 登录账号 ↔ 花名册人物绑定（mn_user_person_bindings，迁移 060）。
// 账号是全局的、人物按工作区隔离，所以绑定键是 (workspace_id, user_id)，一个账号在一个工作区最多绑一个人物；
// 人物必须是本工作区的 mn_people。供整合工作台「我是谁」及后续「我的承诺」筛选使用。
type Db = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };

export interface BoundPerson {
  personId: string;
  canonicalName: string;
  aliases: string[];
  createdAt: string;
}

/** 要绑定的人物不在当前工作区花名册里（可能是共享库或其他工作区的人物）。 */
export class PersonNotInWorkspaceError extends Error {
  readonly code = 'PERSON_NOT_IN_WORKSPACE';
  constructor(personId: string) {
    super(`人物 ${personId} 不在当前工作区花名册中`);
  }
}

/** 读出账号在工作区绑定的人物；未绑定返回 null。 */
export async function getBoundPerson(db: Db, workspaceId: string, userId: string): Promise<BoundPerson | null> {
  const { rows } = await db.query(
    `SELECT b.person_id, p.canonical_name, p.aliases, b.created_at
       FROM mn_user_person_bindings b
       JOIN mn_people p ON p.id = b.person_id
      WHERE b.workspace_id=$1 AND b.user_id=$2`,
    [workspaceId, userId],
  );
  const r = rows[0];
  return r ? { personId: r.person_id, canonicalName: r.canonical_name, aliases: r.aliases ?? [], createdAt: new Date(r.created_at).toISOString() } : null;
}

/**
 * 绑定或解绑。personId 为 null 表示解除。
 * 绑定用 INSERT … SELECT 做原子校验：只有本工作区的 mn_people 才能被选中，选不到就抛错且不写行。
 */
export async function setBoundPerson(db: Db, workspaceId: string, userId: string, personId: string | null): Promise<BoundPerson | null> {
  if (personId === null) {
    await db.query(`DELETE FROM mn_user_person_bindings WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, userId]);
    return null;
  }
  const { rows } = await db.query(
    `INSERT INTO mn_user_person_bindings (workspace_id, user_id, person_id)
     SELECT $1, $2, p.id FROM mn_people p WHERE p.workspace_id=$1 AND p.id=$3
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET person_id=EXCLUDED.person_id, created_at=now()
     RETURNING person_id, created_at`,
    [workspaceId, userId, personId],
  );
  const bound = rows[0];
  if (!bound) throw new PersonNotInWorkspaceError(personId);
  const person = (
    await db.query(`SELECT canonical_name, aliases FROM mn_people WHERE id=$1`, [bound.person_id])
  ).rows[0];
  return {
    personId: bound.person_id,
    canonicalName: person.canonical_name,
    aliases: person.aliases ?? [],
    createdAt: new Date(bound.created_at).toISOString(),
  };
}
