// node test/adLeads.test.js - the Click-to-WhatsApp lead path, with no network and nothing sent.
const os = require("os"), path = require("path"), fs = require("fs");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "adleads-"));
const assert = require("assert");
const ad = require("../src/adLeads");

const body = (msg, contacts) => ({ entry: [{ changes: [{ value: { contacts, messages: [msg] } }] }] });
const T0 = "2026-12-07T08:00:00.000Z"; // 10:00 in Israel
const fromAd = (id, phone) => body(
  { from: phone, id, timestamp: String(Date.parse(T0) / 1000), type: "text", text: { body: "היי, אפשר פרטים?" },
    referral: { source_type: "ad", source_id: "120250608786230474", headline: "TIKTAK", ctwa_clid: "abc" } },
  [{ wa_id: phone, profile: { name: "דנה כהן" } }]
);
const plain = body({ from: "972541234567", id: "wamid.X2", timestamp: "1796551200", type: "text", text: { body: "שלום" } }, []);

assert.strictEqual(ad.parse(plain), null);
assert.strictEqual(ad.parse({ entry: [{ changes: [{ value: { statuses: [{}] } }] }] }), null);
const l = ad.parse(fromAd("wamid.X1", "972541234567"));
assert.strictEqual(l.phone, "972541234567");
assert.strictEqual(l.name, "דנה כהן");
assert.strictEqual(l.at, T0);

assert.ok(ad.hello("דנה כהן").startsWith("היי דנה 👋"));
assert.ok(ad.hello("🔥🔥").startsWith("היי 👋"));

(async () => {
  let sent = null;
  const fakeFetch = async (url, opts) => { sent = { url, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ ok: true }) }; };
  const out = await ad.handle(fromAd("wamid.X1", "972541234567"), { fetch: fakeFetch });
  assert.strictEqual(sent.body.lead_id, "wa-wamid.X1");
  assert.strictEqual(sent.body.phone_number, "+972541234567");
  assert.strictEqual(sent.body.source, "וואטסאפ");
  assert.strictEqual(out.waiting, true);
  await ad.handle(fromAd("wamid.X3", "972549990000"), { fetch: fakeFetch });
  sent = null;
  // 9/12: a plain message (no ad) - someone the bot already knows, or a member, is not a lead
  assert.strictEqual(await ad.handle(plain, { fetch: fakeFetch, seenBefore: () => true, memberPhones: async () => new Set() }), null);
  assert.strictEqual(await ad.handle(plain, { fetch: fakeFetch, seenBefore: () => false, memberPhones: async () => new Set(["541234567"]) }), null);
  assert.strictEqual(await ad.handle(plain, { fetch: fakeFetch, seenBefore: () => false, memberPhones: async () => { throw new Error("down"); } }), null);
  assert.strictEqual(sent, null);
  // ... someone new is a lead, source וואטסאפ, no delayed hello
  const d = await ad.handle(plain, { fetch: fakeFetch, seenBefore: () => false, memberPhones: async () => new Set(["549990000"]) });
  assert.strictEqual(d.direct, true);
  assert.strictEqual(sent.body.lead_id, "wa-direct-wamid.X2");
  assert.strictEqual(sent.body.source, "וואטסאפ");
  assert.strictEqual(sent.body.form_name, "וואטסאפ - פנייה ישירה");
  sent = null;

  // Nadav answered 972541234567 from his phone 5 minutes in; 972549990000 heard nothing
  const delivery = { forPhone: (p) => (String(p).endsWith("541234567") ? [{ at: "2026-12-07T08:05:00.000Z" }, { at: "2026-12-01T08:00:00.000Z" }] : [{ at: "2026-12-01T08:00:00.000Z" }]) };
  const proposed = [];
  const run = (iso, on = true) => ad.tick({ now: new Date(iso), delivery, on: () => on, propose: (x) => proposed.push(x) });

  // 10 minutes in: the answered one is dropped, the other still waits
  assert.deepStrictEqual(run("2026-12-07T08:10:00.000Z"), [["972541234567", "answered"]]);
  assert.strictEqual(proposed.length, 0);
  // 16 minutes in: hello to the one nobody answered
  assert.deepStrictEqual(run("2026-12-07T08:16:00.000Z"), [["972549990000", "hello"]]);
  assert.strictEqual(proposed.length, 1);
  assert.strictEqual(proposed[0].to, "972549990000");
  assert.ok(proposed[0].body.startsWith("היי דנה"));
  // nothing left; a second pass does nothing
  assert.deepStrictEqual(run("2026-12-07T08:30:00.000Z"), []);

  // a lead at night waits for the morning; switch off = nobody written to
  await ad.handle(body({ from: "972548880000", id: "n1", timestamp: String(Date.parse("2026-12-07T21:00:00Z") / 1000), type: "text", text: { body: "x" }, referral: { source_type: "ad" } }, []), { fetch: fakeFetch });
  assert.deepStrictEqual(run("2026-12-07T21:30:00.000Z"), []);              // 23:30 Israel - quiet
  assert.deepStrictEqual(run("2026-12-08T06:30:00.000Z", false), [["972548880000", "off"]]); // 08:30, switch off
  assert.strictEqual(proposed.length, 1);
  console.log("adLeads: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
