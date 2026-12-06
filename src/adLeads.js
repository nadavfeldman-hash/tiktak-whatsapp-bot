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
  let queued = false;
  if (require("./arbox-monitor").automationOn(AUTOMATION)) {
    queued = Boolean(require("./outbox").propose({
      to: lead.phone, kind: "text", body: hello(lead.name), automation: AUTOMATION,
      personName: lead.name || lead.phone, reason: "פנה מהמודעה בוואטסאפ", incoming: lead.text,
    }));
  }
  console.log(`[ad-lead] ${lead.phone} crm=${JSON.stringify(crm)} hello=${queued ? "queued" : "off"}`);
  return { lead, crm, queued };
}

module.exports = { parse, hello, handle, AUTOMATION };
