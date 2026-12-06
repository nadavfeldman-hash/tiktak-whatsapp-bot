// 6/12 Nadav: someone who writes in from a Click-to-WhatsApp ad is a lead like a form lead -
// "תכניס אותו למערכת, ל-CRM" and "תן לו גם הודעת בוט". WhatsApp marks that first message with a
// `referral` (source_type "ad"); nothing else about the chat says it came from an ad.
//
// The lead goes to the league's Meta-lead hook (the same door form leads use, so the CRM card, the
// push and the duplicate checks are the same). The bot's hello goes through the approval queue under
// its own automation switch, which stays off until Nadav approves the wording.

const LEAD_HOOK = "https://tiktak-league.onrender.com/api/hooks/meta-lead/1af25916895001e8b3076958";
const AUTOMATION = "פנייה ממודעת וואטסאפ";

// Pure: the ad lead in a webhook body, or null.
function parse(body) {
  const value = body?.entry?.[0]?.changes?.[0]?.value;
  const m = value?.messages?.[0];
  const ref = m?.referral;
  if (!m || !ref || (ref.source_type !== "ad" && !ref.ctwa_clid)) return null;
  const contact = (value.contacts || []).find((c) => c.wa_id === m.from) || (value.contacts || [])[0];
  const ts = Number(m.timestamp);
  return {
    phone: String(m.from || ""),
    name: String(contact?.profile?.name || "").trim(),
    messageId: String(m.id || ""),
    adId: String(ref.source_id || ""),
    headline: String(ref.headline || ""),
    text: m.type === "text" ? String(m.text?.body || "") : "",
    at: ts ? new Date(ts * 1000).toISOString() : new Date().toISOString(),
  };
}

function firstName(name) {
  const f = String(name || "").split(/\s+/)[0] || "";
  // a WhatsApp profile name can be anything - emoji, dots, a business; greet only a real word
  return /^[\p{L}'-]{2,}$/u.test(f) ? f : "";
}

// Draft wording - NOT live until Nadav approves it and the switch is turned on.
function hello(name) {
  const f = firstName(name);
  return `היי${f ? " " + f : ""} 👋 כאן TIKTAK, קיבלנו את הפנייה שלך מהמודעה 🙌\n` +
    "אצלנו זה אימון כוח של 40 דקות, אימון חדש כל 10 דקות.\n" +
    "מתי נוח לך לבוא לאימון ראשון - בוקר או ערב?";
}

async function toCrm(lead, fetchImpl = fetch) {
  const r = await fetchImpl(LEAD_HOOK, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      lead_id: "wa-" + lead.messageId,
      form_id: lead.adId,
      form_name: "וואטסאפ - מודעה" + (lead.headline ? " · " + lead.headline : ""),
      created_time: lead.at,
      full_name: lead.name || "ליד וואטסאפ",
      phone_number: "+" + lead.phone.replace(/^\+/, ""),
      // the bot's own new-lead welcome skips this source: the hello below waits and checks first
      source: "וואטסאפ",
    }),
  });
  return r.json().catch(() => ({ ok: r.ok }));
}

// Called from the webhook for every incoming message; does nothing unless it came from an ad.
async function handle(body, deps = {}) {
  const lead = parse(body);
  if (!lead) return null;
  const events = require("./events");
  let crm = null;
  try {
    crm = await toCrm(lead, deps.fetch);
    events.decision({ automation: AUTOMATION, person: lead.name, phone: lead.phone, outcome: "נכנס ל-CRM", reason: JSON.stringify(crm) });
  } catch (e) {
    console.error("[ad-lead] crm", e.message);
    try { events.failure(AUTOMATION, `ליד ${lead.phone} לא נכנס ל-CRM: ${e.message}`); } catch {}
  }
  // 6/12 Nadav: "תשלח רק למי שהשאיר פנייה ולא קיבל ממני הודעה" - the hello is not sent now. It waits
  // WAIT_MIN; if anything went out to this phone meanwhile (Nadav from his phone - Coexistence sends its
  // receipts here - or any automation), nobody is written to.
  const p = readPending();
  if (!p.some((x) => x.phone === lead.phone)) { p.push({ phone: lead.phone, name: lead.name, at: lead.at, text: lead.text }); writePending(p); }
  console.log(`[ad-lead] ${lead.phone} crm=${JSON.stringify(crm)} hello=waiting`);
  return { lead, crm, waiting: true };
}

// ---- the delayed hello ----------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const WAIT_MIN = 15;
const GIVE_UP_H = 20;   // WhatsApp allows a free reply for 24h after they wrote; stop well before
const FILE = () => path.join(require("./store").dataDir, "ad-leads-pending.json");
function readPending() { try { return JSON.parse(fs.readFileSync(FILE(), "utf8")); } catch { return []; } }
function writePending(p) { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(p)); }
const ilHour = (d) => Number(new Date(d).toLocaleString("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", hour12: false }));
const quiet = (d) => { const h = ilHour(d); return h < 8 || h >= 22; };

// Anything that went out to this phone after they wrote?
function answered(phone, since, deliveryImpl) {
  const msgs = (deliveryImpl || require("./delivery")).forPhone(phone);
  return msgs.some((m) => String(m.at || m.statusAt || "") > since);
}

// One pass; returns what it decided per phone. Called every minute.
function tick({ now = new Date(), delivery, on, propose } = {}) {
  const isOn = on || (() => require("./arbox-monitor").automationOn(AUTOMATION));
  const put = propose || ((x) => require("./outbox").propose(x));
  const keep = [], out = [];
  for (const x of readPending()) {
    const ageMin = (now - new Date(x.at)) / 60e3;
    if (ageMin > GIVE_UP_H * 60) { out.push([x.phone, "expired"]); continue; }
    if (answered(x.phone, x.at, delivery)) { out.push([x.phone, "answered"]); continue; }
    if (ageMin < WAIT_MIN || quiet(now)) { keep.push(x); continue; }
    if (!isOn()) { out.push([x.phone, "off"]); continue; }
    put({ to: x.phone, kind: "text", body: hello(x.name), automation: AUTOMATION, personName: x.name || x.phone,
      reason: `פנה מהמודעה בוואטסאפ ולא קיבל הודעה ${WAIT_MIN} דקות`, incoming: x.text || "" });
    out.push([x.phone, "hello"]);
  }
  writePending(keep);
  for (const [ph, what] of out) console.log(`[ad-lead] ${ph}: ${what}`);
  return out;
}
let timer = null;
function start() { if (!timer) timer = setInterval(() => { try { tick(); } catch (e) { console.error("[ad-lead] tick", e.message); } }, 60e3); }

module.exports = { parse, hello, handle, tick, start, answered, AUTOMATION, WAIT_MIN };
