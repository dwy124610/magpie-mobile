import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botFixture } from '../../../../scripts/bot-fixture';
import { applyInspection, inspect, inspectionNotification } from './monitor';
import { BotStore, defaultBotConfig } from './store';

test('successful fallback is silent, completed failures retain their model and a pending quarantine alerts once', () => {
  const now = Date.now();
  const fixture = botFixture({now: () => now});
  const snap = fixture.state;
  const rules = {...defaultBotConfig.rules, quotaLowAlert:false, resetWasteAlert:false, expiryAlert:false, checkinAlert:false};
  const caps = fixture.host.bot.capabilities;
  snap.inspectionFailures = [];
  expect(inspect(snap,rules,caps,now)).toEqual([]);
  const at = new Date(now).toISOString();
  snap.inspectionFailures = [{id:'request',model:'codex/test',statusCode:529,at}];
  const fault = inspect(snap,rules,caps,now)[0]!;
  expect(fault.context).toBeUndefined();
  expect(fault.card.summary).toContain('HTTP 529');
  const dir=mkdtempSync(join(tmpdir(),'guard-records-'));
  try {
    const store=new BotStore(join(dir,'state.json'),()=>now);
    store.edit(data=>{data.config.enabled=true;data.config.rules=rules;return true});
    applyInspection(store,snap,caps,now);
    const cardId=store.current.messages[0]!.id;
    snap.inspectionFailures[0]!.stage='pending_off';
    applyInspection(store,snap,caps,now+30_000);
    const order=store.current.lastOrder;
    const pending = store.current.messages[0]!.card;
    expect(pending?.cardType === 'alert' && pending.title).toContain('仍可能接收请求');
    expect(pending?.cardType === 'alert' && pending.severity).toBe('danger');
    applyInspection(store,snap,caps,now+60_000);
    expect(store.current.lastOrder).toBe(order);
    snap.inspectionFailures[0]!.stage='restored';
    applyInspection(store,snap,caps,now+90_000);
    expect(store.current.messages).toHaveLength(1);
    expect(store.current.messages[0]).toMatchObject({id:cardId,card:{status:'recovered'}});
    expect(store.cursor().summary.unread).toBe(0);
    expect(inspectionNotification([{...fault.card,severity:'info'}])).toBeUndefined();
  } finally {rmSync(dir,{recursive:true,force:true})}
});
