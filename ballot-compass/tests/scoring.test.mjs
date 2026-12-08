import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scoreCandidate, rankCandidates, matchLevel, issueMatch, furthestGap, matchWord } from '../js/scoring.js';

const issues = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const cand = (id, a, b, c) => ({ id, name: id, positions: { a: { value: a }, b: { value: b }, c: { value: c } } });

test('per-issue match is 1 - (gap / furthest)^1.5: near misses cost little, the furthest anyone can be is 0%', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} vs ${b}`);
  assert.equal(issueMatch(2, 2), 1);
  // Answer at an end: anyone can be up to 4 steps away.
  assert.equal(issueMatch(0, 1), 0.875);
  near(issueMatch(0, 2), 0.6464);
  near(issueMatch(0, 3), 0.3505);
  assert.equal(issueMatch(4, 0), 0);
  // Answer in the middle: nobody can be more than 2 steps away, so 2 steps is already 0%.
  near(issueMatch(2, 1), 0.6464);
  assert.equal(issueMatch(2, 0), 0);
  assert.equal(issueMatch(1, 4), 0);
  assert.equal(furthestGap(1), 3);
  assert.equal(furthestGap(1, 0), 3);
  assert.equal(furthestGap(0, 4), 0);
  assert.equal(issueMatch(0, 3, 4), 1, 'an answer-to-ideal range covering the whole scale agrees with everyone');
  // Cost grows faster than distance: opposite costs 8x a one-step difference.
  assert.equal((1 - issueMatch(0, 4)) / (1 - issueMatch(0, 1)), 8);
  assert.equal(issueMatch(null, 2), null);
  assert.equal(issueMatch(2, null), null);
});

test('match words', () => {
  assert.equal(matchWord(92), 'Strong match');
  assert.equal(matchWord(60), 'Good match');
  assert.equal(matchWord(45), 'Mixed');
  assert.equal(matchWord(20), 'Weak match');
  assert.equal(matchWord(8), 'Opposite');
  assert.equal(matchWord(null), null);
});

test('match levels', () => {
  assert.equal(matchLevel(1, 1), 'Agree');
  assert.equal(matchLevel(1, 2), 'Partial');
  assert.equal(matchLevel(1, 3), 'Disagree');
  assert.equal(matchLevel(1, null), 'Unknown');
  assert.equal(matchLevel(null, 1), 'Skipped');
});

test('weighted alignment matches the methodology examples (60% and 95%)', () => {
  // Agree on a High issue, opposite views on a Medium one.
  const answers = { a: { value: 2, importance: 3 }, b: { value: 0, importance: 2 } };
  const r = scoreCandidate(answers, cand('x', 2, 4, 4), issues);
  assert.equal(r.alignment, 60);
  assert.equal(r.scored, 2);
  assert.equal(r.answered, 2);
  assert.equal(r.counts.Opposed, 1);
  assert.equal(scoreCandidate(answers, cand('y', 2, 1, 4), issues).alignment, 95);
});

test('skipped and unknown issues are excluded and counted', () => {
  const answers = { a: { value: 1, importance: 2 }, b: { value: null, importance: 2 }, c: { value: 3, importance: 2 } };
  const r = scoreCandidate(answers, cand('x', 1, 2, null), issues);
  assert.equal(r.scored, 1);
  assert.equal(r.answered, 2);
  assert.equal(r.alignment, 100);
  assert.equal(r.counts.Unknown, 1);
  assert.equal(r.counts.Skipped, 1);
});

test('dealbreaker flag requires dealbreaker importance and a gap of 2+', () => {
  const answers = { a: { value: 0, importance: 4 }, b: { value: 0, importance: 4 }, c: { value: 0, importance: 3 } };
  const r = scoreCandidate(answers, cand('x', 1, 2, 4), issues);
  assert.deepEqual(r.dealbreakers, ['b']);
});

test('no overlap yields a null alignment, ranked last', () => {
  const answers = { a: { value: 0, importance: 2 } };
  const ranked = rankCandidates(answers, [cand('none', null, 1, 1), cand('far', 4, 1, 1), cand('near', 0, 1, 1)], issues);
  assert.deepEqual(ranked.map((e) => e.candidate.id), ['near', 'far', 'none']);
  assert.equal(ranked[2].result.alignment, null);
});

test('range shows how far unknown positions could move the score', () => {
  // a: agree (w2, match 1). c: unknown (w2). b: skipped.
  const answers = { a: { value: 1, importance: 2 }, b: { value: null, importance: 2 }, c: { value: 3, importance: 2 } };
  const r = scoreCandidate(answers, cand('x', 1, 2, null), issues);
  assert.equal(r.alignment, 100);
  assert.deepEqual(r.range, { low: 50, high: 100 });
  const full = scoreCandidate(answers, cand('y', 1, 2, 3), issues);
  assert.equal(full.range, null);
});

test('coverage sort puts better-documented candidates first', () => {
  const answers = { a: { value: 0, importance: 2 }, b: { value: 0, importance: 2 } };
  const ranked = rankCandidates(answers, [cand('sparse', 0, null, 0), cand('full', 1, 1, 0)], issues, 'coverage');
  assert.deepEqual(ranked.map((e) => e.candidate.id), ['full', 'sparse']);
});

test('ties break on coverage', () => {
  const answers = { a: { value: 0, importance: 2 }, b: { value: 0, importance: 2 } };
  const ranked = rankCandidates(answers, [cand('one', 0, null, 0), cand('two', 0, 0, 0)], issues);
  assert.equal(ranked[0].candidate.id, 'two');
});

test('seed data is well formed', () => {
  const issuesData = JSON.parse(readFileSync(new URL('../data/issues.json', import.meta.url)));
  const data = JSON.parse(readFileSync(new URL('../data/candidates.json', import.meta.url)));
  const ids = issuesData.issues.map((i) => i.id);
  assert.equal(ids.length, 15);
  for (const issue of issuesData.issues) {
    assert.deepEqual(issue.positions.map((p) => p.value), [0, 1, 2, 3, 4], issue.id);
    assert.ok(issue.background.length >= 2 && issue.background.length <= 3, issue.id);
  }
  const statuses = new Set(data.meta.status_values);
  const provenance = new Set(data.meta.provenance_values);
  const parties = new Set();
  assert.equal(data.candidates.length, 30);
  for (const c of data.candidates) {
    parties.add(c.party);
    assert.ok(statuses.has(c.status), `${c.id} status`);
    assert.match(c.status_date, /^\d{4}(-\d{2}){0,2}$/, `${c.id} status_date`);
    assert.match(c.birth_date, /^\d{4}-\d{2}-\d{2}$/, `${c.id} birth_date`);
    assert.deepEqual(Object.keys(c.positions).sort(), ids.slice().sort(), `${c.id} positions`);
    for (const [issue, p] of Object.entries(c.positions)) {
      assert.equal(p.needs_verification, true, `${c.id}.${issue} must be flagged until reviewed`);
      assert.ok(typeof p.summary === 'string' && p.summary.length > 10, `${c.id}.${issue} summary`);
      if (p.value !== null) {
        assert.ok(Number.isInteger(p.value) && p.value >= 0 && p.value <= 4, `${c.id}.${issue} value`);
        assert.match(p.source_url, /^https:\/\//, `${c.id}.${issue} source_url`);
        assert.match(p.source_date, /^\d{4}(-\d{2}){0,2}$/, `${c.id}.${issue} source_date`);
        assert.ok(provenance.has(p.provenance), `${c.id}.${issue} provenance`);
      }
    }
    assert.ok(Array.isArray(c.affiliations), `${c.id} affiliations`);
    for (const a of c.affiliations) {
      assert.ok(a.label && a.label.length <= 48, `${c.id} affiliation label`);
      assert.match(a.source_url, /^https:\/\//, `${c.id} affiliation source`);
      assert.equal(a.needs_verification, true, `${c.id} affiliation must be flagged until reviewed`);
    }
  }
  assert.deepEqual([...parties].sort(), ['Democratic', 'Republican']);
});

import { closeContest, priorityPairs, applyPriority } from '../js/scoring.js';

test('closeContest finds a near-tie at the top', () => {
  const answers = { a: { value: 0, importance: 2 }, b: { value: 0, importance: 2 }, c: { value: 0, importance: 2 } };
  // x: 100%, y: 88% (two steps apart on 1 of 3 issues -> (2+2+1.29)/6 = 0.882), z 0%
  const ranked = rankCandidates(answers, [cand('x', 0, 0, 0), cand('y', 0, 0, 2), cand('z', 4, 4, 4)], issues);
  assert.equal(closeContest(ranked, 5), null);
  const pair = closeContest(ranked, 20);
  assert.deepEqual(pair.map((e) => e.candidate.id), ['x', 'y']);
});

test('priorityPairs pairs an issue favoring each candidate, biggest edges first', () => {
  const issues = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const answers = {
    a: { value: 0, importance: 2 }, b: { value: 4, importance: 2 }, c: { value: 2, importance: 3 },
    d: { value: 1, importance: 2 }, e: { value: null, importance: 2 },
  };
  const pos = (v) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, { value: x }]));
  const A = { positions: pos({ a: 0, b: 0, c: 2, d: 1, e: 0 }) };
  const B = { positions: pos({ a: 4, b: 4, c: 3, d: 1, e: 4 }) };
  // A is closer on a (edge 1) and c (0.25); B is closer on b (edge 1). d is equal, e skipped.
  assert.deepEqual(priorityPairs(answers, A, B, issues, 3), [{ aIssue: 'a', bIssue: 'b' }]);
  assert.equal(priorityPairs(answers, A, A, issues).length, 0);
});

test('applyPriority only changes importance, never positions', () => {
  const answers = { x: { value: 1, importance: 2 }, y: { value: 3, importance: 3 } };
  const n = applyPriority(answers, 'x', 'y');
  assert.deepEqual(n.x, { value: 1, importance: 4 });
  assert.deepEqual(n.y, answers.y);
  assert.equal(applyPriority(n, 'x', 'y'), n, 'already higher: unchanged');
  const top = applyPriority({ x: { value: 1, importance: 4 }, y: { value: 2, importance: 4 } }, 'x', 'y');
  assert.deepEqual([top.x.importance, top.y.importance], [4, 3]);
});

import { rankCandidates as rankAll, MIN_SCORED } from '../js/scoring.js';

test('candidates with too few known positions are ranked after the rest and never tie', () => {
  const issues = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const answers = Object.fromEntries(issues.map((i) => [i.id, { value: 2, importance: 2 }]));
  const full = { id: 'full', name: 'Full', positions: Object.fromEntries(issues.map((i) => [i.id, { value: 3 }])) };
  const thin = { id: 'thin', name: 'Thin', positions: { a: { value: 2 } } };
  const ranked = rankAll(answers, [thin, full], issues);
  assert.equal(MIN_SCORED, 4);
  assert.deepEqual(ranked.map((e) => e.candidate.id), ['full', 'thin']);
  assert.equal(ranked[1].result.thin, true);
  assert.equal(ranked[1].result.alignment, 100);
  assert.equal(closeContest(ranked), null);
});

import { answerGap, idealOf, scoreCandidate as scoreOne } from '../js/scoring.js';

test('an ideal widens what counts as agreement; distance is measured from the nearest end', () => {
  // Realistic 1, ideal 0: candidates at 0 or 1 both agree; at 3 they are 2 steps outside.
  assert.equal(answerGap(1, 0, 0), 0);
  assert.equal(answerGap(1, 1, 0), 0);
  assert.equal(answerGap(1, 3, 0), 2);
  assert.equal(answerGap(1, 3), 2);
  assert.equal(answerGap(1, 0), 1);
  assert.equal(idealOf({ value: 2, ideal: 2 }), null, 'same as the answer is no ideal');
  assert.equal(idealOf({ value: null, ideal: 1 }), null, 'no ideal without an answer');
  const issues1 = [{ id: 'a' }];
  const c = { id: 'c', name: 'C', positions: { a: { value: 0 } } };
  assert.equal(scoreOne({ a: { value: 1, importance: 2 } }, c, issues1).alignment, 81);
  const r = scoreOne({ a: { value: 1, importance: 2, ideal: 0 } }, c, issues1);
  assert.equal(r.alignment, 100);
  assert.equal(r.rows[0].level, 'Agree');
  assert.equal(r.rows[0].userIdeal, 0);
});
