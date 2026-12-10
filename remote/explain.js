// Plain answers for touchque_explain_case. An error code (7K2-P9Q-XMA) or a
// case code (K7P-2QX) becomes a few lines: the code, the product, when, what
// happened and what to change, in the words the dashboard's dialogs use.
// They are made from the organisation's view only (the dashboard backend's
// GET /v1/errors/:code and GET /v1/cases/:code): never a stack, a host or the
// name of a service inside Touchque.

const errorTracker = require("../utils/errorTracker");

const SUPPORT = "Touchque support (support.touchque.com)";

// The product an error happened in, named as the dashboard names it; an event
// without one is named by the part of Touchque that filed it.
const PRODUCTS = {
  sso: "SSO", staff_panel: "Staff panel", two_factor_api: "2FA API", touchque_login: "Touchque Login", device_risk: "Device risk",
  mobile_sdk: "Mobile SDK", ai_agents: "AI agents", mcp: "MCP", dashboard: "Dashboard", risk_engine: "Risk engine",
};
const SERVICES = {
  sso: "Touchque sign-in", portal: "Touchque sign-in", dashboard: "Dashboard", "dash-be": "Dashboard",
  auth: "2FA API", "device-risk": "Device risk", engine: "Risk check", mcp: "Touchque MCP", staff: "Touchque",
};

// An approval decision's outcome and the check that decided it, as the dashboard's case dialog names them.
const OUTCOMES = {
  allow: "Allowed", step_up: "Number matching", step_up_waived: "Number matching waived", passkey: "Passkey required",
  deny: "Denied", unavailable: "Unavailable", prompt: "Phone asked", silent: "Silent (phone not asked)",
};
const CHECKS = {
  risk_engine: "Risk engine", geo_policy: "Country rule", access_policy: "Access rule", push_decision: "Approval decision",
  silent_sign_in: "Silent sign-in", workspace_gates: "Workspace settings", freeze: "Approvals paused",
  recovery_probation: "Recovery probation", vishing_shield: "Vishing Shield", phone_state: "Phone's approval keys",
  push_limit: "Request limit", silent_check: "Silent sign-in check", company_policy: "Your policy",
};
// "Would have passed with …": the change that would have avoided the outcome.
const PASS_LEAD = {
  deny: "Would have passed", step_up: "Would not have asked for number matching", passkey: "Would not have required a passkey",
  prompt: "Would not have asked the phone", unavailable: "Would have been decided",
};

const STUB = "This code was given during a burst of the same error: Touchque kept what failed and when, not the request itself.";
const NO_CAUSE = "Touchque has no plain explanation for this error.";
const NO_FIX = `Nothing known to change on your side. If it keeps happening, send this code to ${SUPPORT}.`;

const textOf = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const objOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const labelOf = (labels, key) => (typeof key === "string" && Object.hasOwn(labels, key) ? labels[key] : null);
const humanize = (s) => String(s).replace(/[_.]+/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const sentence = (s) => (/[.!?…]$/.test(s) ? s : `${s}.`);

/** "2026-12-10 14:03 UTC", or null. */
function when(at) {
  const t = at ? new Date(at) : null;
  return t && !Number.isNaN(t.getTime()) ? `${t.toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
}

/** "Label: value" lines without the empty ones; a row without a label is a sentence of its own. */
const lines = (rows) => rows.filter(([, v]) => v).map(([k, v]) => (k ? `${k}: ${v}` : v)).join("\n");

/** What to change: the explanation's own; "Nothing." when it explains and asks for nothing; else Touchque support. */
const fixOf = (cause, fix) => fix || (cause ? "Nothing." : NO_FIX);

/** An error event (GET /v1/errors/:code → { event }), or a code given during a burst of it (stub), in plain words. */
function errorText(event) {
  const e = objOf(event);
  const shown = textOf(e.shown) || errorTracker.formatCode(e.code) || textOf(e.code) || "unknown";
  const ex = objOf(e.explanation);
  const cause = textOf(ex.cause);
  const fix = textOf(ex.fix);
  if (e.stub === true) {
    const g = objOf(e.group);
    const seen = when(g.firstAt) && when(g.lastAt) ? ` The error was first seen ${when(g.firstAt)} and last ${when(g.lastAt)}.` : "";
    return lines([
      ["Error code", shown],
      ["Product", labelOf(PRODUCTS, g.product)],
      ["When", when(e.occurredAt)],
      [null, `${STUB}${seen}`],
      ["What happened", cause || NO_CAUSE],
      ["What to change", fixOf(cause, fix)],
    ]);
  }
  const err = objOf(e.error);
  const req = objOf(e.request);
  const status = Number(err.status) || Number(objOf(e.response).status) || null;
  const asked = [textOf(req.method), textOf(req.route) || textOf(req.path)].filter(Boolean).join(" ");
  const said = textOf(err.message);
  return lines([
    ["Error code", shown],
    ["Product", labelOf(PRODUCTS, e.product) || labelOf(SERVICES, e.service)],
    ["When", when(e.occurredAt)],
    ["What happened", cause || (said ? `${NO_CAUSE} Its message: ${cut(said, 300)}` : NO_CAUSE)],
    ["What to change", fixOf(cause, fix)],
    ["Request", asked ? `${asked}${status ? `, answered ${status}` : ""}` : null],
    ["Page", textOf(objOf(e.page).url)],
    ["Request id", textOf(req.id)],
    [null, when(e.resolvedAt) ? `Touchque marked it fixed ${when(e.resolvedAt)}.` : null],
    [null, when(e.reportedAt) ? `It was reported to Touchque support ${when(e.reportedAt)}.` : null],
  ]);
}

/** A well-formed error code this workspace has no event for: who can open it, never whether it exists. */
const errorNotFound = (shown) => `No error with the code ${shown} in this workspace. Codes Touchque shows can be opened by ${SUPPORT}.`;

/** A case code this workspace has no decision or Touchque Login error page for. */
const caseNotFound = (code) => `No decision or Touchque Login error page with the code ${code} in this workspace. Check the code with the person who saw it.`;

// The product an approval decision belongs to, by its log type.
const caseProduct = (type) => (typeof type !== "string" ? null : type.startsWith("DEVICE_RISK") ? "Device risk" : type.startsWith("AGENT_") ? "AI agents" : "2FA API");

/** A Touchque Login error page (case kind 'sign_in_error'): what the person saw, why, what to change, the app. */
function signInErrorText(c, code) {
  const e = objOf(c.error);
  const app = objOf(e.app);
  const cause = textOf(e.cause);
  const clientId = textOf(e.clientId);
  const sent = textOf(e.redirectUri);
  const registered = Array.isArray(e.registeredRedirectUris) ? e.registeredRedirectUris.filter((u) => typeof u === "string" && u) : null;
  return lines([
    ["Case code", textOf(c.code) || code],
    ["Product", "Touchque Login"],
    ["When", when(c.at)],
    ["Who", textOf(c.externalUsername)],
    ["What the person saw", textOf(e.shown)],
    ["What happened", cause || NO_CAUSE],
    ["What to change", fixOf(cause, textOf(e.fix))],
    ["App", textOf(app.name) ? `${textOf(app.name)}${clientId ? ` (client ID ${clientId})` : ""}` : clientId],
    ["Redirect URI sent", sent],
    ["Registered redirect URIs", sent && registered && !registered.includes(sent) ? (registered.length ? registered.join(", ") : "none") : null],
  ]);
}

/** An approval decision ("Tell IT: K7P-2QX"): the outcome, the check that decided, the reasons and what would have passed. */
function decisionText(c, code) {
  const outcome = textOf(c.outcome);
  const reasons = (Array.isArray(c.reasons) ? c.reasons : []).map((r) => textOf(objOf(r).text) || textOf(objOf(r).code)).filter(Boolean);
  const happened = reasons.length
    ? sentence(cut(reasons.join("; "), 1200))
    : outcome === "allow" ? "Nothing to explain: the request went to the phone as a plain approval." : "No reason was recorded.";
  const cf = objOf(c.counterfactual);
  const changes = (Array.isArray(cf.changes) ? cf.changes : []).map((x) => textOf(objOf(x).text)).filter(Boolean);
  let change;
  if (cf.wouldPass && changes.length) change = `${labelOf(PASS_LEAD, outcome) || "Would have passed"} with ${changes.join(" and ")}.`;
  else if (textOf(cf.text)) change = sentence(textOf(cf.text));
  else if (outcome === "allow" || outcome === "silent") change = "Nothing.";
  else change = "Touchque did not work out a single change that would have let it through; the reasons say what to look at.";
  const requestStatus = textOf(objOf(c.request).status);
  return lines([
    ["Case code", textOf(c.code) || code],
    ["Product", caseProduct(c.type)],
    ["When", when(c.at)],
    ["Who", textOf(c.externalUsername)],
    ["Outcome", outcome ? labelOf(OUTCOMES, outcome) || humanize(outcome) : null],
    ["Decided by", textOf(c.decidedBy) ? labelOf(CHECKS, c.decidedBy) || humanize(c.decidedBy) : null],
    ["What happened", happened],
    ["What to change", change],
    ["Approval request", requestStatus ? requestStatus.replace(/_/g, " ").toLowerCase() : null],
  ]);
}

/** A case (GET /v1/cases/:code → { case }): a Touchque Login error page or an approval decision. */
function caseText(c, code) {
  const k = objOf(c);
  if (!Object.keys(k).length) return caseNotFound(code);
  return k.kind === "sign_in_error" ? signInErrorText(k, code) : decisionText(k, code);
}

module.exports = { errorText, caseText, errorNotFound, caseNotFound };
