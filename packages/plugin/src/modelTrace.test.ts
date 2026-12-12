import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModelTraceCaller } from './modelTrace';

test('scheduledResult fills truncated history only for unrestricted callers and tolerates legacy plugins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'inspection-'));
  const dir = join(root, 'model-trace-batch');
  mkdirSync(dir);
  const run = { id:crypto.randomUUID(), origin:'scheduled', status:'completed', reason:null, startedAt:1,
    finishedAt:2,total:0,counts:{pending:0,match:0,mismatch:0,review:0,failed:0,unsupported:0,cancelled:0,interrupted:0} };
  let queries = 0;
  const server = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req) {
    const {input} = await req.json();
    if (input.op === 'scheduledResult') {
      if (queries++) return Response.json({error:'invalid_request'},{status:400});
      return Response.json(run);
    }
    return Response.json({version:1,manage:true,active:null,scheduled:true,blocked:[],history:[{...run,origin:'manual'}]});
  }});
  try {
    writeFileSync(join(dir,'mobile-v1.json'),JSON.stringify({version:1,port:server.port,key:'a'.repeat(43)}),{mode:0o600});
    const read = createModelTraceCaller(root);
    expect(await read({op:'state'})).toMatchObject({latestScheduled:run});
    expect(await createModelTraceCaller(root,'codex')({op:'state'})).not.toHaveProperty('latestScheduled');
    expect(queries).toBe(1);
    expect(await read({op:'state'})).toMatchObject({latestScheduled:null});
  } finally { await server.stop(true); rmSync(root,{recursive:true,force:true}); }
});
