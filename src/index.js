// Before anything reads a clock.
//
// Render runs in UTC, and every "send this at nine in the morning" in the code
// means the gym's morning, not Greenwich's. Three hours out, that made the
// same-day trial reminder arrive at noon for a workout that started at seven -
// a reminder for a session that had finished five hours earlier - and put the
// evening attendance report at midnight.
//
// Set here, at the top of the entry point, because it has to be in place before
// any module computes a date at load time.
process.env.TZ = process.env.TZ || "Asia/Jerusalem";

require("dotenv").config();
const express = require("express");
const whatsapp = require("./whatsapp");
const ai = require("./ai");
const store = require("./store");
const arboxMonitor = require("./arbox-monitor");
const adminPanel = require("./admin");

const RESET_COMMANDS = ["איפוס שיחה", "אפס שיחה", "תאפס שיחה", "reset chat"];
const ADMIN_PHONE = process.env.ADMIN_PHONE;
const UPDATE_PREFIX = "עדכון:";
const SHOW_UPDATES_COMMANDS = ["הצג עדכונים", "מה יש בזיכרון"];

const app = express();
// Coexistence syncs up to 6 months of chat history through the webhook, and
// those payloads blow past body-parser's 100kb default - we were dropping them
// with PayloadTooLargeError.
app.use(express.json({ limit: "10mb" }));

app.get("/health", (req, res) => res.json({ ok: true }));

app.use("/admin", adminPanel);

// Meta calls this once to verify the webhook URL you register.
// Which switches are actually on, in the running process. Environment
// variables set in the Render dashboard cannot be read from anywhere else, so
// without this every "did the toggle take effect?" question turns into guesswork
// and screenshots. Booleans and one date only - no secrets.

// Every word that reaches a customer from the conversation path goes through
// here, and here it is queued rather than sent. Nadav approves it in the panel.
// Kept as one function so there is a single place to look when asking "can
// anything get out without him" - the answer has to be checkable, not remembered.
function queueReply(to, body, incomingText) {
  // Answering people in chat is a switch of its own, like every automation.
  if (!arboxMonitor.automationOn("תשובה בשיחה")) {
    console.log(`Chat replies are off - not queueing a reply to ${to}.`);
    return;
  }
  require("./outbox").propose({
    to,
    kind: "text",
    body,
    automation: "תשובה בשיחה",
    personName: to,
    incoming: incomingText || "",
  });
  console.log(`Reply to ${to} queued for approval, not sent.`);
}

// The league server's nightly backup takes this bot's disk along (30/12). Guarded by the key both sides already hold.
app.get("/backup-data", (req, res) => {
  const crypto = require("crypto"), fs = require("fs"), path = require("path");
  const got = Buffer.from(String(req.get("x-bot-key") || "")), mine = Buffer.from(String(process.env.D360_API_KEY || ""));
  if (!mine.length || got.length !== mine.length || !crypto.timingSafeEqual(got, mine)) return res.status(401).json({ error: "unauthorized" });
  const files = {};
  for (const f of fs.readdirSync(store.dataDir)) {
    const p = path.join(store.dataDir, f);
    if (/\.json$/.test(f) && fs.statSync(p).isFile()) files[f] = fs.readFileSync(p, "utf8");
  }
  res.set("Cache-Control", "no-store").json({ files });
});

app.get("/status", (req, res) => {
  const override = process.env.ENABLE_CUSTOMER_AUTOMATIONS;
  res.json({
    autoReply: process.env.ENABLE_AUTO_REPLY === "true",
    customerAutomations: {
      envOverride: override === undefined ? null : override,
      storedSetting: !!store.getSettings().customerAutomationsEnabled,
      // HARD_STOP in arbox-monitor beats every other switch, so it has to be
      // part of "effective" here too - reporting true while the code refuses to
      // send is exactly the kind of mismatch that caused trouble already.
      hardStop: Boolean(arboxMonitor.HARD_STOP_ACTIVE),
      effective: arboxMonitor.HARD_STOP_ACTIVE
        ? false
        : override === "false"
          ? false
          : override === "true"
            ? true
            : !!store.getSettings().customerAutomationsEnabled,
    },
    automationsStartFrom: process.env.AUTOMATIONS_START_DATE || "built-in default",
    // Which automations are on, and which send without waiting. Reading this
    // off the rendered dashboard meant parsing HTML and guessing; a wrong guess
    // about whether something is armed is exactly the guess not to get wrong.
    automations: {
      enabled: store.getSettings().enabledAutomations || [],
      sendWithoutApproval: store.getSettings().autoApproveAutomations || [],
    },
    // The fuse underneath everything: how many messages have actually left in
    // the last hour and day, and whether it has cut the power.
    fuse: require("./fuse").status(),
    // What actually reached a phone, as WhatsApp reports it back.
    delivery: (store.getArboxState().deliveryStatus || []).slice(-40),
    // What the queue has done recently, not just how much is in it. Twice now
    // the queue has jumped and the only way to find out why was to look at it
    // before deciding what to do - and the safe thing to do is clear it, which
    // destroys the evidence. Kept so both are possible.
    outboxRecent: require("./outbox").history(60).map((i) => ({
      at: i.proposedAt,
      status: i.status,
      automation: i.automation,
      to: i.to,
      name: i.personName,
    })),
    // Every decision and every failure, newest first - including the ones that
    // led to no message at all, which are the ones worth reading.
    events: require("./events").recent(60),
    // How many messages are waiting for Nadav. Nothing here has been sent.
    awaitingApproval: require("./outbox").counts(),
    shadowMode: require("./whatsapp").shadowMode(),
    // What the monitor currently believes each lead's status is. Without seeing
    // this there is no way to tell a "nothing changed" from a bug.
    leadStatusSnapshot: store.getArboxState().leadStatusSnapshot || null,
    notifiedLeadKeys: (store.getArboxState().notifiedLeadNoResponseKeys || []).length,
    monitorLastRun: arboxMonitor.lastRun,
    // Exactly what was sent, to whom, and when. Without this, "who got four
    // messages and why" can only be guessed at from the outside.
    sentTemplateLog: store.getArboxState().sentTemplateLog || {},
    // Where state is written, and whether that path survived the last restart.
    dataDir: store.dataDir,
    dataDirIsPersistent: store.dataDir === "/var/data" || Boolean(process.env.DATA_DIR),
    stateKeys: Object.keys(store.getArboxState()),
    weeklySummary: {
      lastRun: store.getArboxState().lastAttendanceTrendCheckDate || null,
    },
    sendsVia: require("./whatsapp").provider(),
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || null,
    arboxConfigured: Boolean(process.env.ARBOX_API_KEY),
  });
});

app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// Meta posts incoming messages / status updates here.
app.post("/webhook", async (req, res) => {
  // Ack immediately - Meta retries aggressively if this is slow or non-2xx.
  res.sendStatus(200);

  let incoming;
  try {
    const statuses = req.body?.entry?.[0]?.changes?.[0]?.value?.statuses;
    if (statuses) {
      for (const s of statuses) {
        console.log(
          `Message status: id=${s.id} status=${s.status} to=${s.recipient_id}` +
            (s.errors ? ` errors=${JSON.stringify(s.errors)}` : "")
        );
      }
      // Kept, not just logged. WhatsApp accepting a message means only that it
      // took it; whether it reached the phone arrives later, here. Without this
      // the honest answer to "did they get it?" was a shrug - the send log said
      // sent, and sent is not delivered. Now the answer is a fact.
      const state = store.getArboxState();
      const recent = (state.deliveryStatus || []).concat(
        statuses.map((s) => ({
          at: new Date().toISOString(),
          to: s.recipient_id,
          // Without the id a report cannot be tied to the message it is about,
          // so "did that one arrive?" stays unanswerable even with the reports
          // in hand.
          id: s.id,
          status: s.status,
          error: s.errors ? s.errors.map((e) => e.title || e.message).join("; ") : null,
        }))
      );
      store.setArboxState({ ...state, deliveryStatus: recent.slice(-200) });
      // and for good, per message and per phone (src/delivery.js)
      for (const s of statuses) {
        try { require("./delivery").recordStatus(s); } catch (e) { console.error("delivery log failed:", e.message); }
      }
    }

    // A message from a Click-to-WhatsApp ad is a lead: into the CRM whatever the reply switches say
    // (src/adLeads.js). Not awaited - the rest of the webhook must not wait on the league server.
    require("./adLeads").handle(req.body).catch((e) => console.error("[ad-lead]", e.message));

    // who answered / who was written to, for the retention messages (src/leagueActivity.js). Not awaited.
    require("./leagueActivity").handle(req.body).catch((e) => console.error("[league-activity]", e.message));

    incoming = whatsapp.extractIncomingText(req.body);
    if (!incoming) return; // status update or other non-message event

    // Second safety gate, alongside ENABLE_CUSTOMER_AUTOMATIONS: while the bot's
    // answers are still being tuned, log what people send but stay silent. Only
    // the literal string "true" opens it - anything else keeps the bot quiet.
    if (process.env.ENABLE_AUTO_REPLY !== "true") {
      console.log(
        `Auto-reply OFF - not answering ${incoming.from}: ` +
          (incoming.unsupported ? "(non-text message)" : JSON.stringify(incoming.text))
      );
      return;
    }

    // Deliberately NOT marking the message read.
    //
    // This number is shared: the API and Nadav's own WhatsApp Business app are
    // both looking at the same inbox. Marking a message read here cleared it on
    // his phone too - the notification appeared and the unread badge vanished in
    // the same instant, so customers' messages went by without him seeing them.
    // The only thing it bought was a blue tick for the sender.

    if (incoming.unsupported) {
      queueReply(incoming.from, "כרגע אני תומך רק בהודעות טקסט. אפשר לכתוב לי מה תרצה?", "(הודעה שאינה טקסט)");
      return;
    }

    if (RESET_COMMANDS.includes(incoming.text.trim())) {
      store.resetConversation(incoming.from);
      queueReply(incoming.from, "השיחה אופסה, מתחילים מאפס 🙏", incoming.text);
      return;
    }

    const isAdmin = ADMIN_PHONE && incoming.from === ADMIN_PHONE;
    const trimmedText = incoming.text.trim();

    if (isAdmin && trimmedText.startsWith(UPDATE_PREFIX)) {
      const noteText = trimmedText.slice(UPDATE_PREFIX.length).trim();
      if (noteText) {
        store.addAdminNote(noteText);
        await whatsapp.sendText(incoming.from, `נשמר ✅ הבוט כבר יודע את זה מההודעה הבאה:\n"${noteText}"`);
      } else {
        await whatsapp.sendText(incoming.from, 'כתוב את העדכון אחרי "עדכון:", למשל: עדכון: יש עכשיו מבצע 175 שקל לחודש ראשון');
      }
      return;
    }

    if (isAdmin && SHOW_UPDATES_COMMANDS.includes(trimmedText)) {
      const notes = store.getAdminNotes();
      const list = notes.length
        ? notes.map((n, i) => `${i + 1}. ${n.text}`).join("\n")
        : "אין עדיין עדכונים שמורים.";
      await whatsapp.sendText(incoming.from, list);
      return;
    }

    const reply = await ai.handleIncomingMessage(incoming.from, incoming.text, isAdmin);

    // Nadav writing to his own bot gets answered directly - he is talking to a
    // tool, not being marketed at, and asking him to approve his own answers
    // would be absurd.
    if (isAdmin) {
      await whatsapp.sendText(incoming.from, reply);
      return;
    }

    // Everyone else's answer goes into the same queue as everything else.
    //
    // This was the one way a message could still reach a customer without Nadav
    // seeing it first: the automations were routed through approval, but the
    // conversational bot answered on its own, immediately, straight from the
    // webhook. One unguarded path is the same as none, so it goes through the
    // queue with the customer's own question attached - an answer can only be
    // judged against what was asked.
    //
    // Once the answers have proved themselves this can be relaxed. Until then
    // the rule is the rule, with no exception anywhere in the code.
    // Through queueReply, not straight to the queue. This call was written first
    // and queueReply added afterwards for the smaller replies, which left two
    // paths where there should be one - and only the newer of them checked
    // whether answering in chat was switched on at all. Reconnecting the webhook
    // then poured four hundred and thirty-one replies into the queue from an
    // automation that was off, because this line never asked.
    queueReply(incoming.from, reply, incoming.text);
  } catch (err) {
    console.error("Error handling webhook event:", err);
    // Never leave the customer hanging with silence - always send something back,
    // even when the AI call itself failed (network glitch, rate limit, etc).
    if (incoming?.from) {
      // Queued rather than sent, like every other word that reaches a customer.
      // Silence while Nadav looks is better than a message he never agreed to.
      queueReply(incoming.from, "רגע קטן של תקלה טכנית מהצד שלי, סליחה 🙏 תוכל לכתוב שוב את מה שרצית?", incoming.text || "");
    }
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`WhatsApp bot listening on port ${port}`));
// WhatsApp-ad leads: the delayed hello, only to someone nobody wrote back to (src/adLeads.js)
require("./adLeads").start();
require("./leagueActivity").start();

// Lead messages on (13/12): Nadav asked for the lead messages on,
// and only those - nothing to members. Applied once per disk (the marker below),
// so a later switch in the panel is never undone by a deploy.
//   on:  "ליד חדש", "שינוי סטטוס ליד", both sent without approval
//   off: every member-facing automation
//   kept as they were: "תשובה בשיחה" (queues for approval only) and "עדכון למאמן" (coaches)
// Turning one on re-arms its silent first run, so no backlog goes out.
if (!store.getSettings().leadAutomationsAppliedAt) {
  const LEADS = ["ליד חדש", "שינוי סטטוס ליד"];
  const KEEP = ["תשובה בשיחה", "עדכון למאמן"];
  const before = store.getSettings().enabledAutomations || [];
  const next = before.filter((n) => KEEP.includes(n));
  for (const n of LEADS) {
    next.push(n);
    if (!before.includes(n)) arboxMonitor.armSilentRun(n);
  }
  store.setSetting("enabledAutomations", next);
  const auto = store.getSettings().autoApproveAutomations || [];
  store.setSetting("autoApproveAutomations", auto.filter((n) => LEADS.includes(n) || KEEP.includes(n)).concat(LEADS.filter((n) => !auto.includes(n))));
  store.setSetting("leadAutomationsAppliedAt", new Date().toISOString());
  console.log(`Lead automations applied. Was on: [${before.join(", ")}]. Now on: [${next.join(", ")}]. Sent without approval: [${store.getSettings().autoApproveAutomations.join(", ")}]. Panel do-not-send list: ${arboxMonitor.locallySilenced().length} people.`);
}

// 13/12, Nadav: the WhatsApp-ad hello back on, as it was before the block above
// switched it off (on, sent without approval). Once per disk, like the block above.
if (!store.getSettings().adLeadHelloRestoredAt) {
  const AD = "פנייה ממודעת וואטסאפ";
  const en = store.getSettings().enabledAutomations || [];
  if (!en.includes(AD)) store.setSetting("enabledAutomations", en.concat(AD));
  const au = store.getSettings().autoApproveAutomations || [];
  if (!au.includes(AD)) store.setSetting("autoApproveAutomations", au.concat(AD));
  store.setSetting("adLeadHelloRestoredAt", new Date().toISOString());
  console.log(`Ad-lead hello restored. Now on: [${store.getSettings().enabledAutomations.join(", ")}]. Sent without approval: [${store.getSettings().autoApproveAutomations.join(", ")}].`);
}

// 13/12, Nadav marked a lead lost and expected the goodbye: "ליד אבוד" on, sent
// without approval like the status change. Once per disk. Its first run is silent,
// so leads already marked lost before this boot get nothing.
if (!store.getSettings().lostLeadOnAt) {
  const LOST = "ליד אבוד";
  const en = store.getSettings().enabledAutomations || [];
  if (!en.includes(LOST)) {
    store.setSetting("enabledAutomations", en.concat(LOST));
    arboxMonitor.armSilentRun(LOST);
  }
  const au = store.getSettings().autoApproveAutomations || [];
  if (!au.includes(LOST)) store.setSetting("autoApproveAutomations", au.concat(LOST));
  store.setSetting("lostLeadOnAt", new Date().toISOString());
  console.log(`Lost-lead goodbye on. Now on: [${store.getSettings().enabledAutomations.join(", ")}]. Sent without approval: [${store.getSettings().autoApproveAutomations.join(", ")}].`);
}

// 13/12, Nadav asked by name: Yael (status "ללא מענה 2" since 6/12) gets that stage's
// message now. One message, one person, once per disk. Nobody else.
if (!store.getSettings().yaelStage2SentAt) {
  store.setSetting("yaelStage2SentAt", new Date().toISOString());
  const r = arboxMonitor.queueMessage("972543114965", "lead_no_response_2_v2", ["יעל"], { deliberate: true });
  console.log(`Yael stage-2 message: ${r ? "queued" : "not queued (a guard stopped it)"}.`);
}

// 13/12 diagnostic, read-only, sends nothing: Nadav moved מיכל, פרי and עידית and the status job saw no move.
// Logs what the bot can see of them so the cause is a fact, not a guess. Runs once per disk.
async function diagnoseMissedStatusMovesOnce() {
  if (store.getSettings().statusDiag1At) return;
  try {
    const a = require("./arbox");
    const all = await a.getAllLostLeads().then(async (lost) => ({ lost, inProcess: (await a.getReport("leadsInProcessReport")).data || [] }));
    const snap = store.getArboxState().leadStatusSnapshot || {};
    const rows = [...all.inProcess.map((l) => ({ ...l, list: "בתהליך" })), ...all.lost.map((l) => ({ ...l, list: "אבוד" }))];
    const byStatus = {};
    for (const l of all.inProcess) byStatus[l.lead_status] = (byStatus[l.lead_status] || 0) + 1;
    console.log(`Status diag: in-process ${all.inProcess.length}, lost ${all.lost.length}, snapshot ${Object.keys(snap).length}. Statuses: ${JSON.stringify(byStatus)}`);
    const hits = rows.filter((l) => /מיכל|פרי|עידית/.test(Object.values(l).filter((v) => typeof v === "string").join(" ")));
    for (const l of hits) {
      console.log(`Status diag: ${l.first_name || ""} ${l.last_name || ""} | list=${l.list} | status=${l.lead_status} | snapshot=${snap[l.user_id]} | phone=${l.phone ? "…" + String(l.phone).slice(-4) : "none"} | keys=${Object.keys(l).join(",")}`);
    }
    if (!hits.length) console.log("Status diag: none of מיכל/פרי/עידית is in what the bot reads.");
    store.setSetting("statusDiag1At", new Date().toISOString());
  } catch (e) {
    console.log(`Status diag failed: ${e.message.slice(0, 80)}`);
  }
}

// 13/12: Nadav asked to send Revital (marked lost while "ליד אבוד" was still off) the lost-lead goodbye.
// Runs once per disk, only after the start-up rehearsal is over (the rehearsal swallows anything queued
// while it runs). Sends only if exactly one lost lead matches her name.
async function sendRevitalGoodbyeOnce() {
  if (store.getSettings().revitalGoodbye2At) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const lost = await require("./arbox").getAllLostLeads();
      const hits = lost.filter((l) => /רויטל|revital/i.test(Object.values(l).filter((v) => typeof v === "string").join(" ")));
      store.setSetting("revitalGoodbye2At", new Date().toISOString());
      if (hits.length !== 1 || !hits[0].phone) {
        console.log(`Revital goodbye: not sent, ${hits.length} matches among lost leads.`);
        return;
      }
      const r = arboxMonitor.queueMessage(hits[0].phone.replace(/\D/g, ""), "lost_lead_goodbye_v2", ["רויטל"], { deliberate: true });
      console.log(`Revital goodbye (after rehearsal): ${r ? "queued" : "not queued (a guard stopped it)"}.`);
      return;
    } catch (e) {
      console.log(`Revital goodbye: lookup failed (${e.message.slice(0, 60)}), try ${attempt}/3.`);
      await new Promise((res) => setTimeout(res, 20000));
    }
  }
}

// SEED_AUTOMATIONS=true marks everything currently outstanding as already
// handled - silently, sending nothing - so that switching automations on does
// not fire a month of backlog at once. Set it for one deploy, then remove it.
// A rehearsal before the automations are allowed to do anything.
//
// This runs on every start, which means after every deploy - the exact moment
// the risk exists. It runs the real checks against the real database, counts
// what they intend to send, and looks at the number before anybody is contacted.
// On the morning a widened query wrote to 46 people, that number would have read
// 46 on a system whose normal day is two or three, and this would have refused
// to arm rather than sending them.
//
// A rehearsal that cannot run is not permission to proceed: it disarms too.
function startAfterRehearsal() {
  require("./canary")
    .rehearseAndArm()
    .catch((e) => console.error("Canary error:", e.message))
    .finally(() => {
      arboxMonitor.startMonitoring();
      sendRevitalGoodbyeOnce().catch((e) => console.error("Revital goodbye error:", e.message));
      diagnoseMissedStatusMovesOnce();
    });
}

if (process.env.SEED_AUTOMATIONS === "true") {
  console.log("SEED_AUTOMATIONS is set - marking the existing backlog as handled before monitoring starts.");
  require("./seed-automations")
    .seedAutomations()
    .catch((e) => console.error("Seeding failed:", e.message))
    .finally(startAfterRehearsal);
} else {
  startAfterRehearsal();
}
