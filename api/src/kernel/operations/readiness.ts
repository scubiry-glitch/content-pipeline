// Bound diagnostic latency even when a tunnel accepts TCP but stops replying.
export async function databaseReady(query:()=>Promise<{rows: {ok?:number}[]}>, timeout=5000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      query().then(r=>r.rows[0]?.ok === 1),
      new Promise<boolean>(resolve=>{ timer=setTimeout(()=>resolve(false),timeout); }),
    ]);
  } catch { return false; }
  finally { clearTimeout(timer); }
}
