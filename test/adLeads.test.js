// node test/adLeads.test.js - the Click-to-WhatsApp lead path, with no network and nothing sent.
const assert = require("assert");
const ad = require("../src/adLeads");

const body = (msg, contacts) => ({ entry: [{ changes: [{ value: { contacts, messages: [msg] } }] }] });
const fromAd = body(
  { from: "972541234567", id: "wamid.X1", timestamp: "1796551200", type: "text", text: { body: "היי, אפשר פרטים?" },
    referral: { source_type: "ad", source_id: "120250608786230474", headline: "TIKTAK", ctwa_clid: "abc" } },
  [{ wa_id: "972541234567", profile: { name: "דנה כהן" } }]
);
const plain = body({ from: "972541234567", id: "wamid.X2", timestamp: "1796551200", type: "text", text: { body: "שלום" } }, []);

// only an ad message is a lead
assert.strictEqual(ad.parse(plain), null);
assert.strictEqual(ad.parse({ entry: [{ changes: [{ value: { statuses: [{}] } }] }] }), null);
const l = ad.parse(fromAd);
assert.strictEqual(l.phone, "972541234567");
assert.strictEqual(l.name, "דנה כהן");
assert.strictEqual(l.adId, "120250608786230474");
assert.strictEqual(l.text, "היי, אפשר פרטים?");

// greeting: a real first name only
assert.ok(ad.hello("דנה כהן").startsWith("היי דנה 👋"));
assert.ok(ad.hello("🔥🔥").startsWith("היי 👋"));
assert.ok(ad.hello("").startsWith("היי 👋"));

(async () => {
  // the CRM post: right URL, lead_id from the message id, +phone; the hello stays off (switch not on)
  let sent = null;
  const fakeFetch = async (url, opts) => { sent = { url, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ ok: true }) }; };
  const out = await ad.handle(fromAd, { fetch: fakeFetch });
  assert.ok(sent.url.includes("/api/hooks/meta-lead/"));
  assert.strictEqual(sent.body.lead_id, "wa-wamid.X1");
  assert.strictEqual(sent.body.phone_number, "+972541234567");
  assert.strictEqual(sent.body.full_name, "דנה כהן");
  assert.ok(sent.body.form_name.startsWith("וואטסאפ - מודעה"));
  assert.strictEqual(out.queued, false);
  sent = null;
  assert.strictEqual(await ad.handle(plain, { fetch: fakeFetch }), null);
  assert.strictEqual(sent, null);
  console.log("adLeads: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
