// utils/errorTracker.js is byte-identical in the SSO, authenticator,
// dashboard and MCP backends. Compared with each sibling checked out next to
// this repo; skipped where none is.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The repository names, and the short names worktrees check them out under.
const REPOS = ['touchque-sso-backend', 'touchque-authenticator-backend', 'touchque-dashboard-backend', 'touchque-mcp-server', 'sso', 'auth', 'dashbe', 'mcp'];
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const own = hash(path.join(__dirname, 'errorTracker.js'));
const siblings = REPOS.map((r) => path.resolve(__dirname, '../..', r, 'utils/errorTracker.js'))
  .filter((f) => f !== path.join(__dirname, 'errorTracker.js') && fs.existsSync(f));

test('the error tracker is the same file in every backend', { skip: !siblings.length }, () => {
  for (const f of siblings) assert.deepStrictEqual({ file: f, hash: hash(f) }, { file: f, hash: own });
});

// The browser trackers (the dashboard, the SSO portal and the staff panel)
// mask the same field names and the same Device risk ids as this one: those
// rules are compared, line for line, with each copy checked out next to this
// repo; skipped where none is.
const BROWSER = ['touchque-authenticator-dashboard', 'touchque-sso-portal', 'touchque-staff-panel', 'dashboard', 'portal', 'staff']
  .map((r) => path.resolve(__dirname, '../..', r, 'src/errors/errorTracker.js')).filter((f) => fs.existsSync(f));
const RULES = ['SECRET_WORD', 'SECRET_END', 'DEVICE_RISK_ID'];
const rules = (file) => {
  const text = fs.readFileSync(file, 'utf8');
  return RULES.map((name) => (text.match(new RegExp(`^const ${name} = .+;$`, 'm')) || [null])[0]);
};

test('the browser trackers mask the same field names and Device risk ids', { skip: !BROWSER.length }, () => {
  const mine = rules(path.join(__dirname, 'errorTracker.js'));
  assert.ok(mine.every(Boolean));
  for (const f of BROWSER) assert.deepStrictEqual({ file: f, rules: rules(f) }, { file: f, rules: mine });
});
