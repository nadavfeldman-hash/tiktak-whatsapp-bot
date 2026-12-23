// WhatsApp is down -> tell Nadav somewhere that is not WhatsApp.
//
// 22-23/12/2026: the 360dialog balance ran out, every send came back 403 "blocked due to lack of payment",
// and the bot retried in silence for hours - its only way to warn him was WhatsApp itself. New leads waited
// and he found out by asking. So a send that really fails (not a quiet-hours hold) goes to his phone as a
// push from the app: once when it starts, again every 3 hours while it lasts, and once when it is over.

const fs = require("fs");
const path = require("path");
const store = require("./store");

const REPEAT_MS = 3 * 3600 * 1000;
const FILE = path.join(store.dataDir, "whatsapp-down.json");

function read() {
  try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return { failures: 0, people: [] }; }
}
function write(s) {
  try { fs.writeFileSync(FILE, JSON.stringify(s)); } catch (e) { console.error("ownerPush state:", e.message); }
}

// True only when the push really left for at least one device.
async function push(title, body) {
  const phone = process.env.ADMIN_PHONE;
  if (!phone) return false;
  try {
    const arbox = require("./arbox");
    const r = await fetch(`${arbox.LEAGUE_URL()}/api/hooks/push`, {
      method: "POST",
      headers: arbox.leagueHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ owner: true, title, body }),
      signal: AbortSignal.timeout(20000),
    });
    const j = r.ok ? await r.json() : {};
    if (!(j.sent > 0 || j.held)) console.error("ownerPush did not reach him:", r.status, JSON.stringify(j));
    return Boolean(j.sent > 0 || j.held);
  } catch (e) {
    console.error("ownerPush failed:", e.message);
    return false;
  }
}

function reasonOf(error) {
  const e = String(error || "");
  if (/lack of payment|balance|credit|billing|funding/i.test(e)) return "נגמרה היתרה או שהתשלום נכשל. צריך לטעון.";
  if (/\b40[123]\b/.test(e)) return "החיבור לוואטסאפ נחסם או נותק.";
  return "וואטסאפ מחזיר שגיאה.";
}

async function sendFailed({ who = "", error = "" } = {}) {
  const s = read();
  s.failures = (s.failures || 0) + 1;
  s.since = s.since || new Date().toISOString();
  s.lastError = String(error).slice(0, 200);
  if (who && !s.people.includes(who)) s.people = s.people.concat(who).slice(-20);
  // A block (401/403) will not fix itself; anything else gets three tries before it is worth a buzz.
  const real = /\b40[123]\b/.test(s.lastError) || s.failures >= 3;
  const due = !s.alertedAt || Date.now() - new Date(s.alertedAt).getTime() > REPEAT_MS;
  // A push that did not leave is tried again, but not every ten seconds.
  const cool = !s.triedAt || Date.now() - new Date(s.triedAt).getTime() > 5 * 60000;
  if (real && due && cool) {
    s.triedAt = new Date().toISOString();
    write(s);
    const list = s.people.length ? ` מחכים להודעה: ${s.people.slice(0, 6).join(", ")}${s.people.length > 6 ? " ועוד" : ""}.` : "";
    if (await push("הבוט לא מצליח לשלוח בוואטסאפ", `${reasonOf(s.lastError)}${list}`)) s.alertedAt = s.triedAt;
  }
  write(s);
}

async function sendWorked() {
  const s = read();
  if (!s.failures) return;
  write({ failures: 0, people: [] });
  if (s.alertedAt) await push("הבוט חזר לשלוח", "ההודעות בוואטסאפ יוצאות שוב.");
}

module.exports = { sendFailed, sendWorked, push, state: read };
