import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

export type BellaCredential = { name: string; uuid: string; key: string };
type Receipt = { status: number; verified: boolean; model: string };
type Db = { query(sql: string, values: unknown[]): Promise<unknown> };

export function readBellaMaster(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size !== 32 || (info.mode & 0o077) || info.uid !== process.getuid?.()) {
      throw Error('Invalid Bella key file or permissions');
    }
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

export function accountDigest(token: string): string {
  return createHash('sha256').update('bella:v1:' + token).digest('hex');
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function validate(pair: BellaCredential) {
  if (!uuid.test(pair.uuid) || !pair.key.startsWith('ak-') || !uuid.test(pair.key.slice(3)) || !pair.name?.trim()) {
    throw Error('Invalid Bella credential format');
  }
}

function aad(workspaceId: string, id: string) {
  return Buffer.from(JSON.stringify(['bella:glm-5.3-flash:v1', workspaceId, id]));
}

export function sealBella(master: Buffer, workspaceId: string, pair: BellaCredential): Buffer {
  validate(pair);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', master, nonce);
  cipher.setAAD(aad(workspaceId, accountDigest(pair.uuid)));
  const data = Buffer.concat([cipher.update(JSON.stringify(pair), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]);
}

export function openBella(master: Buffer, workspaceId: string, id: string, sealed: Buffer): BellaCredential {
  try {
    const decipher = createDecipheriv('aes-256-gcm', master, sealed.subarray(0, 12));
    decipher.setAAD(aad(workspaceId, id));
    decipher.setAuthTag(sealed.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
    const pair: BellaCredential = JSON.parse(plain.toString('utf8'));
    validate(pair);
    if (accountDigest(pair.uuid) !== id) throw Error();
    return pair;
  } catch { throw Error('Bella account authentication failed'); }
}

// Provisioning only. A successful recheck does not override a disabled account or clear a cooldown.
export async function putVerifiedBella(db: Db, master: Buffer, workspaceId: string, pair: BellaCredential, receipt: Receipt) {
  if (receipt.status !== 200 || !receipt.verified || receipt.model?.toLowerCase() !== 'glm-5.3-flash') {
    throw Error('Bella verification required');
  }
  await db.query(
    `INSERT INTO kernel_bella_accounts(workspace_id, account_id, sealed) VALUES ($1::uuid,$2,$3)
     ON CONFLICT (workspace_id, account_id) DO UPDATE SET sealed=EXCLUDED.sealed, verified_at=now()`,
    [workspaceId, accountDigest(pair.uuid), sealBella(master, workspaceId, pair)],
  );
}
