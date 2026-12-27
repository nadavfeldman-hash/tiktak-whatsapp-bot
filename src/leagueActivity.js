// 27/12/2026: tells TIKTAK's system who wrote to us and who was written to, so the automatic retention WhatsApp
// (tiktak-league/src/retentionWa.js) never writes to someone who already answered, whom Nadav wrote to by hand,
// or who asked for quiet. No message text leaves this server: only phone, direction, id and "asked to stop".
// Sends nothing to anyone, and a failure here never touches the webhook.
const LEAGUE_URL = () => process.env.LEAGUE_URL || "https://tiktak-league.onrender.com";
const STOP = /תפסיק|תפסיקו|תפסיקי|אל תשלח|אל תכתבו|תורידו אותי|תסירו|להסיר אותי|^\s*(הסר|הסרה|stop|unsubscribe)\s*[.!]*\s*$/i;

function parse(body) {
  const events = [];
  for (const entry of body?.entry || []) for (const change of entry.changes || []) {
    const v = change.value || {};
    for (const m of v.messages || []) if (m.from && m.id) events.push({ phone: m.from, dir: "in", id: m.id, stop: m.type === "text" && STOP.test(m.text?.body || "") });
    for (const s of v.statuses || []) if (s.recipient_id && s.id) events.push({ phone: s.recipient_id, dir: "out", id: s.id, status: s.status, error: s.errors ? s.errors.map((e) => `${e.code || ""} ${e.title || e.message || ""}`.trim()).join("; ") : undefined });
  }
  return events;
}

async function post(payload) {
  const r = await fetch(`${LEAGUE_URL()}/api/hooks/wa-activity`, { method: "POST", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", "x-bot-key": process.env.D360_API_KEY || "" }, body: JSON.stringify(payload) });
  if (!r.ok) throw new Error(`wa-activity ${r.status}`);
  return r.json();
}

async function handle(body) { const events = parse(body); return events.length ? post({ events }) : null; }

// everyone Nadav silenced in the bot's own list, on start and every hour
async function syncQuiet() { const quiet = require("./arbox-monitor").locallySilenced().map((p) => p.phone); return quiet.length ? post({ quiet }) : null; }
function start() {
  const go = () => syncQuiet().catch((e) => console.error("[league-activity] quiet", e.message));
  setTimeout(go, 20000); setInterval(go, 3600 * 1000);
}

module.exports = { parse, handle, syncQuiet, start, STOP };
