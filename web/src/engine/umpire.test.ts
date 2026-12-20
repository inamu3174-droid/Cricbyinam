import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { confirm, correct, DEFAULT_THRESHOLDS, emptyDesk, ingest, pendingItems, reject, revert, routeEvent, scoringIdFor, type AiEvent, type DeskEffect } from './umpire';
import { computeResult, currentRunRate, lastLegalBalls, overByOver, requiredRunRate, runDistribution, wagonWheelPoints } from './stats';
import { InningsSession } from './session';
import { createInnings, applyEvent } from './innings';
import { defaultRules } from './rules';
import type { InningsSetup } from './types';

const NOW = '2026-12-19T10:00:00Z';
const ev = (over: Partial<AiEvent> = {}): AiEvent => ({
  id: 'ai1', type: 'dotBall', confidence: 0.97, videoTimestampMs: 1000, detectedAt: NOW,
  explanation: 'test', suggested: { runs: 0 }, maturity: 'validated', ...over,
});

describe('confidence routing', () => {
  test('high confidence + auto mode → auto accept', () => {
    assert.equal(routeEvent(ev(), true).route, 'autoAccept');
  });
  test('high confidence but auto mode off → review', () => {
    assert.equal(routeEvent(ev(), false).route, 'review');
  });
  test('mid confidence → review', () => {
    assert.equal(routeEvent(ev({ confidence: 0.7 }), true).route, 'review');
  });
  test('very low confidence → discard', () => {
    assert.equal(routeEvent(ev({ confidence: 0.2 }), true).route, 'discard');
  });
  test('experimental components can never auto-score', () => {
    assert.equal(routeEvent(ev({ maturity: 'experimental', confidence: 0.99 }), true).route, 'review');
  });
  test('wickets, wides and no-balls always need an umpire', () => {
    for (const type of DEFAULT_THRESHOLDS.alwaysReview) {
      assert.equal(routeEvent(ev({ type, confidence: 0.99 }), true).route, 'review', type);
    }
  });
  test('no suggested delivery → review', () => {
    assert.equal(routeEvent(ev({ suggested: null }), true).route, 'review');
  });
  test('thresholds are configurable', () => {
    assert.equal(routeEvent(ev({ confidence: 0.8 }), true, { ...DEFAULT_THRESHOLDS, autoAccept: 0.75 }).route, 'autoAccept');
  });
});

describe('decision desk + audit trail', () => {
  test('auto-accepted event emits one apply effect and is audited', () => {
    const r = ingest(emptyDesk(), ev(), true, NOW);
    assert.equal(r.effects.length, 1);
    assert.equal(r.effects[0].kind, 'applyDelivery');
    assert.deepEqual(r.desk.audit.map((a) => a.action), ['received', 'autoAccepted']);
    assert.equal(r.desk.items.ai1.status, 'autoAccepted');
  });
  test('same AI event delivered twice is ignored', () => {
    const a = ingest(emptyDesk(), ev(), true, NOW);
    const b = ingest(a.desk, ev(), true, NOW);
    assert.equal(b.effects.length, 0);
    assert.equal(b.desk.audit.at(-1)?.action, 'duplicateIgnored');
    assert.equal(b.desk.order.length, 1);
  });
  test('queued event; confirm applies exactly once even if tapped twice', () => {
    let r = ingest(emptyDesk(), ev({ confidence: 0.6 }), true, NOW);
    assert.equal(pendingItems(r.desk).length, 1);
    r = confirm(r.desk, 'ai1', 'u1', NOW);
    assert.equal(r.effects.length, 1);
    const again = confirm(r.desk, 'ai1', 'u1', NOW);
    assert.equal(again.effects.length, 0);
    assert.equal(pendingItems(again.desk).length, 0);
  });
  test('reject scores nothing and keeps a record', () => {
    let r = ingest(emptyDesk(), ev({ confidence: 0.6 }), true, NOW);
    r = reject(r.desk, 'ai1', 'u1', NOW, 'false positive');
    assert.equal(r.effects.length, 0);
    assert.equal(r.desk.items.ai1.status, 'rejected');
    assert.equal(r.desk.audit.at(-1)?.detail, 'false positive');
  });
  test('correct scores the umpire version, tagged manual, and records before/after', () => {
    let r = ingest(emptyDesk(), ev({ confidence: 0.6, suggested: { runs: 1 } }), true, NOW);
    r = correct(r.desk, 'ai1', 'u1', NOW, { runs: 2 });
    const eff = r.effects[0] as Extract<DeskEffect, { kind: 'applyDelivery' }>;
    assert.equal(eff.input.runs, 2);
    assert.equal(eff.input.meta?.source, 'manual');
    const last = r.desk.audit.at(-1)!;
    assert.deepEqual(last.before, { runs: 1 });
    assert.equal(last.after?.runs, 2);
  });
  test('a decided item cannot be decided again', () => {
    let r = ingest(emptyDesk(), ev({ confidence: 0.6 }), true, NOW);
    r = reject(r.desk, 'ai1', 'u1', NOW);
    assert.equal(confirm(r.desk, 'ai1', 'u1', NOW).effects.length, 0);
    assert.equal(correct(r.desk, 'ai1', 'u1', NOW, { runs: 4 - 3 }).effects.length, 0);
  });
  test('revert of an auto-accepted event voids its scoring event', () => {
    let r = ingest(emptyDesk(), ev(), true, NOW);
    r = revert(r.desk, 'ai1', 'u1', NOW);
    assert.deepEqual(r.effects, [{ kind: 'voidScoring', scoringEventId: scoringIdFor('ai1') }]);
    assert.equal(r.desk.audit.at(-1)?.action, 'reverted');
  });
  test('discarded events are logged but never scored', () => {
    const r = ingest(emptyDesk(), ev({ confidence: 0.1 }), true, NOW);
    assert.equal(r.effects.length, 0);
    assert.equal(r.desk.items.ai1.status, 'discarded');
  });
  test('end-to-end: auto-accepted effect delivered twice scores once', () => {
    const setup: InningsSetup = {
      inningsNumber: 1, battingTeamId: 'A', bowlingTeamId: 'B', battingTeamName: 'A', bowlingTeamName: 'B',
      battingPlayers: [{ id: 'a1', name: 'a1' }, { id: 'a2', name: 'a2' }, { id: 'a3', name: 'a3' }],
      bowlingPlayers: [{ id: 'b1', name: 'b1' }], openers: ['a1', 'a2'], openingBowlerId: 'b1', target: null,
    };
    const s = new InningsSession(setup, defaultRules('tennis', 5));
    const r = ingest(emptyDesk(), ev({ suggested: { runs: 1 } }), true, NOW);
    const e = r.effects[0] as Extract<DeskEffect, { kind: 'applyDelivery' }>;
    for (let i = 0; i < 3; i++) s.append({ id: e.scoringEventId, kind: 'delivery', input: e.input });
    assert.equal(s.state.runs, 1);
  });
});

describe('derived stats', () => {
  const setup: InningsSetup = {
    inningsNumber: 2, battingTeamId: 'A', bowlingTeamId: 'B', battingTeamName: 'A', bowlingTeamName: 'B',
    battingPlayers: Array.from({ length: 11 }, (_, i) => ({ id: `a${i + 1}`, name: `A${i + 1}` })),
    bowlingPlayers: Array.from({ length: 11 }, (_, i) => ({ id: `b${i + 1}`, name: `B${i + 1}` })),
    openers: ['a1', 'a2'], openingBowlerId: 'b1', target: 21,
  };
  let k = 0;
  const dl = (input: any) => ({ id: `s${++k}`, kind: 'delivery' as const, input: { runs: 0, ...input } });

  test('run rate is null before the first ball, not zero', () => {
    const s = createInnings(setup, defaultRules('leather', 5));
    assert.equal(currentRunRate(s), null);
  });
  test('CRR and RRR', () => {
    let s = createInnings(setup, defaultRules('leather', 5));
    for (const x of [dl({ boundary: 'six' }), dl({ runs: 0 }), dl({ runs: 0 }), dl({ boundary: 'four' }), dl({ runs: 0 }), dl({ runs: 0 })]) s = applyEvent(s, x);
    assert.equal(currentRunRate(s), 10);
    // need 11 from 24 balls → 2.75/over... 11/24*6 = 2.75
    assert.equal(requiredRunRate(s), 2.75);
  });
  test('over-by-over summary and distribution', () => {
    let s = createInnings(setup, defaultRules('leather', 5));
    for (const x of [dl({ boundary: 'six' }), dl({ extra: 'wide' }), dl({ runs: 0 }), dl({ runs: 1 })]) s = applyEvent(s, x);
    assert.deepEqual(overByOver(s), [{ over: 0, runs: 8, wickets: 0, legalBalls: 3 }]);
    const dist = runDistribution(s);
    assert.equal(dist.sixes, 1);
    assert.equal(dist.extras, 1);
    assert.equal(dist.dots, 1);
    assert.equal(dist.ones, 1);
  });
  test('last six legal balls includes interleaved extras', () => {
    let s = createInnings(setup, defaultRules('leather', 5));
    for (const x of [dl({ runs: 0 }), dl({ extra: 'wide' }), dl({ runs: 1 })]) s = applyEvent(s, x);
    assert.equal(lastLegalBalls(s, 6).length, 3);
  });
  test('wagon wheel is empty without measured angles (no invented data)', () => {
    let s = createInnings(setup, defaultRules('leather', 5));
    s = applyEvent(s, dl({ runs: 2 }));
    assert.equal(wagonWheelPoints(s).length, 0);
    s = applyEvent(s, dl({ runs: 1, meta: { source: 'manual', shotAngleDeg: 45 } }));
    assert.equal(wagonWheelPoints(s).length, 1);
  });
  test('match results: chase won, defended, tie', () => {
    const rules = defaultRules('tennis', 1);
    const first = createInnings({ ...setup, inningsNumber: 1, target: null }, rules);
    const win = createInnings({ ...setup, target: 5 }, rules);
    let w = win;
    w = applyEvent(w, dl({ boundary: 'four' }));
    w = applyEvent(w, dl({ runs: 1 }));
    assert.equal(computeResult({ ...first, runs: 4 }, w, { first: 'A', second: 'B' })?.text, 'B won by 10 wickets');
    let lose = createInnings({ ...setup, target: 20 }, rules);
    for (let i = 0; i < 6; i++) lose = applyEvent(lose, dl({ runs: 1 }));
    assert.equal(computeResult({ ...first, runs: 19 }, lose, { first: 'A', second: 'B' })?.text, 'A won by 13 runs');
    let tie = createInnings({ ...setup, target: 7 }, rules);
    for (let i = 0; i < 6; i++) tie = applyEvent(tie, dl({ runs: 1 }));
    assert.equal(computeResult({ ...first, runs: 6 }, tie, { first: 'A', second: 'B' })?.text, 'Match tied');
  });
});
