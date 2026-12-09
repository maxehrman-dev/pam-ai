# Ballot Compass

A nonpartisan tool for comparing your own policy views with possible 2028 U.S. presidential candidates in both parties, issue by issue, with sources. It shows where each candidate agrees and differs with you; it never recommends a candidate.

This is a standalone app, separate from PAM AI. It is listed in the repo's `.vercelignore` so it never ships to pamadvisor.com by accident. Move it to its own repository and Vercel project before launch.

## Run it

```bash
cd ballot-compass
python3 -m http.server 8080      # static only; sharing shows "not available"
npx vercel dev                   # static + the /api routes
```

Don't open `index.html` from disk (`file://`).

## Test

```bash
cd ballot-compass
npm test
```

There are 37 tests. They cover the scoring formula and score ranges, ranking and sorting, dealbreaker flags, glossary matching, the data files, the market snapshot, and the API. The API tests check validation, consent, origin checks, rate limits, the kill switches, the exact database calls, and that live odds are cached.

## Files

| Path | Purpose |
| --- | --- |
| `index.html` | App shell. Strict Content-Security-Policy; no third-party requests. |
| `editor.html` | Data review tool (not linked from the app). Check and correct entries, then download `candidates.json`. |
| `js/app.js` | Views: intro, questions, review, about you, results, candidate, compare, how it works. |
| `js/scoring.js` | Pure scoring functions. |
| `js/survey.js` | The optional "about you" questions and the consent version, shared by the browser and the server. |
| `api/responses.js` | `POST` shares anonymous answers; `DELETE` removes them. |
| `api/markets.js` | `GET` live Kalshi odds, fetched server-side and cached. |
| `api/news.js` | `GET` recent 2028 race headlines, fetched server-side and cached. |
| `api/_lib/news.js` | News feed fetching and parsing, shared by the route and the script. |
| `api/_lib/kalshi.js` | Kalshi fetching and name matching, shared by the route and the script. |
| `api/signup.js` | `POST` adds an email to the updates list. |
| `api/_lib/` | Validation, rate limits, kill switch, Supabase calls. |
| `supabase/schema.sql` | Tables, rate-limit function and an aggregate view. |
| `data/issues.json` | The 15 issues, positions (0-4) and background notes. Voter ID has its own issue (`voting`); the courts issue (`democracy`) no longer mentions it, so it isn't counted twice. People who finished before the voter ID issue was added are asked it before seeing results again. `leadership_traits` is legacy: only the server validator reads it, for old clients. |
| `data/candidates.json` | Candidates, statuses, links and coded positions. |
| `data/markets.json` | Kalshi odds snapshot, used when live odds are unavailable. |
| `data/news.json` | Headlines snapshot, used when live news is unavailable. |
| `data/glossary.json` | Plain-English definitions for terms like Roe v. Wade or the 2017 tax cuts. The first mention in each block of text gets a dotted underline you can tap; all terms are listed under How it works. |
| `js/glossary.js` | Term matching (pure, tested). |
| `scripts/fetch-markets.mjs` | Refreshes the odds snapshot and lists priced names missing from the data. |
| `scripts/fetch-news.mjs` | Refreshes the headlines snapshot. |
| `robots.txt`, `llms.txt` | Crawlers (AI crawlers included) are welcome; `llms.txt` describes the data and method. |
| `404.html`, `og-image.png` | Not-found page and the 1200x630 share image. |

Privacy and Terms are in-app pages (`#privacy`, `#terms`), linked from the footer and the tally notice. Both are drafts pending legal review.

## Design rules

`css/styles.css` is built on tokens at the top of the file. Use them instead of raw values:

- Spacing 4/8/12/16/24/32/48/64; radius 6px for controls, 12px for cards, round for chips.
- Text never below 12px; body 16px. Serif for headings, system sans for everything else.
- Pop style: cards and primary buttons get a 2px ink border and a hard offset shadow (`--pop-shadow`), never a soft blurred one. Soft shadows only on floating layers (glossary popover, dialog). No gradients or colored side stripes.
- Yellow (`--pop`) is the highlighter: your top match, the featured card and key phrases. Green (`--accent`) marks scores, agreement and primary buttons. Party red and blue appear only on candidate tags and badges.
- Tap targets 44px. Hover styles only on devices with a mouse.

## Scoring

- Per-issue match = `1 - (gap / furthest)^1.5`, where `furthest` is the most steps anyone could be from the user's answer on that issue (`furthestGap`: 4 for an answer at either end, 2 for the middle). So 100% means the candidate holds the user's exact position and 0% means they are as far away as anyone could be. From an end answer: 100 / 88 / 65 / 35 / 0% for 0–4 steps; from the middle, 100 / 65 / 0%. The 1.5 power (`DISTANCE_POWER`) makes near misses cheap and extreme opposites expensive, so a moderate from the other party isn't sunk by small differences. Measuring against a fixed 4 steps used to keep moderates' worst matches near 50%; this doesn't. Weights: Low 1, Medium 2, High 3, Dealbreaker 4.
- Levels: Agree (0 steps), Close (1), Differ (2), Far apart (3–4). Cards show Agree and Far apart counts; differences are listed by how much they cost the score (distance × weight).
- **Realistic vs ideal**: each answer is what the user wants a president to actually push for. Under it, a collapsed "My ideal is different" box lets them add where they'd go if anything could pass (saved as `ideal`, kept only when it differs; the server accepts 0–4). Everything from the realistic answer to the ideal counts as agreement, and the gap is measured from the nearest end of that range (`answerGap` in `js/scoring.js`). Review, candidate and compare pages show the ideal under the answer.
- % match = `Σ(weight × match) / Σ(weight)` over issues the user answered and the candidate has a known position on. Cards label it (`matchWord`): Strong match 80+, Good 60–79, Mixed 40–59, Weak 20–39, Opposite under 20.
- **Range**: when a candidate has unknown positions on issues the user answered, the card shows "could be X–Y%". X assumes every unknown is a full disagreement and Y a full agreement. The bar is solid to X, shaded to Y, with a tick at the score.
- **Too few to rank**: a candidate needs at least 4 known positions on issues you answered (`MIN_SCORED` in `js/scoring.js`, or all of them if you answered fewer). Below that their card says "too few to rank", the percentage is muted, and they are listed after everyone else and kept out of tie-breakers.
- Sort by alignment (default) or by issues covered.
- **Front-runners first**: results default to candidates Kalshi gives 4% or better to win their party's nomination (`FRONT_RUNNER_ODDS` in `js/app.js`), so long shots don't top the list. An **Everyone** switch shows all of them. If the odds file is missing, everyone is shown.
- **Results screen**: the headline names your closest front-runner (or closest match under Everyone). The top row shows two featured cards, your top Democrat and your top Republican, best first (why, agree/close/differ/far apart, top issues, Kalshi odds, experience, and a link to compare the two), so the other party's closest candidate is never buried. The full breakdown follows. A spectrum chart places everyone on one 0-100% line as name labels (last name and score) that stack into rows instead of overlapping; tapping a name opens that candidate's card. Below, **By party** shows Democrats and Republicans in two columns side by side, each ranked on its own (cards keep their overall rank number). On phones, where two columns don't fit, a Democrats / Republicans switch shows one party at a time, so you never scroll past one party to reach the other. Tapping a card expands it in place to show everything about that candidate, including all 15 issues with sources. One card is open at a time; Close, Escape or tapping again folds it. Sort and status controls apply to both columns.
- **Your opps**: candidates under 40% match, i.e. weak matches and opposites (`OPP_BELOW` in `js/app.js`), are left out of the party columns and shown together in a "Your opps" section below them, furthest from you first. If a whole party falls there, its column says so.
- **Affiliations**: `affiliations` in `data/candidates.json` lists specific groups, caucuses and movements (DSA, Congressional Progressive Caucus, Justice Democrats, the Squad, House Freedom Caucus, America First Legal and so on), each with a note and a source. Cards show the first two; candidate pages list all of them. Only add one that is documented membership or a well-reported tie, never a label someone was called by opponents.
- **Candidate pages** are player cards: badge, role, status, links, your match and the why, a stat strip (agree/close/differ, known positions, odds), experience, then every issue as a block with your answer beside theirs and the source. Before the survey is finished they show positions and odds only.
- **Tie-breakers** (`#sharpen`): when the top two are within 5 points (`TIE_THRESHOLD` in `js/scoring.js`), people get up to 3 "Which matters more to you?" questions, each pairing an issue where they're closer to one candidate with an issue where they're closer to the other (`priorityPairs`). Answers never change; a pick only raises how much that issue counts (`applyPriority`). If no such pair exists the step is skipped. After that the results page links to a side-by-side comparison instead.
- Dealbreaker flag: importance Dealbreaker and a gap of 2+ steps.
- Importance is picked with four pills (Low, Medium, High, Dealbreaker) under each question; Medium is preselected.
- Each issue offers five positions written as real stances, plus two non-scoring choices: **None of these fit me** (saved as `nofit: true`, and counted in `bc_issue_totals.none_fit` so you can see which issues need better options) and **No opinion / skip**.

## Collecting answers (optional, anonymous)

The profile is split in two, and every question is optional with "Prefer not to say":

- **Start** (before the issues): state and age range.
- **End** (just before results): voter registration, party leaning, marital status, household size and household income. Income is a slider across 11 brackets (under $15k to $500k+) with a separate "Prefer not to say"; nothing is saved until the slider is moved or tapped. The server still accepts the older, wider brackets from earlier versions. Party leaning is asked last so it doesn't color the issue answers.

Finished answers are added to the public tally automatically. The last step and the Privacy page say so, and a "Leave my answers out of the tally" box (plus a "Leave them out" button on results) opts out and deletes anything already sent. The `consent: true` the server requires now means "saw the notice and didn't opt out"; `CONSENT_VERSION` is `2026-12-02`. Answers are re-sent only when they change. Check with counsel whether opt-out collection is acceptable where you launch. Profile questions live in `js/survey.js` (`step: 'start'` or `'end'`); the server validates against the same list. Adding a field also needs a column in `supabase/schema.sql`.

How the data is kept apart:

- **Responses** (`bc_responses`) are keyed by a random UUID that only the person's browser keeps. They store answers, the profile answers (the leadership ranking column is no longer filled) and a **date only**, with no timestamp, name, email or IP address. Sharing again updates the same row. "Clear my answers" deletes it.
- **Signups** (`bc_signups`) are a separate table with only email and consent version. They are never sent in the same request as answers and never linked to them. Because responses store only a date, the two can't be matched by time.
- Rate-limit keys use a salted hash of the IP that changes daily; raw IPs are never stored.
- Every table has row-level security on and no policies, so only the server's service key can touch them. `bc_issue_totals` is an aggregate view to start analysis from.

The site's copy promises that we publish totals only and never sell or share individual responses. Keep that promise, or change the copy (and bump `CONSENT_VERSION` in `js/survey.js`) before changing what you do with the data.

### Going live

1. Create a **new** Supabase project, separate from PAM AI's, and run `supabase/schema.sql` in its SQL editor.
2. Create a Vercel project rooted at `ballot-compass/` and set these environment variables:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` (server-only, never in the browser)
   - `BC_RATE_LIMIT_SALT` (any long random string)
   - Optional: `BC_COLLECTION=off` (kill switch for sharing), `BC_LIVE_MARKETS=off` (use the odds snapshot instead of live odds), `BC_LIVE_NEWS=off` (use the headlines snapshot), `BC_RESPONSES_GLOBAL_DAILY`, `BC_SIGNUP_GLOBAL_DAILY`, `BC_RESPONSES_IP_DAILY`, `BC_SIGNUP_IP_DAILY`.
3. Deploy. Without the Supabase variables, sharing replies "not set up yet" and nothing is sent.

### Before launch

These need an owner decision, not code:

- **Domain.** Then add `<link rel="canonical">`, a `sitemap.xml`, and make `og:image` an absolute URL in `index.html` (social sites ignore relative ones).
- **Contact address.** Set `meta.contact_email` in `data/candidates.json`. A "Report a correction" footer link and contact lines on Privacy and Terms appear automatically.
- **Legal review** of the Privacy and Terms drafts.
- **Email.** Nothing sends email yet. Before the first one, add an unsubscribe link and a postal address (CAN-SPAM); the site already promises the unsubscribe link.
- **Bots.** Rate limits and daily caps are in place. Add a CAPTCHA only if spam shows up in the signups table.

### Cost

Per-visitor cost is close to zero:

- Pages, data and odds are static files served from a CDN.
- A visitor who finishes makes one small database write, and another only if they change answers; joining the email list is a second. Opting out makes none.
- Live odds cost at most one Kalshi refresh per server instance every 10 minutes, and the CDN serves cached copies for 15 minutes, so visitor traffic never reaches Kalshi. Headlines work the same way: at most one feed read per instance every 30 minutes, cached 30 minutes at the CDN.

Free tiers of Vercel and Supabase cover a lot of traffic, and the global daily caps stop a bot from running up a bill.

## Editing candidate data

Use `editor.html` (serve the folder, then open `/editor.html`). It lists every unchecked position and status. Fix anything wrong, tick **Checked**, then download `candidates.json` and commit it. Tick "Set Data last reviewed to today" on the final pass. Edits are saved in that browser as you go.

Field reference:

- `value`: 0-4 on the issue's scale, or `null` when there is no clear position (not scored; explain in `summary`).
- `source_date`: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Sources older than 4 years show an "Older record" tag.
- `provenance`: `"Stated 2026"` or `"Record"`.
- `needs_verification`: shows an "Unverified" tag until set to `false`.
- `status`: `Declared`, `Exploring`, `Undecided`, `Says not running` or `Declined`, with `status_date`.
- `links.official_url`, `links.campaign_url` (`null` until a campaign site exists).

## Known data gaps

The draft data runs through mid-2026 and **no human has checked it**.

1. Statuses reflect the November 2026 results (Ossoff and Shapiro re-elected, Pritzker a third term) Hawley saying he won't run, and Ocasio-Cortez running for Senate instead (December 2026). The roster is everyone Kalshi prices at 1% or more for a party nomination (30 people), except Donald Trump, who is barred from a third term (`meta.excluded`). Recent additions (Warnock, Carlson, McEntee, Massie, Stephen Miller, Wes Moore, El-Sayed, Talarico, Van Hollen) have thin, unverified positions; McEntee has only one coded.
2. There are no "Stated 2026" entries yet.
3. Many sources are secondary (Ballotpedia profiles) and should be replaced with primary sources.
4. Coverage is uneven. The score range makes this visible.

## Writing options

Each option is a concrete action a president could push for, one idea each where possible, with no slogans or value statements ("Health care is a right", "Life begins at conception"). Each question carries a hint to pick what you'd want actually pursued; the optional ideal covers the theoretical preference. When rewording, keep each option at the same point on its 0-4 scale, or candidate positions coded against it become wrong.

## Glossary

`data/glossary.json` holds the dotted-underlined terms. Each has a `definition` (what it is) and `in_practice` (what has actually happened: laws passed, measured results, court rulings, agency counts). Keep `in_practice` to track record, not campaign claims or forecasts, and update it when facts change. A test requires both fields.

## Home page: live odds, movers and news

Below the intro, the home page shows:

- **Live odds**: the top five per party by nomination odds, each with three Kalshi prices: announces a run before 2028 (`KX2028DRUN-28` / `KX2028RRUN-28`), wins the nomination, wins the presidency.
- **Market movers**: the biggest one-day risers and fallers across the run and nomination markets (Kalshi's price a day earlier vs now), one entry per person, moves under one point ignored.
- **Big news**: six recent headlines from a Google News search for the 2028 presidential race (headline, outlet, date and link only; nothing is rewritten). Items older than two weeks are hidden. They load after the page is up, so a slow feed never delays it.

Google News RSS is offered for personal, non-commercial use. Before a commercial launch, swap `FEED_URL` in `api/_lib/news.js` for a licensed news API.

## Market odds (Kalshi)

Shown as percentages (a 23¢ contract is shown as 23%) in a green Kalshi badge on every card, the featured card and candidate pages, with the presidency odds on the larger badges. The badge uses a text wordmark; to use Kalshi's official logo, add it from their press kit with their permission. They are never part of the score, but they decide who counts as a front-runner (4%+).

The page loads `/api/markets` first. That route calls Kalshi's public, read-only API (no key needed) from the server, so visitors' browsers never contact Kalshi. Responses are cached for 15 minutes. If the route is off (`BC_LIVE_MARKETS=off`), fails, or the folder is served without the API, the page uses the snapshot in `data/markets.json` instead. Refresh the snapshot now and then:

```bash
NODE_USE_ENV_PROXY=1 node scripts/fetch-markets.mjs
```

Names are matched automatically; add `"market_name"` to a candidate if Kalshi spells it differently. People Kalshi prices at 1% or more who aren't in the data are listed under the results, with a reason if they're in `meta.excluded`. New names that cross 1% need positions researched and added to `data/candidates.json` by hand; the script prints them.
