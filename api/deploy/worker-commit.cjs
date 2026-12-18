// Build-time only. A release label must describe the files being built.
const { execFileSync } = require('node:child_process');
const root = require('node:path').resolve(__dirname, '../..');
function git(...args) {
  return execFileSync('git', args, {
    cwd:root, encoding:'utf8', stdio:['ignore','pipe','ignore'], timeout:8000,
    env:{PATH:process.env.PATH,GIT_OPTIONAL_LOCKS:'0'},
  }).trim();
}
function cleanBuild() {
  const head = git('rev-parse','HEAD');
  if (!/^[0-9a-f]{40}$/.test(head) ||
      git('status','--porcelain','--untracked-files=normal','--','api/src','api/deploy',
        'api/package.json','api/tsconfig.json','pnpm-lock.yaml','05-operations/compute-exchange') ||
      git('rev-parse','HEAD') !== head) throw Error('Build worker releases from a clean commit');
  return head;
}
module.exports = cleanBuild;
if (require.main === module) process.stdout.write(cleanBuild()+'\n');
