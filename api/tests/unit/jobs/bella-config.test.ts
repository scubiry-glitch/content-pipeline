import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, chmodSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { modelSlotSettings } from '../../../src/config/modelSlots.js';

describe('meeting account pool configuration',()=>{
  it('keeps single-account behavior unless provisioned',()=>{
    expect(modelSlotSettings({})).toBeUndefined();
    expect(modelSlotSettings({MN_MODEL_ACCOUNT:'bella'})).toEqual({account:'bella',limit:2});
    expect(modelSlotSettings({MN_MODEL_ACCOUNT:'other',MN_BELLA_KEY_FILE:'/bad'})).toEqual({account:'other',limit:2});
  });
  it('fails on unsafe keys, invalid slot counts and missing explicit key',()=>{
    const dir=mkdtempSync(join(tmpdir(),'test-key-'));
    try {
      const file=join(dir,'master');
      const env={MN_MODEL_ACCOUNT:'bella',MN_BELLA_KEY_FILE:file,BELLA_API_BASE:'http://127.0.0.1:18900'};
      expect(()=>modelSlotSettings(env)).toThrow();
      const key=randomBytes(32);
      writeFileSync(file,key,{mode:0o600});
      expect(modelSlotSettings(env)?.vault?.master).toEqual(key);
      expect(()=>modelSlotSettings({...env,MN_MODEL_ACCOUNT_LIMIT:'0'})).toThrow();
      chmodSync(file,0o644);
      expect(()=>modelSlotSettings(env)).toThrow();
    } finally {rmSync(dir,{recursive:true,force:true})}
  });
});
