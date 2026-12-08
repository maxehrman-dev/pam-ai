import {
  IMPORTANCE,
  DEFAULT_IMPORTANCE,
  DEALBREAKER,
  importanceLabel,
  isValidValue,
  rankCandidates,
  scoreCandidate,
  countAnswered,
  closeContest,
  priorityPairs,
  applyPriority,
  TIE_THRESHOLD,
  MIN_SCORED,
  idealOf,
  matchWord,
} from './scoring.js';
import {
  CONSENT_VERSION,
  DEMOGRAPHIC_FIELDS,
  PREFER_NOT,
  isValidDemographic,
  isValidEmail,
  newSubmissionId,
} from './survey.js';
import { buildMatchers, termify as termifyText, validTerms } from './glossary.js';

const STORAGE_KEY = 'ballot-compass:v1';

function emptyProfile() {
  return Object.fromEntries(DEMOGRAPHIC_FIELDS.map((f) => [f.id, null]));
}
// Preview mode (e.g. a hosted demo with no server): no sharing, sign-up or print, and the page says so.
const PREVIEW = document.querySelector('meta[name="bc-mode"][content="preview"]') !== null;
const STATUSES = ['Declared', 'Exploring', 'Undecided', 'Says not running', 'Declined'];
const PARTIES = ['Republican', 'Democratic'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const IMPORTANCE_HINTS = {
  1: '',
  2: '',
  3: '',
  4: 'Candidates 2+ steps away get flagged.',
};

const state = {
  issues: [],
  candidates: [],
  meta: {},
  markets: null,
  news: null, // recent headlines for the home page, loaded after first paint
  profile: emptyProfile(),
  share: null, // { id, sharedOn, sig } once answers are in the anonymous tally
  shareOff: false, // the visitor chose to leave their answers out of the tally
  signedUp: false,
  tiebreakSeen: false,
  openCard: null, // id of the expanded card on the results screen (not saved)
  flash: null, // one-time message shown on the next results render
  scaleNote: '',
  answers: {},
  filters: { party: 'all', status: 'all', sort: 'alignment', field: 'front' },
};

const main = document.getElementById('main');
const live = document.querySelector('[data-live]');
let firstRender = true;
let keepFocusSelector = null;

/* ---------- helpers ---------- */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function fmtDate(value) {
  if (!value) return 'Date unknown';
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(value);
  if (!m) return value;
  const [, y, mo, d] = m;
  if (!mo) return y;
  const month = MONTHS[Number(mo) - 1];
  return d ? `${Number(d)} ${month} ${y}` : `${month} ${y}`;
}

function ageFrom(birth) {
  const b = new Date(`${birth}T00:00:00`);
  if (Number.isNaN(b.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  const md = now.getMonth() - b.getMonth();
  if (md < 0 || (md === 0 && now.getDate() < b.getDate())) age -= 1;
  return age;
}

function announce(message) {
  live.textContent = '';
  window.setTimeout(() => { live.textContent = message; }, 30);
}

function issueById(id) {
  return state.issues.find((i) => i.id === id);
}

function candidateById(id) {
  return state.candidates.find((c) => c.id === id);
}

/** "Ideal: ..." under a user's answer, when they gave an ideal that differs. */
function idealNote(issue, a, rich = false) {
  const ideal = idealOf(a);
  if (ideal === null) return '';
  const label = positionLabel(issue, ideal);
  return `<span class="ideal-note"><b>Ideal:</b> ${rich ? termify(label) : esc(label)}</span>`;
}

function positionLabel(issue, value) {
  if (!isValidValue(value)) return null;
  const p = issue.positions.find((x) => x.value === value);
  return p ? p.label : null;
}

function partyTag(party) {
  const slug = party === 'Republican' ? 'republican' : party === 'Democratic' ? 'democratic' : 'other';
  return `<span class="tag tag-party-${slug}"><span class="sr-only">Party: </span>${esc(party)}</span>`;
}

function statusText(c) {
  return `${esc(c.status)}, as of ${esc(fmtDate(c.status_date))}`;
}

const LEVEL_LABEL = { Agree: 'Agree', Partial: 'Close', Disagree: 'Differ', Opposed: 'Far apart', Unknown: 'Unknown', Skipped: 'Skipped' };

function matchBadge(level) {
  return `<span class="match match-${level.toLowerCase()}">${esc(LEVEL_LABEL[level] || level)}</span>`;
}

function dealbreakerFlag(text = 'Dealbreaker conflict') {
  return `<span class="flag">${esc(text)}</span>`;
}

function verifyTag() {
  return '<span class="tag tag-verify">Unverified</span>';
}

const OLD_SOURCE_YEARS = 4;

function isOldSource(date) {
  const year = Number(String(date || '').slice(0, 4));
  return Number.isFinite(year) && year > 0 && new Date().getFullYear() - year > OLD_SOURCE_YEARS;
}

function sourceCell(pos) {
  if (!pos || (!pos.source_url && !pos.source_label)) return '<span class="muted">None on record</span>';
  const url = safeUrl(pos.source_url);
  const label = esc(pos.source_label || 'Source');
  const link = url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (opens in a new tab)</span></a>` : `<span class="muted">${label || 'No source'}</span>`;
  const tags = [];
  if (pos.provenance) tags.push(`<span class="tag tag-prov">${esc(pos.provenance)}</span>`);
  if (isOldSource(pos.source_date)) tags.push('<span class="tag tag-old">Older record</span>');
  if (pos.needs_verification) tags.push(verifyTag());
  const date = pos.source_date ? `<span class="cell-sub">${esc(fmtDate(pos.source_date))}</span>` : '';
  return `${link}${date}${tags.length ? `<span class="source-tags">${tags.join('')}</span>` : ''}`;
}

function externalLink(url, label) {
  const u = safeUrl(url);
  return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(label)}<span class="sr-only"> (opens in a new tab)</span></a>` : '';
}

/* ---------- links and prediction markets ---------- */

function websiteLinks(c) {
  const l = c.links || {};
  const links = [];
  if (l.campaign_url) links.push(externalLink(l.campaign_url, 'Campaign site'));
  if (l.official_url) links.push(externalLink(l.official_url, 'Official site'));
  if (!l.campaign_url) links.push('<span class="muted">No campaign site yet</span>');
  return links.join(' &middot; ');
}

/** Kalshi prices are dollars on a $1 contract, so a price reads directly as a percentage chance. */
function fmtOdds(p) {
  if (p === null || p === undefined) return 'No trades';
  const pct = p * 100;
  if (pct > 0 && pct < 1) return '<1%';
  return `${pct >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10}%`;
}

function fmtTimestamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'an unknown time';
  return d.toLocaleString('en-US', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}

function nominationKey(c) {
  return c.party === 'Republican' ? 'nomination_republican' : 'nomination_democratic';
}

function answeredCount() {
  return countAnswered(state.answers, state.issues);
}

function hasAnyAnswers() {
  return answeredCount() > 0;
}

/** Results unlock only once every issue has been answered or skipped (and at least one answered). */
function surveyComplete() {
  return state.issues.length > 0 && firstUnvisitedIndex() === -1 && answeredCount() > 0;
}

function continueHref() {
  const next = firstUnvisitedIndex();
  return next === -1 ? '#review' : `#q-${next + 1}`;
}

function viewLocked(title) {
  const total = state.issues.length;
  const visited = total - state.issues.filter((i) => !(i.id in state.answers)).length;
  const next = firstUnvisitedIndex();
  return {
    title,
    html: `<div class="measure">
      <div class="progress">
        <div class="progress-label"><span>${visited} of ${total} issues done</span></div>
        <div class="progress-track" aria-hidden="true"><div class="progress-fill" data-width="${Math.round((visited / total) * 100)}"></div></div>
      </div>
      <h1 tabindex="-1">Finish the issues first</h1>
      <p class="question-text">Your results appear once you've answered or skipped all ${total} issues, so the match reflects everything you care about.</p>
      <div class="actions"><a class="btn btn-primary" href="${continueHref()}">${next === -1 ? 'Review your answers' : `Continue with issue ${next + 1}`}</a></div>
    </div>`,
  };
}

function firstUnvisitedIndex() {
  return state.issues.findIndex((i) => !(i.id in state.answers));
}

/* ---------- storage (browser only) ---------- */

function sanitizeAnswers(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const issue of state.issues) {
    const a = raw[issue.id];
    if (!a || typeof a !== 'object') continue;
    const value = isValidValue(a.value) ? a.value : null;
    const importance = IMPORTANCE.some((i) => i.value === a.importance) ? a.importance : DEFAULT_IMPORTANCE;
    if (value === null && a.nofit === true) out[issue.id] = { value, importance, nofit: true };
    else if (value !== null && isValidValue(a.ideal) && a.ideal !== value) out[issue.id] = { value, importance, ideal: a.ideal };
    else out[issue.id] = { value, importance };
  }
  return out;
}

function loadSaved() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    state.answers = sanitizeAnswers(data.answers);
    const prof = data.profile && typeof data.profile === 'object' ? data.profile : {};
    // Legacy values (old income brackets) are dropped so the question is asked again.
    for (const f of DEMOGRAPHIC_FIELDS) state.profile[f.id] = isValidDemographic(f.id, prof[f.id]) && prof[f.id] && !(f.legacy || []).includes(prof[f.id]) ? prof[f.id] : null;
    const sh = data.share;
    state.share = sh && typeof sh.id === 'string' && /^[0-9a-f-]{36}$/i.test(sh.id) ? { id: sh.id, sharedOn: String(sh.sharedOn || ''), sig: String(sh.sig || '') } : null;
    state.shareOff = data.shareOff === true;
    state.signedUp = data.signedUp === true;
    state.tiebreakSeen = data.tiebreakSeen === true;
  } catch {
    /* storage unavailable or corrupt: start fresh */
  }
}

function save() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ answers: state.answers, profile: state.profile, share: state.share, shareOff: state.shareOff, signedUp: state.signedUp, tiebreakSeen: state.tiebreakSeen }));
  } catch {
    /* storage unavailable: answers live only for this page view */
  }
}

function clearAll({ keepShareId = false } = {}) {
  const share = keepShareId ? state.share : null;
  state.answers = {};
  state.profile = emptyProfile();
  state.share = share;
  state.signedUp = false;
  state.shareOff = false;
  state.tiebreakSeen = false;
  state.flash = null;
  try { window.localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  if (share) save();
}

/* ---------- optional sharing (same-origin API; see api/) ---------- */

async function postJson(path, body, method = 'POST') {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
      credentials: 'omit',
    });
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON reply, e.g. a static host with no API */ }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    window.clearTimeout(timer);
  }
}

function shareFailureText(r) {
  if (r.data && r.data.code === 'not_configured') return 'Sharing is not switched on yet, so nothing was sent.';
  if (r.data && r.data.code === 'disabled') return 'Sharing is paused right now, so nothing was sent.';
  if (r.status === 0 || r.status === 404 || r.status === 405 || r.status === 501) return 'Sharing is not available on this copy of Ballot Compass, so nothing was sent.';
  if (r.data && r.data.error) return `${r.data.error} Nothing was sent.`;
  return 'Your answers could not be shared right now. Nothing was sent.';
}

/** Today's date in the visitor's own time zone (toISOString would give UTC's date). */
function todayIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ---------- data stamp ---------- */

function renderStamp() {
  const m = state.meta;
  const html = m.last_reviewed
    ? `Data last reviewed: <strong>${esc(fmtDate(m.last_reviewed))}</strong>`
    : 'Data last reviewed: <strong>not yet</strong> (draft)';
  document.querySelectorAll('[data-stamp]').forEach((el) => { el.innerHTML = html; });
}

function seedNotice() {
  if (state.meta.last_reviewed) return '';
  return '<p class="draft-note"><strong>Draft data.</strong> Positions aren\'t verified yet. Check sources before relying on them.</p>';
}

/* ---------- glossary: tap a dotted term to see what it means ---------- */

let glossary = [];
let glossaryMatchers = [];

function setGlossary(terms) {
  glossary = validTerms(terms);
  glossaryMatchers = buildMatchers(glossary);
}

function termify(text) {
  return termifyText(text, glossaryMatchers);
}

let termCard = null;
let termOwner = null;

function closeTerm({ restoreFocus = false } = {}) {
  if (!termCard || termCard.hidden) return;
  termCard.hidden = true;
  if (termOwner) {
    termOwner.setAttribute('aria-expanded', 'false');
    if (restoreFocus) termOwner.focus();
  }
  termOwner = null;
}

function openTerm(btn) {
  const entry = glossary.find((g) => g.id === btn.dataset.term);
  if (!entry) return;
  if (!termCard) {
    termCard = document.createElement('div');
    termCard.id = 'term-card';
    termCard.className = 'term-card';
    termCard.setAttribute('role', 'status');
    termCard.hidden = true;
    document.body.append(termCard);
  }
  if (termOwner) termOwner.setAttribute('aria-expanded', 'false');
  termCard.innerHTML = `<strong>${esc(entry.term)}</strong> ${esc(entry.definition)}${entry.in_practice ? `<span class="term-practice"><b>In practice:</b> ${esc(entry.in_practice)}</span>` : ''}`;
  termCard.hidden = false;
  termOwner = btn;
  btn.setAttribute('aria-expanded', 'true');
  const r = btn.getBoundingClientRect();
  const width = Math.min(352, document.documentElement.clientWidth - 32);
  const left = Math.max(16, Math.min(r.left, document.documentElement.clientWidth - width - 16));
  termCard.style.width = `${width}px`;
  termCard.style.left = `${left + window.scrollX}px`;
  const h = termCard.offsetHeight;
  const bar = document.querySelector('.step-actions');
  const barH = bar && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
  const vh = document.documentElement.clientHeight - barH;
  const above = r.bottom + 6 + h > vh && r.top - 6 - h >= 0;
  termCard.style.top = `${(above ? r.top - 6 - h : r.bottom + 6) + window.scrollY}px`;
  if (!above && r.bottom + 6 + h > vh) termCard.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.term');
  if (btn) {
    e.preventDefault();
    if (termOwner === btn) closeTerm(); else openTerm(btn);
    return;
  }
  if (termCard && !termCard.hidden && !e.target.closest('#term-card')) closeTerm();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeTerm({ restoreFocus: true });
});
window.addEventListener('resize', () => closeTerm());

/* ---------- views ---------- */

function viewIntro() {
  const total = state.issues.length;
  const next = firstUnvisitedIndex();
  const started = Object.keys(state.answers).length > 0;
  let primary;
  if (!started) {
    primary = '<a class="btn btn-primary" href="#profile">Start</a>';
  } else if (next === -1) {
    primary = '<a class="btn btn-primary" href="#results">View your results</a><button type="button" class="btn" data-start-over>Start over</button>';
  } else {
    primary = `<a class="btn btn-primary" href="#q-${next + 1}">Continue (${next + 1} of ${total})</a><button type="button" class="btn" data-start-over>Start over</button>`;
  }

  return {
    title: null,
    html: `
    <div class="intro measure">
      <h1 tabindex="-1">See where the 2028 contenders stand on <mark class="hl">what matters to you</mark></h1>
      <p class="lede">Compare yourself with ${state.candidates.length} possible candidates from both parties, issue by issue, with sources.</p>
      <ul class="meta-row">
        <li>${total} issues</li>
        <li>Skip any</li>
        <li>No account</li>
      </ul>
      <div class="actions">${primary}<a href="#how-it-works">How scoring works</a></div>
      ${seedNotice()}
    </div>
    ${homeLive()}`,
  };
}

/* ----- home page: live odds, movers and headlines ----- */

const HOME_ODDS_ROWS = 5;
const MOVERS_SHOWN = 3;
const MOVER_MIN = 0.01; // ignore moves under one point
const NEWS_SHOWN = 6;
const NEWS_MAX_AGE_DAYS = 14;

function homeLive() {
  const odds = homeOdds();
  const movers = homeMovers();
  return `<div class="home-live">${odds}${movers}<div class="home-news" data-news>${homeNews()}</div></div>`;
}

function homeOdds() {
  const m = state.markets;
  if (!m) return '';
  const tables = ['Democratic', 'Republican'].map((party) => {
    const rows = state.candidates.filter((c) => c.party === party)
      .map((c) => ({ c, o: oddsFor(c) }))
      .filter((r) => r.o && r.o.nom !== null)
      .sort((x, y) => y.o.nom - x.o.nom)
      .slice(0, HOME_ODDS_ROWS);
    if (!rows.length) return '';
    return `<table class="odds-table">
      <thead><tr><th scope="col">${esc(PARTY_MEMBER[party])}s</th><th scope="col">Runs</th><th scope="col">Nominee</th><th scope="col">President</th></tr></thead>
      <tbody>${rows.map(({ c, o }) => `<tr><th scope="row"><a href="#candidate-${esc(c.id)}">${esc(c.name)}</a></th><td>${o.run === null ? '&ndash;' : esc(fmtOdds(o.run))}</td><td class="is-key">${esc(fmtOdds(o.nom))}</td><td>${o.pres === null ? '&ndash;' : esc(fmtOdds(o.pres))}</td></tr>`).join('')}</tbody>
    </table>`;
  }).join('');
  return `<section class="home-odds" aria-labelledby="odds-h">
    <div class="home-h"><h2 id="odds-h">Live odds</h2><a href="${esc(kalshiUrl())}" target="_blank" rel="noopener noreferrer">${kalshiMark()}<span class="sr-only"> (opens in a new tab)</span></a><span class="home-when">Updated ${esc(fmtTimestamp(m.fetched_at))}</span></div>
    <div class="odds-tables">${tables}</div>
    <p class="home-note">Chance traders give each person of announcing a run before 2028, winning the nomination and winning the presidency. Not part of your score.</p>
  </section>`;
}

/** Biggest one-day moves in the run and nomination markets, one entry per person. */
function marketMovers() {
  const m = state.markets;
  if (!m) return { up: [], down: [] };
  const best = new Map();
  for (const c of state.candidates) {
    const e = m.candidates[c.id] || {};
    for (const [field, what] of [['run', 'to run'], ['nomination', 'to win the nomination']]) {
      const x = e[field];
      if (!x || x.last === null || x.prev === null || x.prev === undefined) continue;
      const change = x.last - x.prev;
      if (Math.abs(change) < MOVER_MIN) continue;
      const had = best.get(c.id);
      if (!had || Math.abs(change) > Math.abs(had.change)) best.set(c.id, { c, what, change, from: x.prev, to: x.last });
    }
  }
  const all = [...best.values()];
  return {
    up: all.filter((x) => x.change > 0).sort((a, b) => b.change - a.change).slice(0, MOVERS_SHOWN),
    down: all.filter((x) => x.change < 0).sort((a, b) => a.change - b.change).slice(0, MOVERS_SHOWN),
  };
}

function homeMovers() {
  if (!state.markets) return '';
  const { up, down } = marketMovers();
  const list = (items, dir) => (items.length
    ? `<ol class="movers">${items.map((x) => `<li><a href="#candidate-${esc(x.c.id)}">${esc(x.c.name)}</a>
        <span class="mv-d mv-${dir}">${dir === 'up' ? '&#9650;' : '&#9660;'} ${Math.round(Math.abs(x.change) * 100)} pts</span>
        <span class="mv-what">${esc(x.what)}: ${esc(fmtOdds(x.from))} &rarr; ${esc(fmtOdds(x.to))}</span></li>`).join('')}</ol>`
    : '<p class="muted small">No big moves today.</p>');
  return `<section class="home-movers" aria-labelledby="movers-h">
    <div class="home-h"><h2 id="movers-h">Market movers</h2><span class="home-when">Past day</span></div>
    <div class="movers-cols">
      <div><h3 class="mini-h">Biggest risers</h3>${list(up, 'up')}</div>
      <div><h3 class="mini-h">Biggest fallers</h3>${list(down, 'down')}</div>
    </div>
  </section>`;
}

function homeNews() {
  const n = state.news;
  const cutoff = Date.now() - NEWS_MAX_AGE_DAYS * 86400000;
  const items = n && Array.isArray(n.items)
    ? n.items.filter((i) => i && i.title && /^https:\/\//.test(i.url) && Date.parse(i.published) > cutoff).slice(0, NEWS_SHOWN)
    : [];
  if (!items.length) return '';
  const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `<section aria-labelledby="news-h">
    <div class="home-h"><h2 id="news-h">Big news</h2></div>
    <ul class="news-list">${items.map((i) => `<li><a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}<span class="sr-only"> (opens in a new tab)</span></a>
      <span class="news-meta">${i.source ? `${esc(i.source)} &middot; ` : ''}${esc(day(i.published))}</span></li>`).join('')}</ul>
    <p class="home-note">Headlines via ${esc(n.source || 'Google News')}. Ballot Compass doesn't write or pick them.</p>
  </section>`;
}

/** Headlines are optional: load them after the page is up, then fill the home page slot. */
async function loadNews() {
  for (const src of PREVIEW ? ['data/news.json'] : ['api/news', 'data/news.json']) {
    try {
      const res = await fetch(src);
      if (!res.ok) continue;
      const n = await res.json();
      if (!n || !Array.isArray(n.items)) continue;
      state.news = n;
      const slot = main.querySelector('[data-news]');
      if (slot) slot.innerHTML = homeNews();
      return;
    } catch { /* try the next source; with none, the section stays hidden */ }
  }
}

function viewQuestion(n) {
  const total = state.issues.length;
  if (!Number.isInteger(n) || n < 1 || n > total) return viewNotFound();
  const issue = state.issues[n - 1];
  const ans = state.answers[issue.id];
  const selected = ans ? (ans.value === null ? (ans.nofit ? 'nofit' : 'skip') : String(ans.value)) : '';
  const imp = ans ? ans.importance : DEFAULT_IMPORTANCE;
  const pct = Math.round((n / total) * 100);
  const isSkip = selected === 'skip' || selected === 'nofit';
  const ideal = idealOf(ans);

  const options = issue.positions.map((p) => `
    <label class="option">
      <input type="radio" name="position" value="${p.value}" ${selected === String(p.value) ? 'checked' : ''}>
      <span class="option-text">${termify(p.label)}</span>
    </label>`).join('');

  return {
    title: `${issue.title} (issue ${n} of ${total})`,
    html: `
    <div class="measure">
      <div class="progress">
        <div class="progress-label"><span class="progress-count">Issue ${n} of ${total}</span><a href="#review">All issues</a></div>
        <div class="progress-track" aria-hidden="true"><div class="progress-fill" data-width="${pct}"></div></div>
      </div>
      <form id="q-form" data-issue="${esc(issue.id)}" data-n="${n}" novalidate>
        <div class="question-head">
          <h1 tabindex="-1">${esc(issue.title)}</h1>
          <p class="question-text">${termify(issue.question)}</p>
          <p class="question-hint">Pick what you'd want the next president to actually push for. If your ideal is different, add it below.</p>
        </div>
        <details class="background">
          <summary>Background</summary>
          <div class="bg-body">${issue.background.map((s) => `<p>${termify(s)}</p>`).join('')}</div>
        </details>
        <p class="form-error" id="q-error" role="alert"></p>
        <fieldset aria-describedby="q-error">
          <legend class="sr-only">Which position is closest to yours?</legend>
          <div class="options">
            ${options}
            <div class="option-extra">
              <label class="option option-skip">
                <input type="radio" name="position" value="nofit" ${selected === 'nofit' ? 'checked' : ''}>
                <span class="option-text">None of these fit me</span>
              </label>
              <label class="option option-skip">
                <input type="radio" name="position" value="skip" ${selected === 'skip' ? 'checked' : ''}>
                <span class="option-text">No opinion / skip</span>
              </label>
            </div>
          </div>
        </fieldset>
        <details class="ideal" id="ideal" ${ideal !== null ? 'open' : ''}>
          <summary>My ideal is different</summary>
          <fieldset id="ideal-fs" ${isSkip || !selected ? 'disabled' : ''}>
            <legend class="ideal-legend">If anything could pass, I'd want:</legend>
            <div class="ideal-opts">
              <label class="ideal-opt"><input type="radio" name="ideal" value="same" ${ideal === null ? 'checked' : ''}><span>Same as my answer above</span></label>
              ${issue.positions.map((p) => `<label class="ideal-opt"><input type="radio" name="ideal" value="${p.value}" ${ideal === p.value ? 'checked' : ''}><span>${termify(p.label)}</span></label>`).join('')}
            </div>
            <p class="ideal-hint">Anything between your answer and your ideal counts as agreeing with you.</p>
          </fieldset>
        </details>
        <fieldset class="importance" id="imp-fs" ${isSkip ? 'disabled' : ''}>
          <legend id="imp-legend">How much does it matter?</legend>
          <div class="imp-pills">${[1, 2, 3, 4].map((v) => `<label class="seg${v === 4 ? ' seg-flag' : ''}"><input type="radio" name="importance" value="${v}" ${v === imp ? 'checked' : ''} aria-describedby="imp-hint"><span>${importanceLabel(v)}</span></label>`).join('')}</div>
          <p class="importance-hint" id="imp-hint">${isSkip ? '' : IMPORTANCE_HINTS[imp]}</p>
        </fieldset>
        <div class="actions actions-split step-actions">
          <button type="button" class="btn" data-q-back>Back</button>
          <button type="submit" class="btn btn-primary">${n === total ? 'Continue' : 'Next issue'}</button>
        </div>
      </form>
    </div>`,
    after: wireQuestion,
  };
}

function readQuestionForm(form) {
  const checked = form.querySelector('input[name="position"]:checked');
  const importance = Number(form.querySelector('input[name="importance"]:checked').value);
  if (!checked) return null;
  if (checked.value === 'nofit') return { value: null, importance, nofit: true };
  if (checked.value === 'skip') return { value: null, importance };
  const value = Number(checked.value);
  const idealInput = form.querySelector('input[name="ideal"]:checked');
  const ideal = idealInput && idealInput.value !== 'same' ? Number(idealInput.value) : null;
  return ideal !== null && ideal !== value ? { value, importance, ideal } : { value, importance };
}

function wireQuestion() {
  const form = document.getElementById('q-form');
  const issueId = form.dataset.issue;
  const n = Number(form.dataset.n);
  const hint = form.querySelector('#imp-hint');
  const impFs = form.querySelector('#imp-fs');
  const error = form.querySelector('#q-error');

  form.addEventListener('change', (e) => {
    if (e.target.name === 'position') {
      error.textContent = '';
      const skip = e.target.value === 'skip' || e.target.value === 'nofit';
      impFs.disabled = skip;
      form.querySelector('#ideal-fs').disabled = skip;
      hint.textContent = skip ? '' : IMPORTANCE_HINTS[Number(form.querySelector('input[name="importance"]:checked').value)];
    }
    if (e.target.name === 'importance') hint.textContent = IMPORTANCE_HINTS[Number(e.target.value)];
  });
  form.querySelector('[data-q-back]').addEventListener('click', () => {
    const a = readQuestionForm(form);
    if (a) { state.answers[issueId] = a; save(); }
    location.hash = n > 1 ? `#q-${n - 1}` : '#profile';
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const a = readQuestionForm(form);
    if (!a) {
      error.textContent = 'Choose the closest position, "None of these fit me", or "No opinion / skip".';
      form.querySelector('input[name="position"]').focus();
      return;
    }
    state.answers[issueId] = a;
    save();
    location.hash = n < state.issues.length ? `#q-${n + 1}` : '#about-you';
  });
}

/* ----- optional profile: a little at the start, the rest just before results ----- */

function profileFields(step) {
  const p = state.profile;
  return DEMOGRAPHIC_FIELDS.filter((f) => f.step === step).map((f) => (f.spectrum ? spectrumField(f) : `
    <div class="field">
      <label for="d-${f.id}">${esc(f.label)}</label>
      <select id="d-${f.id}" name="${f.id}">
        <option value="">Choose</option>
        ${f.options.map((o) => `<option value="${esc(o.value)}" ${p[f.id] === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        <option value="${PREFER_NOT.value}" ${p[f.id] === PREFER_NOT.value ? 'selected' : ''}>${PREFER_NOT.label}</option>
      </select>
    </div>`)).join('');
}

/** A slider from the lowest to the highest bracket. Nothing is saved until it is moved or tapped. */
function spectrumField(f) {
  const v = state.profile[f.id];
  const idx = f.options.findIndex((o) => o.value === v);
  const prefer = v === PREFER_NOT.value;
  const set = idx >= 0;
  const pos = set ? idx : Math.floor(f.options.length / 2);
  const shown = set ? f.options[idx].label : prefer ? PREFER_NOT.label : 'Slide to choose';
  return `
    <div class="field field-wide spectrum-field${set ? '' : ' is-unset'}" data-spectrum="${f.id}">
      <div class="spectrum-head">
        <label for="d-${f.id}">${esc(f.label)}</label>
        <output id="d-${f.id}-out" for="d-${f.id}" aria-live="polite">${esc(shown)}</output>
      </div>
      <input type="range" class="spectrum-range" id="d-${f.id}" name="${f.id}" min="0" max="${f.options.length - 1}" step="1" value="${pos}"
        aria-valuetext="${esc(set ? f.options[idx].label : 'Not chosen')}" ${prefer ? 'disabled' : ''}>
      <div class="spectrum-ends" aria-hidden="true"><span>${esc(f.options[0].short)}</span><span>${esc(f.options[Math.floor(f.options.length / 2)].short)}</span><span>${esc(f.options[f.options.length - 1].short)}</span></div>
      <label class="spectrum-prefer"><input type="checkbox" data-prefer="${f.id}" ${prefer ? 'checked' : ''}> ${PREFER_NOT.label}</label>
    </div>`;
}

function saveProfileOnChange(form) {
  form.addEventListener('change', (e) => {
    if (e.target.tagName === 'SELECT' && e.target.name in state.profile) {
      state.profile[e.target.name] = e.target.value || null;
      save();
    }
  });
  for (const wrap of form.querySelectorAll('[data-spectrum]')) {
    const id = wrap.dataset.spectrum;
    const field = DEMOGRAPHIC_FIELDS.find((f) => f.id === id);
    const range = wrap.querySelector('input[type=range]');
    const out = wrap.querySelector('output');
    const prefer = wrap.querySelector('[data-prefer]');
    const pick = () => {
      const o = field.options[Number(range.value)];
      state.profile[id] = o.value;
      out.textContent = o.label;
      range.setAttribute('aria-valuetext', o.label);
      wrap.classList.remove('is-unset');
      save();
    };
    range.addEventListener('input', pick);
    range.addEventListener('click', pick); // tapping the starting point still counts as an answer
    prefer.addEventListener('change', () => {
      range.disabled = prefer.checked;
      if (prefer.checked) {
        state.profile[id] = PREFER_NOT.value;
        out.textContent = PREFER_NOT.label;
        wrap.classList.add('is-unset');
        save();
      } else {
        state.profile[id] = null;
        out.textContent = 'Slide to choose';
        range.setAttribute('aria-valuetext', 'Not chosen');
        save();
      }
    });
  }
}

function profileSummary() {
  const parts = DEMOGRAPHIC_FIELDS.filter((f) => f.step === 'start' && state.profile[f.id] && state.profile[f.id] !== PREFER_NOT.value)
    .map((f) => f.options.find((o) => o.value === state.profile[f.id]).label);
  return parts.length
    ? `<p class="small muted">${parts.map(esc).join(' &middot; ')} &middot; <a href="#profile">Edit</a></p>`
    : '<p class="small muted"><a href="#profile">Add your state and age</a></p>';
}

function viewProfile() {
  return {
    title: 'About you',
    html: `
    <div class="measure">
      <div class="progress">
        <div class="progress-label"><span>Optional</span></div>
        <div class="progress-track" aria-hidden="true"><div class="progress-fill" data-width="0"></div></div>
      </div>
      <h1 tabindex="-1">First, about you</h1>
      <p class="question-text">Two quick questions. They stay in your browser unless you choose to share at the end.</p>
      <form id="profile-form" novalidate>
        <fieldset>
          <legend class="sr-only">About you</legend>
          <div class="field-grid">${profileFields('start')}</div>
        </fieldset>
        <div class="actions actions-split step-actions">
          <a class="btn" href="#start">Back</a>
          <span class="actions actions-inline">
            <a class="btn" href="#q-1">Skip</a>
            <button type="submit" class="btn btn-primary">Continue</button>
          </span>
        </div>
      </form>
    </div>`,
    after: () => {
      const form = document.getElementById('profile-form');
      saveProfileOnChange(form);
      form.addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#q-1'; });
    },
  };
}

function viewAboutYou() {
  const fields = profileFields('end');
  const email = state.signedUp || PREVIEW
    ? ''
    : `<div class="field">
        <label for="d-email">Email for updates <span class="muted">(optional)</span></label>
        <input type="email" id="d-email" name="email" autocomplete="email" inputmode="email" spellcheck="false" aria-describedby="email-hint email-error">
        <p class="field-hint" id="email-hint">Kept apart from your answers. Every email has an unsubscribe link.</p>
        <p class="form-error" id="email-error"></p>
      </div>`;
  return {
    title: 'About you (optional)',
    html: `
    <div class="measure">
      <div class="progress">
        <div class="progress-label"><span>Last step &middot; optional</span></div>
        <div class="progress-track" aria-hidden="true"><div class="progress-fill" data-width="100"></div></div>
      </div>
      <h1 tabindex="-1">A few more about you</h1>
      <p class="question-text">All optional. These help show what different groups of voters want.</p>
      ${profileSummary()}
      ${PREVIEW ? '<p class="draft-note"><strong>Preview.</strong> Nothing is sent from this copy.</p>' : ''}
      <form id="about-form" novalidate>
        <p class="form-error" id="a-error" role="alert"></p>
        <fieldset>
          <legend class="sr-only">About you</legend>
          <div class="field-grid">${fields}</div>
        </fieldset>
        ${email}
        ${PREVIEW ? '' : `<p class="small muted tally-note">Your answers are added anonymously to a public tally: no name, email or IP address, and we never sell them. <a href="#privacy">Privacy</a></p>
        <label class="consent">
          <input type="checkbox" id="d-optout" ${state.shareOff ? 'checked' : ''}>
          <span>Leave my answers out of the tally</span>
        </label>`}
        <div class="actions actions-split step-actions">
          <button type="button" class="btn" data-a-back>Back</button>
          <button type="submit" class="btn btn-primary" data-a-share>See results</button>
        </div>
      </form>
    </div>`,
    after: wireAboutYou,
  };
}

function wireAboutYou() {
  const form = document.getElementById('about-form');
  const shareBtn = form.querySelector('[data-a-share]');
  saveProfileOnChange(form);
  form.querySelector('[data-a-back]').addEventListener('click', () => { location.hash = `#q-${state.issues.length}`; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const emailInput = form.querySelector('#d-email');
    const emailError = document.getElementById('email-error');
    if (emailError) emailError.textContent = '';
    emailInput?.removeAttribute('aria-invalid');
    const optOut = form.querySelector('#d-optout');
    if (optOut) {
      if (optOut.checked && !state.shareOff) await leaveTally();
      else if (!optOut.checked) state.shareOff = false;
    }
    const email = emailInput ? emailInput.value.trim() : '';
    if (email && !isValidEmail(email)) {
      emailInput.setAttribute('aria-invalid', 'true');
      emailError.textContent = 'Check this address, or leave it blank. Example: name@example.com';
      emailInput.focus();
      return;
    }
    if (email && !PREVIEW) {
      shareBtn.disabled = true;
      shareBtn.textContent = 'Saving...';
      const s2 = await postJson('api/signup', { email, consent: true });
      if (s2.ok) {
        state.signedUp = true;
        state.flash = { kind: 'ok', text: 'You\'re on the updates list.' };
      } else {
        state.flash = { kind: 'warn', text: 'Your email couldn\'t be saved right now.' };
      }
    }
    save();
    location.hash = nextAfterAbout();
  });
}

function shareSig() {
  const text = JSON.stringify([state.answers, state.profile]);
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

let sharing = false;
/**
 * Adds finished answers to the anonymous public tally (or updates the earlier copy).
 * On by default with a visible notice; people can leave their answers out at any time.
 */
async function autoShare() {
  if (PREVIEW || sharing || state.shareOff || !surveyComplete() || answeredCount() === 0) return;
  const sig = shareSig();
  if (state.share && state.share.sig === sig) return;
  sharing = true;
  const id = state.share ? state.share.id : newSubmissionId();
  const r = await postJson('api/responses', {
    submission_id: id,
    consent: true, // the visitor saw the tally notice and did not opt out
    consent_version: CONSENT_VERSION,
    answers: state.answers,
    leadership: null, // the leadership ranking step was removed
    demographics: state.profile,
  });
  sharing = false;
  if (r.ok) {
    state.share = { id, sharedOn: todayIso(), sig };
    save();
  }
}

async function leaveTally() {
  if (state.share) {
    const r = await postJson('api/responses', { submission_id: state.share.id }, 'DELETE');
    if (!r.ok) return false;
  }
  state.share = null;
  state.shareOff = true;
  save();
  return true;
}

function engageBox() {
  const share = PREVIEW ? '' : state.shareOff
    ? '<p class="small">Your answers are left out of the public tally. <button type="button" class="btn-link" data-tally="on">Count them</button></p>'
    : '<p class="small">Your answers count anonymously toward the public tally of what voters want. <button type="button" class="btn-link" data-tally="off">Leave them out</button></p>';
  const signup = state.signedUp || PREVIEW ? '' : `
    <form id="su-form" class="inline-form" novalidate>
      <label for="su-email" class="sr-only">Email address for updates</label>
      <input type="email" id="su-email" autocomplete="email" inputmode="email" spellcheck="false" placeholder="Email for updates" aria-describedby="su-status">
      <button class="btn btn-primary" type="submit">Get updates</button>
    </form>
    <p class="form-status" id="su-status" role="status"></p>`;
  return `<section class="engage-box no-print" aria-label="Public tally and updates">${share}${signup}<p class="form-status" id="tally-status" role="status"></p></section>`;
}

function wireSignup() {
  const form = document.getElementById('su-form');
  if (!form) return;
  const status = document.getElementById('su-status');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = form.querySelector('#su-email');
    const email = input.value.trim();
    if (!isValidEmail(email)) {
      input.setAttribute('aria-invalid', 'true');
      status.textContent = 'Enter a full email address, like name@example.com.';
      input.focus();
      return;
    }
    input.removeAttribute('aria-invalid');
    const btn = form.querySelector('button');
    btn.disabled = true;
    const r = await postJson('api/signup', { email, consent: true });
    btn.disabled = false;
    if (r.ok) {
      state.signedUp = true;
      save();
      form.remove();
      status.textContent = 'You\'re on the updates list.';
    } else {
      status.textContent = shareFailureText(r).replace('so nothing was sent.', 'so your email wasn\'t saved.').replace('Nothing was sent.', 'Your email wasn\'t saved.');
    }
  });
}

/* ----- results ----- */

function bestByParty(ranked, party) {
  const mine = ranked.filter((r) => r.candidate.party === party && r.result.alignment !== null);
  return mine.find((r) => !r.result.thin) || mine[0] || null;
}

const PARTY_MEMBER = { Democratic: 'Democrat', Republican: 'Republican' };

function rankedNow() {
  return rankCandidates(state.answers, state.candidates, state.issues, state.filters.sort);
}

/** Results ranked by alignment regardless of the list's sort setting. */
function rankedByAlignment() {
  return rankCandidates(state.answers, state.candidates, state.issues, 'alignment');
}

function shortParty(party) {
  return party === 'Republican' ? 'R' : party === 'Democratic' ? 'D' : '?';
}

function listNames(rows, max = 2) {
  const names = rows.slice(0, max).map((r) => issueById(r.issueId).title);
  const extra = rows.length - names.length;
  if (extra > 0) return `${names.join(', ')} and ${extra} more`;
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** One or two plain sentences explaining a match, built only from the scored rows. */
function matchSentence(r) {
  if (r.alignment === null) return 'No known positions on the issues you answered.';
  const agree = r.rows.filter((x) => x.level === 'Agree');
  const partial = r.rows.filter((x) => x.level === 'Partial');
  const n = `${r.scored} issue${r.scored === 1 ? '' : 's'} with a known stance`;
  let s;
  if (agree.length === r.scored) s = `Same position as you on all ${n}.`;
  else if (agree.length === 0) s = `No exact matches on the ${n}${partial.length ? `, but close on ${partial.length}` : ''}.`;
  else s = `Same position as you on ${agree.length} of ${n}${partial.length ? `, close on ${partial.length} more` : ''}.`;
  const conflicts = r.rows.filter((x) => x.dealbreaker);
  const keyAgree = agree.filter((x) => x.weight >= 3).sort((a, b) => b.weight - a.weight);
  const far = r.rows.filter((x) => x.level === 'Opposed' && !x.dealbreaker).sort((a, b) => b.gap - a.gap || b.weight - a.weight);
  if (conflicts.length) s += ` Differs on ${listNames(conflicts)}, ${conflicts.length === 1 ? 'a dealbreaker' : 'dealbreakers'} for you.`;
  else if (far.length) s += ` Far apart on ${listNames(far.slice(0, 2))}${far.length > 2 ? ` and ${far.length - 2} more` : ''}.`;
  else if (keyAgree.length) s += ` That includes ${listNames(keyAgree)}, which you rated High or above.`;
  return s;
}

/** Short note on how far apart a differing issue is. */
function gapNote(x) {
  if (x.level === 'Partial') return 'close';
  if (x.gap === 4) return 'opposite';
  if (x.gap === 3) return 'far apart';
  return '';
}

function chipList(rows, kind, max) {
  if (!rows.length) return '<span class="muted small">None</span>';
  const chips = rows.slice(0, max).map((x) => {
    const title = esc(issueById(x.issueId).title);
    if (x.dealbreaker) return `<li class="chip chip-flag">${title}<span class="sr-only"> (dealbreaker)</span></li>`;
    const note = gapNote(x);
    return `<li class="chip chip-${kind}">${title}${note ? `<span class="chip-note"> ${note}</span>` : ''}</li>`;
  });
  if (rows.length > max) chips.push(`<li class="chip chip-more">+${rows.length - max}</li>`);
  return `<ul class="chips">${chips.join('')}</ul>`;
}

function scoreBar(r) {
  if (r.alignment === null) return '';
  // Solid to the lowest possible score, shaded to the highest, a tick at the score itself.
  return `<div class="score-bar" aria-hidden="true">
      <span class="bar-fill" data-width="${r.range ? r.range.low : r.alignment}"></span>
      ${r.range ? `<span class="bar-range" data-left="${r.range.low}" data-width="${r.range.high - r.range.low}"></span><span class="bar-tick" data-left="${r.alignment}"></span>` : ''}
    </div>`;
}

/* ----- trading cards ----- */

function lastName(name) {
  const parts = String(name).trim().split(/\s+/);
  return parts[parts.length - 1];
}

function initials(name) {
  const parts = String(name).replace(/\./g, '').split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return `${parts[0][0]}${parts.length > 1 ? parts[parts.length - 1][0] : ''}`.toUpperCase();
}

function monogram(c, size = '') {
  return `<span class="mono mono-${shortParty(c.party).toLowerCase()} ${size}" aria-hidden="true">${esc(initials(c.name))}</span>`;
}

/** Groups, caucuses and movements a candidate belongs to or is closely tied to. */
function affiliationChips(c, max = Infinity) {
  const list = (c.affiliations || []).slice(0, max);
  if (!list.length) return '';
  const more = (c.affiliations || []).length - list.length;
  return `<ul class="affils" aria-label="Affiliations">${list.map((a) => `<li class="affil">${esc(a.label)}</li>`).join('')}${more > 0 ? `<li class="affil affil-more">+${more}</li>` : ''}</ul>`;
}

function affiliationList(c) {
  const list = c.affiliations || [];
  if (!list.length) return '';
  return `<section class="affil-list" aria-labelledby="affil-h">
    <h2 id="affil-h" class="mini-h">Affiliations</h2>
    <ul>${list.map((a) => `<li><strong>${esc(a.label)}</strong>${a.note ? ` <span class="muted">${esc(a.note)}</span>` : ''}${a.source_url ? ` ${externalLink(a.source_url, 'Source')}` : ''}${a.needs_verification ? ' <span class="draft-inline">Needs verification</span>' : ''}</li>`).join('')}</ul>
  </section>`;
}

/** Kalshi's name as a wordmark, so every odds figure is clearly sourced. */
function kalshiMark(extra = '') {
  return `<span class="kalshi-mark ${extra}">Kalshi</span>`;
}

function kalshiUrl() {
  const m = state.markets;
  return m && m.source_url ? m.source_url : 'https://kalshi.com/';
}

/** The odds as a badge: Kalshi wordmark, the figure and what it's for. */
function kalshiBadge(c, { big = false } = {}) {
  const o = oddsFor(c);
  if (!o || (o.nom === null && o.pres === null)) return `<div class="kalshi-badge is-empty${big ? ' is-big' : ''}">${kalshiMark()}<span class="kb-l">No market yet</span></div>`;
  const nom = o.nom === null ? '&ndash;' : esc(fmtOdds(o.nom));
  return `<div class="kalshi-badge${big ? ' is-big' : ''}">${kalshiMark()}<span class="kb-v">${nom}</span><span class="kb-l">to win the ${esc(c.party)} nomination</span>${big ? `<span class="kb-sub">${[o.run !== null ? `${esc(fmtOdds(o.run))} to run` : '', o.pres !== null ? `${esc(fmtOdds(o.pres))} to win the presidency` : ''].filter(Boolean).join(' &middot; ')}</span>` : ''}</div>`;
}

function oddsFor(c) {
  const m = state.markets;
  if (!m) return null;
  const e = m.candidates[c.id] || {};
  return { nom: e.nomination ? e.nomination.last : null, pres: e.presidency ? e.presidency.last : null, run: e.run ? e.run.last : null };
}

/** Front-runners: 4% or better on Kalshi to win their party's nomination. Everyone else is a long shot. */
const FRONT_RUNNER_ODDS = 0.04;

function isFrontRunner(c) {
  const o = oddsFor(c);
  return Boolean(o && o.nom !== null && o.nom >= FRONT_RUNNER_ODDS);
}

function inField(c) {
  return state.filters.field !== 'front' || !state.candidates.some(isFrontRunner) || isFrontRunner(c);
}

/** Ranked by alignment, limited to the field the visitor chose (front-runners or everyone). */
function fieldRanked() {
  return rankedByAlignment().filter((e) => inField(e.candidate));
}

function splitRows(r) {
  const agree = r.rows.filter((x) => x.level === 'Agree').sort((a, b) => b.weight - a.weight);
  // Biggest cost to the score first: how far apart, times how much the issue matters to you.
  const cost = (x) => (1 - x.match) * x.weight;
  const differ = r.rows.filter((x) => ['Partial', 'Disagree', 'Opposed'].includes(x.level))
    .sort((a, b) => (Number(b.dealbreaker) - Number(a.dealbreaker)) || (cost(b) - cost(a)) || (b.gap - a.gap));
  return { agree, differ };
}

function stat(label, value, extra = '') {
  return `<div class="stat ${extra}"><span class="stat-v">${value}</span><span class="stat-l">${label}</span></div>`;
}

function cardLines(rows, sign, kind, max) {
  return rows.slice(0, max).map((x) => {
    const t = esc(issueById(x.issueId).title);
    // The distance note sits outside the truncated title so it is never cut off.
    const g = gapNote(x);
    const flag = x.dealbreaker ? '<span class="sr-only"> (dealbreaker)</span>' : '';
    const note = g ? `<span class="ln-note${g === 'close' ? '' : ' ln-gap'}">${g}</span>` : '';
    return `<li class="ln-${kind}${x.dealbreaker ? ' is-flag' : ''}"><span class="ln-sign" aria-hidden="true">${sign}</span><span class="ln-text">${t}${flag}</span>${note}</li>`;
  }).join('');
}

function tradingCard(entry, { rank = null, label = null, scope = 'card' } = {}) {
  const { candidate: c, result: r } = entry;
  const { agree, differ } = splitRows(r);
  const age = ageFrom(c.birth_date);
  const uid = `${scope}-${esc(c.id)}`;
  // In the grid the card opens in place; elsewhere (hero row) it opens the grid copy.
  const toggleAttrs = scope === 'card'
    ? `aria-expanded="false" aria-controls="${uid}-more"`
    : `data-open-card="${esc(c.id)}"`;
  return `<article class="tcard${r.thin ? ' is-thin' : ''}" id="${uid}" data-cand="${esc(c.id)}" tabindex="-1" aria-labelledby="${uid}-name">
    <div class="tcard-front">
      <div class="tcard-top">
        <span class="tcard-rank">${rank ? `#${rank}` : ''}</span>
        ${label ? `<span class="tcard-label">${esc(label)}</span>` : ''}
        ${partyTag(c.party)}
      </div>
      <div class="tcard-id">
        ${monogram(c)}
        <h3 id="${uid}-name" class="tcard-name"><button type="button" class="tcard-toggle stretch" ${toggleAttrs}>${esc(c.name)}</button></h3>
        <p class="tcard-role">${esc(c.current_role)}${age === null ? '' : ` &middot; ${age}`}</p>
        ${affiliationChips(c, 2)}
      </div>
      <div class="tcard-match">
        <span class="tcard-pct">${r.alignment === null ? '&ndash;' : `${r.alignment}<small>%</small>`}</span>
        <span class="tcard-pct-l">${r.alignment === null ? 'no overlap' : r.thin ? 'match' : esc(matchWord(r.alignment))}</span>
      </div>
      ${scoreBar(r)}
      <p class="tcard-basis">${r.alignment === null ? 'No known positions on your issues' : r.thin ? `Only ${r.scored} known position${r.scored === 1 ? '' : 's'} on your issues, too few to rank` : `${r.scored} of ${r.answered} issues${r.range ? ` &middot; could be ${r.range.low}&ndash;${r.range.high}%` : ''}`}</p>
      <div class="stats stats-2">
        ${stat('Agree', r.counts.Agree)}
        ${stat('Far apart', r.counts.Opposed)}
      </div>
      ${kalshiBadge(c)}
      <ul class="tcard-lines">
        ${cardLines(agree, '+', 'agree', 2)}
        ${cardLines(differ, '&minus;', 'differ', 2)}
      </ul>
      <p class="tcard-foot"><span>${esc(c.status)} <span class="muted">&middot; ${esc(fmtDate(c.status_date))}</span></span><span class="tcard-hint" aria-hidden="true">Details</span></p>
    </div>
    ${scope === 'card' ? `<div class="tcard-more" id="${uid}-more" hidden></div>` : ''}
  </article>`;
}

/** The expanded half of a card: everything about this candidate, next to the card itself. */
function cardDetails(c) {
  const r = scoreCandidate(state.answers, c, state.issues);
  const { agree, differ } = splitRows(r);
  const ranked = rankedByAlignment();
  const top = ranked.find((e) => e.result.alignment !== null && e.candidate.id !== c.id);
  const issues = r.rows.map((row) => {
    const issue = issueById(row.issueId);
    const pos = c.positions[row.issueId];
    const url = pos ? safeUrl(pos.source_url) : null;
    return `<li class="tm-issue${row.dealbreaker ? ' is-flagged' : ''}">
      <div class="tm-issue-head"><strong>${esc(issue.title)}</strong>${matchBadge(row.level)}${row.dealbreaker ? dealbreakerFlag('Dealbreaker') : ''}</div>
      <p>${termify(pos ? pos.summary : 'No clear public position.')}</p>
      ${url ? `<p class="tm-src">${externalLink(url, `${pos.source_label || 'Source'}, ${fmtDate(pos.source_date)}`)}${pos.provenance ? ` <span class="tag tag-prov">${esc(pos.provenance)}</span>` : ''}${pos.needs_verification ? ` ${verifyTag()}` : ''}</p>` : ''}
    </li>`;
  }).join('');
  return `<div class="tm-head">
      <p class="fcard-why">${esc(matchSentence(r))}</p>
      <button type="button" class="btn btn-small tm-close">Close</button>
    </div>
    <div class="stats stats-4">
      ${stat('Agree', r.counts.Agree)}${stat('Close', r.counts.Partial)}${stat('Differ', r.counts.Disagree)}${stat('Far apart', r.counts.Opposed)}
    </div>
    <div class="fcard-cols">
      <div><h4 class="mini-h">Where you agree</h4><ul class="tcard-lines">${cardLines(agree, '+', 'agree', state.issues.length) || '<li class="muted">None</li>'}</ul></div>
      <div><h4 class="mini-h">Where you differ</h4><ul class="tcard-lines">${cardLines(differ, '&minus;', 'differ', state.issues.length) || '<li class="muted">None</li>'}</ul></div>
    </div>
    ${kalshiBadge(c, { big: true })}
    ${affiliationChips(c)}
    <dl class="fcard-exp">
      <div><dt>2028 status</dt><dd>${esc(c.status)} (${esc(fmtDate(c.status_date))}). ${esc(c.status_note || '')}</dd></div>
      <div><dt>Executive</dt><dd>${esc((c.background && c.background.executive_experience) || 'None in executive office')}</dd></div>
      <div><dt>Legislative</dt><dd>${esc((c.background && c.background.legislative_experience) || 'None')}</dd></div>
      <div><dt>About</dt><dd>${esc(c.bio)}</dd></div>
    </dl>
    <div>
      <h4 class="mini-h">Issue by issue</h4>
      <ul class="tm-issues">${issues}</ul>
    </div>
    <p class="fcard-actions">
      ${top ? `<a class="btn" href="#compare-${esc(c.id)}--${esc(top.candidate.id)}">Compare with ${esc(top.candidate.name)}</a>` : ''}
      <a class="btn" href="#candidate-${esc(c.id)}">Open full page</a>
      ${c.links && c.links.campaign_url ? externalLink(c.links.campaign_url, 'Campaign site') : ''}
      ${c.links && c.links.official_url ? externalLink(c.links.official_url, 'Official site') : ''}
    </p>`;
}

function collapseCard(card, { focus = false } = {}) {
  if (!card) return;
  const toggle = card.querySelector('.tcard-toggle');
  const more = card.querySelector('.tcard-more');
  card.classList.remove('is-open');
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
  if (more) { more.hidden = true; more.innerHTML = ''; }
  const hint = card.querySelector('.tcard-hint');
  if (hint) hint.textContent = 'Details';
  if (state.openCard === card.dataset.cand) state.openCard = null;
  if (focus && toggle) toggle.focus();
}

function expandCard(card, { scroll = true } = {}) {
  if (!card) return;
  main.querySelectorAll('.card-grid .tcard.is-open').forEach((other) => { if (other !== card) collapseCard(other); });
  const c = candidateById(card.dataset.cand);
  const more = card.querySelector('.tcard-more');
  more.innerHTML = cardDetails(c);
  more.hidden = false;
  card.classList.add('is-open');
  card.querySelector('.tcard-toggle').setAttribute('aria-expanded', 'true');
  const hint = card.querySelector('.tcard-hint');
  if (hint) hint.textContent = 'Close';
  applyWidths(card);
  state.openCard = c.id;
  if (scroll) {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  }
}

function featuredCard(entry, { key = 0, rank = 1, label = 'Top match', other = null } = {}) {
  const { candidate: c, result: r } = entry;
  const { agree, differ } = splitRows(r);
  const age = ageFrom(c.birth_date);
  const exec = c.background && c.background.executive_experience;
  const leg = c.background && c.background.legislative_experience;
  return `<article class="fcard" id="card-feature-${key}" aria-labelledby="fc-name-${key}">
    <div class="fcard-front">
      <div class="tcard-top"><span class="tcard-rank">#${rank}</span><span class="tcard-label">${esc(label)}</span>${partyTag(c.party)}</div>
      ${monogram(c, 'mono-lg')}
      <h2 id="fc-name-${key}" class="fcard-name"><a href="#candidate-${esc(c.id)}">${esc(c.name)}</a></h2>
      <p class="tcard-role">${esc(c.current_role)}${age === null ? '' : ` &middot; ${age}`}</p>
      ${affiliationChips(c, 3)}
      <div class="tcard-match fcard-match">
        <span class="tcard-pct">${r.alignment}<small>%</small></span>
        <span class="tcard-pct-l">${esc(matchWord(r.alignment))}</span>
      </div>
      ${scoreBar(r)}
      <p class="tcard-basis">${r.scored} of ${r.answered} issues${r.range ? ` &middot; could be ${r.range.low}&ndash;${r.range.high}%` : ''}</p>
      <p class="tcard-foot"><span>${esc(c.status)} <span class="muted">&middot; ${esc(fmtDate(c.status_date))}</span></span></p>
    </div>
    <div class="fcard-back">
      <p class="fcard-why">${esc(matchSentence(r))}</p>
      <div class="stats stats-4">
        ${stat('Agree', r.counts.Agree)}
        ${stat('Close', r.counts.Partial)}
        ${stat('Differ', r.counts.Disagree)}
        ${stat('Far apart', r.counts.Opposed)}
      </div>
      <div class="fcard-cols">
        <div><h3 class="mini-h">Where you agree</h3><ul class="tcard-lines">${cardLines(agree, '+', 'agree', 5) || '<li class="muted">None</li>'}</ul></div>
        <div><h3 class="mini-h">Where you differ</h3><ul class="tcard-lines">${cardLines(differ, '&minus;', 'differ', 5) || '<li class="muted">None</li>'}</ul></div>
      </div>
      ${kalshiBadge(c, { big: true })}
      <dl class="fcard-exp">
        <div><dt>Executive</dt><dd>${esc(exec || 'None in executive office')}</dd></div>
        <div><dt>Legislative</dt><dd>${esc(leg || 'None')}</dd></div>
      </dl>
      <p class="fcard-actions">
        <a class="btn" href="#candidate-${esc(c.id)}">Full issue breakdown</a>
        ${other ? `<a class="btn" href="#compare-${esc(c.id)}--${esc(other.candidate.id)}">Compare with ${esc(other.candidate.name)}</a>` : ''}
      </p>
    </div>
  </article>`;
}

function spectrum(ranked, highlights) {
  const scored = ranked.filter((e) => e.result.alignment !== null);
  const marks = scored.map(({ candidate: c, result: r }) => {
    const h = highlights.get(c.id);
    const rank = h && h.rank ? `<span class="spec-n">${h.rank}</span>` : '';
    const cls = ['spec-dot', `party-${shortParty(c.party).toLowerCase()}`, h ? 'is-key' : '', h && h.rank ? 'is-top' : ''].join(' ');
    return `<button type="button" class="${cls}" data-x="${r.alignment}" data-cand="${esc(c.id)}" aria-label="${esc(c.name)}, ${esc(c.party)}, ${r.alignment}% match. Show card">${rank}<span class="spec-name">${esc(lastName(c.name))}</span> <span class="spec-pct">${r.alignment}</span></button>`;
  }).join('');
  const missing = ranked.length - scored.length;
  return `<section class="field-chart" aria-labelledby="chart-h">
    <div class="section-head"><h2 id="chart-h">Where the whole field lands</h2><p class="small muted">Your match with each candidate, 0 to 100%. Tap a name to jump to that card.</p></div>
    <div class="spectrum">
      <div class="spec-plot">${marks}</div>
      <div class="spec-axis" aria-hidden="true"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
    </div>
    ${missing ? `<p class="small muted">${missing} candidate${missing === 1 ? ' has' : 's have'} no known position on your issues.</p>` : ''}
  </section>`;
}

function filtered(ranked) {
  return ranked.filter((e) => inField(e.candidate) && (state.filters.status === 'all' || e.candidate.status === state.filters.status));
}

const PARTY_NAMES = { Democratic: 'Democrats', Republican: 'Republicans' };

function partiesInData() {
  const order = ['Democratic', 'Republican'];
  const present = [...new Set(state.candidates.map((c) => c.party))];
  return [...order.filter((p) => present.includes(p)), ...present.filter((p) => !order.includes(p))];
}

/** The party shown on phones, where the columns don't fit side by side. */
function activeParty() {
  const parties = partiesInData();
  if (parties.includes(state.filters.party)) return state.filters.party;
  const lead = fieldRanked().find((e) => e.result.alignment !== null);
  return lead ? lead.candidate.party : parties[0];
}

/**
 * Opps: candidates under 40% match (a weak match or an opposite). They are kept out of the party lists
 * and shown together in their own section, furthest from you first.
 */
const OPP_BELOW = 40; // under 40% match: a weak match or an opposite

function isOpp(entry, cut) {
  return cut !== null && entry.result.alignment !== null && !entry.result.thin && entry.result.alignment < cut;
}

/** One column per party, each ranked on its own, so neither party is buried under the other. */
function cardGridHtml() {
  const rankOf = new Map(fieldRanked().map((e, i) => [e.candidate.id, i + 1]));
  const list = filtered(rankedNow());
  const cut = OPP_BELOW;
  const matches = list.filter((e) => !isOpp(e, cut));
  const opps = list.filter((e) => isOpp(e, cut)).sort((a, b) => a.result.alignment - b.result.alignment);
  const active = activeParty();
  const count = `<p class="sr-only" id="result-count">Showing ${matches.length} matches and ${opps.length} opps.</p>`;
  const cols = partiesInData().map((party) => {
    const mine = matches.filter((e) => e.candidate.party === party);
    const theirOpps = opps.filter((e) => e.candidate.party === party).length;
    const name = PARTY_NAMES[party] || party;
    const body = mine.length
      ? `<div class="card-grid">${mine.map((e) => tradingCard(e, { rank: rankOf.get(e.candidate.id) })).join('')}</div>`
      : theirOpps
        ? `<div class="empty-state"><p>No ${esc(name)} match you. ${theirOpps === 1 ? 'The one here is' : `All ${theirOpps} are`} in your opps below.</p></div>`
        : '<div class="empty-state"><p>None match this status.</p><button type="button" class="btn btn-small" data-reset-filters>Show all</button></div>';
    return `<section class="party-col${party === active ? ' is-active' : ''}" data-party-col="${esc(party)}" aria-label="${esc(name)}">
      <h3 class="party-h">${esc(name)} <span class="muted">${mine.length}</span></h3>
      ${body}
    </section>`;
  }).join('');
  const oppHtml = opps.length ? `<section class="opps" aria-labelledby="opps-h">
      <div class="section-head">
        <h3 id="opps-h" class="opps-h">Your opps <span class="muted">${opps.length}</span></h3>
        <p class="small muted">Under ${OPP_BELOW}% match: weak matches and opposites. Furthest from you first.</p>
      </div>
      <div class="card-grid opp-grid">${opps.map((e) => tradingCard(e, { rank: rankOf.get(e.candidate.id), label: 'Opp' })).join('')}</div>
    </section>` : '';
  return `${count}<div class="party-cols">${cols}</div>${oppHtml}`;
}

function oddsNote() {
  const m = state.markets;
  if (!m) return '';
  const why = new Map((state.meta.excluded || []).map((x) => [x.market_name, x.reason]));
  const others = (m.uncovered || []).filter((u) => u.market !== 'presidency')
    .map((u) => `${esc(u.name)} ${esc(fmtOdds(u.last))}${why.has(u.name) ? ` (${esc(why.get(u.name))})` : ''}`);
  return `<p class="small muted odds-note">${kalshiMark('is-sm')} Odds are live prices on ${externalLink(m.source_url, m.source)}, a regulated prediction market, updated ${esc(fmtTimestamp(m.fetched_at))}. A 23% price means traders put about a 23% chance on it. Not part of your score.${others.length ? ` Also priced for a nomination but not covered here: ${others.join(', ')}.` : ''}</p>`;
}

function viewResults() {
  if (!surveyComplete()) return viewLocked('Your results');
  const answered = answeredCount();
  const ranked = fieldRanked();
  const scored = ranked.filter((e) => e.result.alignment !== null);
  const lead = scored[0];
  const front = state.filters.field === 'front' && state.candidates.some(isFrontRunner);
  const frontCount = state.candidates.filter(isFrontRunner).length;
  const fieldChip = (value, text) => `<button type="button" class="fchip" data-field="${value}" aria-pressed="${(value === 'front') === front}">${text}</button>`;
  const fieldSwitch = state.candidates.some(isFrontRunner)
    ? `<div class="field-switch no-print"><div class="fchips" role="group" aria-label="Candidates to compare">${fieldChip('front', `Front-runners (${frontCount})`)}${fieldChip('all', `Everyone (${state.candidates.length})`)}</div>
      <p class="small muted">${front ? `Front-runners have ${Math.round(FRONT_RUNNER_ODDS * 100)}% or better odds on Kalshi to win their party's nomination.` : 'Includes long shots with under 4% odds on Kalshi.'}</p></div>`
    : '';
  const otherParty = lead ? (lead.candidate.party === 'Republican' ? 'Democratic' : 'Republican') : null;
  const bestOther = otherParty ? bestByParty(ranked, otherParty) : null;
  const tie = closeContest(ranked);
  const statuses = [...new Set(state.candidates.map((c) => c.status))];

  const highlights = new Map(scored.slice(0, 3).map((e, i) => [e.candidate.id, { rank: i + 1 }]));
  if (bestOther && !highlights.has(bestOther.candidate.id)) highlights.set(bestOther.candidate.id, {});

  const flash = state.flash;
  state.flash = null;
  const flashHtml = flash ? `<p class="flash ${flash.kind === 'warn' ? 'flash-warn' : ''}" role="status">${esc(flash.text)}</p>` : '';

  const gap = tie ? tie[0].result.alignment - tie[1].result.alignment : 0;
  const tieText = tie ? `${esc(tie[0].candidate.name)} and ${esc(tie[1].candidate.name)} are ${gap === 0 ? 'tied' : `${gap} point${gap === 1 ? '' : 's'} apart`}.` : '';
  const tieNote = !tie ? '' : state.tiebreakSeen || !canSharpen(tie)
    ? `<div class="tie-note no-print"><p><strong>Still close.</strong> ${tieText}</p><a class="btn" href="#compare-${esc(tie[0].candidate.id)}--${esc(tie[1].candidate.id)}">Compare them</a></div>`
    : `<div class="tie-note no-print"><p><strong>${tieText}</strong> A few quick questions can separate them.</p><a class="btn btn-primary" href="#sharpen">Break the tie</a></div>`;

  const active = activeParty();
  const partyChip = (value) => `<button type="button" class="fchip" data-party="${esc(value)}" aria-pressed="${active === value}">${esc(PARTY_NAMES[value] || value)}</button>`;
  // The top Democrat and top Republican, best first, so the other party's closest is never buried.
  const rankOf = new Map(ranked.map((e, i) => [e.candidate.id, i + 1]));
  const tops = partiesInData().map((p) => bestByParty(ranked, p)).filter(Boolean)
    .sort((a, b) => b.result.alignment - a.result.alignment);
  const topCards = tops.map((e, i) => featuredCard(e, {
    key: i,
    rank: rankOf.get(e.candidate.id),
    label: `Top ${PARTY_MEMBER[e.candidate.party] || e.candidate.party}`,
    other: tops[i === 0 ? 1 : 0] || null,
  })).join('');

  return {
    title: 'Your results',
    html: `
    <div class="print-only">
      <p><strong>Ballot Compass</strong>, ${esc(new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }))}</p>
    </div>
    <header class="res-head">
      <h1 tabindex="-1">${lead ? `Your closest ${front ? 'front-runner' : 'match'} is <span class="hl-name">${esc(lead.candidate.name)}</span>` : 'No candidate has known positions on your issues yet'}</h1>
      <p class="res-sub">Based on ${answered} of ${state.issues.length} issues<span class="no-print"> &middot; <a href="#review">Edit answers</a></span></p>
      ${fieldSwitch}
    </header>
    ${flashHtml}
    ${tieNote}
    ${tops.length ? `<section class="hero-duo${tops.length > 1 ? ' is-two' : ''}" aria-label="Your top Democrat and top Republican">${topCards}</section>` : ''}
    <p class="note-line">Alignment reflects only the issues you answered and weighted. It is not a prediction or an endorsement.${state.meta.last_reviewed ? '' : ' <span class="draft-inline">Draft data, not yet verified.</span>'}</p>
    ${spectrum(ranked, highlights)}
    <section class="deck" aria-labelledby="ranked-h">
      <div class="section-head">
        <h2 id="ranked-h">${front ? 'Front-runners by party' : 'Everyone by party'}</h2>
        <div class="deck-controls no-print">
          <div class="fchips party-tabs" role="group" aria-label="Show party">${partiesInData().map(partyChip).join('')}</div>
          <label class="sort">Sort
            <select id="f-sort">
              <option value="alignment" ${state.filters.sort === 'alignment' ? 'selected' : ''}>Best match</option>
              <option value="coverage" ${state.filters.sort === 'coverage' ? 'selected' : ''}>Most issues covered</option>
            </select>
          </label>
          ${statuses.length > 1 ? `<label class="sort">Status
            <select id="f-status"><option value="all">All</option>${statuses.map((s) => `<option value="${esc(s)}" ${state.filters.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
          </label>` : ''}
        </div>
      </div>
      <div id="result-region">${cardGridHtml()}</div>
      ${oddsNote()}
    </section>
    ${engageBox()}
    <p class="more-links no-print"><a href="#compare">Compare any two candidates</a>${PREVIEW ? '' : '<button type="button" class="btn-link" data-print>Save as PDF</button>'}</p>
    ${answersAppendix()}`,
    after: wireResults,
  };
}

function wireResults() {
  const region = document.getElementById('result-region');
  const update = () => {
    region.innerHTML = cardGridHtml();
    applyWidths(region);
    announce(document.getElementById('result-count').textContent);
    if (state.openCard) {
      const again = document.getElementById(`card-${state.openCard}`);
      if (again) expandCard(again, { scroll: false }); else state.openCard = null;
    }
  };
  const showParty = (party) => {
    state.filters.party = party;
    main.querySelectorAll('.party-tabs .fchip').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.party === party)));
    main.querySelectorAll('[data-party-col]').forEach((col) => col.classList.toggle('is-active', col.dataset.partyCol === party));
  };
  const openGridCard = (id) => {
    const c = candidateById(id);
    if (c) showParty(c.party);
    let card = document.getElementById(`card-${id}`);
    if (!card) {
      // Hidden by the status filter: clear it first.
      state.filters.status = 'all';
      const st = document.getElementById('f-status');
      if (st) st.value = 'all';
      update();
      card = document.getElementById(`card-${id}`);
    }
    if (!card) return;
    expandCard(card);
    card.querySelector('.tcard-toggle').focus({ preventScroll: true });
  };
  const root = main.querySelector('.wrap');
  root.addEventListener('click', async (e) => {
    const tally = e.target.closest('[data-tally]');
    if (tally) {
      tally.disabled = true;
      if (tally.dataset.tally === 'off') {
        const ok = await leaveTally();
        if (!ok) {
          tally.disabled = false;
          document.getElementById('tally-status').textContent = 'Couldn\'t remove them right now. Try again later.';
          return;
        }
      } else {
        state.shareOff = false;
        save();
        await autoShare();
      }
      const box = main.querySelector('.engage-box');
      box.outerHTML = engageBox();
      wireSignup();
      const again = main.querySelector('[data-tally]');
      if (again) again.focus();
      announce(state.shareOff ? 'Your answers are left out of the tally.' : 'Your answers count toward the tally.');
      return;
    }
    if (e.target.closest('[data-reset-filters]')) {
      state.filters.status = 'all';
      const st = document.getElementById('f-status');
      if (st) st.value = 'all';
      update();
      return;
    }
    const jump = e.target.closest('[data-open-card]');
    if (jump) { openGridCard(jump.dataset.openCard); return; }
    const close = e.target.closest('.tm-close');
    if (close) { collapseCard(close.closest('.tcard'), { focus: true }); return; }
    const toggle = e.target.closest('.card-grid .tcard-toggle');
    if (toggle) {
      const card = toggle.closest('.tcard');
      if (card.classList.contains('is-open')) collapseCard(card); else expandCard(card);
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = e.target.closest && e.target.closest('.tcard.is-open');
    if (open) collapseCard(open, { focus: true });
  });
  if (state.openCard) {
    const again = document.getElementById(`card-${state.openCard}`);
    if (again) expandCard(again, { scroll: false });
  }
  main.querySelectorAll('[data-field]').forEach((b) => b.addEventListener('click', () => {
    if (state.filters.field === b.dataset.field) return;
    state.filters.field = b.dataset.field;
    state.openCard = null;
    keepFocusSelector = `[data-field="${b.dataset.field}"]`;
    render();
  }));
  main.querySelectorAll('.party-tabs .fchip').forEach((b) => b.addEventListener('click', () => {
    showParty(b.dataset.party);
    announce(`Showing ${b.textContent}.`);
  }));
  document.getElementById('f-sort').addEventListener('change', (e) => { state.filters.sort = e.target.value; update(); });
  const statusSel = document.getElementById('f-status');
  if (statusSel) statusSel.addEventListener('change', (e) => { state.filters.status = e.target.value; update(); });
  const printBtn = document.querySelector('[data-print]');
  if (printBtn) printBtn.addEventListener('click', () => window.print());

  // Spectrum: stack dots by real width; tapping a dot jumps to that candidate's card.
  const spec = main.querySelector('.spectrum');
  if (spec) {
    layoutSpectrum(spec);
    window.addEventListener('resize', () => { if (spec.isConnected) layoutSpectrum(spec); });
    spec.addEventListener('click', (e) => {
      const dot = e.target.closest('.spec-dot');
      if (dot) openGridCard(dot.dataset.cand);
    });
  }
  wireSignup();
  autoShare();
}

/**
 * Place name labels on the line using the plot's real width: each sits over its score,
 * nudged inward at the edges, and stacks into a new row when it would overlap another.
 */
function layoutSpectrum(spec) {
  const plot = spec.querySelector('.spec-plot');
  const dots = [...spec.querySelectorAll('.spec-dot')];
  const width = plot.clientWidth || 1;
  const rows = [];
  dots
    .map((d) => ({ d, x: Number(d.dataset.x), w: d.offsetWidth || 60 }))
    .sort((a, b) => (b.d.classList.contains('is-top') - a.d.classList.contains('is-top')) || (b.x - a.x))
    .forEach(({ d, x, w }) => {
      const center = Math.max(w / 2, Math.min(width - w / 2, (x / 100) * width));
      const span = [center - w / 2 - 3, center + w / 2 + 3];
      let row = 0;
      while (rows[row] && rows[row].some(([a, b]) => span[0] < b && span[1] > a)) row += 1;
      (rows[row] = rows[row] || []).push(span);
      d.style.left = `${center}px`;
      d.style.setProperty('--row', row);
      d.style.setProperty('--tick', `${(x / 100) * width - center}px`);
    });
  spec.style.setProperty('--rows', Math.max(1, rows.length));
}

/* ----- tie-breaker ----- */

// A tie is only worth a detour when there are issues to weigh against each other.
function canSharpen(pair) {
  return Boolean(pair && priorityPairs(state.answers, pair[0].candidate, pair[1].candidate, state.issues, 1).length);
}

function nextAfterAbout() {
  if (!surveyComplete()) return continueHref();
  return !state.tiebreakSeen && canSharpen(closeContest(fieldRanked())) ? '#sharpen' : '#results';
}

function viewSharpen() {
  if (!surveyComplete()) return viewLocked('Break the tie');
  state.tiebreakSeen = true;
  save();
  const pair = closeContest(fieldRanked());
  const done = (title, body) => ({
    title: 'Break the tie',
    html: `<div class="measure"><h1 tabindex="-1">${title}</h1><p>${body}</p>
      <div class="actions"><a class="btn btn-primary" href="#results">See results</a></div></div>`,
  });
  if (!pair) return done('No tie to break', `Your top match is more than ${TIE_THRESHOLD} points ahead.`);
  const [A, B] = pair;
  const pairs = priorityPairs(state.answers, A.candidate, B.candidate, state.issues, 3);
  if (!pairs.length) {
    return done('Too close to separate', `${esc(A.candidate.name)} and ${esc(B.candidate.name)} line up with you the same way on every issue where they differ, so your priorities can't separate them.`);
  }
  const fieldsets = pairs.map((pr, i) => {
    // Alternate the order so position gives nothing away.
    const ids = i % 2 === 0 ? [pr.aIssue, pr.bIssue] : [pr.bIssue, pr.aIssue];
    const name = `tb-${i}`;
    return `<fieldset class="tb" data-a="${esc(ids[0])}" data-b="${esc(ids[1])}">
      <legend>${pairs.length > 1 ? `<span class="tb-num">${i + 1} of ${pairs.length}</span>` : ''}Which matters more to you?</legend>
      <div class="options tb-pair">
        ${ids.map((id) => {
          const issue = issueById(id);
          return `<label class="option"><input type="radio" name="${name}" value="${esc(id)}"><span class="option-text"><strong>${esc(issue.title)}</strong><span class="tb-q">${termify(issue.question)}</span></span></label>`;
        }).join('')}
      </div>
      <label class="option option-skip tb-same"><input type="radio" name="${name}" value="same" checked><span class="option-text">About the same</span></label>
    </fieldset>`;
  }).join('');
  const gap = A.result.alignment - B.result.alignment;
  return {
    title: 'Break the tie',
    html: `<div class="measure">
      <div class="progress"><div class="progress-label"><span class="progress-count">Tie-breaker</span></div>
        <div class="progress-track" aria-hidden="true"><div class="progress-fill" data-width="100"></div></div></div>
      <h1 tabindex="-1">Break the tie</h1>
      <p class="question-text">${esc(A.candidate.name)} and ${esc(B.candidate.name)} are ${gap === 0 ? 'tied' : `${gap} point${gap === 1 ? '' : 's'} apart`}. Tell us what you care about most. Your answers stay exactly as they are.</p>
      <form id="tb-form" novalidate>
        ${fieldsets}
        <div class="actions actions-split step-actions">
          <a class="btn" href="#results">Skip</a>
          <button type="submit" class="btn btn-primary">Update my results</button>
        </div>
      </form>
    </div>`,
    after: () => {
      const form = document.getElementById('tb-form');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        let answers = state.answers;
        let changed = 0;
        form.querySelectorAll('fieldset.tb').forEach((fs, i) => {
          const pick = fs.querySelector(`input[name="tb-${i}"]:checked`).value;
          if (pick === 'same') return;
          const other = pick === fs.dataset.a ? fs.dataset.b : fs.dataset.a;
          const next = applyPriority(answers, pick, other);
          if (next !== answers) changed += 1;
          answers = next;
        });
        state.answers = answers;
        save();
        state.flash = { kind: 'ok', text: changed ? `Updated how much ${changed === 1 ? 'one issue counts' : `${changed} issues count`}. Your answers didn't change.` : 'No changes. Your results are the same.' };
        location.hash = '#results';
      });
    },
  };
}

function answersAppendix() {
  const rows = state.issues.map((issue) => {
    const a = state.answers[issue.id];
    const ideal = idealOf(a);
    const label = a ? (a.value === null ? (a.nofit ? 'None of these fit' : 'Skipped') : `${positionLabel(issue, a.value)}${ideal !== null ? ` (Ideal: ${positionLabel(issue, ideal)})` : ''}`) : 'Not answered';
    const imp = a && a.value !== null ? importanceLabel(a.importance) : '';
    return `<tr><th scope="row">${esc(issue.title)}</th><td>${esc(label)}</td><td>${esc(imp)}</td></tr>`;
  }).join('');
  return `<section class="print-only section-gap">
    <h2>Your answers</h2>
    <table class="data">
      <thead><tr><th scope="col">Issue</th><th scope="col">Your position</th><th scope="col">Importance</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </section>`;
}

/* ----- review all answers ----- */

function viewReview() {
  const rows = state.issues.map((issue, i) => {
    const a = state.answers[issue.id];
    const pos = !a ? '<span class="muted">Not answered</span>' : a.value === null ? `<span class="muted">${a.nofit ? 'None of these fit' : 'Skipped'}</span>` : `${esc(positionLabel(issue, a.value))}${idealNote(issue, a)}`;
    const imp = a && a.value !== null ? `<span class="tag tag-prov">${esc(importanceLabel(a.importance))}</span>` : '';
    return `<li class="review-row">
      <a href="#q-${i + 1}" class="review-link">
        <span class="review-title">${esc(issue.title)} ${imp}</span>
        <span class="review-pos">${pos}</span>
      </a>
    </li>`;
  }).join('');
  return {
    title: 'Your answers',
    html: `<div class="measure">
      <h1 tabindex="-1">Your answers</h1>
      <p class="muted">Tap an issue to change it.</p>
      <ul class="review-list">${rows}</ul>
      <div class="actions">${surveyComplete()
    ? '<a class="btn btn-primary" href="#results">See results</a>'
    : `<a class="btn btn-primary" href="${continueHref()}">Continue with issue ${firstUnvisitedIndex() + 1}</a>`}</div>
    </div>`,
  };
}

/* ----- candidate detail ----- */

function viewCandidate(id) {
  const c = candidateById(id);
  if (!c) return viewNotFound();
  const done = surveyComplete();
  const r = scoreCandidate(done ? state.answers : {}, c, state.issues);
  const age = ageFrom(c.birth_date);
  const profileUrl = safeUrl(c.profile_url);
  const statusUrl = safeUrl(c.status_source_url);
  const known = state.issues.filter((i) => c.positions[i.id] && isValidValue(c.positions[i.id].value)).length;
  const m = state.markets;
  const marketLinks = m ? [[nominationKey(c), 'Nomination market'], ['presidency', 'Presidency market']]
    .filter(([k]) => m.events[k]).map(([k, t]) => externalLink(m.events[k].url, t)).join(' &middot; ') : '';
  const scored = done && r.alignment !== null;

  const matchBlock = !done
    ? `<div class="pc-match pc-locked"><p>Your match with ${esc(c.name)} appears when you <a href="${continueHref()}">finish the issues</a>.</p></div>`
    : r.alignment === null
      ? '<div class="pc-match pc-locked"><p>No known positions on the issues you answered.</p></div>'
      : `<div class="pc-match">
          <div class="tcard-match"><span class="tcard-pct">${r.alignment}<small>%</small></span><span class="tcard-pct-l">${esc(r.thin ? 'match' : matchWord(r.alignment))}</span></div>
          ${scoreBar(r)}
          <p class="tcard-basis">${r.scored} of ${r.answered} issues${r.range ? ` &middot; could be ${r.range.low}&ndash;${r.range.high}%` : ''}</p>
          <p class="fcard-why">${esc(matchSentence(r))}</p>
        </div>`;

  const issues = r.rows.map((row) => {
    const issue = issueById(row.issueId);
    const pos = c.positions[row.issueId];
    const a = state.answers[row.issueId];
    const yours = !a ? '<span class="muted">Not answered</span>' : a.value === null ? `<span class="muted">${a.nofit ? 'None of these fit' : 'Skipped'}</span>` : `${termify(positionLabel(issue, a.value))}${idealNote(issue, a, true)}`;
    const imp = a && a.value !== null && a.importance >= 3 ? `<span class="tag tag-prov">${esc(importanceLabel(a.importance))}</span>` : '';
    return `<li class="issue-row${row.dealbreaker ? ' is-flagged' : ''}">
      <div class="ir-head">
        <h3>${esc(issue.title)}</h3>
        ${imp}
        ${done ? matchBadge(row.level) : ''}
        ${row.dealbreaker ? dealbreakerFlag('Dealbreaker') : ''}
      </div>
      <div class="ir-cols">
        <div><span class="ir-l">You</span><p>${yours}</p></div>
        <div><span class="ir-l">${esc(c.name)}</span><p>${termify(pos ? pos.summary : 'No clear public position.')}</p><div class="ir-src">${sourceCell(pos)}</div></div>
      </div>
    </li>`;
  }).join('');

  return {
    title: c.name,
    html: `
    ${done ? '<a class="back-link no-print" href="#results">&larr; Results</a>' : `<a class="back-link no-print" href="${continueHref()}">&larr; Back to the issues</a>`}
    <section class="player" aria-labelledby="pc-name">
      <div class="pc-id">
        ${monogram(c, 'mono-lg')}
        <div>
          <p class="pc-tags">${partyTag(c.party)}</p>
          <h1 id="pc-name" tabindex="-1">${esc(c.name)}</h1>
          <p class="tcard-role">${esc(c.current_role)}${age === null ? '' : ` &middot; ${age}`}</p>
          <p class="pc-status"><strong>${esc(c.status)}</strong> <span class="muted">(${esc(fmtDate(c.status_date))})</span> ${esc(c.status_note || '')}</p>
          <p class="pc-links">${websiteLinks(c)}</p>
        </div>
      </div>
      ${matchBlock}
    </section>
    <div class="stats stats-wide">
      ${scored ? `${stat('Agree', r.counts.Agree)}${stat('Close', r.counts.Partial)}${stat('Differ', r.counts.Disagree)}${stat('Far apart', r.counts.Opposed)}` : ''}
      ${stat('Known positions', `${known}<small>/${state.issues.length}</small>`)}
    </div>
    ${kalshiBadge(c, { big: true })}
    ${m ? `<p class="small muted">Live prices on Kalshi, a regulated prediction market. Not part of your score. ${marketLinks}</p>` : ''}
    ${affiliationList(c)}
    <dl class="fcard-exp pc-exp">
      <div><dt>Executive experience</dt><dd>${esc((c.background && c.background.executive_experience) || 'None in executive office')}</dd></div>
      <div><dt>Legislative experience</dt><dd>${esc((c.background && c.background.legislative_experience) || 'None')}</dd></div>
      <div><dt>About</dt><dd>${esc(c.bio)}</dd></div>
    </dl>
    <section aria-labelledby="ib-h">
      <div class="section-head"><h2 id="ib-h">Issue by issue</h2>${r.dealbreakers.length ? dealbreakerFlag(`Dealbreaker conflict: ${r.dealbreakers.map((d) => issueById(d).title).join(', ')}`) : ''}</div>
      <ol class="issue-list">${issues}</ol>
    </section>
    <p class="small muted">Background: ${profileUrl ? externalLink(profileUrl, 'profile') : ''}${statusUrl ? ` &middot; ${externalLink(statusUrl, '2028 field')}` : ''}</p>
    <div class="actions no-print"><a class="btn" href="#compare-${esc(c.id)}">Compare with someone</a></div>`,
  };
}

/* ----- compare ----- */

function defaultCompare(aId) {
  const ranked = surveyComplete() ? rankCandidates(state.answers, state.candidates, state.issues) : null;
  const pick = (party, exclude) => {
    if (ranked) {
      const e = ranked.find((x) => x.candidate.party === party && x.candidate.id !== exclude && x.result.alignment !== null);
      if (e) return e.candidate.id;
    }
    const c = state.candidates.find((x) => x.party === party && x.id !== exclude);
    return c ? c.id : state.candidates.find((x) => x.id !== exclude).id;
  };
  const a = candidateById(aId) ? aId : pick('Republican');
  const aParty = candidateById(a).party;
  const b = pick(aParty === 'Republican' ? 'Democratic' : 'Republican', a);
  return { a, b };
}

function candidateOptions(selectedId) {
  return PARTIES.map((party) => `<optgroup label="${party}">${state.candidates
    .filter((c) => c.party === party)
    .slice().sort((x, y) => x.name.localeCompare(y.name))
    .map((c) => `<option value="${esc(c.id)}" ${c.id === selectedId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`).join('');
}

function viewCompare(aParam, bParam) {
  let aId = aParam || null;
  let bId = bParam || null;
  if (!candidateById(aId) || !candidateById(bId) || aId === bId) {
    const d = defaultCompare(aId);
    aId = d.a;
    if (!candidateById(bId) || bId === aId) bId = d.b;
  }
  const A = candidateById(aId);
  const B = candidateById(bId);
  const any = surveyComplete();
  const ra = scoreCandidate(any ? state.answers : {}, A, state.issues);
  const rb = scoreCandidate(any ? state.answers : {}, B, state.issues);

  const scoreCell = (c, r) => `<div>
    <p class="tight h3"><a href="#candidate-${esc(c.id)}">${esc(c.name)}</a> ${partyTag(c.party)}</p>
    <p class="tight small muted">${esc(c.status)} (${esc(fmtDate(c.status_date))})</p>
    ${any ? (r.alignment === null ? '<p class="tight mt-xs muted">No overlap with your answers</p>'
      : `<p class="tight mt-xs"><span class="score-num">${r.alignment}%</span> <span class="small muted">${r.scored} of ${r.answered} issues${r.range ? ` &middot; could be ${r.range.low}&ndash;${r.range.high}%` : ''}</span></p>${r.dealbreakers.length ? `<p class="tight">${dealbreakerFlag(`Dealbreaker: ${r.dealbreakers.map((d) => issueById(d).title).join(', ')}`)}</p>` : ''}`)
    : ''}
  </div>`;

  const posCell = (c, row) => {
    const pos = c.positions[row.issueId];
    const url = pos ? safeUrl(pos.source_url) : null;
    const src = url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(fmtDate(pos.source_date))}<span class="sr-only"> source (opens in a new tab)</span></a>` : '';
    const badge = any ? `${matchBadge(row.level)}${row.dealbreaker ? ` ${dealbreakerFlag('Dealbreaker')}` : ''} ` : '';
    return `${termify(pos ? pos.summary : 'No clear public position.')}<span class="cell-sub">${badge}${src}</span>`;
  };

  const rows = state.issues.map((issue, i) => {
    const a = state.answers[issue.id];
    const yours = !a ? '<span class="muted">Not answered</span>' : a.value === null ? `<span class="muted">${a.nofit ? 'None of these fit' : 'Skipped'}</span>` : `${termify(positionLabel(issue, a.value))}${idealNote(issue, a, true)}`;
    const rowA = ra.rows[i];
    const rowB = rb.rows[i];
    return `<tr class="${rowA.dealbreaker || rowB.dealbreaker ? 'row-flagged' : ''}">
      <th scope="row">${esc(issue.title)}</th>
      <td data-label="You">${yours}</td>
      <td data-label="${esc(A.name)}">${posCell(A, rowA)}</td>
      <td data-label="${esc(B.name)}">${posCell(B, rowB)}</td>
    </tr>`;
  }).join('');

  return {
    title: `Compare ${A.name} and ${B.name}`,
    html: `
    <h1 tabindex="-1">Compare</h1>
    ${any ? '' : `<p class="muted">Match scores appear when you <a href="${continueHref()}">finish the issues</a>.</p>`}
    <div class="compare-pickers no-print">
      <label for="cmp-a">Candidate 1<select id="cmp-a">${candidateOptions(A.id)}</select></label>
      <label for="cmp-b">Candidate 2<select id="cmp-b">${candidateOptions(B.id)}</select></label>
    </div>
    <div class="compare-scores">${scoreCell(A, ra)}${scoreCell(B, rb)}</div>
    <div class="table-wrap">
      <table class="data stack">
        <caption class="sr-only">${esc(A.name)} and ${esc(B.name)}, issue by issue</caption>
        <thead><tr><th scope="col">Issue</th><th scope="col">You</th><th scope="col">${esc(A.name)}</th><th scope="col">${esc(B.name)}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${seedNotice()}`,
    after: () => {
      const go = (which, value) => {
        const next = { a: A.id, b: B.id, [which]: value };
        if (next.a === next.b) next[which === 'a' ? 'b' : 'a'] = which === 'a' ? A.id : B.id;
        keepFocusSelector = `#cmp-${which}`;
        location.hash = `#compare-${next.a}--${next.b}`;
      };
      document.getElementById('cmp-a').addEventListener('change', (e) => go('a', e.target.value));
      document.getElementById('cmp-b').addEventListener('change', (e) => go('b', e.target.value));
    },
  };
}

/* ----- methodology ----- */

function viewMethodology() {
  const m = state.meta;
  const reviewed = m.last_reviewed ? fmtDate(m.last_reviewed) : 'not yet';
  const sections = [
    ['m-score', 'Scoring'], ['m-coding', 'How positions are coded'], ['m-status', 'Status'],
    ['m-limits', 'Limitations'], ['m-markets', 'Market odds'], ['m-privacy', 'Privacy and sharing'],
    ...(glossary.length ? [['m-terms', 'Terms explained']] : []),
  ];
  const terms = glossary.slice().sort((x, y) => x.term.localeCompare(y.term))
    .map((g) => `<div><dt>${esc(g.term)}</dt><dd>${esc(g.definition)}${g.in_practice ? `<span class="term-practice"><b>In practice:</b> ${esc(g.in_practice)}</span>` : ''}</dd></div>`).join('');
  return {
    title: 'Methodology',
    html: `
    <article class="prose">
      <h1 tabindex="-1">How it works</h1>
      <nav class="toc" aria-label="On this page"><ol>${sections.map(([id, t]) => `<li><a href="#${id}" data-anchor>${t}</a></li>`).join('')}</ol></nav>

      <h2 id="m-score" tabindex="-1">Scoring</h2>
      <p>Each issue has five positions, numbered 0 to 4 along one spectrum. The numbers order positions; they don't mean left or right. Each is a concrete action a president could push for. Your answer is what you'd want actually pursued. If your ideal goes further or elsewhere, you can add it: anything from your answer to your ideal counts as full agreement, and a candidate only loses points for being outside that range, by how far outside.</p>
      <p class="formula">gap       = steps between you and the candidate
furthest  = the most steps anyone could be from you on that issue
match     = 1 &minus; (gap &divide; furthest)<sup>1.5</sup>
% match   = &Sigma;(weight &times; match) &divide; &Sigma;(weight)</p>
      <p><strong>100% match</strong> means a candidate holds exactly your position on every issue you answered. <strong>0%</strong> means they are as far from you as anyone could be on every one. A near miss costs little and an extreme opposite costs everything: if your answer is at one end of the scale, one step apart is 88%, two steps 65%, three 35%, and the opposite end 0%. If your answer is in the middle, one step is 65% and two steps, the furthest anyone can be, is 0%. So your least-matched candidates read low, while a moderate from the other party who is only a step or two away on most issues still lands in the middle, not at the bottom.</p>
      <p>Labels: 80% and up is a <strong>Strong match</strong>, 60&ndash;79 <strong>Good</strong>, 40&ndash;59 <strong>Mixed</strong>, 20&ndash;39 <strong>Weak</strong>, and under 20 <strong>Opposite</strong>.</p>
      <p>Weights: Low 1, Medium 2, High 3, Dealbreaker 4. On a Dealbreaker issue, any candidate 2 or more steps away is flagged.</p>
      <p>Same position is <strong>Agree</strong>, one step apart is <strong>Close</strong>, two steps is <strong>Differ</strong>, and three or four is <strong>Far apart</strong>. Lists of differences start with the ones that cost the most: the furthest apart on the issues you weighted highest.</p>
      <p>Skipped issues, and issues where a candidate has no clear position, are left out. Each score says how many issues it covers. <strong>"Could be"</strong> shows the range the score could move to if those unknown positions were filled in, from all disagree to all agree. Candidates with fewer than ${MIN_SCORED} known positions on your issues are listed after the rest, because their score rests on too little.</p>
      <p><strong>Your opps</strong> are candidates under ${OPP_BELOW}% match. They are left out of the party lists and shown together at the bottom, furthest from you first.</p>
      <p><strong>Kalshi odds</strong> are live prices from Kalshi, a regulated prediction market: a 23% price means traders put about a 23% chance on it. They decide who counts as a front-runner but never change your match score.</p>
      <p>Example: you agree on a High issue (3 &times; 1.0) and hold opposite views on a Medium one (2 &times; 0). (3 + 0) &divide; 5 = 60%. Were you only one step apart on that Medium issue, with your answer at one end (2 &times; 0.875), it would be (3 + 1.75) &divide; 5 = 95%.</p>
      <p><strong>Tie-breakers.</strong> When your top two are within ${TIE_THRESHOLD} points, you can answer up to three "which matters more to you?" questions, each pairing an issue that favors one of them with one that favors the other. Your answers never change; your picks only change how much those issues count.</p>

      <h2 id="m-coding" tabindex="-1">How positions are coded</h2>
      <p>Each position has a one-line summary, a source and a date. <strong>Record</strong> means past votes, laws or older statements; <strong>Stated 2026</strong> means a 2026 statement. <strong>Unverified</strong> means no editor has checked the source yet. <strong>Older record</strong> marks sources more than ${OLD_SOURCE_YEARS} years old.</p>
      <p>If a view doesn't fit the scale, it's left unscored and the summary explains why. Governors are often coded from state laws they signed, which may not predict what they'd do as president.</p>
      <p>Data last reviewed: <strong>${esc(reviewed)}</strong>. Draft compiled ${esc(fmtDate(m.seeded))}, from records through mid-2026.</p>

      <h2 id="m-status" tabindex="-1">Status</h2>
      <p><strong>Declared</strong> (announced), <strong>Exploring</strong> (actively preparing), <strong>Undecided</strong>, <strong>Says not running</strong> (not ruled out) or <strong>Declined</strong> (ruled out), each dated to the latest statement.</p>

      <h2 id="m-limits" tabindex="-1">Limitations</h2>
      <ul>
        <li>Five positions can't capture every nuance.</li>
        <li>Candidates change positions, and past roles may not predict a presidency.</li>
        <li>Some candidates have far less public record, so their scores rest on fewer issues.</li>
        <li>Alignment measures policy agreement only: not competence, character or electability.</li>
      </ul>
      <p><strong>Alignment reflects only the issues you answered and weighted. It is not a prediction or an endorsement.</strong></p>

      <h2 id="m-markets" tabindex="-1">Market odds</h2>
      <p>Odds come from Kalshi, a regulated prediction market. A contract pays $1 if the outcome happens, so a 23-cent price reads as a 23% chance. They show what traders expect, not what you agree with, and are never part of your score. Ballot Compass has no relationship with Kalshi.${state.markets ? ` Last updated ${esc(fmtTimestamp(state.markets.fetched_at))}; prices refresh about every 15 minutes.` : ''}</p>

      <h2 id="m-privacy" tabindex="-1">Privacy and sharing</h2>
      <p>No accounts, tracking cookies or analytics.</p>
      <p><strong>The public tally.</strong> When you finish, your answers and any profile questions you answered (state, age range, voter registration, party leaning, marital status, household size and income range) are added anonymously to a public tally. They are stored without your name, email, IP address or exact time, under a random code only your browser keeps. You can leave them out before your results or from the results page. We publish only totals and never sell or share individual responses.</p>
      <p><strong>Updates list.</strong> Your email is kept on a separate list, never linked to your answers. Unsubscribe anytime.</p>
      <p><strong>Deleting.</strong> "Clear my answers" removes your answers from this browser and from the tally. Our host keeps standard request logs.</p>
      ${terms ? `<h2 id="m-terms" tabindex="-1">Terms explained</h2>
      <p class="muted">Tap any dotted-underlined term in the questions or candidate pages to see these. "In practice" sticks to what has actually happened (laws passed, measured results, court rulings), not what campaigns say will happen.</p>
      <dl class="glossary">${terms}</dl>` : ''}
    </article>`,
    after: () => {
      main.querySelectorAll('[data-anchor]').forEach((a) => a.addEventListener('click', (e) => {
        e.preventDefault();
        const target = document.getElementById(a.getAttribute('href').slice(1));
        if (target) { target.scrollIntoView(); target.focus({ preventScroll: true }); }
      }));
    },
  };
}

/* ---------- privacy and terms (drafts pending legal review) ---------- */

const LEGAL_UPDATED = '2026-12-01';

function contactLine(what) {
  const email = state.meta.contact_email;
  return email ? ` ${what} <a href="mailto:${esc(email)}">${esc(email)}</a>.` : '';
}

function legalPage(title, body) {
  return {
    title,
    html: `
    <article class="prose">
      <h1 tabindex="-1">${title}</h1>
      <p class="muted small">Last updated ${esc(fmtDate(LEGAL_UPDATED))}. Draft, pending legal review.</p>
      ${body}
    </article>`,
  };
}

function viewPrivacy() {
  return legalPage('Privacy', `
      <p>Ballot Compass works without an account, cookies or analytics. This page lists everything that is stored and where.</p>
      <h2>In your browser</h2>
      <p>Your answers, profile answers and settings are saved in this browser's local storage so you can come back to them. "Clear my answers" in the footer erases them.</p>
      <h2>The public tally</h2>
      <p>When you finish the survey, your answers are added anonymously to a public tally of what voters want. We store your issue answers, any profile questions you answered, the notice version and the date (not the time), under a random code that only your browser keeps. We do not store your name, email or IP address with them.</p>
      <p>We use the tally to publish totals, such as how many people chose each position. We never sell or share individual responses.</p>
      <p><strong>Leaving it out.</strong> Tick "Leave my answers out of the tally" before your results, or choose "Leave them out" on the results page, and your copy is deleted. "Clear my answers" deletes it too. Ballot Compass is not meant for children under 13.</p>
      <h2>If you join the updates list</h2>
      <p>We store your email, the consent version and the signup time, in a separate list that is never linked to your answers. Every email includes an unsubscribe link.${contactLine('To be removed sooner, write to')}</p>
      <h2>Services we use</h2>
      <ul>
        <li><strong>Vercel</strong> hosts the site and keeps standard request logs, which include IP addresses, for a short period.</li>
        <li><strong>Supabase</strong> stores shared answers and the updates list.</li>
      </ul>
      <p>To stop abuse, we count requests per visitor using a salted hash of the IP address that changes every day. Those counters are deleted after two days. Your browser never contacts Kalshi or any other third party: market odds are a file we refresh ourselves.</p>
      <h2>Changes</h2>
      <p>If what we collect changes, we will update this page and the notice shown before results.${contactLine('Questions:')}</p>`);
}

function viewTerms() {
  return legalPage('Terms of use', `
      <p>By using Ballot Compass you agree to these terms.</p>
      <h2>What this is</h2>
      <p>Ballot Compass is an independent, educational tool for comparing your views with possible candidates. It does not endorse anyone and is not affiliated with any campaign, party or prediction market.</p>
      <h2>Accuracy</h2>
      <p>Candidate positions are summaries of public sources and may be incomplete, out of date or wrong. Statuses change. Check primary sources before you decide anything.${contactLine('Report a correction to')}</p>
      <h2>Market odds</h2>
      <p>Odds are recent prices on Kalshi, shown for context only. They are not advice to trade or bet.</p>
      <h2>Fair use</h2>
      <p>Do not send automated or bulk submissions, try to break the service, or misrepresent the results as an endorsement. We may block traffic that does.</p>
      <h2>No warranty</h2>
      <p>The service is provided as is, without warranties of any kind. To the extent the law allows, we are not liable for decisions made using it.</p>
      <h2>Changes</h2>
      <p>We may update these terms. The date at the top shows the latest version.</p>`);
}

function viewNotFound() {
  return {
    title: 'Page not found',
    html: '<div class="measure"><h1 tabindex="-1">Page not found</h1><p>That page does not exist. <a href="#start">Go to the start</a> or <a href="#results">view your results</a>.</p></div>',
  };
}

/* ---------- router ---------- */

/**
 * Routes are plain hash names (#results, #q-3, #candidate-ossoff, #compare-vance--harris)
 * so links survive being shared from hosts that only pass simple #names.
 * Older #/path links still resolve.
 */
function parseRoute() {
  let raw = '';
  try { raw = decodeURIComponent(location.hash.replace(/^#/, '')); } catch { raw = ''; }
  if (raw.startsWith('/')) {
    const [path, query = ''] = raw.slice(1).split('?');
    const [head, arg] = path.split('/').filter(Boolean);
    const params = new URLSearchParams(query);
    if (head === 'compare') return { head, a: params.get('a'), b: params.get('b') };
    return { head: head === 'methodology' ? 'how-it-works' : head, arg };
  }
  if (!raw || raw === 'start') return { head: undefined };
  if (raw.startsWith('m-')) return { head: 'how-it-works', anchor: raw };
  const m = /^(q|candidate|compare)-(.+)$/.exec(raw);
  if (m && m[1] === 'compare') {
    const [a, b] = m[2].split('--');
    return { head: 'compare', a, b };
  }
  if (m) return { head: m[1], arg: m[2] };
  return { head: raw };
}

function applyWidths(root = main) {
  const pct = (v) => `${Math.max(0, Math.min(100, Number(v) || 0))}%`;
  root.querySelectorAll('[data-width]').forEach((el) => { el.style.width = pct(el.dataset.width); });
  root.querySelectorAll('[data-left]').forEach((el) => { el.style.left = pct(el.dataset.left); });
}

function updateNav(head) {
  const results = document.querySelector('[data-nav="results"]');
  if (results) results.parentElement.hidden = !surveyComplete();
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (a.dataset.nav === head) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function render() {
  const { head, arg, a, b } = parseRoute();
  let view;
  switch (head) {
    case undefined: view = viewIntro(); break;
    case 'q': view = viewQuestion(Number.parseInt(arg, 10)); break;
    case 'leadership': view = viewAboutYou(); break; // old link to the removed step
    case 'about-you': view = viewAboutYou(); break;
    case 'profile': view = viewProfile(); break;
    case 'sharpen': view = viewSharpen(); break;
    case 'review': view = viewReview(); break;
    case 'results': view = viewResults(); break;
    case 'candidate': view = viewCandidate(arg); break;
    case 'compare': view = viewCompare(a, b); break;
    case 'how-it-works': view = viewMethodology(); break;
    case 'privacy': view = viewPrivacy(); break;
    case 'terms': view = viewTerms(); break;
    default: view = viewNotFound();
  }
  closeTerm();
  main.innerHTML = `<div class="wrap">${view.html}</div>`;
  document.title = view.title ? `${view.title} | Ballot Compass` : 'Ballot Compass';
  updateNav(head);
  applyWidths();
  if (view.after) view.after();

  if (keepFocusSelector) {
    const el = main.querySelector(keepFocusSelector);
    keepFocusSelector = null;
    if (el) { el.focus(); return; }
  }
  // Between survey steps, keep the page still unless the new step starts above the screen;
  // then move just to the step (not the very top of the page).
  const step = ['q', 'profile', 'about-you', 'sharpen'].includes(head);
  if (step) {
    const top = main.getBoundingClientRect().top + window.scrollY;
    if (window.scrollY > top) window.scrollTo(0, top);
  } else {
    window.scrollTo(0, 0);
  }
  if (!firstRender) {
    const h1 = main.querySelector('h1');
    if (h1) h1.focus({ preventScroll: true });
  }
  firstRender = false;
}

/* ---------- global events ---------- */

/** In-page confirmation. Native confirm() and alert() are blocked in some hosts, so never use them. */
function askConfirm({ title, body, confirmLabel }) {
  const dlg = document.getElementById('confirm-dialog');
  dlg.querySelector('[data-confirm-title]').textContent = title;
  dlg.querySelector('[data-confirm-body]').textContent = body;
  dlg.querySelector('[data-confirm-yes]').textContent = confirmLabel;
  dlg.querySelector('[data-confirm-error]').textContent = '';
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true });
  });
}

document.addEventListener('click', async (e) => {
  if (e.target.closest('.skip-link')) {
    e.preventDefault();
    main.focus();
    return;
  }
  if (e.target.closest('[data-clear]')) clearAnswers();
  if (e.target.closest('[data-start-over]')) {
    const ok = await askConfirm({ title: 'Start over?', body: 'This clears the answers saved in this browser.', confirmLabel: 'Start over' });
    if (ok) {
      // Keep the share code so sharing again replaces the earlier copy instead of adding a duplicate.
      clearAll({ keepShareId: true });
      location.hash = '#q-1';
    }
  }
});

async function clearAnswers() {
  const shared = state.share;
  const ok = await askConfirm({
    title: 'Clear your answers?',
    body: shared ? 'This removes them from this browser and from the public tally.' : 'This removes them from this browser.',
    confirmLabel: 'Clear answers',
  });
  if (!ok) return;
  if (shared) {
    const r = await postJson('api/responses', { submission_id: shared.id }, 'DELETE');
    if (!r.ok) {
      announce('Your shared copy could not be deleted right now, so nothing was cleared. Try again later.');
      const flash = document.createElement('p');
      flash.className = 'flash flash-warn';
      flash.setAttribute('role', 'alert');
      flash.textContent = 'Your shared copy could not be deleted right now, so nothing was cleared. Try again later.';
      main.querySelector('.wrap').prepend(flash);
      return;
    }
  }
  clearAll();
  state.filters = { party: 'all', status: 'all', sort: 'alignment', field: 'front' };
  if (!parseRoute().head) render(); else location.hash = '#start';
  announce(shared ? 'Your answers and your shared copy were deleted.' : 'Your answers were cleared.');
}

window.addEventListener('hashchange', render);

async function boot() {
  try {
    const [issuesRes, candRes] = await Promise.all([fetch('data/issues.json'), fetch('data/candidates.json')]);
    if (!issuesRes.ok || !candRes.ok) throw new Error('Data files could not be loaded.');
    const issuesData = await issuesRes.json();
    const candData = await candRes.json();
    state.issues = issuesData.issues;
    state.scaleNote = issuesData.scale_note || '';
    state.candidates = candData.candidates;
    state.meta = candData.meta || {};
    try {
      const gRes = await fetch('data/glossary.json');
      if (gRes.ok) setGlossary((await gRes.json()).terms);
    } catch { /* no glossary: terms simply aren't underlined */ }
    // Market prices are optional and same-origin: live from our own API (which calls Kalshi
    // server-side), else the committed snapshot. The app works without either.
    for (const src of PREVIEW ? ['data/markets.json'] : ['api/markets', 'data/markets.json']) {
      try {
        const mRes = await fetch(src);
        if (!mRes.ok) continue;
        const m = await mRes.json();
        if (m && m.candidates && m.events && m.fetched_at) { state.markets = m; break; }
      } catch { /* try the next source; with none, odds are simply hidden */ }
    }
  } catch {
    main.innerHTML = `<div class="wrap measure"><h1>Data could not be loaded</h1>
      <p>Ballot Compass loads its candidate data from files next to this page. If you opened <code>index.html</code> directly from disk, serve the folder over HTTP instead, for example with <code>python3 -m http.server</code>, and open the address it prints.</p></div>`;
    document.querySelectorAll('[data-stamp]').forEach((el) => { el.textContent = 'Data not loaded.'; });
    return;
  }
  loadSaved();
  renderStamp();
  const contact = document.querySelector('[data-contact]');
  if (contact && state.meta.contact_email) {
    contact.href = `mailto:${state.meta.contact_email}?subject=${encodeURIComponent('Ballot Compass correction')}`;
    contact.hidden = false;
  }
  render();
  loadNews();
}

boot();
