// Plain answers for touchque_explain_case. A code's shape says which of two
// systems it belongs to. A case code (K7P-2QX) is in an email, on a phone
// request or on something that was stopped (a rule, the risk check, a limit):
// the answer says which, so whether the request or the email is genuine and
// where it stands, or what was stopped, why and what to change. An error code
// (7K2-P9Q-XMA; older TQ-7K2P-9QXM and OR-7K2P-9QXM) is on something that
// broke, and on some older refusals: what happened and what to change.
// Each becomes a few lines, in the words the dashboard's dialogs use, made
// from the organisation's view (the dashboard backend's GET /v1/cases/:code
// and GET /v1/errors/:code) or, for a code the person's own screen showed,
// from the SSO's own-case answer (POST /sso/mcp/touchque/case): never a stack,
// a host or the name of a service inside Touchque.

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

// An approval or sign-in decision's outcome and the check that decided it, as the dashboard's case dialog names them.
const OUTCOMES = {
  allow: "Allowed", step_up: "Number matching", step_up_waived: "Number matching waived", passkey: "Passkey required",
  deny: "Denied", unavailable: "Unavailable", prompt: "Phone asked", silent: "Silent (phone not asked)",
  refused: "Refused", blocked: "Blocked", rejected: "Rejected on the phone", allowed: "Allowed", approved: "Approved",
  asked: "Phone asked", prompted: "Phone asked",
};
// A person's own decision: the outcomes that refused them, and the ones where nothing failed (a step such as a phone
// approval, or a success). Any other outcome is told as recorded, with no claim either way.
const REFUSED_OUTCOMES = new Set(["refused", "blocked", "rejected", "deny", "refuse", "signed_out"]);
const NOT_FAILED_OUTCOMES = new Set(["prompt", "silent", "asked", "prompted", "allow", "allowed", "approved", "recorded", "sign_in_again"]);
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
const NO_CHANGE = "Touchque did not work out a single change that would have let it through; the reasons say what to look at.";

const textOf = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const objOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const labelOf = (labels, key) => (typeof key === "string" && Object.hasOwn(labels, key) ? labels[key] : null);
const humanize = (s) => String(s).replace(/[_.]+/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const sentence = (s) => (/[.!?…]$/.test(s) ? s : `${s}.`);
// Text on one line: control, line and paragraph separator and bidi characters become spaces. An organization's own
// names (its own, an app's, its groups') can be part of a name, a reason or a fix.
const oneLine = (v) => textOf(typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ") : v);
// A name an organization gave (its own, an app's), as one short line.
const nameOf = (v) => {
  const t = oneLine(v);
  return t ? cut(t, 80) : null;
};

/** "2026-12-10 14:03 UTC", or null. */
function when(at) {
  const t = at ? new Date(at) : null;
  return t && !Number.isNaN(t.getTime()) ? `${t.toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
}

/** The label a code is shown with, by its shape: "Error code" (7K2-P9Q-XMA) or "Case code" (K7P-2QX). */
const codeLabel = (code) => (errorTracker.parseCode(String(code || "")) ? "Error code" : "Case code");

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

/** A well-formed error code neither this workspace nor the person's own sign-ins have: who can open it, never whether it exists. */
const errorNotFound = (shown) => `No error with the code ${shown} in this workspace or among your own sign-ins. Codes Touchque shows can be opened by ${SUPPORT}.`;

/**
 * A case code neither this workspace (a phone request, a decision, a Touchque Login page) nor the person's own
 * sign-ins have. No email's code and no other organization's request or refusal opens here, so it says who opens
 * those, never that the one in hand is genuine or fake.
 */
const caseNotFound = (code) => `The case code ${code} is not in this workspace or among your own sign-ins. If it came with a phone request or an email, that does not say whether it is genuine: the IT team of the organization that sent it confirms it with this code (dashboard → the organization → Look up a case), and ${SUPPORT} confirms Touchque's own. Until then, do not approve the request or open the email's links. If it was shown when something was stopped, the same team can say why. Check the code with the person who saw it.`;

// The product an approval decision belongs to, by its log type.
const caseProduct = (type) => (typeof type !== "string" ? null : type.startsWith("DEVICE_RISK") ? "Device risk" : type.startsWith("AGENT_") ? "AI agents" : "2FA API");

// A case code is also in the hands of whoever was stopped, so only a phone request's or an email's confirms a message.
const NO_PROOF = "It does not confirm that a phone request or an email is genuine.";
const STOPPED = `This is the code of something that was stopped. ${NO_PROOF}`;
const SIGN_IN_PAGE = `This is the code of a sign-in page. ${NO_PROOF}`;

/** A Touchque Login page that stopped the person or failed (case kind 'sign_in_error'): what they saw, why, what to change, the app. */
function signInErrorText(c, code) {
  const e = objOf(c.error);
  const app = objOf(e.app);
  const cause = textOf(e.cause);
  const clientId = textOf(e.clientId);
  const sent = textOf(e.redirectUri);
  const registered = Array.isArray(e.registeredRedirectUris) ? e.registeredRedirectUris.filter((u) => typeof u === "string" && u) : null;
  const shown = textOf(c.code) || code;
  return lines([
    [codeLabel(shown), shown],
    ["Product", "Touchque Login"],
    ["When", when(c.at)],
    ["Who", textOf(c.externalUsername)],
    [null, codeLabel(shown) === "Case code" ? SIGN_IN_PAGE : null],
    ["What the person saw", textOf(e.shown)],
    ["What happened", cause || NO_CAUSE],
    ["What to change", fixOf(cause, textOf(e.fix))],
    ["App", textOf(app.name) ? `${textOf(app.name)}${clientId ? ` (client ID ${clientId})` : ""}` : clientId],
    ["Redirect URI sent", sent],
    ["Registered redirect URIs", sent && registered && !registered.includes(sent) ? (registered.length ? registered.join(", ") : "none") : null],
  ]);
}

/** Whether a decision opened by its case code stopped something: a refusal, or (older rows) one refused as the risk check did not answer. */
const wasStopped = (outcome, shown) => codeLabel(shown) === "Case code" && (outcome === "unavailable" || REFUSED_OUTCOMES.has(outcome));

/**
 * Whether a decision was opened by the case code the caller of /login/request got, for a request that went on and
 * whose phone showed a code of its own (the request's events name it). Whoever started the request holds this one, so
 * it confirms nothing to the person on the phone.
 */
const heldByCaller = (c, shown) => Boolean(textOf(c.requestId) && codeLabel(shown) === "Case code" && !wasStopped(c.outcome, shown)
  && Array.isArray(c.timeline) && c.timeline.some((t) => objOf(t).type === "LOGIN_REQUEST_PHONE_CODE"));
const NOT_PHONES_CODE = "Your server got this code with the request; the person's phone shows a different one. It does not confirm that a request is genuine: ask the person for the code on their phone.";

/** What would have changed a decision, from its counterfactual. */
function changeOf(c, outcome) {
  const cf = objOf(c.counterfactual);
  const changes = (Array.isArray(cf.changes) ? cf.changes : []).map((x) => textOf(objOf(x).text)).filter(Boolean);
  if (cf.wouldPass && changes.length) return `${labelOf(PASS_LEAD, outcome) || "Would have passed"} with ${changes.join(" and ")}.`;
  if (textOf(cf.text)) return sentence(textOf(cf.text));
  return outcome === "allow" || outcome === "silent" ? "Nothing." : NO_CHANGE;
}

/** An approval decision: the outcome, the check that decided, the reasons and what would have passed. */
function decisionText(c, code) {
  const outcome = textOf(c.outcome);
  const reasons = (Array.isArray(c.reasons) ? c.reasons : []).map((r) => textOf(objOf(r).text) || textOf(objOf(r).code)).filter(Boolean);
  const happened = reasons.length
    ? sentence(cut(reasons.join("; "), 1200))
    : outcome === "allow" ? "Nothing to explain: the request went to the phone as a plain approval." : "No reason was recorded.";
  const requestStatus = textOf(objOf(c.request).status);
  const shown = textOf(c.code) || code;
  return lines([
    [codeLabel(shown), shown],
    ["Product", caseProduct(c.type)],
    ["When", when(c.at)],
    ["Who", textOf(c.externalUsername)],
    ["Outcome", outcome ? labelOf(OUTCOMES, outcome) || humanize(outcome) : null],
    ["Decided by", textOf(c.decidedBy) ? labelOf(CHECKS, c.decidedBy) || humanize(c.decidedBy) : null],
    [null, wasStopped(outcome, shown) ? STOPPED : heldByCaller(c, shown) ? NOT_PHONES_CODE : null],
    ["What happened", happened],
    ["What to change", changeOf(c, outcome)],
    ["Approval request", requestStatus ? requestStatus.replace(/_/g, " ").toLowerCase() : null],
  ]);
}

const PLATFORMS = { ios: "iPhone", android: "Android" };
// Genuine says who sent a request, not who started it: someone with the person's password can start one.
const notProofWho = (who) => `Someone else may have started it: a sign-in or an action ${who} did not start is to be rejected.`;
const statusText = (v) => (textOf(v) ? textOf(v).replace(/_/g, " ").toLowerCase() : null);
// Who said no to a rejected request (rejectedBy): the person's own no, or a refusal after they answered.
const REJECTED_BY = { user: "on the phone", risk_engine: "by the risk check", server: "by Touchque" };
/** Whether Touchque or the risk check refused a request after it went to the phone: stopped, so never "genuine". */
const refusedLater = (c) => c.outcome === "deny" || c.rejectedBy === "risk_engine" || c.rejectedBy === "server";

/**
 * A phone request opened by the case code the phone showed with it (case kind 'request'): this workspace sent it. When,
 * to whom, the action, where it stands, the number the phone asked for once it is over and the phone. It is genuine,
 * and the reasons are why the phone was asked, unless Touchque or the risk check refused it after that: then the answer
 * says it was stopped, why and what would have passed.
 */
function requestText(c, code) {
  const reasons = (Array.isArray(c.reasons) ? c.reasons : []).map((r) => textOf(objOf(r).text) || textOf(objOf(r).code)).filter(Boolean);
  const platform = textOf(objOf(c.phone).platform);
  const status = statusText(c.status);
  const by = status === "rejected" ? labelOf(REJECTED_BY, c.rejectedBy) : null;
  const refused = c.outcome === "deny";
  return lines([
    ["Case code", textOf(c.code) || code],
    ["Product", "2FA API"],
    ["When", when(c.at)],
    ["Who", textOf(c.externalUsername)],
    ["Action", textOf(c.action)],
    [null, refusedLater(c)
      ? "Stopped: this workspace sent this request to the person's phone, and it was refused after that. Nothing was approved."
      : `Genuine: this workspace sent this request to the person's phone. ${notProofWho("the person")}`],
    ["Status", by ? `${status} ${by}` : status],
    ["Number shown", textOf(c.numberShown)],
    ["Phone", platform ? labelOf(PLATFORMS, platform) || platform : null],
    [refused ? "Why it was refused" : "Why the phone was asked", reasons.length ? sentence(cut(reasons.join("; "), 600)) : null],
    ["What to change", refused ? changeOf(c, c.outcome) : null],
  ]);
}

/** A case (GET /v1/cases/:code → { case }): a phone request, a Touchque Login page, or a decision (a refusal's or any other). */
function caseText(c, code) {
  const k = objOf(c);
  if (!Object.keys(k).length) return codeLabel(code) === "Error code" ? errorNotFound(code) : caseNotFound(code);
  if (k.kind === "request") return requestText(k, code);
  return k.kind === "sign_in_error" ? signInErrorText(k, code) : decisionText(k, code);
}

/**
 * Who can help with a code the person was shown: the organization's IT team ("Acme's") or Touchque support, from the
 * answer's helpFrom ('organization' | 'touchque') and organization (its name), else from its older contact; null when
 * the answer names neither.
 */
function helpOf(k) {
  const contact = objOf(k.contact);
  // An email's answer names its sender as from.
  const named = k.helpFrom || k.from;
  let from = named === "organization" || named === "touchque" ? named : null;
  if (!from && contact.touchqueSupport === true) from = "touchque";
  if (!from && Object.hasOwn(contact, "organization")) from = "organization";
  if (from !== "organization") return { from, org: null };
  // The organization's name, as itself or as { name }.
  const org = nameOf(k.organization) || nameOf(objOf(k.organization).name) || nameOf(contact.organization);
  return { from, org: `${org || "Your organization"}'s` };
}

/**
 * A code the person's own screen showed (POST /sso/mcp/touchque/case → { case }), with no more than that screen could
 * show. A request's or an email's case code says it is genuine and who sent it, or that the request was refused after
 * it was sent. A refusal's says when, the app, the outcome, that its case code confirms no message, plain reasons, what
 * would have let it through and who can help: Touchque support for a decision of Touchque's own, the organization's IT
 * team for its rules. A step such as a phone approval, or a success, says nothing failed; any other outcome gives its
 * reasons and makes no claim.
 */
function ownCaseText(c, code) {
  const k = objOf(c);
  const shown = textOf(k.code) || code;
  const { from, org } = helpOf(k);
  const sender = org ? org.replace(/'s$/, "") : "Touchque";
  if (k.kind === "request" || k.kind === "email") {
    const what = k.kind === "email" ? "an email" : "a request";
    // The code is real but was sent to someone else: the one in hand is not to be trusted.
    if (k.genuine === false) {
      return lines([
        [codeLabel(shown), shown],
        [null, `Not confirmed: this code belongs to ${what} sent to someone else. Treat the one you have as suspicious: do not approve it or open its links, and tell your IT team.`],
      ]);
    }
    return lines([
      [codeLabel(shown), shown],
      ["When", when(k.at)],
      ["App", nameOf(k.app)],
      [null, k.kind === "email" ? `Genuine: ${sender} sent this email to you.`
        : refusedLater(k) ? `Stopped: ${sender} sent this request to your phone, and it was refused after that. Nothing was approved.`
          : `Genuine: ${sender} sent this request to your phone. ${notProofWho("you")}`],
      ["Status", statusText(k.status)],
    ]);
  }
  const outcome = textOf(k.outcome);
  const reasons = (Array.isArray(k.reasons) ? k.reasons : []).map((r) => oneLine(objOf(r).text) || oneLine(objOf(r).code)).filter(Boolean);
  const why = reasons.length ? sentence(cut(reasons.join("; "), 1200)) : null;
  const fix = oneLine(k.fix);
  let happened = why;
  let change = null;
  let help = null;
  if (NOT_FAILED_OUTCOMES.has(outcome)) {
    happened = outcome === "prompt" && why ? `Nothing failed. Why the phone was asked: ${why}` : "Nothing failed.";
    change = "Nothing.";
  } else if (REFUSED_OUTCOMES.has(outcome)) {
    happened = why || (org ? `${org} sign-in rules did not allow it.` : "No reason was recorded.");
    change = fix ? sentence(fix) : NO_CHANGE;
    help = from === "touchque" ? `${SUPPORT}, with this code.` : org ? `${org} IT team, with this code.` : null;
  }
  return lines([
    [codeLabel(shown), shown],
    ["When", when(k.at)],
    ["App", nameOf(k.app)],
    ["Outcome", outcome ? labelOf(OUTCOMES, outcome) || humanize(outcome) : null],
    [null, wasStopped(outcome, shown) ? STOPPED : null],
    ["What happened", happened],
    ["What to change", change],
    ["Who can help", help],
  ]);
}

module.exports = { errorText, caseText, errorNotFound, caseNotFound, ownCaseText };
