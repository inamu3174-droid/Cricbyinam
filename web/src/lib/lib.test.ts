import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { orderEvents, type EventRow } from './ordering';
import { Outbox } from './outbox';
import { projectDelivery } from './projection';
import { InningsSession } from '../engine/session';
import { defaultRules } from '../engine/rules';
import type { InningsEvent, InningsSetup } from '../engine/types';

const setup: InningsSetup = {
  inningsNumber: 1, battingTeamId: 'A', bowlingTeamId: 'B', battingTeamName: 'A', bowlingTeamName: 'B',
  battingPlayers: Array.from({ length: 4 }, (_, i) => ({ id: `a${i + 1}`, name: `A${i + 1}` })),
  bowlingPlayers: [{ id: 'b1', name: 'B1' }, { id: 'b2', name: 'B2' }], openers: ['a1', 'a2'], openingBowlerId: 'b1', target: null,
};
const dl = (id: string, runs: number): InningsEvent => ({ id, kind: 'delivery', input: { runs } });
const row = (e: InningsEvent, seq: number, extra: Partial<EventRow> = {}): EventRow => ({ event_id: e.id, seq, payload: e, voided: false, corrects_event_id: null, ...extra });

describe('orderEvents', () => {
  test('plain rows come back in seq order', () => {
    const r = orderEvents([row(dl('b', 1), 2), row(dl('a', 1), 1)]);
    assert.deepEqual(r.log.map((e) => e.id), ['a', 'b']);
  });
  test('a correction replays in place of the event it corrects, not at the end', () => {
    const e1 = dl('e1', 1), e2 = dl('e2', 2), e3 = dl('e3', 1), fix = dl('e1b', 0);
    const rows = [row(e1, 1, { voided: true }), row(e2, 2), row(e3, 3), row(fix, 4, { corrects_event_id: 'e1' })];
    const { log, voided } = orderEvents(rows);
    assert.deepEqual(log.map((e) => e.id), ['e1', 'e1b', 'e2', 'e3']);
    assert.deepEqual(voided, ['e1']);
  });
  test('DB-ordered rebuild equals the in-memory corrected session', () => {
    const live = new InningsSession(setup, defaultRules('tennis', 5));
    const e1 = dl('e1', 1), e2 = dl('e2', 2), e3 = dl('e3', 1), fix = dl('e1b', 0);
    [e1, e2, e3].forEach((e) => live.append(e));
    live.correct('e1', fix);
    const rows = [row(e1, 1, { voided: true }), row(e2, 2), row(e3, 3), row(fix, 4, { corrects_event_id: 'e1' })];
    const rebuilt = new InningsSession(setup, defaultRules('tennis', 5), orderEvents(rows));
    assert.deepEqual(rebuilt.state, live.state);
  });
  test('a correction whose target is unknown is treated as a normal event', () => {
    const r = orderEvents([row(dl('x', 1), 1, { corrects_event_id: 'ghost' })]);
    assert.deepEqual(r.log.map((e) => e.id), ['x']);
  });
});

class MemStore {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

describe('Outbox', () => {
  test('sends in order and empties', async () => {
    const sent: number[] = [];
    const o = new Outbox<number>('k', async (n) => { sent.push(n); }, new MemStore());
    [1, 2, 3].forEach((n) => o.enqueue(n));
    await o.flush();
    assert.deepEqual(sent, [1, 2, 3]);
    assert.equal(o.state.pending, 0);
    assert.equal(o.state.status, 'idle');
  });
  test('a transient failure stops the queue, keeps order, then resumes', async () => {
    const sent: number[] = [];
    let fail = true;
    const o = new Outbox<number>('k', async (n) => { if (n === 2 && fail) throw new Error('network down'); sent.push(n); }, new MemStore());
    [1, 2, 3].forEach((n) => o.enqueue(n));
    await o.flush();
    assert.deepEqual(sent, [1]);
    assert.equal(o.state.status, 'offline');
    assert.equal(o.state.pending, 2);
    fail = false;
    await o.flush();
    assert.deepEqual(sent, [1, 2, 3]);
    assert.equal(o.state.status, 'idle');
  });
  test('queue survives a reload via storage', async () => {
    const store = new MemStore();
    const a = new Outbox<number>('k', async () => { throw new Error('offline'); }, store);
    a.enqueue(7);
    await a.flush();
    const sent: number[] = [];
    const b = new Outbox<number>('k', async (n) => { sent.push(n); }, store);
    assert.equal(b.state.pending, 1);
    await b.flush();
    assert.deepEqual(sent, [7]);
  });
  test('permanent failures are parked and reported, not retried forever, and do not block later items', async () => {
    const sent: number[] = [];
    const o = new Outbox<number>('k', async (n) => { if (n === 1) throw new Error('invalid'); sent.push(n); }, new MemStore(), (e) => (e as Error).message === 'invalid');
    o.enqueue(1); o.enqueue(2);
    await o.flush();
    assert.deepEqual(sent, [2]);
    assert.equal(o.state.status, 'error');
    assert.equal(o.state.pending, 0);
  });
  test('concurrent flush calls do not double-send', async () => {
    const sent: number[] = [];
    const o = new Outbox<number>('k', async (n) => { await new Promise((r) => setTimeout(r, 5)); sent.push(n); }, new MemStore());
    o.enqueue(1); o.enqueue(2);
    await Promise.all([o.flush(), o.flush(), o.flush()]);
    assert.deepEqual(sent, [1, 2]);
  });
});

describe('projectDelivery', () => {
  test('maps a ball record to the RPC row', () => {
    const s = new InningsSession(setup, defaultRules('tennis', 5));
    s.append({ id: 'w', kind: 'delivery', input: { extra: 'wide', runs: 1, meta: { source: 'ai', videoTimestampMs: 4200, shotAngleDeg: 30 } } });
    const p = projectDelivery(s.state.balls[0]);
    assert.equal(p.is_legal, false);
    assert.equal(p.total_runs, 2);
    assert.equal(p.extra_type, 'wide');
    assert.equal(p.source, 'ai');
    assert.equal(p.video_ts_ms, 4200);
    assert.equal(p.striker_id, 'a1');
  });
  test('wicket fields', () => {
    const s = new InningsSession(setup, defaultRules('tennis', 5));
    s.append({ id: 'o', kind: 'delivery', input: { runs: 0, dismissal: { type: 'bowled', playerOutId: 'a1' } } });
    const p = projectDelivery(s.state.balls[0]);
    assert.equal(p.wicket_type, 'bowled');
    assert.equal(p.player_out_id, 'a1');
  });
});

describe('InningsSession.drop', () => {
  test('drops only the last appended event', () => {
    const s = new InningsSession(setup, defaultRules('tennis', 5));
    s.append(dl('a', 1)); s.append(dl('b', 2));
    assert.throws(() => s.drop('a'));
    s.drop('b');
    assert.equal(s.state.runs, 1);
    assert.equal(s.has('b'), false);
    s.append(dl('b', 2)); // id reusable after a drop (it never reached the server)
    assert.equal(s.state.runs, 3);
  });
});
