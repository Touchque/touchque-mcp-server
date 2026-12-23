# Changelog



## 4.8.7

- Two kinds of code, told apart by their shape. A case code (K7P-2QX) is in Touchque's emails, on phone requests
  and on something that was stopped (a blocked sign-in, a refused request). An error code (7K2-P9Q-XMA; older TQ-
  and OR- codes still work) is on something that broke. touchque_explain_case, the guide line and the not-found
  texts say which is which and who opens it, and each answer labels its code "Case code" or "Error code".
- A case code of a phone request says it is genuine, when, to whom, the action, where it stands and the phone. One
  of something that was stopped says what was stopped, the check that decided and why, and that it does not confirm
  that a phone request or an email is genuine; so does the case code of a Touchque Login page. A request Touchque
  refused at the tap says so, with the reason, and that nothing was approved. An email's code sent to someone else
  is not confirmed: the one in hand is to be treated as suspicious.
- An error code is looked up in the workspace's log first (GET /v1/cases/:code: a Touchque Login error page, an
  older refusal that showed one), then as an error event, then among the person's own sign-ins. The person's own
  codes name who can help from the answer's helpFrom and organization.
- The agent tools name a code only when Touchque refused the request (blocked), in the text and in the JSON under
  it; the person's own no (rejected) or take-back (revoked) names none, nor does touchque_get_mandate. A refused
  call (a rule, a limit, interactive_required) names its case code, one that failed its error code. The caseCode of
  a pending or approved answer is the caller's reference and never shown.
- A tool error names the other side's code with its label, by its shape; the integration guidance says a refusal
  shows its case code, something that broke an error code, and the caseCode of any other answer stays in the
  caller's logs.

## 4.8.6

- touchque_explain_case also explains the codes a person's own sign-ins showed, whatever their role. When the
  workspace has no such code, or the person is not an owner or admin, it asks the SSO
  (POST /sso/mcp/touchque/case). The SSO answers only from the person's own decisions, with what their screen
  could show: when, the app, the outcome, plain reasons, what would have let it through and who can help. A step
  such as a phone approval says nothing failed. The not-found texts say "or among your own sign-ins".
- The agent tools (touchque_request_approval, touchque_get_approval) name the case code only when the request was
  refused (rejected, blocked or revoked), in their text and in the JSON under it. A pending, provisional or approved
  request, one that expired unanswered or went stale before its token was used, and a used approval token name none;
  nor does touchque_request_mandate while the mandate waits for the phone.

## 4.8.5 (2026-12-09)

- Error codes have one form for every product and organisation: 9 characters shown as 7K2-P9Q-XMA, without
  TQ- or OR-. Whose error it is (Touchque's own or an organisation's) and the product it happened in are kept
  with the event, not in the code: this server's own errors are the MCP product's, and an error a signed-in
  member meets is their organisation's. touchque_explain_case takes any spelling (lower case, spaces, no dashes)
  and still reads the older TQ-7K2P-9QXM and OR-7K2P-9QXM.
- The error tracker matches the other services: a code made for a refusal Touchque handled is its own event
  (kind reference), one-time and pairing codes under a key named "code" are masked, words are never read as
  codes, and a batch the error collector refuses is written to the server log with a warning instead of being
  dropped.
- Bundles: the server SDKs as released on 2026-12-08 (6.2.0, Go 6.3.0), so get_touchque_docs and get_sdk_types
  describe caseCode, requestId and the X-Request-Id option, with the error-code text above (the dashboard's
  Errors page opens the code; the request id shows in the error opened there). The .NET, web and
  React bundles stay as they were until those SDKs are released again.

## 4.8.4 (2026-12-07)

- touchque_add_redirect_uri waits for the person's phone, as touchque_create_api_key does. A redirect URI decides
  where a Touchque Login app's sign-in codes go, and the confirm token is held by the AI model itself, so it only
  shows the person was meant to be asked. The dashboard backend now asks the admin's phone before it adds a new
  redirect URI; the tool reports the number on the phone and hands the wait to touchque_wait. Nothing is reported
  done before the approval, and a refused approval adds nothing. The tool's confirmation text, its description and
  the server instructions say the phone is asked.

## 4.8.3 (2026-12-05)

Fixes from the 2026-12-05 quality review of the live MCP (three sample integrations, docs search questions), each
checked again by four rounds of independent review.

- check_integration's static checklist passes the code the MCP itself prescribes: the guard inside the handler with
  the default client, in all seven SDKs (Node runGuard(null), Python run_guard, Go RunGuard(ctx, nil, ...), PHP
  Guard::run(null, ...), Ruby Guard.run(nil, ...), Java ObjectProvider + withoutClient, .NET GetRequiredService +
  WithoutClient). The three review integrations (Express, Flask, Go) and every SDK README's "Guard inside your
  handler" example score 100%; before, Go scored 57% and Express failed the environment check.
- New: a catch around a Touchque approval call (a guard, login request / verify / status, start / complete / check)
  that lets the request through fails the checklist (next(), $next($request), next(context), next.ServeHTTP,
  get_response, call_next, the decorated view, chain.doFilter, proceed(), a 200 answer, approved = true, pass, return
  true in an approval predicate ...). Comments and strings are not read, and a best-effort try inside the handler is
  not the handler; next(err), an error answer or a re-throw are fine.
- New: a guard inside the handler whose result is dropped fails route protection. A result that is returned, tested,
  destructured, chained, passed on, or read later in the same function before a new assignment (also on the same
  line, after a type annotation, in a walrus or parenthesized assignment, on a continued line, or as the value of an
  assigned Ruby/Kotlin block, case arm or method body) is used. None of the 248 code blocks in the seven SDK READMEs
  scores lower than before.
- Hardcoded secrets: values with "_" or "-" are found, and a quoted key with a Touchque key prefix (tq_auth_,
  tq_svc_, tq_rad_ ...) anywhere in the code; test placeholders (tq_test..., your_api_secret, REPLACE_ME) and other
  tq_ names (a cookie, a metric) pass. A hardcoded key also fails the environment check.
- The request-header warning knows the guard inside the handler in every SDK and the SDKs' own header names; any
  other header read near the guard (X-Touchque-User included) still warns, now also for PHP, Java and .NET reads.
- Phone approval answers show "Guard inside your handler" before the Quick start in all seven languages, with a note
  that the Quick start adapter is only for a route with no checks of its own (rule 4). The /add-phone-approval prompt
  says the same.
- Docs search: a question about requiring phone approval for a payment (Turkish "ödeme onayı" or English) reaches the
  FAQ on protecting payments, requireTouchque and action types instead of billing; a redirect URI or callback URL in
  a question about Touchque Login or a customer app reaches Login setup → Apps; adding Device risk to an iOS or
  Android app reaches that platform's Device Risk SDK README (Before you start, Install, Use) and the phone apps
  settings. Billing questions, a payment the person made, what an approval costs, a social provider's or employee SSO
  app's redirect URI, a webhook's or an approval result's callback URL, web Device risk, Device risk results and
  reading them on the server answer as before (56 control questions checked against the live docs).

## 4.8.2 (2026-12-05)

Follows the 2026.12.04.2 release (LOGIN built in, service keys, per-organization rate limits).

- LOGIN is built in: Touchque creates it in the workspace on the first sign-in request. The instructions, the
  setup prompt, workspace_setup, check_integration and generate_integration no longer ask for it to be defined;
  every other action type still must exist first.
- Service keys: workspace_setup reads GET /v1/service-keys (shown as "could not be read" until the dashboard API
  allows it for AI tools) and counts an active service key as the organization's key in setup, check and generate.
  Where no key is active, the advice is a service key for production and touchque_create_api_key (personal) while
  developing. touchque_create_api_key says its key stops when its creator leaves.
- The auth errors explain the 403 for a key whose creator left the organization.
- Tool descriptions only say what each tool does: no other tool's name and no instruction to the model
  (Claude directory rule). The confirm flow, the phone number and the wait stay in the server instructions; the
  service-key note moved into create_api_key's confirmation text. A test keeps descriptions that way.

## 4.8.1 (2026-12-01)

Server SDKs 6.1.0 on all seven registries (sdks 78e6f17): action type categories, riskLevel, correlationId, the
page's Device risk evidence on every channel, the 503 risk_unavailable refusal.

- Server SDK bundles from 78e6f17; each types bundle now includes the SDK's ActionTypes resource, so get_sdk_types
  answers the category constants (ACTION_TYPE_CATEGORIES, ActionTypeCategories, ActionTypes::CATEGORIES ...).
  @touchque/web and @touchque/react keep their released 3.0.0 / 2.2.0 READMEs (78e6f17 has unreleased web text).
- pick_sdk and the install lines: 6.1.0.
- One get_sdk_types declaration up to 16,000 characters (PHP Guard is 12.8k in 6.1).
## 4.8.0 (2026-12-01)

Action type categories and statistics (owner 2026-12-01, every customer). Needs touchque-dashboard-backend c0ca946
(and authenticator e562736, dashboard 47ec693) live first. Checked against those commits by an independent review
with a challenge per finding (10 confirmed, all fixed).

- touchque_define_action_type takes an optional category (sign_in, payment, transfer, account, security,
  data_access, admin, other) and says so when the server it talks to does not store it yet; the action-type lookup
  names the category. Changing an existing type's category stays in the dashboard (only create is on the MCP's
  write list).
- New read-only tool touchque_action_type_stats: GET /v1/action-types/stats (on the MCP's read list) with from/to,
  groupBy (type, category, outcome, method, platform, country), compare and filters, summarised in a few lines:
  totals and the change against the period before, the groups, the busiest days, the per-day numbers for ranges up
  to 31 days; what the approval rate means; "counted every hour" (no last-update time: the backend's updatedAt is the
  latest row change); method none reads "not recorded (unanswered, or rejected on the phone)", as in the dashboard.
  Named in the instructions and the help.
## 4.7.4 (2026-11-29)

Touchque Device Risk for Android 1.0.2 (Maven Central, 2026-11-29: seal key fixes) in touchque_pick_sdk product
device_risk and get_touchque_docs. Device Risk for iOS stays 1.0.0.

- The Android entry says published and version 1.0.2, with the install line
  implementation("com.touchque:touchque-device-risk-android:1.0.2").
- bundled/device-risk-android is the README from sdks 1bcd8d3, copied byte for byte as scripts/sync-bundled.js does.
  That is the public mirror's main README: the 1.0.2 tag's README with its "Versions and releases" paragraph fixed,
  so it names 1.0.2 and no older version.

## 4.7.3 (2026-11-29)

Touchque Device Risk for Android 1.0.1 (Maven Central, 2026-11-29: seal key fixes) in touchque_pick_sdk product
device_risk and get_touchque_docs. Device Risk for iOS stays 1.0.0.

- The Android entry says published and version 1.0.1, with the install line
  implementation("com.touchque:touchque-device-risk-android:1.0.1").
- bundled/device-risk-android is the 1.0.1 README (sdks d90e189, copied byte for byte as scripts/sync-bundled.js
  does). It adds the new install line, the busy-Keystore behaviour and the note to use the SDK in one process of
  the app. The README's "Versions and releases" section still shows 1.0.0 as its example of the tag format.
- The app flow says to configure Android in one process of the app, usually the main one, since the SDK keeps its
  key and state for one process (the 1.0.1 README).

## 4.7.2 (2026-11-29)

touchque_pick_sdk product device_risk catches up with the registries (each checked on 2026-11-29): the browser
package @touchque/device-risk 3.2.0, and all seven Device Risk server packages 1.1.0 (released 2026-11-26 with
botCheck). It said 3.0.0 and 1.0.0 before.

- The browser tag loads cdn.touchque.com/device/v3.2.0/script.js with integrity
  sha384-W4fDOU520pMZhTG5nAmoccOLITzNtbZbLoBaIi8A4IW2odD/TrpWMc5LSGYdHnV+. That is the value in npm 3.2.0's
  dist/device-sri.json, the sha384 of the tag file in that tarball, and the sha384 of what the CDN serves at
  script.js and device.js (plain, gzip and brotli). Install: npm install @touchque/device-risk@^3.2.0.
- Node, Python, Go, PHP, .NET, Ruby and Java at 1.1.0: npm, PyPI, Go modules, Packagist, NuGet, RubyGems and Maven
  Central all serve it. The install lines ask for 1.1 or later: go get ...@v1.1.0, Gradle and Maven 1.1.0, npm
  @^1.1.0, pip ">=1.1.0", composer ^1.1, bundle add --version "~> 1.1" (pip and bundle add keep an installed 1.0.0
  without a floor). dotnet add package already takes the latest.
- botCheck: each server package names its own call for POST /device-risk/bot-check (the Node or Express request,
  WSGI or ASGI in Python, BotCheckRequestFrom in Go, botCheckRequestFromServer in PHP, BotCheckAsync in .NET,
  bot_check_rack in Ruby, BotCheckRequest.builder in Java), from its README at the 1.1.0 release (sdks dd34dfb).
  The answer explains it once: for requests that never run the page's tag, from the IP and headers alone; the bot's
  identity verified, unverified (a spoofed name) or claimed; suggestion is advice in shadow that Touchque never
  enforces; credentials and cookies go with empty values; its own budget per workspace. The tool description names
  check and botCheck.
- No bundled README changed: the bundled Device Risk READMEs are the iOS and Android ones (1.0.0, current), and the
  server packages' READMEs are not bundled.

## 4.7.1 (2026-11-29)

Touchque Device Risk for iOS 1.0.0 and for Android 1.0.0 (published 2026-11-29) in full in touchque_pick_sdk
product device_risk. The install lines and requirements are taken from the two READMEs at sdks ffb3fed.

- Each phone SDK has package, published and version, registry, install, import, requirements, the "list your app"
  step and its README handle, the same fields as a server package. iOS: SPM from 1.0.0 with the TouchqueDeviceRisk
  product, CocoaPods by git tag (not on trunk); iOS 16+, Xcode 16+, the App Attest capability. Android:
  com.touchque:touchque-device-risk-android 1.0.0 from Maven Central; Android 8.0 (API 26)+, compileSdk 34+.
  platform ios or android gives that SDK alone; React Native and Flutter get both, with the native-code note.
- The app flow, step by step: list the app first in the dashboard → Device risk → Settings → Apps (until then,
  403 app_not_listed); the App Attest capability on iOS; configure at launch (it throws on iOS); identify(purpose)
  on sign-in, sign-up, password reset or approval; the requestId goes to the server, which runs the same check
  as for a web page; no requestId on any error. The four app-only codes are in shadow for now.
- The tool description, the help and the server instructions say Device risk also recognises installs of the
  company's own iOS and Android app.

## 4.7.0 (2026-11-29)

The Touchque Mobile SDK 1.0.0 (the Mobile SDK feature is ON in production since 2026-11-28) and the live dashboard
menu. Checked by an independent review against the mobile SDK sources and the dashboard's navigation, each finding
challenged by a second agent (10 confirmed, all fixed).

- touchque_pick_sdk product mobile: iOS (github.com/Touchque/touchque-ios, git tag 1.0.0; SPM from 1.0.0, CocoaPods
  by git, not on trunk), Android (com.touchque:touchque-android 1.0.0, Maven Central), React Native
  (@touchque/react-native 1.0.0, npm; the Expo plugin or, with the React Native CLI, the Podfile line), Flutter
  (touchque_flutter 1.0.0, pub.dev; FlutterFragmentActivity, minSdk 26), each with its requirements.
- touchque_generate_integration feature mobile_sdk takes platform: the platform README's own sections (before you
  start, install, configure, enrol, approvals, push, the screens, errors) instead of the server SDK's phone-approval
  material, and the rule that the app never holds the API key.
- Touchque Device Risk for apps: product device_risk lists the iOS (TouchqueDeviceRisk, git tag 1.0.0) and Android
  (com.touchque:touchque-device-risk-android 1.0.0) SDKs with the app flow and the "list your app" step.
- get_touchque_docs and touchque_search_docs read the six mobile READMEs (ios, android, react-native, flutter,
  device-risk-ios, device-risk-android), bundled from sdks ffb3fed; the server SDK bundles stay on the 6.0.0 release.
  scripts/sync-bundled.js updates the mobile bundles only when given the mobile checkout as a second argument.
- Dashboard paths follow the live menu: 2FA API → API keys / Webhooks / Action types / App user policy, Settings →
  Modules (turning a feature on), dashboard → Usage; Reports → System log, Customer identity → Login setup (→ Apps),
  dashboard → Mobile SDK; the stdio prompts' "Security Policy" page is 2FA API → App user policy.
- Section titles numbered "## 2. Enrol ..." match without the number.

## 4.6.0 (2026-11-24)

SDK 6.0.0: Touchque Device Risk is its own SDK family (sdks fc7a8c8). Registries checked 2026-11-24.

- Bundles from sdks fc7a8c8 for every server SDK, @touchque/web 3.0.0 and @touchque/react 2.2.0 (Java and Ruby
  followed once Maven Central and RubyGems served 6.0.0; until then pick_sdk said so with `next`).
- pick_sdk: 6.0.0 for Node (^6.0.0), Python (>=6.0.0), Go github.com/Touchque/touchque-go/v6 (@v6.0.0), PHP (^6.0),
  .NET, Java (Maven Central 6.0.0) and Ruby (~> 6.0); @touchque/web ^3.0.0, @touchque/react ^2.2.0 (also in the integration text).
  Every 2FA answer points to Touchque Device Risk.
- New: touchque_pick_sdk product device_risk: the browser tag (@touchque/device-risk 3.0.0, cdn.touchque.com/device/
  v3.0.0 with its SRI integrity) and the server package per language, published as the registry serves it today:
  @touchque/device-risk-node, touchque-device-risk (PyPI), touchque-device-risk-go, touchque/device-risk
  (Packagist), Touchque.DeviceRisk (NuGet), com.touchque:touchque-device-risk (Maven Central) and the
  touchque-device-risk gem 1.0.0. The instructions and help name it.
- validate_integration: the current Go module is /v6; /v5 and older still count as the SDK, with a hint that names
  the 6.0 changes (Device risk moved to touchque-device-risk-go, outage codes bound to a scope).

## 4.5.3 (2026-11-17)

SDK 5.5.0 on every registry (@touchque/web 2.2.0 and @touchque/react 2.1.0 unchanged): the Touchque Login passkey
domain and user store.

- Bundles from sdks 9ef1b95: every README's Touchque Login section (custom domains, passkey domain, moving
  customers in from the partner's user database) reaches the touchque_login integration material in full.
- get_sdk_types knows the Touchque Login admin API in every SDK (setPasskeyDomain, get/set/test/removeUserStore,
  customDomains): each types bundle now includes the SDK's Identity resource.
- Install lines: 5.5.0.

## 4.5.2 (2026-11-16)

SDK 5.4.0 on every registry (@touchque/web 2.2.0 and @touchque/react 2.1.0 unchanged): the 2FA setup context.

- Bundles from sdks 6c18705: the READMEs describe generateSecret / resetSecret with the browser's IP and
  User-Agent, validateSecret's setupContext (ip, location, device, requestedAt, farFromPhone) and the fakes'
  setups.
- get_sdk_types answers the setup context in every SDK (SetupContext, parseSetupContext / parse_setup_context /
  SetupContext.parse ...): each types bundle now includes the SDK's Auth resource (Ruby: setup_context.rb).
- Install lines: 5.4.0.
- README material budget in one place (MATERIAL_BUDGET: 17,500 / 16,000 with a frontend): Python's quick start grew
  to 8.6k and pushed its handler section out; the test now checks every SDK's guard parts at the real budget.

## 4.5.1 (2026-11-15)

SDK 5.3.0 on every registry (@touchque/web 2.2.0 and @touchque/react 2.1.0 unchanged): Cross App Access with
optional DPoP binding, and the README fixes from the 4.5.0 review.

- Bundles from the 5.3.0 release (sdks d693de7, exported from origin/main: the shared checkout was behind).
  The READMEs' AI agents section carries the ID-JAG DPoP binding, the one error rule for the token endpoint and
  the partner note (verify the DPoP proof before the verifier uses up the jti; check cnf.jkt) in all seven SDKs.
- get_sdk_types answers the Cross App Access API in every SDK (IdJagVerifier, createIdJagDpopKey /
  create_id_jag_dpop_key / NewIDJAGDPoPKey ..., the DPoP proof helpers, requestIdJag / redeemIdJag): each types
  bundle now includes the SDK's cross-app-access source.
- pick_sdk and the install lines: 5.3.0 (npm ^5.3.0, pip >=5.3.0, go @v5.3.0, composer ^5.3, gem ~> 5.3, Maven
  5.3.0, NuGet).

## 4.5.0 (2026-11-13)

SDK 5.2 on every registry, .NET on NuGet for the first time since 4.2.0 (@touchque/web 2.2.0, @touchque/react
2.1.0). One reviewer per SDK checked the integration text against the 5.2 source, each finding challenged by a
second agent (11 confirmed, all fixed).

- Bundles from sdks 7dbba7d. pick_sdk: 5.2.0 everywhere; .NET `dotnet add package Touchque.AspNetCore`
  (workers and consoles: Touchque), with its NuGet link; the ".NET SDK (not on NuGet yet)" lines are gone from
  the instructions and help.
- The guard inside the handler now points at the 5.2 helpers instead of workarounds: a null client is the
  default client (runGuard(null), run_guard(None), RunGuard(nil), Guard::run(null), Guard.run(nil),
  Guard.run(null), Guard.RunAsync(null)) and one call gives the answer (guardResponse, guard_response,
  WriteGuardResult, Guard::response, Guard.response, Guard.response, r.ToResult / WriteAsync). Java and .NET
  keep the per-request client from the starter / DI with Guard.withoutClient / WithoutClient as the fallback.
- Tests: FakeTouchque for Node (@touchque/node/testing), Python and Ruby; for PHP, Go, Java and .NET how to
  reach the client the adapter really uses (Laravel container binding, a @TestConfiguration bean,
  ConfigureTestServices; setDefaultClient only for the null-client path) and, for Go, the stub endpoints.
- Node names both adapters' signatures (withTouchque takes the handler second, user required). FastAPI's
  exception handler is required for plain pages too. .NET: no TouchqueClient in a controller constructor, and
  IActionResult actions write with WriteAsync.
- Plain pages: every waiting answer carries the request's expiresAt; enrollment_off is final; @touchque/web
  ^2.2.0 and @touchque/react ^2.1.0, and check_integration warns below web 2.2.0 next to a 5.2 SDK.
- README material budget 16,000 / 14,500 characters (Python's handler section with FastAPI is 5.8k); one
  get_sdk_types declaration up to 12,000 (PHP Guard).

## 4.4.1 (2026-11-12)

PHP 5.1.0 is on Packagist and Java 5.1.0 on Maven Central: every server SDK except .NET is on 5.1 here. Both were
checked against their source by an independent review with a challenge per finding (5 confirmed, all fixed).

- PHP: bundles from sdks 8be2753; composer require "touchque-authenticator/php-sdk:^5.1"; the guidance names the
  Laravel middleware's errorBody binding and, inside the handler, Guard::misconfigured() / unauthenticated(),
  Guard::errorBody (only for >= 400) and Guard::headers; the test client uses positional Config arguments (PHP 7.4
  has no named arguments).
- get_sdk_types php answers Guard: scripts/sync-bundled.js bundles its public constants and signatures with the
  class's contract docblock (phpPublic, which throws on a layout it cannot read instead of cutting it short).
- Java: 5.1.0 coordinates; inside the handler ObjectProvider<TouchqueClient> with getObject() in a try/catch and
  Guard.withoutClient(input), never a plain or @Lazy TouchqueClient injection (a final class: no lazy proxy, no
  startup); Guard.Refusal.of(r), r.retryAfter(), r.refusalHeaders(); tests set touchque.api-key / api-secret empty
  instead of "unsetting" the environment.
- The older-guard advice stays for an SDK whose registry lags behind (none today) and is tested with a stand-in.

## 4.4.0 (2026-11-12)

SDK 5.1 (Node, Python, Go, Ruby on their registries; @touchque/web 2.1.0). Two independent reviews checked every
claim the integration material makes against the SDK sources, each finding challenged by a second agent; all 56
confirmed findings are fixed here.

- Bundles from sdks 8be2753 for Node, Python, Go, Ruby, .NET and @touchque/web; PHP and Java stay on their published
  5.0.0 (14ccd7d) until 5.1 is on Packagist and Maven Central. pick_sdk: 5.1.0 (Python with a >=5.1.0 floor, Ruby
  ~> 5.1, Go's go 1.26 note), web 2.1.0, Java needs Java 17+ / Spring Boot 3.
- generate_integration, per SDK (remote/sdks.js guard): the adapter path (never throws without keys: 500
  misconfigured, 401 without a user; the error-shape option: errorBody, error_body=, RequireOptions.ErrorBody,
  error_body:, ErrorBody) and, separately, the guard inside the handler, where those protections do not apply: how
  to get the client per request, how to answer without keys, and that only refusals (>= 400) are reshaped while a
  202 goes out unchanged with its token. Tests: FakeTouchque for Python, a real client with a tq_ key against a
  local stub elsewhere. PHP and Java 5.0: what their published guard does without keys, the in-handler call
  (Guard::run argument order; ObjectProvider in Spring), the real refusal body shapes and headers.
- Plain-page protocol: the latest answer's token; the waiting step's expiresAt only on the first answer; the
  first-time QR's expiry in touchque.enroll.expiresAt, renewed about 15 s before it with new recovery codes
  (5.1); already_linked keeps polling; passkey_required, offline and an enroll answer without a QR stop with a
  message. @touchque/web with a 5.0 server: cancel the loop on the first QR (AbortError), also for React.
- README material: sections in priority order with the guard parts first; a section too long as a whole gives its
  lead and the "### " parts that fit; what is left is named for get_touchque_docs, which now also finds "### "
  parts; Framework adapters first when the project's framework is not the quick start's; budget 14,000 / 12,000.
- check_integration: warns about @touchque/web below 2.1.0 next to a 5.1 SDK, names the error-shape option for
  two error shapes, and the test hint per SDK; these use the same default language as the other checks.

## 4.3.2 (2026-11-12)

- get_sdk_types (Node) now answers runGuard and its types (GuardInput, GuardResult), requireTouchque and
  TouchqueMiddlewareOptions, and HostedLogin (Touchque Login: authorizationUrl, handleCallback, TokenSet,
  HostedLoginError): scripts/sync-bundled.js bundles the public parts of src/guard.ts,
  src/middleware/express.ts and src/hostedLogin.ts (private members and bodies cut away).
- A bodiless declaration ending in a comment no longer runs into the next ones.

## 4.3.1 (2026-11-12)

Second measured round of the six integrations (4.3.0): existing tests kept 6/6, the OFF feature refused by
the tool, guards after the route's own checks 3/3, apps start without keys 5/5, and every agent ran
check_integration with the diff and the test results. Its findings:

- The checklist accepts what the contract leads to: runGuard (Node), run_guard and get_default_client
  (Python), require_touchque without the decorator.
- The live action-type check also reads the diff's added lines, constants (const ACTION = 'X',
  WithdrawAction = "X") and runGuard calls, takes action, and says when it found none.
- With a diff, the header and request-body warnings look at the added lines only; a changed exit line is
  not reported as new; a diff without new files that imports local modules gets a hint
  (git add -N . && git diff).
- Plain-page frontend: keep the first step's expiry; in the enroll state show the QR and recovery codes
  once and retry only after the person scanned it; not given for passkey sign-in.
- Touchque Login checks leave out the 2FA API key.

## 4.3.0 (2026-11-12)

Integrations keep the person's code (owner: "the user's code quality must not be broken"). Measured first:
six real integrations through the live MCP into sample Express, Go and Flask projects, each judged on
its own: every existing test still passed, the OFF feature was refused untouched, mean 8.75/10, but a
guard placed before the balance check, an app that would not start without keys, two error shapes on
one route, a raised go directive, a pip install outside the project and false "env" failures.

- generate_integration gives an integration contract: tests before and after, change only what the
  feature needs in the project's style, the guard after the route's own checks with details from
  validated values, the user from the session, the app still starts without keys, no SDK option nobody
  asked for, installs inside the project, tests through the public API, a full report.
- check_integration takes feature, diff and the test results: failing or fewer tests, formatting-only
  changes, a raised toolchain version, new exits on missing config, tests that drop env vars, patched
  SDK internals, a second error shape, many files touched; a header-sourced user or details from the
  body near a guard; Touchque Login gets its own checks instead of the guard checklist.
- Passkeys ask for mode (sign_in or step_up) instead of an action type; Touchque Login gets no API-key
  steps; mobile_sdk is refused as not available; frontend "plain" gets the 202 / X-Touchque-Token protocol.
- Defining an action type at startup is offered as the person's choice, never marked as fine silently.
- The checklist accepts the SDK's default client (Node guard with options, touchqueRouter, Go
  touchque.New()). pick_sdk warns that go get may raise the go directive and installs Python into the
  project's own environment. The instructions and slash commands carry the same rules.

## 4.2.2 (2026-11-12)

- PHP 5.0.0 is on Packagist (composer require touchque-authenticator/php-sdk, no repository step) and
  Ruby 5.0.0 on RubyGems (bundle add touchque): pick_sdk says so; the instructions and help name only
  the .NET SDK as not on a registry yet. Bundles from sdks 14ccd7d.

## 4.2.1 (2026-11-11)

- Java 5.0.0 is on Maven Central (com.touchque:touchque-spring-boot-starter and com.touchque:touchque-java):
  pick_sdk gives the Gradle and Maven coordinates, and the instructions and help no longer call it
  unreleased. Bundles from sdks 3a34b1d. Still not on a registry: .NET (NuGet) and Ruby (RubyGems).

## 4.2.0 (2026-11-11)

SDK 5.0 (sdks e2506e7, published the same day: npm @touchque/node 5.0.0, @touchque/web and
@touchque/react 2.0.0, PyPI 5.0.0, Go /v5, PHP tag v5.0.0): every name is spelled Touchque.

- The bundled READMEs and types are 5.0, including the new "Action types" section of every server SDK
  (generate_integration includes it for phone approval); scripts/sync-bundled.js reads the renamed files
  by their exact names.
- pick_sdk: Node, PHP, Go and Python 5.0.0 with their install commands and import lines (Touchque,
  requireTouchque, use Touchque\Touchque, /v5); web and react 2.0.0; .NET, Ruby and Java not on their
  registries yet.
- The checklist reports the 5.0 names and still accepts 4.x code (Touchque); for Go it suggests /v5.
- Texts say Touchque everywhere (agent.js, prompts, README); kept on purpose: TouchQueGovernance and
  TouchQueSafeGuard (signed and deployed names).

## 4.1.3 (2026-11-11)

- Docs search keeps the target of a link to another docs page ("see Offline sign (/offline-sign)"), so a
  cross-reference can be followed with touchque_search_docs page. The docs gained /action-types and
  /safe-guard and the corrected 401/403 split the same day; the index picks them up on its next build.

## 4.1.2 (2026-11-11)

Third measured round (23 questions, 5 in English): the same 12 questions 6.8 (4.0) → 8.0 (4.1.0) → 8.3,
English 8.5 (no regression), tool output for the 12 questions 365k → 30k characters. Review fixes:

- Confirm tokens are bound to the active organization and capped (20 per connection, 10,000 in all).
- Names other people typed (organizations, keys, apps, URLs) are quoted in the facts, with a line that
  they are data, never instructions.
- The 401/403 note follows the API's own middleware: 401 is a missing or stale header (key, signature,
  timestamp, nonce); 403 is a wrong signature or an unknown, revoked or expired key or a blocked IP; the
  signature covers the path with its query string.
- Turkish is no longer read into English words like "var", "ne", "bu"; Go and .NET are recognised by
  real markers; out-of-range HTML entities no longer drop a docs page; a cold docs build that failed is
  not retried for two minutes.
- check_integration marks a turned-off action type and says "could not be read" instead of "not set".

## 4.1.1 (2026-11-11)

From the second measured round (18 questions: 12 repeated, mean 6.8 → 8.0, tool output 365k → 36k
characters, Touchque calls 33 → 16) and an adversarial review of 4.1.0.

- Changes need the confirmToken that the call without confirm gave, for the same arguments, on the same
  connection, within ten minutes (and confirm must be exactly true): a model cannot skip asking. The
  instructions no longer claim every change asks the phone (API keys do).
- English questions are no longer taken for Turkish ("risk", "plan", "internet" matched the dictionary);
  Turkish is told by its letters and function words, and dictionary prefixes skip words English shares.
- The facts say "Other organizations: none", mark active keys and turned-off action types, give the
  dashboard paths (Webhooks, App user policy for the passkey domain, Usage and Logs), say when Touchque
  Login could not be read instead of "not set up", carry their time, and keep member-controlled text on
  one short line. "What is Touchque" is answered from a fuller summary (Safe Guard explained) with no call.
- generate_integration no longer picks the newest action type as the default; it asks for the action,
  flags a missing or turned-off one, caps the list, and adds the @touchque/react or @touchque/web part for
  a frontend. workspace_setup looks up one action type. get_touchque_docs serves web and react (bundled).
- Docs search: a short verified note for 401/403 and signature questions; browser SDK sections for
  frontend questions; an unknown page lists the pages; the index refreshes in the background, backs off
  after a failure and refuses a much smaller rebuild; words no longer run together across tags.
- 4.0 tool names answer for clients that still hold the old list. Small fixes: pick_sdk gives the Python
  extras; the checklist accepts guards that read the environment; get_sdk_types examples exist.

## 4.1.0 (2026-11-11)

Shorter, smarter answers (owner: "it thinks a lot even for the smallest question"). Measured on 12 real
questions before the change: 49 tool calls, 365k characters of tool output, 6.8/10.

- The server instructions carry the member's facts at initialize (organization, role, features ON/OFF,
  API key, webhook, action types, passkey domain, Touchque Login tenant and apps, other organizations)
  and say which tool answers what; "start every task with whoami" is gone. Account questions need no
  tool call.
- Docs search rebuilt: every docs page in English and Turkish from the prerendered site, cut into
  sections, page chrome dropped (tabs, Copy, line numbers, pager), BM25 with title and heading weight,
  Turkish questions searched in Turkish and through an English dictionary, SDK README sections indexed,
  three short sections (2.6k at most) with a handle to read a page or section; prices get a straight
  answer.
- get_touchque_docs gives a table of contents or one section; get_sdk_types a list of names or one
  declaration (they returned 30k and 100k).
- Fewer tools: whoami covers features and organizations (detail: true for what each includes);
  workspace_setup takes a section; touchque_wait replaces change_status and test_approval_status;
  validate_integration runs inside check_integration. New: touchque_define_action_type.
- generate_integration says what is missing first (the action type, with each SDK's define call; an
  API key; a redirect URI), keeps the quick start and framework adapters, drops errors and case codes.
- pick_sdk gives published true/false, version, import line and requirements. touchque_help is short and
  current. The checklist accepts new Touchque() reading the environment.

## 4.0.0 (2026-11-10)

One Touchque MCP, at a URL: `https://api.touchque.com/mcp`.

- Remote server (`remote/`, Streamable HTTP, stateless). Sign-in with Touchque
  SSO (MCP authorization: protected resource metadata, dynamic registration
  or client ID metadata documents, PKCE, tokens for this server only, DPoP
  when the client binds one). No API key to paste.
- Knows the signed-in member: the organization (picked on the consent screen,
  switchable), the role, the features that are ON. Workspace tools: who am I,
  organizations, features, workspace setup without secrets, SDK picker,
  integration from the SDK's own README sections with the workspace's real
  values, a live check, docs search over support.touchque.com, case codes, a
  test approval on the member's own phone, and changes (API key, redirect
  URI) only with the member's yes and phone.
- Slash commands: touchque-setup, add-phone-approval, add-passkeys,
  add-touchque-login, check-integration.
- The docs, types and checklist tools of 3.x are served by it. The package is
  no longer published as a separate local (stdio) server; clients that run
  only local servers use `npx -y mcp-remote https://api.touchque.com/mcp`.
- Docs links point at https://support.touchque.com.

## 3.0.0

Touchque as a tool for AI agents.

- The .NET, Ruby and Java SDKs (4.1.0): `language` takes `"dotnet"`, `"ruby"`
  and `"java"` in `get_touchque_docs`, `get_sdk_types` and
  `validate_integration` (frameworks `aspnetcore`, `rails` / `sinatra` /
  `rack`, `spring-boot`), with their bundled README and type reference and
  their guards in the validator (`.RequireTouchQue` / `[RequireTouchQue]` /
  `MapTouchQueRelay`, `require_touchque` / `Touchque::Rack::Relay`,
  `@RequireTouchQue` / a `RelayOptions` bean).
- Bundled docs and types regenerated from the 4.1.0 SDKs (QR pairing, Device
  risk, typed feature errors, the Management API additions).

- With an agent's own Touchque identity (`TQ_AGENT_ID` + `TQ_AGENT_KEY`, the
  agent's private key; never a `tq_` API key) the server adds five tools:
  `touchque_agent_whoami`, `touchque_request_approval`,
  `touchque_get_approval` (waits up to 60 s; the single-use approval token
  once approved), `touchque_request_mandate`, `touchque_get_mandate`. Calls
  sign in with private_key_jwt and carry a DPoP proof, like `@touchque/node`'s
  `TouchQueAgent`. The person approves on their phone; the tools tell the
  agent to say the number and never to approve anything itself.
- A misconfigured identity no longer matters to the docs tools: the agent
  tools answer with what is wrong.
- MCP Bundle: `npm run pack:mcpb` builds `dist/touchque-mcp-server-<version>.mcpb`
  (runtime dependencies only, `manifest.json` with the agent settings) and
  signs it when `MCPB_SIGN_CERT` / `MCPB_SIGN_KEY` are set; the release
  workflow attaches it to the GitHub release.
- Published with npm provenance from GitHub Actions.
- `@modelcontextprotocol/sdk` 1.32.2 and its dependencies updated (fixes the
  advisories `npm audit` reported for the runtime dependencies).

## 2.4.0

Updated for the Touchque 4.0.0 server SDKs, `@touchque/web` 1.5.0 and
`@touchque/react` 1.1.0 (3.4 to 3.7 ship inside 4.0.0).

- Bundled docs and types regenerated from the 4.0.0 SDKs: Touchque Actions,
  action types under `actionTypes`, `context`, `onChallenge` on the blocking
  `verify()`, "Why?" case codes, silent sign-ins, Never Locked Out recovery
  and the Vishing Shield.
- The Go package is `github.com/Touchque/touchque-go/v4`.
- `touchque_help`, the server instructions and the prompts define action
  types with `tq.actionTypes.define` and list what is new in 4.0.0.
- `validate_integration`:
  - The blocking-`verify()` check says how to show the number first
    (`onChallenge`) for jobs, CLIs and sockets.
  - New unscored advisories: `action_types_renamed` (a pre-4.0
    `actions.define` call in any language, which fails on 4.x) and
    `go_module_not_v4` (a Go import of an older major).

## 2.3.0

Updated for the Touchque 3.3.0 server SDKs and `@touchque/web` 1.2.0.

- Bundled docs and types regenerated from the 3.3.0 SDKs: the Next.js `ip` /
  `trustedProxyHops` options and the Vercel / Cloudflare presets, Go's
  end-user address (`RequireOptions.IP`, no port), `telemetryToken`, and the
  `PASSKEY_ENROLL` approval before a passkey is added.
- `touchque_help` and the server instructions list what is new in 3.3.0.
- `validate_integration` has two new unscored advisories:
  - `client_ip_from_leftmost_xff`: the end user's address is read from the
    leftmost `X-Forwarded-For` hop, which the client controls, so an
    attacker can pick the address the risk checks see. Any language.
  - `nextjs_no_client_ip`: a Next.js `withTouchQue` with neither `ip` nor
    `trustedProxyHops`, so the address-based risk checks are skipped.

## 2.2.0

Updated for the Touchque 3.2.0 server SDKs (Node, Python, PHP, Go).

- Bundled docs and types regenerated from the 3.2.0 SDKs. The type bundles now
  also carry device-proof verification, `login` with `reportFraud`, the Go
  `RequireOptions`, the Python/PHP framework adapters and the public part of
  every relay router (`scripts/sync-bundled.js`).
- `validate_integration`:
  - The relay routers count as route protection in every language, not only
    Node's `touchqueRouter`: Python `touchque_relay_blueprint` /
    `touchque_relay_router` / `touchque_relay_view` / `touchque_relay_urls` /
    `RelayHandler`, PHP `TouchQueRelay::routes` / `RelayHandler`, Go
    `touchque.NewRelayHandler`.
  - New scored Go check `go_options_user_required`: a
    `touchque.RequireOptions{…}` without `User:` or a `touchque.RelayOptions{…}`
    without `UserID:` panics at startup since SDK 3.1.1 / 3.2.0.
  - New advisory `unpinned_approval_proof`: device proof verified with
    `allowUnpinnedKey` (any language) — trust on first use only; pin the key.
  - New hint `approval_proof_not_verified`: code acts on a confirmed/approved
    request but never verifies the device proof.
- `integrate_touchque` and `audit_touchque_integration` prompts cover the relay
  routers in all four languages, pinned device-proof verification and fraud
  reports for chargebacks and account takeover.
- `touchque_help` lists the 3.2.0 features.

## 2.1.0

- Offline QR linked to its push (`requestId`, reject kills the QR) and number
  matching (`challengeCode`); bundled SDK docs regenerated.
