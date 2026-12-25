// utils/errorTracker.js gives the package's client Touchque's settings. The client itself is tested in the package.
const test = require("node:test");
const assert = require("node:assert");

const NAMES = ["TQ_RELEASE", "TQ_IMAGE_TAG", "TQ_HOST_NAME", "TQ_ROLE"];
const was = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

/** The tracker as a new process with these container settings loads it. */
function load(env = {}) {
  for (const n of NAMES) if (env[n] === undefined) delete process.env[n]; else process.env[n] = env[n];
  for (const file of Object.keys(require.cache)) if (/@touchque[\\/]errors|errorTracker\.js$/.test(file)) delete require.cache[file];
  return require("./errorTracker");
}
test.afterEach(() => { for (const n of NAMES) if (was[n] === undefined) delete process.env[n]; else process.env[n] = was[n]; });

test("events name the container's release and machine", () => {
  assert.deepEqual(load({ TQ_IMAGE_TAG: "8f80cce188", TQ_HOST_NAME: "app-b" }).processInfo(), { host: "app-b", release: "8f80cce188" });
  assert.equal(load({ TQ_RELEASE: "r2", TQ_IMAGE_TAG: "8f80cce188" }).processInfo().release, "r2");
});

test("Touchque's keys and ids are masked; a decision's short code stays readable", () => {
  const tracker = load();
  assert.doesNotMatch(tracker.maskString("key tq_0123456789abcdef and dre_0123456789ab"), /0123456789/);
  assert.deepEqual(tracker.maskValue({ caseCode: "K7P-2QX" }), { caseCode: "K7P-2QX" });
  assert.match(tracker.formatCode(tracker.newCode()), /^[A-HJ-NP-Z2-9]{3}(-[A-HJ-NP-Z2-9]{3}){2}$/);
});
