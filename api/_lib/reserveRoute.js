// Founding reservation from the waitlist: joins the waitlist, then opens a
// Stripe Checkout that saves the card and starts the subscription in a free
// trial ending on the launch date (set in /admin). Nothing is charged today.
// Served by api/integrations/checkout.js when the body has `reserve: true`:
// the Hobby plan allows 12 functions, so this doesn't get its own.
const { reportServerError } = require("./observability.js");
const { sendJson } = require("./http.js");
const { assertServiceEnabled, checkRateLimit, validatePayload } = require("./security.js");
const { loadRuntimeSettings } = require("./runtimeSettings.js");
const { findWaitlistEntry, hasSupabaseConfig, upsertWaitlistEntry } = require("./supabase.js");
const { RESERVED_SOURCE, buildReservationCheckout, hasReservationBilling, reservationWindow } = require("./reservations.js");

const reserveSchema = {
  properties: {
    emailAddress: { type: "string", format: "email", minLength: 5, maxLength: 254, lowercase: true },
    fullName: { type: "string", maxLength: 120 },
    age: { type: "integer", minimum: 13, maximum: 120, allowNull: true },
    stage: { type: "string", maxLength: 80 },
    goal: { type: "string", maxLength: 220 },
    agree: { type: "boolean" },
    reserve: { type: "boolean" }
  },
  required: ["emailAddress", "agree"]
};

async function stripePost(path, body, idempotencyKey) {
  const response = await fetch(`https://api.stripe.com/v1${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": idempotencyKey
    },
    body: new URLSearchParams(body).toString()
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error.message);
  return data;
}

async function handleReservation(req, res) {
  if (!hasReservationBilling()) {
    return sendJson(res, 503, { ok: false, error: "Reservations aren't open yet. Join the waitlist and we'll tell you when they are." });
  }
  if (!assertServiceEnabled(res, { serviceName: "Billing", envKeys: ["PAM_DISABLE_BILLING"] })) return;

  const body = validatePayload(req.body, reserveSchema, "request body");
  if (!checkRateLimit(req, res, {
    routeKey: "reserve",
    userKey: body.emailAddress,
    ipLimit: { windowMs: 10 * 60 * 1000, max: 8 },
    userLimit: { windowMs: 60 * 60 * 1000, max: 4 }
  })) return;

  if (body.agree !== true) {
    return sendJson(res, 400, { ok: false, error: "Tick the box to agree to the charge on launch day." });
  }

  const settings = await loadRuntimeSettings();
  const slot = reservationWindow(settings.launchDate);
  if (!slot.open) {
    return sendJson(res, 503, { ok: false, error: "Reservations aren't open yet. Join the waitlist and we'll tell you when they are." });
  }

  try {
    if (hasSupabaseConfig()) {
      const existing = await findWaitlistEntry(body.emailAddress).catch(() => null);
      if (existing?.source === RESERVED_SOURCE) {
        return sendJson(res, 409, { ok: false, error: "That email already has a founding reservation. Check your inbox for the confirmation." });
      }
      await upsertWaitlistEntry({
        emailAddress: body.emailAddress,
        fullName: body.fullName || "",
        age: body.age ?? null,
        stage: body.stage || "",
        goal: body.goal || ""
      });
    }

    const siteUrl = String(process.env.PAM_SITE_URL || "https://pamadvisor.com").replace(/\/$/, "");
    // A double-click or retry within 10 minutes reuses the same checkout.
    const idempotencyKey = `reserve:${body.emailAddress}:${Math.floor(Date.now() / (10 * 60 * 1000))}`;
    const session = await stripePost("/checkout/sessions", buildReservationCheckout({
      emailAddress: body.emailAddress,
      priceId: process.env.STRIPE_PRICE_ID_FOUNDING,
      launchTs: slot.launchTs,
      siteUrl
    }), idempotencyKey);
    return sendJson(res, 200, { ok: true, url: session.url });
  } catch (error) {
    await reportServerError(error, { route: "integrations/checkout:reserve", method: "POST", statusCode: 500 });
    return sendJson(res, 500, { ok: false, error: "Couldn't open checkout. Try again in a moment." });
  }
}

module.exports = { handleReservation };
