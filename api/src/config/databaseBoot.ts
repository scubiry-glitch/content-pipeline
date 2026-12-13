// A laptop connected to a shared database may leave all DDL and seeding to the API host.
export function databaseBootMode(workerOnly: boolean, env: NodeJS.ProcessEnv = process.env) {
  if (workerOnly && env.MN_WORKER_SKIP_BOOT_DDL === 'true') return 'connect';
  return env.DB_AUTO_MIGRATE === 'true' ? 'migrate' : 'modules';
}
