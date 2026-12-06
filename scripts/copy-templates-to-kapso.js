// 6/12/2026 - moving the number from 360dialog to Kapso. Meta gives the number a NEW WhatsApp Business
// Account on the move, and templates do not travel with it: every approved template must be submitted again.
// This copies every APPROVED template from 360dialog (name, category, language, components - exactly as Meta
// approved them) to the Kapso WABA. AUTHENTICATION templates are skipped: the league server submits its own
// login-code template (POST /api/admin/wa-provider/submit-all), its shape is Meta-generated.
//
// Dry run by default - prints what it would submit. Add --go to really submit.
//   node -r dotenv/config scripts/copy-templates-to-kapso.js            (needs D360_API_KEY, KAPSO_API_KEY, KAPSO_WABA_ID)
//   node -r dotenv/config scripts/copy-templates-to-kapso.js --go
// Already-existing names on Kapso are skipped, so running it twice is safe.
const GO = process.argv.includes("--go");
const { D360_API_KEY, KAPSO_API_KEY, KAPSO_WABA_ID } = process.env;
if (!D360_API_KEY || !KAPSO_API_KEY || !KAPSO_WABA_ID) {
  console.error("חסר אחד מ: D360_API_KEY, KAPSO_API_KEY, KAPSO_WABA_ID");
  process.exit(1);
}
const KAPSO = `https://api.kapso.ai/meta/whatsapp/v24.0/${KAPSO_WABA_ID}/message_templates`;
const kapsoHeaders = { "Content-Type": "application/json", "X-API-Key": KAPSO_API_KEY };

// only the fields Meta's create-template call accepts
const KEEP = ["type", "format", "text", "example", "buttons", "add_security_recommendation", "code_expiration_minutes"];
const clean = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => KEEP.includes(k)));

(async () => {
  const src = await (await fetch("https://waba-v2.360dialog.io/v1/configs/templates?limit=500", { headers: { "D360-API-KEY": D360_API_KEY } })).json();
  const approved = (src.waba_templates || []).filter((t) => String(t.status).toLowerCase() === "approved");
  const existingRes = await (await fetch(`${KAPSO}?limit=500`, { headers: kapsoHeaders })).json();
  const existing = new Set((existingRes.data || []).map((t) => `${t.name}|${t.language}`));
  console.log(`360dialog: ${approved.length} תבניות מאושרות · Kapso: ${existing.size} קיימות · ${GO ? "מגיש באמת" : "בדיקה בלבד (בלי --go)"}`);

  const out = { submitted: [], skipped: [], failed: [] };
  for (const t of approved) {
    const key = `${t.name}|${t.language}`;
    if (String(t.category).toUpperCase() === "AUTHENTICATION") { out.skipped.push(`${t.name} (auth - השרת מגיש)`); continue; }
    if (existing.has(key)) { out.skipped.push(`${t.name} (כבר קיימת)`); continue; }
    const body = { name: t.name, category: String(t.category).toUpperCase(), language: t.language, components: (t.components || []).map(clean) };
    if (!GO) { out.submitted.push(t.name); continue; }
    const r = await fetch(KAPSO, { method: "POST", headers: kapsoHeaders, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) out.submitted.push(`${t.name} -> ${j.status || "submitted"}`);
    else out.failed.push(`${t.name}: ${r.status} ${JSON.stringify(j.error || j).slice(0, 200)}`);
    await new Promise((res) => setTimeout(res, 400)); // gentle on Meta's template rate limit
  }
  console.log(`\n${GO ? "הוגשו" : "יוגשו"} (${out.submitted.length}):\n  ` + out.submitted.join("\n  "));
  console.log(`\nדולגו (${out.skipped.length}):\n  ` + out.skipped.join("\n  "));
  if (out.failed.length) console.log(`\nנכשלו (${out.failed.length}):\n  ` + out.failed.join("\n  "));
})().catch((e) => { console.error(e); process.exit(1); });
