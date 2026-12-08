// Ballot Compass scoring. Pure functions only: no DOM, no storage.
//
// Per-issue match  = 1 - (gap / furthest)^1.5     (0..1)
//   gap      = steps between the candidate and you.
//   furthest = the most steps anyone could be from you on that issue (4 if you're at an end,
//              2 if you're in the middle). So 100% = exactly where you are, 0% = as far from
//              you as anyone could be. The 1.5 power makes a near miss cost little and an
//              extreme opposite cost everything, so a moderate from either party isn't sunk
//              by small differences.
// Issue weight     = Low 1, Medium 2, High 3, Dealbreaker 4
// Alignment        = sum(weight * match) / sum(weight)   over scored issues
// Scored issues    = issues the user answered AND the candidate has a known position.
// Dealbreaker flag = importance is Dealbreaker AND the gap is 2 or more.
//
// Ideal vs realistic: the answer's value is what the user wants a president to actually push
// for. An optional `ideal` is where they'd go if anything could pass. Everything from the
// realistic answer to the ideal counts as full agreement; the gap is measured from the
// nearest end of that range.

export const IMPORTANCE = Object.freeze([
  { value: 1, key: 'low', label: 'Low' },
  { value: 2, key: 'medium', label: 'Medium' },
  { value: 3, key: 'high', label: 'High' },
  { value: 4, key: 'dealbreaker', label: 'Dealbreaker' },
]);

export const DEFAULT_IMPORTANCE = 2;
// A match needs at least this many issues where both the user and the candidate have a position.
// Below it the score rests on too little to rank, so the candidate is listed after everyone else.
export const MIN_SCORED = 4;
export const DEALBREAKER = 4;
export const DEALBREAKER_GAP = 2;

export function importanceLabel(weight) {
  const found = IMPORTANCE.find((i) => i.value === weight);
  return found ? found.label : 'Medium';
}

export function isValidValue(v) {
  return Number.isInteger(v) && v >= 0 && v <= 4;
}

/** The user's ideal, only when it is valid and differs from their realistic answer. */
export function idealOf(answer) {
  if (!answer || !isValidValue(answer.value) || !isValidValue(answer.ideal) || answer.ideal === answer.value) return null;
  return answer.ideal;
}

/** Steps between a candidate and the user's range (realistic answer to ideal). 0 inside the range. */
export function answerGap(userValue, candidateValue, ideal = null) {
  if (!isValidValue(userValue) || !isValidValue(candidateValue)) return null;
  const lo = isValidValue(ideal) ? Math.min(userValue, ideal) : userValue;
  const hi = isValidValue(ideal) ? Math.max(userValue, ideal) : userValue;
  if (candidateValue < lo) return lo - candidateValue;
  if (candidateValue > hi) return candidateValue - hi;
  return 0;
}

/** 'Agree' (gap 0), 'Partial' (gap 1), 'Disagree' (gap 2), 'Opposed' (gap 3-4), 'Unknown' (no candidate position), 'Skipped'. */
export function matchLevel(userValue, candidateValue, ideal = null) {
  if (!isValidValue(userValue)) return 'Skipped';
  if (!isValidValue(candidateValue)) return 'Unknown';
  const gap = answerGap(userValue, candidateValue, ideal);
  if (gap === 0) return 'Agree';
  if (gap === 1) return 'Partial';
  if (gap === 2) return 'Disagree';
  return 'Opposed';
}

/** The most steps any position could be from the user's answer (or answer-to-ideal range). */
export function furthestGap(userValue, ideal = null) {
  if (!isValidValue(userValue)) return null;
  const lo = isValidValue(ideal) ? Math.min(userValue, ideal) : userValue;
  const hi = isValidValue(ideal) ? Math.max(userValue, ideal) : userValue;
  return Math.max(lo, 4 - hi);
}

export const DISTANCE_POWER = 1.5;

export function issueMatch(userValue, candidateValue, ideal = null) {
  const gap = answerGap(userValue, candidateValue, ideal);
  if (gap === null) return null;
  const furthest = furthestGap(userValue, ideal);
  return furthest === 0 ? 1 : 1 - (gap / furthest) ** DISTANCE_POWER;
}

/** A plain-words label for a % match. */
export function matchWord(pct) {
  if (pct === null || pct === undefined) return null;
  if (pct >= 80) return 'Strong match';
  if (pct >= 60) return 'Good match';
  if (pct >= 40) return 'Mixed';
  if (pct >= 20) return 'Weak match';
  return 'Opposite';
}

/**
 * @param {Record<string, {value: number|null, importance: number}>} answers
 * @param {{positions: Record<string, {value: number|null}>}} candidate
 * @param {Array<{id: string}>} issues
 */
export function scoreCandidate(answers, candidate, issues) {
  const rows = [];
  let weighted = 0;
  let totalWeight = 0;
  let answered = 0;
  const counts = { Agree: 0, Partial: 0, Disagree: 0, Opposed: 0, Unknown: 0, Skipped: 0 };

  for (const issue of issues) {
    const answer = answers[issue.id];
    const userValue = answer && isValidValue(answer.value) ? answer.value : null;
    const ideal = idealOf(answer);
    const weight = answer && IMPORTANCE.some((i) => i.value === answer.importance)
      ? answer.importance
      : DEFAULT_IMPORTANCE;
    const pos = candidate.positions ? candidate.positions[issue.id] : undefined;
    const candValue = pos && isValidValue(pos.value) ? pos.value : null;
    const level = matchLevel(userValue, candValue, ideal);
    const match = issueMatch(userValue, candValue, ideal);
    const gap = answerGap(userValue, candValue, ideal);
    const dealbreaker = userValue !== null && weight === DEALBREAKER && gap !== null && gap >= DEALBREAKER_GAP;

    if (userValue !== null) answered += 1;
    counts[level] += 1;
    if (match !== null) {
      weighted += weight * match;
      totalWeight += weight;
    }
    rows.push({ issueId: issue.id, userValue, userIdeal: ideal, candidateValue: candValue, weight, level, match, gap, dealbreaker });
  }

  const scored = rows.filter((r) => r.match !== null).length;
  const alignment = totalWeight > 0 ? Math.round((weighted / totalWeight) * 100) : null;

  // How far the score could move if the candidate's unknown positions were known:
  // every unknown a full disagreement (low) or a full agreement (high).
  const unknownWeight = rows.filter((r) => r.level === 'Unknown').reduce((sum, r) => sum + r.weight, 0);
  const range = alignment !== null && unknownWeight > 0
    ? {
      low: Math.round((weighted / (totalWeight + unknownWeight)) * 100),
      high: Math.round(((weighted + unknownWeight) / (totalWeight + unknownWeight)) * 100),
    }
    : null;

  return {
    candidateId: candidate.id,
    alignment,
    range,
    scored,
    thin: alignment !== null && scored < Math.min(MIN_SCORED, answered),
    answered,
    counts,
    dealbreakers: rows.filter((r) => r.dealbreaker).map((r) => r.issueId),
    rows,
  };
}

/**
 * Rank candidates. Candidates with too few scored issues (thin) come after the rest,
 * and candidates with none at all go last.
 * sort 'alignment' (default): alignment desc, then coverage desc, then name.
 * sort 'coverage': issues covered desc, then alignment desc, then name.
 */
export function rankCandidates(answers, candidates, issues, sort = 'alignment') {
  return candidates
    .map((c) => ({ candidate: c, result: scoreCandidate(answers, c, issues) }))
    .sort((a, b) => {
      const tier = (r) => (r.alignment === null ? 2 : r.thin ? 1 : 0);
      if (tier(a.result) !== tier(b.result)) return tier(a.result) - tier(b.result);
      const aa = a.result.alignment;
      const ba = b.result.alignment;
      if (aa === null && ba !== null) return 1;
      if (ba === null && aa !== null) return -1;
      const byAlign = (ba ?? 0) - (aa ?? 0);
      const byCoverage = b.result.scored - a.result.scored;
      if (sort === 'coverage') {
        if (byCoverage) return byCoverage;
        if (byAlign) return byAlign;
      } else {
        if (byAlign) return byAlign;
        if (byCoverage) return byCoverage;
      }
      return a.candidate.name.localeCompare(b.candidate.name);
    });
}

export function countAnswered(answers, issues) {
  return issues.filter((i) => answers[i.id] && isValidValue(answers[i.id].value)).length;
}

/* ---------- tie-breakers ---------- */

export const TIE_THRESHOLD = 5;

/** The two highest-scoring candidates when they are within `threshold` points, else null. */
export function closeContest(ranked, threshold = TIE_THRESHOLD) {
  const scored = ranked.filter((e) => e.result.alignment !== null && !e.result.thin);
  if (scored.length < 2) return null;
  const [a, b] = scored;
  return a.result.alignment - b.result.alignment <= threshold ? [a, b] : null;
}

/**
 * Tie-breaker questions that ask about priorities, never about changing an answer.
 * Each pair holds one issue where candidate A is closer to you and one where B is,
 * biggest edges first, so "which matters more?" can separate them.
 */
export function priorityPairs(answers, candA, candB, issues, max = 3) {
  const edges = issues
    .map((issue) => {
      const ans = answers[issue.id];
      if (!ans || !isValidValue(ans.value)) return null;
      const a = candA.positions[issue.id];
      const b = candB.positions[issue.id];
      const ideal = idealOf(ans);
      const ma = a ? issueMatch(ans.value, a.value, ideal) : null;
      const mb = b ? issueMatch(ans.value, b.value, ideal) : null;
      if (ma === null || mb === null || ma === mb) return null;
      return { issueId: issue.id, edge: ma - mb, importance: ans.importance };
    })
    .filter(Boolean);
  const order = (x, y) => (Math.abs(y.edge) - Math.abs(x.edge)) || (y.importance - x.importance);
  const favA = edges.filter((e) => e.edge > 0).sort(order);
  const favB = edges.filter((e) => e.edge < 0).sort(order);
  const pairs = [];
  for (let i = 0; i < Math.min(favA.length, favB.length, max); i += 1) {
    pairs.push({ aIssue: favA[i].issueId, bIssue: favB[i].issueId });
  }
  return pairs;
}

/**
 * Records that `preferredId` matters more than `otherId` by adjusting importance only.
 * Positions are never changed. Returns a new answers object.
 */
export function applyPriority(answers, preferredId, otherId) {
  const pref = answers[preferredId];
  const other = answers[otherId];
  if (!pref || !other || pref.importance > other.importance) return answers;
  const next = { ...answers };
  if (other.importance < 4) {
    next[preferredId] = { ...pref, importance: other.importance + 1 };
  } else {
    next[preferredId] = { ...pref, importance: 4 };
    next[otherId] = { ...other, importance: 3 };
  }
  return next;
}
