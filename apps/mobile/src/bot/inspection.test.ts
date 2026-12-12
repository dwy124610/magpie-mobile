import { expect, test } from 'bun:test';
import { InspectionQueue, latestScheduled, mergePage, reconcileAction, suggestedFilter, priority, resultKind, writeOp } from './inspection';
import type { Results, Row, State } from './inspection';

test('inspection reads coalesce, writes jump the queue, old sessions cannot replay', async () => {
  const calls: string[] = [];
  const release: Array<() => void> = [];
  const queue = new InspectionQueue(async input => {
    calls.push(input.op);
    await new Promise<void>(resolve => release.push(resolve));
    return { enabled:true };
  });
  const a = queue.request({ op:'state' });
  expect(queue.request({op:'state'})).toBe(a);
  const b = queue.request({op:'preview', models:[]});
  const c = queue.request({op:'inspection'});
  const d = queue.request({op:'start',models:[]});
  expect(calls).toEqual(['state','preview']);
  release.shift()!(); await a; await Bun.sleep(0);
  expect(calls).toEqual(['state','preview','start']);
  queue.close();
  await expect(c).rejects.toThrow('断开');
  for (const resolve of release) resolve();
  await Promise.all([b,d]);
  await expect(queue.request({op:'start'})).rejects.toThrow('断开');
  expect(writeOp({op:'concurrency',limit:null})).toBe(true);
  expect(writeOp({op:'inspection',cron:''})).toBe(true);
  expect(writeOp({op:'inspection'})).toBe(false);
});

test('manual results cannot bury scheduled history and older responses retain their verdicts', () => {
  const first = {id:'a',origin:'scheduled',status:'completed'};
  const state = {history:[{origin:'manual'}, {origin:'scheduled',status:'running'}, first]} as State;
  expect(latestScheduled(state)?.id).toBe('a');
  expect(latestScheduled({...state,latestScheduled:{...state.history[2]!,id:'b'}})?.id).toBe('b');
  const mismatch = {status:'mismatch', evidence:[{accepted:'gpt-6-luna'},{accepted:'gpt-6-luna'}]} as Row;
  expect(resultKind(mismatch)).toBe('luna');
  expect(resultKind({...mismatch,resultStatus:'failed'})).toBe('failed');
  expect(resultKind({...mismatch,evidence:[]},true)).toBe('non_luna');
  expect(priority(mismatch)).toBeLessThan(priority({...mismatch,status:'match'}));
});

test('recovery checks affected accounts and the requested guard case, never just a count', () => {
  const state = { blocked: [{accountId:'a'}], guardHistory: [{id:'other',stage:'off'}] } as State;
  expect(reconcileAction({input:{op:'apply',runId:'run',rowIds:[1]},targets:['b']},state)).toContain('0 / 1');
  expect(reconcileAction({input:{op:'restore',accountIds:['a','b']},targets:['a','b']},state)).toContain('1 / 2');
  expect(reconcileAction({input:{op:'guardStop',caseId:'case',confirmed:true},targets:[]},state)).toContain('未确认');
});

test('paged results surface buried anomalies and refresh only the affected range', () => {
  const first = {run:{id:'id',status:'completed'},rows:[{id:1,status:'match'}],nextAfter:1,
    resultOptions:[{status:'luna',count:1}]} as Results;
  expect(suggestedFilter(first)).toBe('luna');
  const second = {run:first.run,rows:[{id:2,status:'mismatch',resultStatus:'luna'}],nextAfter:2} as Results;
  const old = {...first,rows:[...first.rows,{id:2,status:'pending'} as Row,{id:3} as Row],nextAfter:null};
  const next = mergePage(old,second,1);
  expect(next.rows.map(v => v.id)).toEqual([1,2,3]);
  expect(next.rows[0]).toBe(old.rows[0]);
  expect(next.rows[1]?.status).toBe('mismatch');
  expect(next.nextAfter).toBeNull();
  expect(suggestedFilter({...first,rows:second.rows})).toBeUndefined();
});
