const test = require("node:test"), assert = require("node:assert"), os = require("node:os"), path = require("node:path"), fs = require("node:fs");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bot-wd-"));
const store = require("../src/store"), wd = require("../src/watchdog");
test("a short restart is not reported, a lasting failure is", () => {
  store.getSettings = () => ({ enabledAutomations: ["ליד חדש"] });
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const at = (min) => wd.silentAutomations({ lastRun: { "ליד חדש": { ok: false, error: "502", at: ago(0), failingSince: ago(min) } } }).length;
  assert.equal(at(1), 0); assert.equal(at(6), 1);
});
