const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const RESEND_FROM_EMAIL = process.env.PAM_FROM_EMAIL || process.env.RESEND_FROM_EMAIL || "";
const RESEND_AUDIENCE_ID = process.env.RESEND_AUDIENCE_ID || "";
const WAITLIST_NOTIFY_EMAIL = process.env.WAITLIST_NOTIFY_EMAIL || "mbewebdesign@gmail.com";
const PAM_SITE_URL = (process.env.PAM_SITE_URL || "https://pamadvisor.com").replace(/\/$/, "");
const WAITLIST_URL = `${PAM_SITE_URL}/waitlist`;
const WAITLIST_FOUNDING_NOTE =
  "Hey, you're in. We'll email you the moment PAM launches with a direct link to sign up. Want the founding price of $7.99/month instead of $11.99? Reserve it on the waitlist page with a card; nothing is charged until launch day. The PAM AI team";

function getResendClient() {
  if (!RESEND_API_KEY) return null;

  try {
    const { Resend } = require("resend");
    return new Resend(RESEND_API_KEY);
  } catch (_error) {
    return null;
  }
}

function hasEmailProvider() {
  return Boolean(getResendClient() && RESEND_FROM_EMAIL);
}

function hasNewsletterAudience() {
  return Boolean(getResendClient() && RESEND_AUDIENCE_ID);
}

function isResendTestingRestriction(error) {
  const message = String(error?.message || "").toLowerCase();
  return (
    message.includes("you can only send testing emails to your own email address") ||
    message.includes("verify a domain at resend.com/domains") ||
    message.includes("validation_error")
  );
}

async function sendVerificationEmail({ emailAddress, firstName = "", verificationCode }) {
  // Verification delivery must stay server-side so provider keys never reach the browser.
  const resend = getResendClient();
  if (!resend || !RESEND_FROM_EMAIL) {
    throw new Error("Resend email delivery is not configured.");
  }

  const subject = "Your PAM AI verification code";
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const html = renderPamEmail({
    eyebrow: "Secure sign in",
    title: "Your PAM AI code",
    preview: "Use this code to finish creating your PAM AI account.",
    body: `
      <p style="${styles.paragraph}">${greeting} use this code to finish creating your PAM AI account.</p>
      <div style="${styles.codeBox}">${verificationCode}</div>
      <p style="${styles.muted}">This code expires in 10 minutes. If you did not request it, you can ignore this email.</p>
    `
  });

  await sendEmail({
    to: emailAddress,
    subject,
    html,
    text: `Your PAM AI verification code is ${verificationCode}. It expires in 10 minutes.`
  });
}

async function sendEmail({ to, subject, html, text = "" }) {
  const resend = getResendClient();
  if (!resend || !RESEND_FROM_EMAIL) {
    throw new Error("Resend email delivery is not configured.");
  }

  await resend.emails.send({
    from: RESEND_FROM_EMAIL,
    replyTo: RESEND_FROM_EMAIL,
    to: Array.isArray(to) ? to : [to],
    subject,
    html,
    text,
    headers: {
      "X-Entity-Ref-ID": `pam-${Date.now()}`
    }
  });
}

function renderWaitlistDetails({ emailAddress, fullName = "", age = null, stage = "", goal = "" }) {
  return `
    <p style="${styles.paragraph}"><strong>Email:</strong> ${emailAddress}</p>
    ${fullName ? `<p style="${styles.paragraph}"><strong>Name:</strong> ${fullName}</p>` : ""}
    ${age ? `<p style="${styles.paragraph}"><strong>Age:</strong> ${age}</p>` : ""}
    ${stage ? `<p style="${styles.paragraph}"><strong>Stage:</strong> ${stage}</p>` : ""}
    ${goal ? `<p style="${styles.paragraph}"><strong>What they want help with:</strong> ${goal}</p>` : ""}
  `;
}

async function sendWaitlistNotification(details) {
  const { emailAddress } = details;
  const html = renderPamEmail({
    eyebrow: "PAM waitlist",
    title: "New waitlist signup",
    preview: `${emailAddress} joined the PAM AI waitlist.`,
    body: `
      ${renderWaitlistDetails(details)}
      <a href="${WAITLIST_URL}" style="${styles.button}">Open waitlist page</a>
    `
  });

  await sendEmail({
    to: WAITLIST_NOTIFY_EMAIL,
    subject: "New PAM AI waitlist signup",
    html,
    text: `New PAM AI waitlist signup:
Email: ${emailAddress}
Name: ${details.fullName || ""}
Age: ${details.age || ""}
Stage: ${details.stage || ""}
Goal: ${details.goal || ""}`
  });
}

async function sendWaitlistConfirmation({ emailAddress, fullName = "" }) {
  const greeting = fullName ? `Hi ${fullName.split(/\s+/)[0]},` : "Hey,";
  const html = renderPamEmail({
    eyebrow: "PAM AI early access",
    title: "You're on the waitlist",
    preview: "You are on the PAM AI waitlist.",
    body: `
      <p style="${styles.paragraph}">${greeting} you're on the PAM AI waitlist.</p>
      <p style="${styles.paragraph}">We'll email you when early access opens with a direct signup link. After launch PAM is <strong>$11.99/month</strong>.</p>
      <p style="${styles.paragraph}">Want the founding price of <strong>$7.99/month</strong> for as long as you stay? Reserve it on the waitlist page. Your card is saved, and nothing is charged until launch day.</p>
      <p style="${styles.paragraph}">PAM is being built to help people test money decisions before making them.</p>
      <a href="${WAITLIST_URL}" style="${styles.button}">View waitlist page</a>
      <p style="${styles.signature}">The PAM AI team</p>
    `
  });

  await sendEmail({
    to: emailAddress,
    subject: "You're on the PAM AI waitlist",
    html,
    text: WAITLIST_FOUNDING_NOTE
  });
}

// Founding reservation emails. Plain and specific: amount, date, how to cancel.
function cancelLine() {
  const portal = String(process.env.STRIPE_PORTAL_LOGIN_URL || "").trim();
  return portal
    ? `To cancel or change your card, use <a href="${portal}" style="color:#0d6549;font-weight:800;">your billing page</a> (sign in with this email).`
    : "To cancel, just reply to this email before then.";
}

async function sendReservationConfirmation({ emailAddress, launchDateLabel, priceLabel }) {
  const html = renderPamEmail({
    eyebrow: "Founding member",
    title: "Your founding price is reserved",
    preview: `${priceLabel}/month, starting ${launchDateLabel}. Nothing is charged today.`,
    body: `
      <p style="${styles.paragraph}">You're a PAM AI founding member. Your price is <strong>${priceLabel}/month</strong> for as long as you stay.</p>
      <p style="${styles.paragraph}">Nothing is charged today. Your first charge is on <strong>${launchDateLabel}</strong>, the day PAM launches, and we'll email you three days before.</p>
      <p style="${styles.paragraph}">${cancelLine()}</p>
      <p style="${styles.signature}">The PAM AI team</p>
    `
  });
  await sendEmail({
    to: emailAddress,
    subject: "Your PAM AI founding price is reserved",
    html,
    text: `You're a PAM AI founding member: ${priceLabel}/month for as long as you stay. Nothing is charged today. Your first charge is on ${launchDateLabel}, and we'll email you three days before. Reply to this email to cancel.`
  });
}

async function sendReservationReminder({ emailAddress, launchDateLabel, priceLabel }) {
  const html = renderPamEmail({
    eyebrow: "Founding member",
    title: `PAM launches ${launchDateLabel}`,
    preview: `Your first ${priceLabel} charge is on ${launchDateLabel}.`,
    body: `
      <p style="${styles.paragraph}">A heads-up before launch: your founding membership starts on <strong>${launchDateLabel}</strong>, and your card will be charged <strong>${priceLabel}</strong> that day, then monthly.</p>
      <p style="${styles.paragraph}">${cancelLine()}</p>
      <p style="${styles.signature}">The PAM AI team</p>
    `
  });
  await sendEmail({
    to: emailAddress,
    subject: `PAM AI launches ${launchDateLabel}: your first charge`,
    html,
    text: `Your PAM AI founding membership starts on ${launchDateLabel}. Your card will be charged ${priceLabel} that day, then monthly. Reply to this email to cancel.`
  });
}

async function syncWaitlistContact({ emailAddress, fullName = "", age = null, stage = "", goal = "" }) {
  const resend = getResendClient();
  if (!resend || !RESEND_AUDIENCE_ID) {
    return "not_configured";
  }

  try {
    await resend.contacts.create({
      audienceId: RESEND_AUDIENCE_ID,
      email: emailAddress,
      firstName: fullName.split(/\s+/)[0] || undefined,
      lastName: fullName.split(/\s+/).slice(1).join(" ") || undefined,
      unsubscribed: false
    });
    return "synced";
  } catch (error) {
    const message = String(error?.message || "").toLowerCase();
    if (message.includes("already exists") || message.includes("contact already")) {
      return "already_synced";
    }
    throw error;
  }
}

const styles = {
  body:
    "margin:0;background:#f5f2e8;color:#1e2a24;font-family:Avenir Next,Helvetica Neue,Arial,sans-serif;",
  shell: "padding:34px 18px;",
  card:
    "max-width:620px;margin:0 auto;background:#fffdf9;border:1px solid rgba(30,138,102,0.16);border-radius:28px;overflow:hidden;box-shadow:0 22px 55px rgba(20,55,41,0.10);",
  header: "padding:28px 30px 8px;",
  mark:
    "display:inline-block;padding:9px 12px;border-radius:999px;background:#d8f3e5;color:#0d6549;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;font-weight:800;",
  title:
    "margin:18px 0 8px;font-family:Georgia,Times New Roman,serif;font-size:42px;line-height:0.95;letter-spacing:-0.045em;color:#143729;",
  content: "padding:8px 30px 30px;",
  paragraph: "margin:0 0 16px;color:#45584c;font-size:17px;line-height:1.62;",
  muted: "margin:18px 0 0;color:#809687;font-size:14px;line-height:1.5;",
  signature: "margin:22px 0 0;color:#143729;font-weight:800;font-size:16px;",
  codeBox:
    "margin:18px 0 10px;padding:20px 22px;border-radius:20px;background:#d8f3e5;color:#0d6549;text-align:center;font-size:42px;letter-spacing:0.20em;font-weight:900;",
  button:
    "display:inline-block;margin:8px 0 4px;padding:14px 22px;border-radius:999px;background:#0d6549;color:#ffffff;text-decoration:none;font-size:16px;font-weight:800;",
  footer:
    "padding:18px 30px 28px;border-top:1px solid rgba(30,138,102,0.12);color:#809687;font-size:13px;line-height:1.5;"
};

function renderPamEmail({ eyebrow, title, preview, body }) {
  return `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        <meta name="description" content="${preview}" />
      </head>
      <body style="${styles.body}">
        <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preview}</div>
        <div style="${styles.shell}">
          <div style="${styles.card}">
            <div style="${styles.header}">
              <span style="${styles.mark}">PAM AI</span>
              <h1 style="${styles.title}">${title}</h1>
              <p style="margin:0;color:#0d6549;font-size:13px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;">${eyebrow}</p>
            </div>
            <div style="${styles.content}">
              ${body}
            </div>
            <div style="${styles.footer}">
              PAM AI helps young adults know what happens before they decide.<br />
              <a href="${WAITLIST_URL}" style="color:#0d6549;font-weight:800;">Join the PAM AI waitlist</a>
            </div>
          </div>
        </div>
      </body>
    </html>
  `;
}

module.exports = {
  hasNewsletterAudience,
  hasEmailProvider,
  isResendTestingRestriction,
  sendReservationConfirmation,
  sendReservationReminder,
  sendVerificationEmail,
  sendWaitlistConfirmation,
  sendWaitlistNotification,
  syncWaitlistContact
};
