# PAM AI pricing

December 2026. Recommendation, the cost model behind it, and what to check before launch.

## Recommendation

| Plan | Price | Who it's for |
|---|---|---|
| **Founding member** | **$7.99/mo**, locked for as long as you stay | People who reserve from the waitlist with a card. No charge until launch day. |
| **Regular** | **$11.99/mo**, or **$99/yr** (about $8.25/mo) | Everyone after launch. |
| **Free** | $0 | Try PAM with sample numbers or numbers you type in. PAM's own math, no bank connection, no AI write-ups. |

Why these numbers:

- **$11.99 is honest, not suspicious.** The apps young adults compare PAM to cost $13 to $15 a month (Monarch $14.99, YNAB $14.99, Copilot about $13). Cleo is $5.99 to $6.99, but it's a chat buddy, not a planner. $11.99 says "real tool" while still undercutting the budgeting apps.
- **$7.99 founding is a reward, not a fire sale.** A third off for paying before launch is a normal early-supporter discount. It still clears a healthy margin (below). Going lower than about $6.99 starts to look like a side project and barely covers bank-connection costs for people with several accounts.
- **$99/yr** gives a clear reason to pay yearly (about 31% off monthly) and cuts card fees.
- **The free tier costs almost nothing to run.** The free tier uses only PAM's deterministic math in the browser, with no Plaid and no Claude calls, so it's a cheap top of funnel. Paying unlocks the two things that cost money: bank connections and AI explanations.

## Cost per paying user, per month

Variable costs, estimated from current list prices. Plaid doesn't publish its rates, so its numbers are the range third parties report. Confirm them when you apply for Plaid Production.

| Cost | Typical user | Heavy user | Notes |
|---|---|---|---|
| Claude (AI explanations) | $0.40 | $1.25 | Each decision sends about 5,000 input tokens and gets about 400 back on Claude Sonnet 4.5 ($3 / $15 per million tokens): about $0.02 a decision. Typical 20 decisions a month, heavy 60. |
| Plaid (bank data) | $1.40 | $3.00 | Transactions about $0.30 to $0.60 and Liabilities a similar amount, per connected institution per month. Typical 2 institutions, heavy 4. Avoid on-demand Balance calls (about $0.10 each); refresh on a schedule. |
| Stripe fees | $0.53 | $0.53 | 2.9% + $0.30 on $7.99. On $11.99 it's $0.65; yearly plans cut this to about $0.27/mo. |
| Email (Resend) | under $0.01 | under $0.01 | A few emails per user per month. |
| **Total variable** | **about $2.35** | **about $4.80** | |

Fixed monthly costs, roughly $70 to $90: Vercel Pro (about $20), Supabase Pro (about $25), Resend (about $20 once past the free tier), and Clerk, Sentry and PostHog on free tiers to start. That's about $0.35 per user at 250 subscribers and under $0.10 at 1,000.

### Margin

| Plan | Price | Typical cost | Margin | Heavy-user margin |
|---|---|---|---|---|
| Founding | $7.99 | $2.35 | **71%** | 40% |
| Regular monthly | $11.99 | $2.47 | **79%** | 59% |
| Regular yearly | $8.25/mo | $2.09 | **75%** | 45% |

Break-even on fixed costs: about 15 founding members.

## Levers that change the math

1. **Move the AI to Claude Sonnet 5.5 and cache the system prompt.** Sonnet 5.5 costs $2 / $10 per million tokens (vs $3 / $15 today), and PAM's system prompt is identical on every call, so prompt caching bills it at a tenth of the price after the first request. Together that cuts AI cost per decision from about $0.02 to under $0.01. This is a quality-checked change, not a blind swap: run the decision tests and a handful of real questions first.
2. **Plaid is the biggest cost.** Only connect accounts for paying users, drop institutions nobody has refreshed in 60 days, and refresh balances on a schedule instead of on every page load.
3. **Cap heavy use.** The app already rate-limits AI calls. A soft cap around 100 decisions a month keeps a heavy user above 50% margin.
4. **Push yearly.** Yearly plans cut card fees by more than half and churn by a lot.

## Before launch

- [ ] In Stripe, set the founding price to $7.99/mo and add a regular price of $11.99/mo (and $99/yr if you want yearly at launch). Put their IDs in `STRIPE_PRICE_ID_FOUNDING` and `STRIPE_PRICE_ID_MONTHLY`.
- [ ] In Stripe, turn on Settings → Billing → Subscriptions → "Send reminder emails before trials end", and the customer portal (copy its login link into `STRIPE_PORTAL_LOGIN_URL`).
- [ ] Set the launch date in Admin → Controls. Founding reservations are charged on that date.
- [ ] Apply for Plaid Production and confirm the per-account rates above.

Sources for competitor and Plaid prices (third-party, verify on each vendor's page): FinanceFeeds, "Best Budgeting Apps 2026"; AI Tool Lab, "Monarch vs Copilot vs YNAB vs Cleo"; aipresso Cleo review (Sept 2026); Activepieces and IncomeChecker, "Plaid Pricing 2026". Claude prices from Anthropic's published API rates.
