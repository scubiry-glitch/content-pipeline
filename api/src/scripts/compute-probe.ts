import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { channelFor, createCourier } from '../kernel/operations/computeExchange.js';
import { exchangeTargetId, parseKinds, sshTransport } from '../kernel/operations/exchangeRuntime.js';
import { readBellaMaster } from '../kernel/operations/bellaVault.js';
import { setTimeout as wait } from 'node:timers/promises';

// Run only before coordinator activation. Never acknowledge a live coordinator's work.
async function main() {
  const env = process.env;
  const target = exchangeTargetId(env.WORKER_EXCHANGE_TARGET);
  const kinds = parseKinds(target,env.EXCHANGE_KINDS);
  const root = env.EXCHANGE_STATE!;
  const channel = channelFor(target,readBellaMaster(join(root,'channel.key')));
  const courier = createCourier(channel,sshTransport(target,'mini',env.EXCHANGE_SSH_IDENTITY),join(root,'received'));
  const start = Date.now();
  await courier.tick();
  if (!kinds.every(k => courier.online(k))) throw Error();
  const nonce = randomUUID();
  let done = false;
  const results = Promise.all(kinds.map(async k => {
    const response = await courier.request(k,nonce,true) as {kind:string;pong:string};
    if (response?.kind !== k || response.pong !== nonce) throw Error();
  })).then(() => true, () => false).finally(() => {done = true;});
  while (!done && Date.now()-start < 90_000) {
    await courier.tick();
    if (!done) await wait(1500);
  }
  if (!done || !await results) throw Error();
  await courier.tick();
  process.stdout.write(JSON.stringify({target,kinds,ms:Date.now()-start,ok:true})+'\n');
}
main().catch(() => { process.stderr.write('Exchange probe failed\n'); process.exitCode = 1; });
