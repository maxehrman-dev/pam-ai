// Founding reservations from the waitlist: the card is saved now, the
// subscription starts in a free trial, and the trial ends on the launch date
// set in /admin, so Stripe charges the founding price automatically then.
// Waitlist rows carry the state in their `source` column (no schema change).

const FOUNDING_PRICE_LABEL = "$7.99";
const REGULAR_PRICE_LABEL = "$11.99";
const RESERVED_SOURCE = "founding_reserved";
const CANCELED_SOURCE = "founding_canceled";

// Stripe needs a trial to end at least 48 hours out; a few days' margin also
// leaves room for the reminder email Stripe sends three days before.
const MIN_LEAD_DAYS = 3;
const MAX_LEAD_DAYS = 700;

// Launch day is charged at noon Eastern (17:00 UTC), so it's the same calendar
// day for every US time zone.
function getLaunchTimestamp(launchDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(launchDate || ""));
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 17, 0, 0);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function reservationWindow(launchDate, now = Date.now()) {
  const launchTs = getLaunchTimestamp(launchDate);
  if (!launchTs) return { open: false, reason: "no_date", launchTs: null };
  const days = (launchTs * 1000 - now) / (24 * 60 * 60 * 1000);
  if (days < MIN_LEAD_DAYS) return { open: false, reason: "too_soon", launchTs };
  if (days > MAX_LEAD_DAYS) return { open: false, reason: "too_far", launchTs };
  return { open: true, reason: "", launchTs };
}

function formatLaunchDate(launchTs) {
  return new Date(launchTs * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" });
}

function hasReservationBilling() {
  return Boolean(String(process.env.STRIPE_SECRET_KEY || "").trim() && String(process.env.STRIPE_PRICE_ID_FOUNDING || "").trim());
}

// Stripe Checkout parameters for one reservation.
function buildReservationCheckout({ emailAddress, priceId, launchTs, siteUrl }) {
  const charge = `No charge today. Your first ${FOUNDING_PRICE_LABEL} charge is on ${formatLaunchDate(launchTs)}, then monthly. Cancel any time before then and you won't be charged.`;
  return {
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    customer_email: emailAddress,
    payment_method_collection: "always",
    "subscription_data[trial_end]": String(launchTs),
    "subscription_data[trial_settings][end_behavior][missing_payment_method]": "cancel",
    "subscription_data[metadata][reservation]": "true",
    "subscription_data[metadata][email]": emailAddress,
    "subscription_data[metadata][isFoundingMember]": "true",
    "metadata[reservation]": "true",
    "metadata[email]": emailAddress,
    "custom_text[submit][message]": charge,
    success_url: `${siteUrl}/waitlist?reserved=1`,
    cancel_url: `${siteUrl}/waitlist?reserve=cancelled`
  };
}

module.exports = {
  CANCELED_SOURCE,
  FOUNDING_PRICE_LABEL,
  MIN_LEAD_DAYS,
  REGULAR_PRICE_LABEL,
  RESERVED_SOURCE,
  buildReservationCheckout,
  formatLaunchDate,
  getLaunchTimestamp,
  hasReservationBilling,
  reservationWindow
};
