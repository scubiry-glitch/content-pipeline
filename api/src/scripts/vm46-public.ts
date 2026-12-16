// Stateless SSH stdin worker. No database, filesystem access, credentials or model calls.
import { draftMoment } from '../modules/content-library/moments/draft.js';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  if(input.length>1024*1024) process.exit(2);
});
process.stdin.on('end',()=>{
  try {
    const batch = JSON.parse(input);
    if(!Array.isArray(batch)||batch.length>64) throw Error();
    const result=batch.map(items=>{
      if(!Array.isArray(items)||items.some(p=>p.turn!==null||typeof p.text!=='string')) throw Error();
      return draftMoment(items);
    });
    process.stdout.write(JSON.stringify(result));
  } catch { process.exitCode=2; }
});
