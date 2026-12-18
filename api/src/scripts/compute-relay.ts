import { join } from 'node:path';
import { packetLimit, relay } from '../kernel/operations/computeExchange.js';
import { exchangeTargetId } from '../kernel/operations/exchangeRuntime.js';

async function main() {
  process.umask(0o077);
  const target = exchangeTargetId(process.argv[2]);
  const role = process.argv[3];
  if (role !== 'mini' && !(role === 'worker' && target === 'laptop-worker')) throw Error();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > packetLimit) throw Error();
    chunks.push(chunk);
  }
  const msg = JSON.parse(Buffer.concat(chunks).toString());
  if (msg?.side !== role) throw Error();
  process.stdout.write(JSON.stringify(relay(join(__dirname,'mail',target),msg)));
}
main().catch(() => { process.exitCode = 1; });
