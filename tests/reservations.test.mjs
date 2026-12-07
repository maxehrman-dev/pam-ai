import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { buildReservationCheckout, getLaunchTimestamp, reservationWindow } = require("../api/_lib/reservations.js");

function freshRequire(rel) {
  for (const key of Object.keys(require.cache)) if (key.startsWith(path.join(repoRoot, "api"))) delete require.cache[key];
  return require(path.join(repoRoot, rel));
}

function mockRes() {
  return { statusCode: 200, body: "", setHeader() {}, hasHeader: () => false, end(body) { this.body = body || ""; } };
}

const day = 24 * 60 * 60 * 1000;
const isoInDays = (days) => new Date(Date.now() + days * day).toISOString().slice(0, 10);

test("launch day is charged at noon Eastern, and reservations need 3+ days of lead time", () => {
  assert.equal(new Date(getLaunchTimestamp("2027-03-01") * 1000).toISOString(), "2027-03-01T17:00:00.000Z");
  assert.equal(getLaunchTimestamp("next week"), null);
  assert.equal(reservationWindow("").open, false);
  assert.equal(reservationWindow(isoInDays(1)).open, false);
  assert.equal(reservationWindow(isoInDays(30)).open, true);
});

test("a reservation saves the card and starts a trial that ends on launch day", () => {
  const launchTs = getLaunchTimestamp("2027-03-01");
  const params = buildReservationCheckout({ emailAddress: "maya@example.com", priceId: "price_founding", launchTs, siteUrl: "https://pamadvisor.com" });
  assert.equal(params.mode, "subscription");
  assert.equal(params["subscription_data[trial_end]"], String(launchTs));
  assert.equal(params.payment_method_collection, "always");
  assert.equal(params["subscription_data[metadata][reservation]"], "true");
  assert.match(params["custom_text[submit][message]"], /No charge today\. Your first \$7\.99 charge is on March 1, 2027/);
});

// The reserve route against a fake Supabase (settings + waitlist) and Stripe.
async function reserve(body, { launchDate = isoInDays(30), existingSource = null, stripe = true } = {}) {
  process.env.SUPABASE_URL = "https://db.example";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
  if (stripe) {
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    process.env.STRIPE_PRICE_ID_FOUNDING = "price_founding";
  } else {
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_PRICE_ID_FOUNDING;
  }
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (target, init = {}) => {
    const href = String(target);
    calls.push({ href, method: init.method || "GET", body: init.body });
    let data = [];
    if (href.includes("settings_updated")) data = [{ properties: { launchDate }, created_at: "2026-12-01" }];
    else if (href.includes("pam_waitlist?select=email_address,source")) data = existingSource ? [{ email_address: body.emailAddress, source: existingSource }] : [];
    else if (href.includes("api.stripe.com")) data = { id: "cs_test", url: "https://checkout.stripe.com/c/pay/cs_test" };
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const handler = freshRequire("api/integrations/checkout.js");
    const res = mockRes();
    await handler({ method: "POST", url: "/api/integrations/checkout", query: {}, body: { reserve: true, ...body }, headers: { "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}` } }, res);
    return { status: res.statusCode, payload: JSON.parse(res.body || "{}"), calls };
  } finally {
    global.fetch = realFetch;
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_PRICE_ID_FOUNDING;
  }
}

test("reserving joins the waitlist and returns a Stripe checkout with the launch-day trial", async () => {
  const { status, payload, calls } = await reserve({ emailAddress: "maya@example.com", agree: true });
  assert.equal(status, 200);
  assert.match(payload.url, /checkout\.stripe\.com/);
  assert.ok(calls.some((call) => call.method === "POST" && call.href.endsWith("/pam_waitlist")));
  const stripeCall = calls.find((call) => call.href.includes("api.stripe.com/v1/checkout/sessions"));
  assert.match(decodeURIComponent(stripeCall.body), /subscription_data\[trial_end\]=\d+/);
});

test("no checkout without agreeing, without a launch date, twice for one email, or without Stripe", async () => {
  assert.equal((await reserve({ emailAddress: "a@example.com", agree: false })).status, 400);
  assert.equal((await reserve({ emailAddress: "b@example.com", agree: true }, { launchDate: "" })).status, 503);
  assert.equal((await reserve({ emailAddress: "c@example.com", agree: true }, { existingSource: "founding_reserved" })).status, 409);
  assert.equal((await reserve({ emailAddress: "d@example.com", agree: true }, { stripe: false })).status, 503);
});

test("the site stays locked unless the gate is explicitly turned off", async () => {
  delete process.env.PAM_LAUNCH_GATE;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const status = async () => {
    const handler = freshRequire("api/integrations/status.js");
    const res = mockRes();
    await handler({ method: "GET", url: "/api/integrations/status", query: {}, headers: { "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}` } }, res);
    return JSON.parse(res.body).clientConfig;
  };
  assert.equal((await status()).launchGate, true);
  process.env.PAM_LAUNCH_GATE = "off";
  assert.equal((await status()).launchGate, false);
  delete process.env.PAM_LAUNCH_GATE;
});
