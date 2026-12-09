// Touchque Node.js SDK — bundled type reference for AI assistants.
// Concatenation of touchque-node/src/{types.ts,steps.ts,approvalProof.ts,resources/Login.ts}
// plus the public parts of src/guard.ts (runGuard), src/middleware/express.ts (requireTouchque),
// src/hostedLogin.ts (HostedLogin, Touchque Login) and src/router.ts (touchqueRouter), from the SDK source.
// Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API
// changes (see touchque-mcp-server/README.md).

// src/types.ts
// All TypeScript types and interfaces for the Touchque Node.js SDK

import type { SafeTxTarget, SafeDisplayRow } from './safeGuard';

export interface TouchqueConfig {
  /** Your Touchque API key (starts with `tq_`) */
  apiKey: string;
  /** Your Touchque API secret */
  apiSecret: string;
  /**
   * Optional base URL override (default: https://api.touchque.com, or the
   * TQ_API_URL environment variable). Must be `https://` unless it
   * points at localhost — the SDK refuses plaintext `http://` to any other
   * host so the API key / signature are never sent in the clear.
   */
  baseUrl?: string;
  /** Request timeout in ms (default: 10000) */
  timeout?: number;
  /**
   * Where the SDK reports its own problems: a misconfigured guard, an
   * onChallenge callback that threw, a relay mounted without getLoginUser.
   * Default: nothing is logged. Pass `console`, or your logger (pino,
   * winston: anything with `warn` and `error`). Messages carry an error's
   * class, code and message, never a request, token or user's data.
   */
  logger?: TouchqueLogger;
  /** `true`: log to `console` when no `logger` is given (local development). */
  debug?: boolean;
  /**
   * Your own request id for the current call, sent as `X-Request-Id` so Touchque's
   * error reports and your logs share one id. Called once per API request; return
   * your incoming request's id (1-64 of `A-Z a-z 0-9 . _ -`). When it is absent,
   * returns nothing or returns an invalid id, the SDK sends `rq_` and 16 random characters.
   */
  requestId?: () => string | null | undefined;
}

/** What the SDK logs through: `console`, or any logger with `warn` and `error`. */
export interface TouchqueLogger {
  warn(message: string): void;
  error(message: string): void;
}

// ─── Auth Resource ───────────────────────────────────────────────

export interface GenerateSecretOptions {
  /** The user's unique identifier in YOUR system (email, userId, etc.) */
  externalUsername: string;
  /**
   * The IP address of the browser asking for the QR, as for a login request.
   * Touchque records it with the new secret (never in the QR), and the phone
   * shows where the QR was asked for before it links: see {@link SetupContext}.
   * Sent only when given (not empty).
   */
  clientIp?: string;
  /** The User-Agent of that browser (the phone shows its browser and device). Sent only when given (not empty). */
  userAgent?: string;
}

export interface GenerateSecretResponse {
  /** New setup secret — show to user once (e.g. as QR code) */
  secret: string;
  externalUsername: string;
  /** ISO string of when this secret expires if not used */
  expiresAt: string;
  ttlMs: number;
  /**
   * A ready-to-render `data:image/png;base64,...` QR code encoding `secret`
   * for the Touchque mobile app to scan. Show this directly in an `<img>`
   * src — no client-side QR generation needed.
   */
  qrCodeDataUrl: string;
  /**
   * 10 one-time recovery codes to be shown to the user.
   * If the user loses their device, they can use one of these codes to bypass 2FA.
   */
  recoveryCodes: string[];
}

export interface UnlinkSecretOptions {
  externalUsername: string;
}

export interface UnlinkSecretResponse {
  success: boolean;
  externalUsername: string;
  message: string;
}

export interface ValidateSecretOptions {
  secret: string;
}

export interface ValidateSecretResponse {
  valid: boolean;
  externalUsername?: string;
  integrationId?: string;
  integration?: {
    companyName: string;
    icon: string;
    color: string;
  };
  message?: string;
  reason?: string;
  usedAt?: string;
  expiredAt?: string;
  /**
   * Where the QR was asked for, as the phone shows it before linking; null when
   * Touchque has none (an older QR, a server before setup context, or no IP
   * address or User-Agent named). `validateSecret` always sets it, read leniently
   * (see `parseSetupContext`).
   */
  setupContext?: SetupContext | null;
}

/**
 * 2FA setup context: where a first-time linking QR was asked for, recorded by
 * Touchque from the request that asked for it (`clientIp`, `userAgent` on
 * `generateSecret`), never put in the QR. The phone shows it before linking, so
 * someone tricked into scanning another person's QR sees that person's city and
 * device. Any field may be null.
 */
export interface SetupContext {
  /** The IP address the QR was asked from, or null (none named, or one the phone does not show). */
  ip: string | null;
  /** Where that IP address is, or null when unknown. */
  location: SetupLocation | null;
  /** The browser and device from the User-Agent, or null. */
  device: SetupDevice | null;
  /** When the QR was asked for: ISO 8601, as Touchque sent it (null only if the answer had no such string). */
  requestedAt: string | null;
  /** True when that place is far from the phone, false when it is not, null when unknown. */
  farFromPhone: boolean | null;
}

/** The place of a {@link SetupContext}'s IP address (GeoIP). */
export interface SetupLocation {
  city: string | null;
  country: string | null;
  /** ISO 3166-1 alpha-2, e.g. `DE`. */
  countryCode: string | null;
}

/** The browser and device of a {@link SetupContext}, from the User-Agent. */
export interface SetupDevice {
  /** e.g. `Chrome`, `Safari`. */
  browser: string | null;
  /** e.g. `macOS`, `iOS`. */
  os: string | null;
  /** e.g. `iPhone`; null when the User-Agent does not say. */
  model: string | null;
}

export interface ResetSecretOptions {
  externalUsername: string;
  /** The IP address of the browser asking for the new QR, sent as `generateSecret` sends it: only when given (not empty). */
  clientIp?: string;
  /** The User-Agent of that browser, sent as `generateSecret` sends it: only when given (not empty). */
  userAgent?: string;
}

export interface ResetSecretResponse {
  /** New setup secret — show to user once */
  secret: string;
  externalUsername: string;
  expiresAt?: string;
  /** See GenerateSecretResponse.qrCodeDataUrl. */
  qrCodeDataUrl?: string;
  recoveryCodes?: string[];
}

/**
 * What the Touchque app last reported about the phone it runs on, for device trust.
 * Self-reported by the app; `signed` says the phone's hardware approval key signed the latest report.
 *
 * `state`: `compromised` (jailbroken/rooted or tampered), `unknown` (no report, or one older than
 * 14 days), `at_risk` (no screen lock, approval keys destroyed, no hardware key, debugger or developer
 * mode), otherwise `healthy`. `issues` lists the reasons behind the state.
 */
export interface DevicePosture {
  platform: 'ios' | 'android' | null;
  /** Hardware model, e.g. `iPhone15,3` or `Pixel 8`. */
  model?: string | null;
  /** e.g. `18.1` or `15`. */
  osVersion: string | null;
  /** Android security patch level (`YYYY-MM-DD`); null on iOS. */
  securityPatch?: string | null;
  appVersion: string | null;
  /** A passcode, PIN, pattern or password is set. */
  screenLock: boolean | null;
  biometrics?: 'face' | 'touch' | 'fingerprint' | 'iris' | 'none' | null;
  /** Jailbroken or rooted, by the app's checks. */
  jailbroken: boolean;
  /** Jailbroken/rooted or tampered; sticky until the phone reports clean for a cool-down. */
  compromised: boolean;
  /** Approvals are signed by a Secure Enclave / Keystore key that still works. */
  hardwareKey: boolean;
  /** How the hardware key was proven genuine; null when it was not attested. */
  attestation: 'apple-appattest' | 'android-key' | null;
  /** The latest report was signed by the phone's hardware key. */
  signed: boolean;
  /** ISO date-time of the latest report. */
  reportedAt: string | null;
  lastSeenAt: string | null;
  linkedAt?: string | null;
  state: 'healthy' | 'at_risk' | 'compromised' | 'unknown';
  issues: DevicePostureIssue[];
}

export type DevicePostureIssue =
  | 'jailbroken'
  | 'tampered'
  | 'integrity_failed'
  | 'no_report'
  | 'stale_report'
  | 'no_screen_lock'
  | 'keys_lost'
  | 'no_hardware_key'
  | 'debugger'
  | 'developer_mode';

export interface GetUserResponse {
  externalUsername: string;
  /** Set once the mobile app has linked (scanned) the secret. */
  deviceId: string | null;
  /** true once the secret has been linked to a device via /auth/secret/link. */
  used: boolean;
  frozen: boolean;
  createdAt: string;
  expireAt: string | null;
  /** The linked phone's posture, or null before a phone is linked. See {@link DevicePosture}. */
  device: DevicePosture | null;
}

// ─── Offline Sign ────────────────────────────────────────────────

/**
 * What the end user's page and your system know about a sign-in, for the risk engine and your
 * workspace's rules: the same inputs `login.request` takes, also accepted by the offline QR and
 * code, passkey sign-in and recovery. Every field is optional; leaving one out changes nothing.
 */
export interface RiskEvidenceOptions {
  /**
   * The page's Device risk identification, as it came: the `touchque_request_id` form field the
   * tag fills, the `X-Touchque-Device` header, or `deviceRisk.identify()`'s requestId. Sent
   * whenever it is a string, cut to 64 characters. `''` says the page should have carried one and
   * did not (`device_identification_missing`, measured only); leave it out where the page has no tag.
   */
  deviceRiskRequestId?: string;
  /** The page's device report (`deviceRisk.collect()`), passed through untouched. */
  deviceRisk?: string;
  /** The end user's page check from `@touchque/web` (`startClientSignals().encode()`), passed through untouched. */
  clientSignals?: string;
  /** When the user's sign-in security last changed in YOUR system (see `LoginRequestOptions.securityChanges`). */
  securityChanges?: SecurityChanges;
  /** For your Touchque Actions only (`event.context`): any JSON object up to 4 KB. Never shown on the phone. */
  context?: Record<string, unknown>;
}

/**
 * How risky Touchque's risk engine found a request, in one word instead of a score:
 * - `low`: allowed without number matching;
 * - `medium`: number matching for a signal that is not a blind spot;
 * - `high`: a hard signal;
 * - `critical`: the engine refused it (BLOCK);
 * - `unknown`: the only friction is a blind spot (no usable address, counters unavailable);
 * - `unavailable`: the risk engine gave no verdict.
 * New values may be added in minor versions. `riskScore`, where an answer still has it, is a
 * capped sum of flag weights, not a probability: compare `riskLevel` instead.
 */
export type RiskLevel = 'low' | 'medium' | 'high' | 'critical' | 'unknown' | 'unavailable';

export interface OfflineChallengeOptions extends RiskEvidenceOptions {
  /** User identifier in YOUR system */
  externalUsername: string;
  /** The action being approved (an Action Type slug/id from your Dashboard) */
  type: string;
  /**
   * What the user is approving, shown on the phone (see LoginRequestOptions.details).
   * REQUIRED for critical action types.
   */
  details?: LoginRequestDetails;
  /** End user's IP / User-Agent: shown to the user as "where the request came from". */
  clientIp?: string;
  userAgent?: string;
  /** Seconds the challenge stays valid (30–300, default 120). */
  ttlSeconds?: number;
  /** Set false to skip the ready-made QR image (`qrDataUrl` is then null). */
  includeQrImage?: boolean;
  /**
   * The push request (`requestId` from `login.request` / `tq.start`) this QR is a fallback for.
   * Touchque then treats them as ONE sign-in: once the phone REJECTS the push the QR is dead
   * (no new QR is issued, a code for the old one is refused), and if the push asked for number
   * matching the QR asks for the same number. Always pass it when the QR follows a push.
   */
  requestId?: string;
  /** Ask for number matching on a standalone QR (implied when `requestId` points at a push that has one). */
  requireNumberMatch?: boolean;
  /**
   * `'compact'`: a smaller QR (`qr` starts with `TQ3:`, base45) for terminals and small screens. Same
   * challenge and same 7-character code; it carries no location block, so put what the phone should
   * show in `details`. Default `'standard'` (`TQ2.`).
   */
  qrFormat?: OfflineQrFormat;
  /** Also return `qrTerminal`: the QR drawn with Unicode half blocks, ready to print in a terminal. */
  includeQrTerminal?: boolean;
  /**
   * Your page can run a passkey ceremony for this sign-in. When the risk check asks for a
   * phishing-resistant approval and the user has a passkey, Touchque then refuses the QR with 403
   * `passkey_required` (`reason` `'risk'`) so the page runs the passkey instead; without it the
   * QR keeps a number to match. Default false, sent only when true.
   */
  passkeyCapable?: boolean;
}

/** The offline QR's format: `'standard'` (`TQ2.`) or `'compact'` (`TQ3:`, for terminals and small screens). */
export type OfflineQrFormat = 'standard' | 'compact';

export interface OfflineChallengeResponse {
  challengeId: string;
  /** QR text (`TQ2.…`, or `TQ3:…` for the compact format; encrypted for the user's phone, nothing in it is readable) — draw it as a QR code if you don't use `qrDataUrl`. */
  qr: string;
  /** The format of `qr`. */
  qrFormat?: OfflineQrFormat;
  /** `data:image/png;base64,…` ready for `<img src>`; null when `includeQrImage: false`. */
  qrDataUrl: string | null;
  /**
   * Only with `includeQrTerminal: true`: the QR drawn with Unicode half blocks (lines separated by
   * `\n`), ready to print in a terminal; null when it could not be drawn.
   */
  qrTerminal?: string | null;
  expiresAt: string;
  expiresInSeconds: number;
  /** True when the workspace allows the time-based code fallback (no camera). */
  totpAvailable: boolean;
  /**
   * Number matching: print this number under the QR. The phone shows three numbers (this one and
   * two decoys) after scanning and the user taps the one that matches the page. Absent when the
   * QR needs no number matching.
   */
  challengeCode?: string;
  /** "Why?" case code of this decision (`K7P-2QX`), as on `login.request`. */
  caseCode?: string;
  /** Why number matching is needed (a fixed list, never a score); absent when it is not. */
  reasons?: RiskReason[];
  /** How risky the risk engine found it (see {@link RiskLevel}). */
  riskLevel?: RiskLevel;
}

export interface OfflineVerifyOptions {
  challengeId: string;
  /** The 7 characters shown on the phone; dashes/spaces/case are ignored. */
  code: string;
}

export interface OfflineTotpVerifyOptions extends RiskEvidenceOptions {
  externalUsername: string;
  code: string;
  /** The action the code is for; critical actions are refused. */
  type?: string;
  clientIp?: string;
  /** The end user's browser (User-Agent), for the risk engine. */
  userAgent?: string;
  /** The push request this sign-in belongs to: a code is refused once the phone rejected it. */
  requestId?: string;
  /**
   * Your page can run a passkey ceremony for this sign-in. When the risk check asks for a
   * phishing-resistant approval and the user has a passkey, Touchque then refuses the code with 403
   * `passkey_required` (`reason` `'risk'`) so the page runs the passkey instead; without it the
   * code is checked as usual. Default false, sent only when true.
   */
  passkeyCapable?: boolean;
}

/**
 * What outage codes are for: one organization, or your own outage server(s).
 * Each scope has its own codes, so digests fetched for one scope are worthless
 * for any other, and `verifyTotp()` never accepts an outage code.
 */
export interface OfflineOutageScope {
  /** 1-64 characters of a-z, 0-9, ".", "_", "-" (compared in lower case). Keep it stable. */
  id: string;
  /**
   * 1-80 characters, shown on the user's phone under the normal time-based
   * code: "<name>: code for when Touchque can't be reached".
   */
  name: string;
}

export interface OfflineTotpVerifiersOptions {
  /** Up to 1,000 users; users x steps at most 24,000 a call. */
  externalUsernames: string[];
  /**
   * Required: the organization or server these codes are for. The user's
   * phone shows this scope's code once a call has named it for them.
   */
  scope: OfflineOutageScope;
  /** First 30-second step (default: the current one). */
  fromStep?: number;
  /** How many steps, 1-480 (default 480: 4 hours). */
  steps?: number;
}

export interface OfflineTotpVerifierUser {
  externalUsername: string;
  /** This user's first step. */
  fromStep: number;
  /** Base64, 16 bytes. */
  salt: string;
  /** Base64: kdf.length bytes per digest, digestsPerStep digests per step from fromStep. */
  digests: string;
}

export interface OfflineTotpVerifiersResult {
  stepSeconds: number;
  fromStep: number;
  steps: number;
  notAfterStep: number;
  /** The scope as Touchque stored it (id in lower case, name cleaned). */
  scope?: OfflineOutageScope;
  /** Digests per step: 1, the scope's outage code (answers without it had 2). */
  digestsPerStep?: number;
  kdf: { name: 'pbkdf2-sha256'; iterations: number; length: number };
  /** Only users who can use time-based codes now and whose phone shows this scope. */
  users: OfflineTotpVerifierUser[];
}

export interface OfflineVerifyResult {
  approved: boolean;
  /**
   * When not approved: invalid_code | locked | expired | used | unknown_challenge | request_rejected |
   * too_many_failures | frozen | step_up_required | passkey_required | phone_not_attested | blocked | …
   */
  reason?: string;
  /**
   * What lies behind `reason`, when the API names it: `'action'` (one of your Touchque Actions) or
   * `'risk'` (the risk check) for `passkey_required`, `'action'` for `blocked`.
   */
  detail?: string;
  /** Wrong codes left before the challenge locks (only with reason `invalid_code`). */
  attemptsLeft?: number;
  challengeId?: string;
  externalUsername?: string;
  type?: string;
  /** "Why?" case code of this decision (`K7P-2QX`), to show the user. */
  caseCode?: string;
  /** Why the risk check asked for more (a fixed list, never a score); absent when it did not. */
  reasons?: RiskReason[];
  /** How risky the risk engine found it (see {@link RiskLevel}). */
  riskLevel?: RiskLevel;
}

/** The device an offline sign-in pack is for (a laptop, a kiosk, a field tablet). */
export interface OfflineDeviceScope {
  /**
   * 1-64 characters of a-z, 0-9, ".", "_", "-", starting with a letter or a digit (compared in lower
   * case). One id per device for as long as it is installed; a reinstalled device gets a new one.
   */
  id: string;
  /** 1-80 characters: the device's name, shown on the person's phone. */
  name: string;
}

export interface OfflineDevicePackOptions {
  externalUsername: string;
  scope: OfflineDeviceScope;
  /** The account the person signs in to on that device (`ACME\jane`), 1-255 characters, shown on the phone. */
  account: string;
  /** How many new slots (offline sign-ins), 1-20 (default 10). */
  count?: number;
  /** How long the slots are valid for, from now: 1-30 days (default 14). */
  validDays?: number;
}

/** How the slot digests were made: PBKDF2-SHA256 with this many iterations and bytes. */
export interface OfflineDeviceKdf {
  name: 'pbkdf2-sha256';
  iterations: number;
  length: number;
}

/** One offline sign-in: the slow digest of its 10-character code and the QR only the person's phone opens. */
export interface OfflineDeviceSlot {
  /** The slot number; Touchque never issues an index twice. */
  index: number;
  /** Base64. */
  salt: string;
  /** Base64: PBKDF2-SHA256(code, salt || ":" || index, kdf.iterations, kdf.length). */
  digest: string;
  /** The slot QR (`TQ4:`): show it on the device's screen; only the person's phone can open it. */
  qr: string;
  /** The same QR drawn with Unicode half blocks (lines separated by `\n`), for a terminal; null when it could not be drawn. */
  qrTerminal?: string | null;
}

/** A device's next offline sign-ins for one person. Nothing in it can produce a code. */
export interface OfflineDevicePack {
  /** The scope as Touchque stored it (id in lower case, name cleaned) and its epoch (random per person and device). */
  scope: OfflineDeviceScope & { epoch: string };
  account: string;
  /** ISO 8601: the slots are not valid after this time. */
  validUntil: string;
  /** Characters of a slot's code (10). */
  codeLength: number;
  kdf: OfflineDeviceKdf;
  slots: OfflineDeviceSlot[];
}

export interface OfflineDeviceRevokeOptions {
  /** The device's scope id. */
  scopeId: string;
  /** Only this person's packs on the device; leave it out to revoke every person's. */
  externalUsername?: string;
  /** Why, up to 64 characters (`lost`, `stolen`, `reinstalled`; default `revoked`). */
  reason?: string;
}

export interface OfflineDeviceRevokeResult {
  /** How many packs (one per person on the device) were revoked. */
  revoked: number;
}

/** A slot the device accepted while it had no network. */
export interface OfflineDeviceUse {
  index: number;
  /** When the person signed in (a Date, or an ISO 8601 string): within the last 60 days. */
  at: Date | string;
}

export interface OfflineDeviceReportOptions {
  scopeId: string;
  externalUsername: string;
  /** 1-100 slots. */
  used: OfflineDeviceUse[];
}

export interface OfflineDeviceReportResult {
  /** Slots recorded (one OFFLINE_DEVICE_SIGN_IN log row each). */
  recorded: number;
  /** Slots left out: an index never issued or repeated, or a time more than 60 days ago or in the future. */
  ignored: number;
}

// ─── Login Resource ──────────────────────────────────────────────

export type LoginType = 'LOGIN' | 'DISABLE_2FA' | string;

/** Label → value pairs, or an explicit ordered list of `{ label, value }`. */
export type LoginRequestDetails =
  | Record<string, string | number>
  | Array<{ label: string; value: string | number }>;

export interface LoginRequestOptions {
  /** User identifier in YOUR system */
  externalUsername: string;
  /**
   * The type of action requiring 2FA confirmation.
   * Built-in types: 'LOGIN', 'DISABLE_2FA'
   * Custom types can be created/configured in your Touchque Dashboard.
   */
  type: LoginType;
  /** Optional reference (e.g. your internal transaction ID) */
  referenceId?: string;
  
  /** The IP address of the user initiating the request. Touchque will resolve this to a City/Country. */
  clientIp?: string;
  /**
   * The User-Agent string of the user's browser/device. Shown on the approval
   * screen as the requesting browser and device (e.g. "Chrome · macOS").
   */
  userAgent?: string;
  /**
   * Transaction context shown on the approval screen, so the user sees what
   * they are approving — e.g. `{ Amount: '1,250.00 USD', Recipient: 'Jane Doe' }`.
   * Keys and values are displayed as-is, in the order given.
   *
   * Limits (the request is rejected with a 400 otherwise — never truncated):
   * at most 8 entries, labels up to 40 characters, values up to 120
   * characters, strings or numbers only, no control characters.
   *
   * Always set this from your server-side state, never from browser input.
   */
  details?: LoginRequestDetails;
  /** Require the user to authenticate with FaceID / TouchID on their device to approve this request. */
  requireBiometric?: boolean;
  /**
   * Force Number Matching (anti-push-bombing).
   * When true, the user must type a matching code shown on their screen to approve.
   * The backend also auto-enables this if MFA fatigue is detected (2+ failed requests in 10 min).
   */
  requireNumberMatch?: boolean;
  /**
   * Digits of the matching number when one is shown: `3` for 100–999.
   * The longer of this and your workspace policy wins: a request can
   * lengthen the number, never shorten it.
   */
  challengeDigits?: 2 | 3;
  /**
   * How long the push waits for the person, in seconds: 30 (default) to 300.
   * Longer suits a request the person has to read first, such as an AI agent
   * asking on their behalf.
   */
  expiresIn?: number;
  /**
   * A browser pairing by QR code (`tq.qrPairings`): the pairing id, scanned and
   * confirmed on the phone. Only the phone that scanned it is asked, once, with
   * number matching, for the user it scanned for. Not with `reply`.
   */
  qrPairing?: string;
  /**
   * Ask the person to type something back on the phone: today `kind: 'code'`, a sign-in code
   * another service sent them. `key` is a one-time P-256 public key (`newCodeReplyKey()`); the
   * phone encrypts what was typed to it and `login.status().reply.ct` hands back only the
   * ciphertext: open it with `openCodeReply`. Such a request lives 5 minutes. Not with `qrPairing`.
   */
  reply?: LoginReplyRequest;
  /**
   * Silent sign-ins: the browser's device-bound key proof, exactly as the
   * browser sent it (`X-Touchque-Browser` header, made by `@touchque/web`).
   * When the user approves this request on the phone (or with a passkey),
   * Touchque remembers the browser, so a later `risk.check` can let the same
   * browser in without asking. Pass it through untouched; an invalid proof
   * only means "a browser Touchque does not know".
   */
  browserProof?: string;
  /**
   * The end user's page check from \`@touchque/web\` (\`startClientSignals().encode()\`),
   * passed through untouched: a browser driven by software (automation, an
   * AI browser agent) is never silent and asks with number matching, or is
   * refused where the workspace blocks it (403 \`automated_client\`).
   */
  clientSignals?: string;
  /**
   * The Touchque Device Risk report (from the Device Risk SDK's tag or
   * collect call), passed through untouched; optional. Used only when your
   * workspace turned Device risk on: its signals only ever ask for more
   * (never silent, number matching or a passkey), and a device your admin
   * marked "step up always" asks at once.
   */
  deviceRisk?: string;
  /**
   * The Touchque Device Risk identification (from the Device Risk SDK's tag:
   * its \`touchque_request_id\` form field or \`X-Touchque-Device\` header, or its
   * identify call); optional. Preferred over \`deviceRisk\`. Usable for this
   * account only. Sent whenever it is a string, cut to 64 characters: \`''\`
   * says the page should have carried one and did not
   * (\`device_identification_missing\`, measured only). Leave it out on pages
   * without the tag.
   */
  deviceRiskRequestId?: string;
  /**
   * The sign-in this request belongs to: the `correlationId` of the
   * `risk.check` (or the passkey sign-in step-up) that came before it for the
   * same user, within 10 minutes. Touchque's risk engine then reads them as
   * one sign-in. Any other value is ignored.
   */
  parentCorrelationId?: string;
  /**
   * Your page can run a passkey ceremony for this request (`@touchque/web`
   * `passkeys.approveLogin`). When Touchque's risk check asks for a
   * phishing-resistant approval and the user has a passkey, the request then
   * waits for the passkey (`requiresPasskey`) instead of a push. Default false.
   */
  passkeyCapable?: boolean;
  /**
   * For your Touchque Actions only (`event.context`): roles, plan, amount…
   * Any JSON object up to 4 KB. Never shown on the phone.
   */
  context?: Record<string, unknown>;
  /**
   * When the user's sign-in security last changed in YOUR system (a password
   * reset, a new email…). Touchque adds what it saw itself (the phone linked,
   * moved or recovered, passkeys added or removed) and gives access rules and
   * Actions the minutes since each: `minutesSince.mfaChange`, `.deviceChange`,
   * `.passwordChange`, `.emailChange`, `.phoneChange`, `.anyChange`.
   * Example rule: refuse `PAYOUT_CHANGE` within 24 hours of a 2FA change.
   */
  securityChanges?: SecurityChanges;
  /**
   * Where the action sends money or value. The phone shows it in full, first
   * and in groups of four, with a warning above it when it looks like one the
   * user used before but is not the same. Do not repeat it in `details`.
   */
  destination?: Destination;
  /** Language of the rows Touchque adds (the destination and its warning). Default `'tr'`. */
  locale?: 'tr' | 'en';
}

export type SecurityChangeKind = 'password' | 'mfa' | 'device' | 'email' | 'phone';

/** When each kind last changed: an ISO 8601 time, epoch milliseconds or a Date. */
export type SecurityChanges = Partial<Record<SecurityChangeKind, string | number | Date>>;

export type DestinationKind = 'iban' | 'account' | 'wallet' | 'address' | 'payee';

export interface Destination {
  kind: DestinationKind;
  /** The IBAN, account number, wallet address, delivery address or payee name. An IBAN must pass its check digits. */
  value: string;
  /** Destinations of this kind the user already uses in your system (saved payees, addresses); at most 50. */
  known?: string[];
}

export interface DestinationLookalike {
  field: string;
  reason: 'same_start_and_end' | 'confusable' | 'near_miss' | 'mixed_script';
  /** The known destination it resembles, masked (`TR33…1326`). */
  similarTo?: string;
}

/** What Touchque made of the request's `destination` (also shown on the phone). */
export interface DestinationCheck {
  /** The user approved it before, or it is in `known`. */
  known: boolean;
  /** Earlier destinations it looks like without being the same; empty when none. */
  lookalike: DestinationLookalike[];
}

export interface LoginRequestResponse {
  requestId: string;
  /** Challenge code for number matching UI (if enabled for this integration) */
  challengeCode?: string;
  /**
   * "Why?" case code of this decision (`K7P-2QX`). Show it to the user ("Tell
   * your support team: K7P-2QX"); your team opens the whole decision (each
   * check, the rule that matched, what would have let it through) by this code
   * in the dashboard (Logs → Look up a case).
   */
  caseCode?: string;
  /** Why number matching or a passkey is needed (a fixed list, never a score); absent for a plain push. */
  reasons?: RiskReason[];
  /** How risky the risk engine found it (see {@link RiskLevel}); absent from older servers. */
  riskLevel?: RiskLevel;
  message: string;
  expiresAt: string;
  /**
   * Present only when this integration has behavioral biometrics enabled
   * (TenantPolicy.behavioralBiometricsEnabled). Pass this down to your
   * frontend along with `requestId` to initialize the behavioral widget in
   * `@touchque/web` (`tq.behavioral.attach(...)`), scoped to your 2FA
   * challenge UI. Single-purpose and short-lived — do not reuse across requests.
   */
  telemetryToken?: string;
  /**
   * The workspace policy requires a phishing-resistant factor for this action:
   * no push was sent. Approve it with a passkey in the browser
   * (`@touchque/web` `passkeys.approveLogin({ requestId })`).
   */
  requiresPasskey?: boolean;
  /**
   * Mirror Alarm: have the page that shows this sign-in load `url` (a hidden
   * image) and send a beacon to it (`@touchque/web` does both). A page that is
   * not on your site, i.e. a real-time phishing proxy, gets the approval
   * refused (webhook reason `phishing_origin`). Allow its host in your CSP
   * `img-src` and `connect-src`.
   */
  canary?: { url: string };
  /** Only with a `destination`: whether the user used it before and what it looks like. */
  destination?: DestinationCheck;
}

/** How an approved request was confirmed, and whether that is phishing-resistant. */
export interface ApprovalAssurance {
  /** true only for passkeys (WebAuthn): the signature is bound to your site's origin. */
  phishingResistant: boolean;
  /** 'passkey' | 'push' | 'recovery_code' | ... */
  method: string | null;
}

export type LoginStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED';

/** What `login.consume` answers: the approved request, used up by this call. */
export interface ConsumeResponse {
  consumed: true;
  requestId: string;
  externalUsername: string;
  type: string;
  referenceId: string | null;
  details: Array<{ label: string; value: string }> | null;
  confirmedVia: string | null;
  assurance: ApprovalAssurance | null;
  /** Device-signed proof of what was approved, when the phone holds a hardware key. */
  approvalProof: import('./approvalProof').ApprovalProof | null;
  /** Vishing Shield fields, as on `login.status`. */
  provisional?: boolean;
  reconfirmedAt?: string | null;
  revoked?: boolean;
  revokeReason?: 'UNDO' | 'COACHED' | null;
}

export interface LoginStatusResponse {
  status: LoginStatus;
  /** How the request was confirmed ('DEVICE', 'WEBAUTHN', ...); null until confirmed */
  confirmedVia?: string | null;
  /**
   * Device-signed proof of what was approved (only when the approving phone
   * holds a Secure Enclave key). Check it with `verifyApprovalProof`.
   */
  approvalProof?: import('./approvalProof').ApprovalProof | null;
  /** Set once CONFIRMED: rely on `assurance.phishingResistant` for high-assurance sessions. */
  assurance?: ApprovalAssurance | null;
  /**
   * The request can only be approved with a passkey: a phishing-resistant
   * policy, or the Vishing Shield moved it to a passkey at the phone tap
   * because the user was on a call (it is still PENDING then).
   */
  requiresPasskey?: boolean;
  /**
   * When the request expires (ISO 8601), as it is now: a request moved to a
   * passkey during a call gets 180 s more for the ceremony.
   */
  expiresAt?: string;
  /**
   * Vishing Shield: approved on the phone during a call. Still CONFIRMED;
   * the user's critical actions are refused (`blocked` / `provisional`) until
   * the phone re-confirms it after the call (`reconfirmedAt`) or the user
   * takes it back (`revoked`).
   */
  provisional?: boolean;
  /** When the phone re-confirmed a provisional approval after the call. */
  reconfirmedAt?: string | null;
  /** The user took this approval back on the phone: end what was built on it. */
  revoked?: boolean;
  /** `COACHED`: someone on the phone told the user to approve. `UNDO`: the user undid it. */
  revokeReason?: 'UNDO' | 'COACHED' | null;
  /** How risky the risk engine found the request (see {@link RiskLevel}); absent from older servers. */
  riskLevel?: RiskLevel;
  /**
   * A request made with `reply`, once the person typed it back: the ciphertext only. Open it
   * with `openCodeReply(privateKey, requestId, reply.ct)`. A CONFIRMED request without it was
   * approved without typing (an older app).
   */
  reply?: { ct: string; at?: string | null };
}

export interface WaitForApprovalOptions {
  requestId: string;
  /** How long to poll in total, ms (default: 30000 = 30s) */
  timeout?: number;
  /** Polling interval, ms (default: 1500) */
  pollInterval?: number;
}

/**
 * What `login.verify()` hands `onChallenge` as soon as the request exists,
 * before it waits: show `challengeCode` to the user now; the phone asks for it.
 */
export interface VerifyChallenge {
  requestId: string;
  /** The number to show when number matching is on (absent otherwise). */
  challengeCode?: string;
  expiresAt: string;
  /** Why number matching is needed (absent for a plain push). */
  reasons?: RiskReason[];
  /** The "Why?" case code of this decision. */
  caseCode?: string;
}

/** Options of `login.verify()` on top of the request's own. */
export interface VerifyOptions extends LoginRequestOptions {
  /** How long to wait for the user, in ms (default 30 000). */
  timeout?: number;
  pollInterval?: number;
  /**
   * Called once, right after the request is created and before any waiting,
   * with the number to show (number matching: the phone asks the user for
   * it). Not called when only a passkey can approve (verify() then throws
   * TouchquePasskeyRequiredError at once). An error it throws, or a promise
   * it returns that rejects, is logged and ignored: verify() keeps waiting.
   * Its return value is otherwise ignored.
   */
  onChallenge?: (challenge: VerifyChallenge) => unknown;
}

export interface WaitForApprovalResult {
  approved: boolean;
  status: LoginStatus;
}

// ─── Risk Resource (silent sign-ins) ─────────────────────────────

export interface RiskCheckOptions {
  /** User identifier in YOUR system */
  externalUsername: string;
  /** The action the user is about to do (default `'LOGIN'`). A critical action always asks. */
  type?: LoginType;
  /** End user's IP address: compared with the networks of the user's earlier approved sign-ins. */
  clientIp?: string;
  userAgent?: string;
  /** The browser's device-bound key proof (`X-Touchque-Browser`), passed through untouched. */
  browserProof?: string;
  /** The end user's page check from `@touchque/web` (`startClientSignals().encode()`): software driving the browser is never silent. */
  clientSignals?: string;
  /** The Touchque Device Risk report (from the Device Risk SDK's tag or collect call), passed through untouched; optional. A device signal is never silent. */
  deviceRisk?: string;
  /**
   * The Touchque Device Risk identification (from the Device Risk SDK's tag: its `touchque_request_id`
   * field or `X-Touchque-Device` header, or its identify call); optional. Preferred over `deviceRisk`.
   * Sent whenever it is a string, cut to 64 characters; `''` says the page should have carried one and did not.
   */
  deviceRiskRequestId?: string;
  /**
   * Your own limit on how long ago the last phone approval in this browser
   * may be, in seconds (integer, 0 = always ask). Touchque never goes beyond
   * its own limit (7 days).
   */
  maxAgeSeconds?: number;
  /** For your Touchque Actions only (`event.context`). Any JSON object up to 4 KB. */
  context?: Record<string, unknown>;
}

/** One reason behind a `risk.check` answer. Show `text` or translate `code`. */
export interface RiskReason {
  /**
   * Why it was silent: `known_browser`, `recent_approval`, `same_phone`,
   * `familiar_network`, `no_risk_signal`. Why it asks: `no_browser_key`,
   * `new_browser`, `approval_too_old`, `policy_every_sign_in`, `other_phone`,
   * `new_country`, `new_network`, `network_unknown`, `hosting_network`,
   * `critical_action`, `sensitive_action`, `risk_signal`, `push_fatigue`,
   * `fraud_report`, `new_factor`, `vishing_shield`, `checks_incomplete`,
   * `silent_mode_shadow`, `phone_not_linked`, `frozen`, `automated_client`,
   * … New codes are added in minor versions. `action`: one of your Touchque
   * Actions asked (`text` is its reason, `action` its slug).
   */
  code: string;
  /** English text. */
  text: string;
  /** With `code: 'action'`: the slug of the Action. */
  action?: string;
}

export interface RiskCheckResult {
  /**
   * `false` only when Touchque answered exactly `prompt: false`: nothing
   * about this sign-in is new, let the user in without a push. Anything else
   * (including an unreadable answer) is `true`: ask on the phone as usual.
   */
  prompt: boolean;
  reasons: RiskReason[];
  /**
   * "Why?" case code of this decision (`K7P-2QX`). Show it to the user ("Tell
   * your support team: K7P-2QX"); your team opens the whole decision (each
   * check, the rule that matched, what would have let it through) by this code
   * in the dashboard (Logs → Look up a case).
   */
  caseCode?: string;
  /** How sure Touchque is that this is the user (default `'normal'`). */
  assurance: 'high' | 'normal' | 'low';
  /**
   * `'shadow'`: silent sign-ins are only measured for this workspace, so
   * `prompt` is always true and the reasons say what would have happened.
   */
  silentMode: 'enforce' | 'shadow';
  /**
   * This check's id. When it asks (`prompt: true`), pass it as
   * `parentCorrelationId` on the `login.request` that follows for the same
   * user (within 10 minutes): Touchque then reads both as one sign-in.
   * Absent from older servers.
   */
  correlationId?: string;
}

export interface RiskBrowsersOptions {
  externalUsername: string;
}

/** A browser Touchque knows for a user: one the user approved on the phone (or with a passkey). */
export interface RiskBrowser {
  /** RFC 7638 thumbprint of the browser's key: pass it to `forgetBrowsers` to forget this one. */
  thumbprint: string;
  label: string | null;
  createdAt: string;
  /** Last phone or passkey approval in this browser. */
  lastMfaAt: string | null;
  /** How that approval was given, e.g. `'push'` or `'passkey'`. */
  lastMfaMethod: string | null;
  lastSeenAt: string | null;
  /** Last sign-in Touchque let through without asking. */
  lastSilentAt: string | null;
}

export interface RiskBrowsersResponse {
  browsers: RiskBrowser[];
}

export interface ForgetBrowsersOptions {
  externalUsername: string;
  /** One browser; leave out to forget every browser of the user (e.g. after a password reset). */
  thumbprint?: string;
}

export interface ForgetBrowsersResponse {
  forgotten: number;
}

// ─── Recovery Resource (Never Locked Out) ────────────────────────

export type RecoveryStatus = 'AWAITING_DEVICE' | 'VOUCHING' | 'COOLING' | 'COMPLETED' | 'VETOED' | 'EXPIRED' | 'FAILED';

export interface RecoveryVoucherEligibility {
  externalUsername: string;
  /** Can vouch today: a linked phone with a hardware key, not frozen, not on probation. */
  eligible: boolean;
  /** Why not: `no_phone`, `no_hardware_key`, `keys_lost`, `frozen`, `on_probation`, `same_phone`. */
  reason?: string;
}

export interface RecoveryVouchersResponse {
  externalUsername: string;
  vouchers: RecoveryVoucherEligibility[];
  updatedAt: string | null;
  /** The user's own account is on probation after a vouch recovery until then. */
  probationUntil: string | null;
}

export interface SetRecoveryVouchersOptions {
  externalUsername: string;
  /** Other users of your workspace; at most 5 are kept. Ask for the user's phone before you change it. */
  vouchers: string[];
}

export interface StartRecoveryOptions extends RiskEvidenceOptions {
  externalUsername: string;
  /** The user's IP address (the risk engine and the vouchers see it). */
  clientIp?: string;
  userAgent?: string;
  /** How the vouchers know the user. */
  displayName?: string;
  /** Fill up a short named list, e.g. with the organization's admins. */
  fallbackVouchers?: string[];
  /** More vouchers than the floor of 2. */
  required?: number;
  /** A longer cooling-off than the floor of 15 minutes (default 60). */
  coolOffMinutes?: number;
  /** What the vouchers' phones show instead of the default English lines. */
  details?: Array<{ label: string; value: string }>;
  /** What the old phone shows (approve to move now, reject to stop) instead of the default English lines. */
  noticeDetails?: Array<{ label: string; value: string }>;
}

export interface RecoveryVoucherState {
  externalUsername: string;
  source?: 'nominated' | 'fallback';
  state: 'waiting' | 'pending' | 'approved' | 'expired' | 'unreachable';
  /** The number this voucher must type, while their request is open. */
  code: string | null;
}

export interface RecoveryReceipt {
  seq: number;
  at: string;
  step: string;
  actor: Record<string, unknown>;
  data: Record<string, unknown>;
  prev: string | null;
  hash: string;
}

export interface RecoveryCase {
  recoveryId: string;
  externalUsername: string;
  method: 'vouch' | 'old_phone' | 'transfer';
  status: RecoveryStatus;
  required: number;
  approvals: number;
  vouchers: RecoveryVoucherState[];
  oldPhone: { notified: boolean; code: string | null };
  coolOffMinutes: number;
  coolOffUntil: string | null;
  elevated: boolean;
  reasons: string[];
  location: string | null;
  newPhoneBound: boolean;
  expiresAt: string;
  completedAt: string | null;
  endedReason: string | null;
  endedBy: string | null;
  createdAt: string;
  receipts: RecoveryReceipt[];
}

export interface RecoveryStarted extends RecoveryCase {
  /** One-time; shown once. */
  bindCode: string;
  /** Show it as a QR: the Touchque app on the new phone scans it. */
  bindUri: string;
  /** "Why?" case code of the decision to start it (`K7P-2QX`); absent from older servers. */
  caseCode?: string;
  /** How risky the risk engine found the start (see {@link RiskLevel}); `reasons` says why the bar was raised. */
  riskLevel?: RiskLevel;
}

export interface VetoRecoveryOptions {
  /** Who stopped it, e.g. the admin's e-mail (shown in the receipts). */
  by?: string;
  /** Default `partner_veto`. */
  reason?: string;
}

export interface ListRecoveriesOptions {
  externalUsername?: string;
  /** Only running recoveries of the workspace. */
  open?: boolean;
}

// ─── Webhook Resource ────────────────────────────────────────────

export interface VerifyWebhookOptions {
  /** Raw request body as string, exactly as received (before JSON.parse). */
  rawBody: string;
  /**
   * The signature to check against. Pass the value of the `x-signature`
   * header. Optional: if omitted, the SDK falls back to the `signature`
   * field Touchque also embeds in the JSON body.
   */
  signature?: string;
  /**
   * Reject the webhook if its `timestamp` is more than this many seconds
   * from now (replay protection). Default 300 (5 minutes). Set to 0 to
   * disable the freshness check.
   */
  toleranceSeconds?: number;
  /**
   * De-duplicates deliveries by their signed `jti`. A second delivery with
   * the same `jti` throws `TouchqueWebhookReplayError`. Use
   * `MemoryWebhookReplayCache` for a single process, or implement this
   * interface over Redis / your database when you run several instances.
   */
  replayCache?: WebhookReplayCache;
}

/**
 * Storage for webhook `jti`s already accepted. `checkAndSet` must atomically
 * record `jti` for `ttlSeconds` and return `true` if it was NOT seen before.
 */
export interface WebhookReplayCache {
  checkAndSet(jti: string, ttlSeconds: number): boolean;
}

export interface WebhookPayload {
  event: string;
  requestId: string;
  externalUsername: string;
  /**
   * A login result: `SUCCESS` or `REJECTED`. An event webhook may carry its
   * own (a recovery's, for example).
   */
  status: 'SUCCESS' | 'REJECTED' | (string & {});
  timestamp: string;
  /**
   * On a SUCCESS webhook, the approving phone's device-signed proof of what
   * was approved (when it holds a Secure Enclave key). Check it with
   * `verifyApprovalProof` before releasing money or data.
   */
  approvalProof?: import('./approvalProof').ApprovalProof;
  /** On SUCCESS: how it was approved and whether that was phishing-resistant. */
  assurance?: ApprovalAssurance;
  /** On REJECTED: why (see `WebhookReasons`). Treat unknown values as a rejection. */
  reason?: string;
  /** On SUCCESS: approved during a call (Vishing Shield); an `APPROVAL_RECONFIRMED` or `APPROVAL_REVOKED` event follows. */
  provisional?: boolean;
  /**
   * A login result: the request's score, a capped sum of the risk flags' weights (not a
   * probability, and not comparable across flags). Read `riskLevel` instead.
   */
  riskScore?: number;
  /** A login result: how risky the risk engine found the request (see {@link RiskLevel}); absent from older servers. */
  riskLevel?: RiskLevel;
  [key: string]: unknown;
}

/**
 * `reason` values of a REJECTED login webhook. Treat a value you do not know
 * as a rejection: new ones are added in minor versions.
 */
export const WebhookReasons = {
  /** The user tapped Reject. */
  USER_REJECTED: 'user_rejected',
  /** The user said "this wasn't me": 2FA is frozen. */
  USER_REPORTED_FRAUD: 'user_reported_fraud',
  /** The user said someone on the phone told them to approve: 2FA is frozen; treat it as a takeover in progress. */
  USER_REPORTED_COACHED: 'user_reported_coached',
  /** An AI agent's request: the user said no and blocked the agent from asking them again (no 2FA freeze). */
  USER_BLOCKED_AGENT: 'user_blocked_agent',
  /** Approved, then refused by the risk engine on evidence seen at the tap. */
  RISK_REVERSED: 'risk_reversed',
  /** Refused for now; the user's next request asks for number matching. */
  RISK_STEP_UP: 'risk_step_up',
  /** The approval carried a device signature that did not verify. */
  APPROVAL_SIGNATURE_INVALID: 'approval_signature_invalid',
  /** The phone reports itself jailbroken or tampered and the action is critical. */
  DEVICE_INTEGRITY_FAILED: 'device_integrity_failed',
  /** Vishing Shield: approved during a call (or with the screen shared / remote-controlled), critical, and no passkey to fall back on. */
  VISHING_SUSPECTED: 'vishing_suspected',
  /** Mirror Alarm: the sign-in page was not on your site (a real-time phishing proxy). */
  PHISHING_ORIGIN: 'phishing_origin',
} as const;

/**
 * `event` values of Touchque's event webhooks (same `callbackUrl` as the
 * login results). Ignore types you do not know.
 */
export const WebhookEvents = {
  DEVICE_LINKED: 'DEVICE_LINKED',
  DEVICE_UNLINKED: 'DEVICE_UNLINKED',
  PASSKEY_REGISTERED: 'PASSKEY_REGISTERED',
  PASSKEY_DELETED: 'PASSKEY_DELETED',
  /** After the call, the user confirmed a provisional approval was theirs: critical actions are allowed again. */
  APPROVAL_RECONFIRMED: 'APPROVAL_RECONFIRMED',
  /** The user took an approval back (`reason`: `COACHED` or `UNDO`): end the session or stop the action built on it. */
  APPROVAL_REVOKED: 'APPROVAL_REVOKED',
  /** Mobile SDK: send this push to your app with your own APNs / FCM keys (`mobilePushFromWebhook`). */
  MOBILE_PUSH: 'MOBILE_PUSH',
  // Never Locked Out (tq.recovery): each carries `recoveryId` and `status`.
  /** A recovery started for a user whose phone is gone. */
  RECOVERY_STARTED: 'RECOVERY_STARTED',
  /** The new phone scanned the recovery QR. */
  RECOVERY_DEVICE_BOUND: 'RECOVERY_DEVICE_BOUND',
  /** Enough vouchers approved; the cooling-off runs until `coolOffUntil`. */
  RECOVERY_COOLING: 'RECOVERY_COOLING',
  /** The account moved to the new phone (`method`: `vouch` or `old_phone`; `probationUntil` after a vouch). */
  RECOVERY_COMPLETED: 'RECOVERY_COMPLETED',
  /** The old phone, a voucher or an admin stopped the recovery (`reason`, `by`). */
  RECOVERY_VETOED: 'RECOVERY_VETOED',
  /** The recovery ran out of time, or a new one replaced it (`reason`). */
  RECOVERY_EXPIRED: 'RECOVERY_EXPIRED',
  /** The recovery failed (`reason`: `not_enough_approvals`, `new_phone_key_changed`, `account_gone`). */
  RECOVERY_FAILED: 'RECOVERY_FAILED',
  // Help desk (tq.assist): each carries `assistId` (except ASSIST_CLAIM_UNVERIFIED), `agentRef` and `agentName`.
  /** An IT agent opened a help-desk session on a person's account. */
  ASSIST_OPENED: 'ASSIST_OPENED',
  /** The help-desk session ended (`reason`). */
  ASSIST_ENDED: 'ASSIST_ENDED',
  /** The person confirmed on their phone that they are on the call with IT (`requestId`, `action`, `caseCode`). */
  ASSIST_CHECK_PASSED: 'ASSIST_CHECK_PASSED',
  /** The check failed (`outcome`: `wrong_number`, `not_me`, `coached`, `declined`): page someone. */
  ASSIST_CHECK_FAILED: 'ASSIST_CHECK_FAILED',
  /** The help desk lifted the person's 2FA freeze after a passed check on their phone (`requestId`). */
  ASSIST_UNFROZEN: 'ASSIST_UNFROZEN',
  /** The person checked on their phone that the IT agent working on their account is real. */
  ASSIST_CLAIM_CONFIRMED: 'ASSIST_CLAIM_CONFIRMED',
  /** Someone said they were from IT and nobody from IT was working on the account (`caseCode`): page someone. */
  ASSIST_CLAIM_UNVERIFIED: 'ASSIST_CLAIM_UNVERIFIED',
  // AI agents (tq.agents): changes partners may act on, and what Touchque noticed.
  /** An AI agent was registered. */
  AGENT_CREATED: 'AGENT_CREATED',
  /** An AI agent was suspended (through the API or the dashboard): its tokens stopped working. */
  AGENT_SUSPENDED: 'AGENT_SUSPENDED',
  /** An AI agent may act again. */
  AGENT_RESUMED: 'AGENT_RESUMED',
  /** An AI agent was revoked for good. */
  AGENT_REVOKED: 'AGENT_REVOKED',
  /** A key was added to an AI agent. */
  AGENT_KEY_ADDED: 'AGENT_KEY_ADDED',
  /** A key was removed from an AI agent; tokens bound to it stopped working. */
  AGENT_KEY_REMOVED: 'AGENT_KEY_REMOVED',
  /** The kill switch stopped every AI agent of the workspace. */
  AGENTS_PAUSED: 'AGENTS_PAUSED',
  /** The kill switch was turned off. */
  AGENTS_RESUMED: 'AGENTS_RESUMED',
  /** An AI agent's policy changed. */
  AGENT_POLICY_CHANGED: 'AGENT_POLICY_CHANGED',
  /** The workspace's agent policy (every agent's floor) changed. */
  AGENT_WORKSPACE_POLICY_CHANGED: 'AGENT_WORKSPACE_POLICY_CHANGED',
  /** An approval token was used. */
  AGENT_APPROVAL_REDEEMED: 'AGENT_APPROVAL_REDEEMED',
  /** A person stopped an AI agent from asking them ("this wasn't me", coached, or three rejections). */
  AGENT_BLOCKED_BY_PERSON: 'AGENT_BLOCKED_BY_PERSON',
  /** An admin let an AI agent ask a person again. */
  AGENT_UNBLOCKED_FOR_PERSON: 'AGENT_UNBLOCKED_FOR_PERSON',
  /** An AI agent sent the same request to the same person three times in 10 minutes. */
  AGENT_LOOP_DETECTED: 'AGENT_LOOP_DETECTED',
  /** An AI agent asked a person for a mandate. */
  AGENT_MANDATE_REQUESTED: 'AGENT_MANDATE_REQUESTED',
  /** A mandate was ended. */
  AGENT_MANDATE_REVOKED: 'AGENT_MANDATE_REVOKED',
  /** An AI agent's text carried an instruction to the model or a link that carries data; the request was refused. */
  AGENT_INJECTION_SUSPECTED: 'AGENT_INJECTION_SUSPECTED',
  /** An approval came back sooner than a person can answer; it is never usable. */
  AGENT_INHUMAN_APPROVAL: 'AGENT_INHUMAN_APPROVAL',
  /** A new or renamed AI agent's name read like another agent's; it was refused. */
  AGENT_LOOKALIKE_NAME: 'AGENT_LOOKALIKE_NAME',
} as const;

// ─── Protect Wrapper ─────────────────────────────────────────────

export interface ProtectOptions<TArgs extends any[]> {
  /** The action type (e.g. 'WITHDRAW', 'LOGIN') */
  type: string;
  /** Function to extract the externalUsername from the wrapped function's arguments */
  getUserIdentifier: (...args: TArgs) => string;
  /** Optional function to extract a referenceId from the arguments */
  getReferenceId?: (...args: TArgs) => string | undefined;
  /**
   * Optional function returning the end user's request context (IP address,
   * User-Agent) and transaction details shown on the approval screen.
   */
  getContext?: (...args: TArgs) => Pick<LoginRequestOptions, 'clientIp' | 'userAgent' | 'details'> | undefined;
  /** Timeout in ms */
  timeout?: number;
  /** Polling interval in ms */
  pollInterval?: number;
  /** Show the number to the user as soon as the request exists (see `VerifyOptions.onChallenge`). */
  onChallenge?: VerifyOptions['onChallenge'];
}

// ─── Errors ──────────────────────────────────────────────────────

export interface TouchqueErrorData {
  error?: string;
  message?: string;
  code?: string;
  /**
   * Why: an offline code that was not approved (`invalid_code`, `locked`, `expired`, `used`, …), or
   * what lies behind `code`: `'action'` (one of your Touchque Actions) or `'risk'` for
   * `passkey_required`, `'action'`, `'risk'`, `'geo_policy'`, `'access_policy'`… for `blocked`.
   */
  reason?: string;
  /**
   * `POST /offline/totp/verify`: what refused the code (`'action'`, `'risk'` with `passkey_required`;
   * `'action'`, `'geo_policy'`, `'access_policy'`, `'automated_client'` with `blocked`).
   */
  blockedBy?: string;
  /** Offline sign: wrong codes left before the challenge locks. */
  attemptsLeft?: number;
  /** Seconds to wait before retrying (429 / 423, 503 `risk_unavailable`). */
  retryAfter?: number;
  /**
   * The code to show the user: a refusal's "Why?" case code (`K7P-2QX`), or on a 5xx the
   * error code (`7K2-P9Q-XMB`: 9 characters, XXX-XXX-XXX) that Touchque support looks up.
   */
  caseCode?: string;
  /** The `X-Request-Id` of the call: Touchque's answer header, else the body's, else the one sent. Log it. */
  requestId?: string;
  /** Where to send the user instead, e.g. `never_locked_out` on a help-desk check with no phone. */
  route?: string;
  /** The feature a `feature_not_in_plan` / `feature_read_only` / `feature_off` refusal is about (`device_risk`…). */
  feature?: string;
  /** Touchque Login Management API: the request field a refusal is about (`passkeyDomain`, `url`, `enabled`…). */
  field?: string;
  /** `passkeys_exist`: how many customer passkeys the change would leave behind. */
  count?: number;
}

// ─── Help desk (assist sessions) ─────────────────────────────────

export interface OpenAssistOptions {
  /** The person IT is helping. */
  externalUsername: string;
  /** The signed-in agent: `name` (and `title`) are shown on the person's phone; `ref` is your id for them (default `name`). */
  agent: { name: string; title?: string; ref?: string };
  /** A ticket or a few words, for the log. */
  reason?: string;
  /** 5–120. Default 30. */
  ttlMinutes?: number;
  /** Send the person's phone the calm notice. Default true. */
  notify?: boolean;
}

export type AssistCheckOutcome = 'pending' | 'verified' | 'wrong_number' | 'not_me' | 'coached' | 'declined' | 'expired';

export interface AssistCheck {
  requestId: string;
  action: string;
  actionText: string;
  outcome: AssistCheckOutcome;
  createdAt: string;
  spentAt: string | null;
  expiresAt: string | null;
}

export interface AssistSession {
  id: string;
  externalUsername: string;
  status: 'OPEN' | 'ENDED';
  agent: { ref: string; name: string; title: string | null };
  reason: string | null;
  notified: boolean;
  openedAt: string;
  expiresAt: string;
  endedAt: string | null;
  /** `ended`, `expired`, `replaced`, or yours. */
  endedReason: string | null;
  /** The person has a working Touchque phone to check on; false: Never Locked Out. */
  phone: boolean;
  frozen: boolean;
  checks: AssistCheck[];
}

export interface VerifyAssistOptions {
  /** `reset_2fa`, `reset_password`, `activation_link`, `recovery_link`, `unlock`, `new_phone`, `remove_passkey`, or your own (lowercase, digits, underscores). */
  action: string;
  /** Shown on the phone: "IT (<agent>) is about to <actionText>". */
  actionText?: string;
  /** Your own lines for the phone instead of the default. */
  details?: Array<{ label: string; value: string }>;
}

export interface AssistCheckStarted {
  requestId: string;
  /** Show it to the agent only: they read it to the person, who types it on the phone. */
  challengeCode: string;
  expiresAt: string;
  action: string;
}

// ── QR pairing (tq.qrPairings) ──

/** Where a browser pairing stands. */
export type QrPairingState = 'waiting' | 'scanned' | 'confirmed' | 'requested' | 'approved' | 'refused' | 'reported' | 'expired';

export interface CreateQrPairingOptions {
  /** RFC 7638 thumbprint of the browser's key, base64url (`@touchque/web` `browserKey.thumbprint()`). */
  keyThumbprint: string;
  /** The end user's IP: the phone is told where the browser is and whether it is on the same network. */
  clientIp?: string;
  /** The end user's User-Agent. */
  userAgent?: string;
  /** A short name the phone shows, e.g. "Chrome 155". */
  browser?: string;
  /** E.g. "macOS 15". */
  os?: string;
  /** How long the QR code can be scanned: 30 to 300 seconds (default 120). */
  ttlSeconds?: number;
}

export interface CreatedQrPairing {
  pairingId: string;
  expiresAt: string;
  /** The one-time nonce in the QR code (Touchque keeps only its SHA-256). */
  nonce: string;
  /** What the QR code says: `touchque://pair-browser?v=1&p=…&n=…&k=…`. */
  uri: string;
}

export interface QrPairingProximity {
  sameNetwork: boolean | null;
  sameCountry: boolean | null;
  /** `different_country`, `different_network`. */
  warnings: string[];
}

export interface QrPairing {
  pairingId: string;
  state: QrPairingState;
  keyThumbprint: string;
  expiresAt: string;
  /** The login request made with this pairing, once asked. */
  requestId?: string | null;
  /** Present once scanned: the user whose account is on the phone that scanned. */
  externalUsername?: string;
  scannedAt?: string;
  confirmedAt?: string | null;
  phone?: { country: string | null; location: string | null };
  browser?: { country: string | null; location: string | null };
  proximity?: QrPairingProximity;
  /** Why it was refused (by you, or declined on the phone). */
  outcome?: { reason: string; message: string; caseCode: string | null; deviceCode: string | null; at: string };
  /** The person said someone told them to scan it: their 2FA is frozen. */
  reportedAt?: string;
}

export interface RefuseQrPairingOptions {
  reason: 'policy' | 'device_not_approved' | 'too_many_browsers' | 'rate_limited' | 'no_account' | 'other';
  /** What the phone shows, up to 300 characters of plain text. */
  message: string;
  /** A "Why?" case code for your support team (`ABC-123`). */
  caseCode?: string;
  /** Your code for the computer (`ABC-123`), shown on the phone. */
  deviceCode?: string;
}

/** `login.request` `reply`: what the person types back on the phone, encrypted to `key`. */
export interface LoginReplyRequest {
  kind: 'code';
  /** Your one-time P-256 public key: `newCodeReplyKey().publicKey`. */
  key: string;
  /** Where the code went, shown on the phone. */
  channel?: 'sms' | 'whatsapp' | 'email' | 'app' | 'backup' | 'other';
  /** The masked number or address it went to (`+**********26`), shown on the phone; at most 40 characters. */
  target?: string;
}

// ─── Safe Guard (Safe transactions approved on the phone) ────────

/** How TouchqueSafeGuard treats a transaction: `governance` is scheduled and waits; `exit` is the emergency exit. */
export type SafeTxClass = 'tighten' | 'ordinary' | 'governance' | 'exit';

/** The guard's settings for this Safe, as you read them from chain. */
export interface SafeGuardConfig {
  threshold: number;
  govThreshold: number;
  /** Seconds. */
  govDelay: number;
  /** Seconds. */
  exitDelay: number;
  /** With the address lock on, a payment or allowance outside the address book is a governance change. */
  recipientLock?: boolean;
}

/** An entry of the guard's address book: the phone names the address with its label. */
export interface SafeGuardRecipient {
  address: string;
  /** At most 64 bytes, without control, bidi or invisible characters. */
  label?: string;
}

/** The raw Safe transaction and what the phone needs to decode it like the guard. */
export interface SafeGuardTx extends SafeTxTarget {
  config: SafeGuardConfig;
  /** MultiSendCallOnly contracts the guard opens call by call (at most 5). */
  batchTargets?: string[];
  recipients?: SafeGuardRecipient[];
  /** This approver's index in the guard: the approval names it. */
  approverIndex: number;
  /** The language of the rows on the phone, `'tr'` by default. */
  locale?: 'en' | 'tr';
}

export interface SafeGuardRequestOptions {
  /** User identifier in YOUR system (the approver). */
  externalUsername: string;
  /** An action type from your dashboard. */
  type: string;
  safeTx: SafeGuardTx;
  /** Your own id for this transaction. */
  referenceId?: string;
  /** Seconds, 30 to 300 (default 300: reading a transaction takes longer than a sign-in). */
  expiresIn?: number;
  clientIp?: string;
  userAgent?: string;
}

export interface SafeGuardRequestResponse extends LoginRequestResponse {
  /** Touchque's own decoding, for your logs and screens. The phone decodes for itself. */
  safeTx: {
    class: SafeTxClass;
    flags: string[];
    safeTxHash: string;
    governanceHash: string | null;
    rows: SafeDisplayRow[];
  };
}

export interface SafeGuardStatusResponse {
  requestId: string;
  externalUsername: string;
  status: LoginStatus;
  /** Given during a call or after a risky Second Thought answer: the person confirms it again later. */
  provisional: boolean;
  safeTx: {
    class: SafeTxClass;
    flags: string[];
    safeTxHash: string;
    governanceHash: string | null;
    /** `approve`: append to the owners' signatures. `schedule`: send `guard.schedule`. */
    purpose: 'approve' | 'schedule';
    approverIndex: number;
    /** Once approved: the 105-byte approval, 0x hex. Check it with `verifySafeApproval`. */
    approval?: string;
    /** Once approved: Unix seconds. */
    expiresAt?: number;
  } | null;
}

// ─────────────────────────────────────────────────────────────
// From src/steps.ts — the headless step-up flow (start/check/complete)
// ─────────────────────────────────────────────────────────────

// src/steps.ts
// The headless step-up flow shared by every integration (Express, Next.js,
// touchqueRouter, or your own framework): start → show the step in YOUR UI →
// check → complete exactly once.
//
// A "step" is plain JSON that is safe to send to the browser: what state the
// approval is in and whatever the user has to see (the matching number, the
// enrollment QR code, the offline QR code). It never contains API secrets.

import * as crypto from 'crypto';
import type { HttpClient } from './core/HttpClient';
import type { Auth } from './resources/Auth';
import type { Login } from './resources/Login';
import type { Offline } from './resources/Offline';
import type { ApprovalAssurance, LoginRequestDetails, RiskReason } from './types';
import { TouchqueAPIError, TouchqueConfigError, TouchqueError } from './errors';
import { detailsDigest } from './approvalProof';

export type StepState =
  | 'waiting' // push sent — show `number` (if any) and wait
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'enroll' // no phone linked yet — show `enroll.qrCodeDataUrl`
  | 'passkey_required' // policy: approve with a passkey (browser ceremony)
  | 'offline' // offline approval started — show `offline.qrDataUrl` (and `offline.challengeCode`), ask for the code
  | 'blocked' // refused by policy / risk / action disabled — see `reason`
  | 'frozen' // too many rejections — see `retryAfter`
  | 'rate_limited'; // too many requests — see `retryAfter`

export interface Step {
  state: StepState;
  requestId?: string;
  /** Number matching: show this on screen; the user picks it on the phone. */
  number?: string;
  expiresAt?: string;
  /** Transaction details the phone shows (amount, recipient…). */
  details?: Array<{ label: string; value: string }>;
  enroll?: { qrCodeDataUrl: string; recoveryCodes?: string[]; expiresAt?: string };
  offline?: {
    challengeId: string;
    qrDataUrl?: string;
    expiresAt?: string;
    totpAvailable?: boolean;
    attemptsLeft?: number;
    /** Number matching: print this under the QR; the phone offers it among two decoys. */
    challengeCode?: string;
  };
  reason?: string;
  /**
   * "Why?" case code of this decision (`K7P-2QX`): show it with the step
   * ("Tell your support team: K7P-2QX"). Safe for the browser.
   */
  caseCode?: string;
  /** Why number matching, a passkey or a refusal (plain English, a fixed list, never a score). */
  reasons?: RiskReason[];
  retryAfter?: number;
  assurance?: ApprovalAssurance;
  /**
   * Only when the workspace collects behavioural signals: lets the browser
   * post them for this request (`@touchque/web` does it when given
   * `telemetry`). Scoped to this one request, not a credential.
   */
  telemetryToken?: string;
  /**
   * Mirror Alarm: the page showing this step loads `url` and beacons to it
   * (`@touchque/web` does it), so a phishing proxy in front of your site is
   * caught. Only on the first waiting step.
   */
  canary?: { url: string };
}

export interface StartOptions {
  /** Your user's id in YOUR system (email, user id…). */
  user: string;
  /** Shown on the phone and bound to the approval. Build it from server-side state. */
  details?: LoginRequestDetails;
  /** Your own transaction id, bound to the approval. */
  referenceId?: string;
  /**
   * End user's IP / user agent (location and device shown on the phone): sent
   * with the approval, and with a first-time QR as its setup context.
   */
  ip?: string;
  userAgent?: string;
  /**
   * Show an enrollment QR when the user has not linked a phone yet (default true).
   * With false such a user gets `{ state: 'enroll', reason: 'enrollment_off' }`: no QR.
   */
  enroll?: boolean;
  /**
   * Silent sign-ins: the browser's device-bound key proof (`X-Touchque-Browser`),
   * passed through untouched. Once the user approves, Touchque knows this browser.
   */
  browserProof?: string;
  /** For your Touchque Actions only (`event.context`): roles, plan, amount… Never shown on the phone. */
  context?: Record<string, unknown>;
  /**
   * The page's Device risk identification, as it came (`touchque_request_id` or `X-Touchque-Device`):
   * sent as `deviceRiskRequestId` whenever it is a string (`''` says the page should have carried
   * one and did not), cut to 64 characters.
   */
  deviceRiskRequestId?: string;
  /** The silent check (or passkey step-up) this push follows: its `correlationId`. */
  parentCorrelationId?: string;
  /** Your page can run the passkey step (`state: 'passkey_required'`) for this request. */
  passkeyCapable?: boolean;
}

export interface Approval {
  requestId: string;
  user: string;
  action: string;
  /** How it was approved; `phishingResistant` is true only for passkeys. */
  assurance: ApprovalAssurance | null;
  confirmedVia: string | null;
  /** Device-signed proof of what was approved (see verifyApprovalProof). */
  approvalProof: unknown;
  /**
   * Vishing Shield: approved on the phone during a call. Let the user in but
   * treat the session as limited: Touchque refuses their critical actions
   * until the phone re-confirms (`APPROVAL_RECONFIRMED`), and
   * `APPROVAL_REVOKED` means end it.
   */
  provisional?: boolean;
  /** The user took this approval back (see `revokeReason`). */
  revoked?: boolean;
  revokeReason?: 'UNDO' | 'COACHED' | null;
  reconfirmedAt?: string | null;
  /**
   * Silent sign-ins only (`assurance.method === 'silent'`, `confirmedVia: 'SILENT'`):
   * nothing was sent to the phone; why Touchque let this known browser in.
   */
  reasons?: RiskReason[];
}

type Resources = { http: HttpClient; auth: Auth; login: Login; offline: Offline };

/** Normalizes details the same way the API does: object or [{label, value}] → [{label, value}] strings. */
export function normalizeDetails(details?: LoginRequestDetails): Array<{ label: string; value: string }> {
  if (!details) return [];
  const pairs = Array.isArray(details)
    ? details.map((d) => [d.label, d.value] as const)
    : Object.entries(details as Record<string, unknown>);
  return pairs.map(([label, value]) => ({ label: String(label).trim(), value: String(value).trim() }));
}

const codeOf = (err: unknown): string | undefined =>
  err instanceof TouchqueAPIError ? (err.code || (err.data as { error?: string })?.error) : undefined;

/**
 * Starts an approval for `action` — never waits. Throws TouchqueRiskUnavailableError (retryable,
 * `retryAfter`, `caseCode`) when the risk check gave no verdict and the workspace refuses then;
 * the guards answer it as 503 `unavailable` with `retryAfter`.
 */
export async function start(r: Resources, action: string, opts: StartOptions): Promise<Step> {
  if (!opts?.user) throw new TouchqueConfigError('start() needs the user id (options.user)');
  const details = normalizeDetails(opts.details);
  try {
    const res = await r.login.request({
      externalUsername: opts.user,
      type: action,
      referenceId: opts.referenceId,
      clientIp: opts.ip,
      userAgent: opts.userAgent,
      details: details.length ? details : undefined,
      browserProof: opts.browserProof,
      context: opts.context,
      deviceRiskRequestId: opts.deviceRiskRequestId,
      parentCorrelationId: opts.parentCorrelationId,
      passkeyCapable: opts.passkeyCapable,
    });
    const canary = res.canary && typeof res.canary.url === 'string' ? { canary: { url: res.canary.url } } : {};
    const why = whyOf(res);
    if (res.requiresPasskey) {
      return { state: 'passkey_required', requestId: res.requestId, expiresAt: res.expiresAt, details: details.length ? details : undefined, ...canary, ...why };
    }
    return {
      state: 'waiting',
      requestId: res.requestId,
      number: res.challengeCode || undefined,
      expiresAt: res.expiresAt,
      details: details.length ? details : undefined,
      ...(res.telemetryToken && { telemetryToken: res.telemetryToken }),
      ...canary,
      ...why,
    };
  } catch (err) {
    if (!(err instanceof TouchqueAPIError)) throw err;
    const code = codeOf(err);
    const data = err.data as { retryAfter?: number; reason?: string; error?: string };
    const why = err.caseCode ? { caseCode: err.caseCode } : {};
    if (err.status === 404 && (code === 'device_not_linked' || /linked device/i.test(err.message))) {
      // No QR may be shown here: say why, so a page stops instead of polling a step it cannot finish.
      if (opts.enroll === false) return { state: 'enroll', reason: 'enrollment_off' };
      // Setup context: the QR carries the same browser as the login request above.
      return enrollStep(r, opts.user, { clientIp: opts.ip, userAgent: opts.userAgent });
    }
    if (err.status === 423) return { state: 'frozen', retryAfter: data.retryAfter, ...why };
    if (err.status === 429) return { state: 'rate_limited', retryAfter: data.retryAfter, ...why };
    if (err.status === 400 && (code === 'unknown_action' || /Invalid action type/i.test(err.message))) {
      throw new TouchqueConfigError(
        `Unknown action "${action}". Create it once with tq.actionTypes.define('${action}') or in the Dashboard (Action Types).`,
      );
    }
    if (err.status === 403) {
      const reason = code === 'blocked' ? data.reason || 'policy'
        : code === 'passkey_not_registered' || data.error === 'phishing_resistant_required' ? 'passkey_not_registered'
          : code === 'action_disabled' ? 'action_disabled'
            : code || 'blocked';
      return { state: 'blocked', reason, ...why };
    }
    throw err;
  }
}

/** The case code and plain reasons of a login request's answer, for its step. */
function whyOf(res: { caseCode?: unknown; reasons?: unknown }): Pick<Step, 'caseCode' | 'reasons'> {
  const reasons = Array.isArray(res.reasons)
    ? res.reasons.filter((r): r is RiskReason => Boolean(r) && typeof (r as RiskReason).code === 'string')
      .map((r) => ({ code: r.code, text: typeof r.text === 'string' ? r.text : '' }))
    : [];
  return {
    ...(typeof res.caseCode === 'string' && res.caseCode && { caseCode: res.caseCode }),
    ...(reasons.length && { reasons }),
  };
}

/**
 * First-time linking: a fresh QR for a user with no phone. Never unlinks a phone:
 * a secret is only re-issued when the account is confirmed NOT linked. `browser`
 * (the request's IP address and User-Agent) goes with the new QR and with its
 * renewal: the phone shows it before linking.
 */
async function enrollStep(r: Resources, user: string, browser: { clientIp?: string; userAgent?: string }): Promise<Step> {
  try {
    const gen = await r.auth.generateSecret({ externalUsername: user, ...browser });
    return { state: 'enroll', enroll: { qrCodeDataUrl: gen.qrCodeDataUrl, recoveryCodes: gen.recoveryCodes, ...qrExpiry(gen) } };
  } catch (err) {
    if (!(err instanceof TouchqueAPIError) || err.status !== 409) throw err;
    const current = await r.auth.getUser({ externalUsername: user }).catch(() => null);
    if (current && (current.used || current.deviceId)) {
      // Linked in the meantime — the caller just starts again.
      return { state: 'enroll', reason: 'already_linked' };
    }
    // A QR was issued earlier and not scanned yet: issue a new one (no device to lose).
    const reset = await r.auth.resetSecret({ externalUsername: user, ...browser });
    return { state: 'enroll', enroll: { qrCodeDataUrl: reset.qrCodeDataUrl as string, recoveryCodes: reset.recoveryCodes, ...qrExpiry(reset) } };
  }
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/** An ISO 8601 time that parses. */
const isIsoTime = (value: unknown): value is string => typeof value === 'string' && ISO_TIME.test(value) && Number.isFinite(Date.parse(value));

/**
 * When a first-time QR stops working: the API's `expiresAt` when it is an ISO 8601
 * time, else now + `ttlMs` when that is positive, else nothing. The guard keeps a QR
 * with an expiry on screen while the page polls (see runGuard).
 */
function qrExpiry(res: { expiresAt?: unknown; ttlMs?: unknown }): { expiresAt?: string } {
  if (isIsoTime(res.expiresAt)) return { expiresAt: res.expiresAt };
  if (typeof res.ttlMs === 'number' && res.ttlMs > 0) {
    const at = new Date(Date.now() + res.ttlMs);
    if (Number.isFinite(at.getTime())) return { expiresAt: at.toISOString() };
  }
  return {};
}

/**
 * Current state of a started approval, with the request's live `expiresAt` when
 * Touchque's answer has one (a request moved to a passkey during a call gets 180 s more).
 */
export async function check(r: Resources, requestId: string): Promise<Step> {
  const s = await r.login.status(requestId);
  const map: Record<string, StepState> = { PENDING: 'waiting', CONFIRMED: 'approved', REJECTED: 'rejected', EXPIRED: 'expired' };
  const state: StepState = s.status === 'PENDING' && s.requiresPasskey ? 'passkey_required' : map[s.status] || 'waiting';
  return {
    state, requestId, ...(isIsoTime(s.expiresAt) && { expiresAt: s.expiresAt }),
    ...(state === 'approved' && s.assurance ? { assurance: s.assurance } : {}),
  };
}

export interface CompleteExpectations {
  user: string;
  action: string;
  details?: LoginRequestDetails;
  referenceId?: string;
}

/**
 * Uses an approved request exactly once and checks it is for THIS user, action and
 * transaction. Throws if it was already used, not approved, or approved for something else.
 */
export async function complete(r: Resources, requestId: string, expect: CompleteExpectations): Promise<Approval> {
  const res = await r.http.post<{
    externalUsername: string; type: string; referenceId: string | null; details: Array<{ label: string; value: string }> | null;
    confirmedVia: string | null; assurance: ApprovalAssurance | null; approvalProof: unknown;
    provisional?: boolean; revoked?: boolean; revokeReason?: 'UNDO' | 'COACHED' | null; reconfirmedAt?: string | null;
  }>(`/login/${encodeURIComponent(requestId)}/consume`, {});
  const sameUser = String(res.externalUsername).toLowerCase() === String(expect.user).toLowerCase();
  const sameDetails = detailsDigest(normalizeDetails(expect.details)) === detailsDigest(res.details || []);
  const sameRef = (res.referenceId || null) === (expect.referenceId || null);
  if (!sameUser || res.type !== expect.action || !sameDetails || !sameRef) {
    throw new TouchqueError('Touchque: this approval is for a different user, action or transaction.');
  }
  return {
    requestId,
    user: res.externalUsername,
    action: res.type,
    assurance: res.assurance,
    confirmedVia: res.confirmedVia,
    approvalProof: res.approvalProof,
    // Servers before the Vishing Shield send none of these.
    ...(res.provisional !== undefined && {
      provisional: res.provisional === true, revoked: res.revoked === true, revokeReason: res.revokeReason ?? null, reconfirmedAt: res.reconfirmedAt ?? null,
    }),
  };
}

// ─── Guard token ──────────────────────────────────────────────────────────
// The browser echoes this back while it waits. It is signed with a key derived
// from your API secret and binds the approval to one user, action and
// transaction, so it cannot be replayed for another user, amount or route.

export interface GuardTokenClaims {
  u: string; // user
  a: string; // action
  d: string; // details digest
  r: string | null; // referenceId
  st: StepState;
  rid?: string; // requestId
  n?: string; // matching number
  oc?: string; // offline challenge id
  cc?: string; // "Why?" case code, shown while waiting
  ee?: number; // first-time QR: when it expires (ms); polls keep it on screen until 15 s before
  rx?: number; // the request's expiry (ms): waiting / passkey_required polls answer it when Touchque's status has none
  exp: number; // ms
}

const b64u = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const tokenKey = (apiSecret: string) => crypto.createHmac('sha256', apiSecret).update('touchque-guard-token-v1').digest();

export function signGuardToken(apiSecret: string, claims: GuardTokenClaims): string {
  const body = b64u(Buffer.from(JSON.stringify(claims), 'utf8'));
  const mac = b64u(crypto.createHmac('sha256', tokenKey(apiSecret)).update(body).digest());
  return `v1.${body}.${mac}`;
}

export function verifyGuardToken(apiSecret: string, token: unknown): GuardTokenClaims | null {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const [v, body, mac] = token.split('.');
  if (v !== 'v1' || !body || !mac) return null;
  const expected = crypto.createHmac('sha256', tokenKey(apiSecret)).update(body).digest();
  const given = fromB64u(mac);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(fromB64u(body).toString('utf8')) as GuardTokenClaims;
    if (typeof claims.exp !== 'number' || claims.exp < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────
// From src/approvalProof.ts — verifyApprovalProof (device proof, pin the key)
// ─────────────────────────────────────────────────────────────

// src/approvalProof.ts
// Verifies the device-signed proof of an approval ("what you see is what you
// sign"). When the user's phone holds a Secure Enclave key, every approval is
// signed by it over the request id, the action type, the number-match code
// and a digest of the transaction details the user was shown. The proof
// arrives in the SUCCESS webhook (`approvalProof`) and in
// `login.status(id).approvalProof`; verifying it here does not require
// trusting Touchque: it proves the enrolled phone signed exactly these
// details.

import * as crypto from 'crypto';
import type { LoginRequestDetails } from './types';

export interface ApprovalProof {
  version: 'v2';
  algorithm: 'ECDSA-P256-SHA256';
  /** The exact text the device signed */
  message: string;
  /** base64 DER signature */
  signature: string;
  /** base64 X9.63 Secure Enclave public key of the approving device */
  publicKey: string;
}

export interface VerifyApprovalProofOptions {
  /** The request id returned by login.request() */
  requestId: string;
  /** The action type you sent (e.g. 'WITHDRAW') */
  type: string;
  /**
   * The details you sent with login.request(), exactly as you sent them.
   * Pass undefined when you sent none.
   */
  details?: LoginRequestDetails;
  /**
   * The challenge code login.request() returned, when number matching was
   * used for this request.
   */
  challengeCode?: string;
  /**
   * Pin the device: the base64 public key you stored for this user (e.g. the
   * `proof.publicKey` of their first verified approval). A proof from any
   * other key is rejected. Required unless `allowUnpinnedKey` is set.
   */
  expectedPublicKey?: string;
  /**
   * Accept a proof from whatever key it carries. Without a pinned key the
   * proof only shows that *some* key signed these details — anyone able to
   * forge the webhook or status response could bring their own. Only for
   * trust-on-first-use: store `proof.publicKey` after this first check and
   * pass it as `expectedPublicKey` from then on.
   */
  allowUnpinnedKey?: boolean;
}

function toPairs(details?: LoginRequestDetails): Array<{ label: string; value: string }> {
  if (!details) return [];
  const pairs = Array.isArray(details)
    ? details.map((d) => ({ label: d.label, value: d.value }))
    : Object.entries(details).map(([label, value]) => ({ label, value }));
  return pairs.map((p) => ({ label: String(p.label).trim(), value: String(p.value).trim() }));
}

/** SHA-256 hex of the details as displayed on the phone ('' when none). */
export function detailsDigest(details?: LoginRequestDetails): string {
  const pairs = toPairs(details);
  if (pairs.length === 0) return '';
  const canonical = pairs.map((p) => `${p.label}\u001F${p.value}`).join('\u001E');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Returns true only if the proof was signed by the device's key over exactly
 * the request, type, challenge code and details you expect. Fails closed:
 * without `expectedPublicKey` (or an explicit `allowUnpinnedKey: true`) it
 * returns false. Never throws for malformed input; returns false.
 */
export function verifyApprovalProof(
  proof: ApprovalProof | null | undefined,
  options: VerifyApprovalProofOptions
): boolean {
  try {
    if (!proof || proof.version !== 'v2' || proof.algorithm !== 'ECDSA-P256-SHA256') return false;
    if (options.expectedPublicKey) {
      if (proof.publicKey !== options.expectedPublicKey) return false;
    } else if (options.allowUnpinnedKey !== true) {
      return false;
    }

    const expectedMessage = [
      'touchque-approve:v2',
      options.requestId,
      options.type,
      options.challengeCode ?? '',
      detailsDigest(options.details),
    ].join('\n');
    if (proof.message !== expectedMessage) return false;

    const raw = Buffer.from(proof.publicKey, 'base64');
    if (raw.length !== 65 || raw[0] !== 0x04) return false;
    const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const key = crypto.createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33, 65)) },
      format: 'jwk',
    });
    return crypto.verify(
      'sha256',
      Buffer.from(proof.message, 'utf8'),
      { key, dsaEncoding: 'der' },
      Buffer.from(proof.signature, 'base64')
    );
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────
// From src/resources/Login.ts — tq.login (request/status/verify/reportFraud)
// ─────────────────────────────────────────────────────────────

// src/resources/Login.ts
// Login request management — request 2FA, check status, wait for approval
//
// This is the core of Touchque: any action that needs 2FA confirmation
// (login, withdraw, transfer, purchase, etc.) uses these methods.

import { HttpClient, describeError } from '../core/HttpClient';
import {
  LoginRequestOptions,
  LoginRequestResponse,
  LoginStatusResponse,
  ConsumeResponse,
  WaitForApprovalOptions,
  WaitForApprovalResult,
  VerifyOptions,
  VerifyChallenge,
} from '../types';
import { TouchqueTimeoutError, TouchqueRejectedError, TouchquePasskeyRequiredError } from '../errors';
import { deviceRiskRequestIdOf, securityChangesBody } from './riskEvidence';

export class Login {
  constructor(private readonly http: HttpClient) {}

  /**
   * Request 2FA confirmation from a user's Touchque app.
   *
   * The user will receive a push notification on their device.
   * They can then approve or reject the request.
   *
   * Built-in `type` values:
   * - `'LOGIN'` — User is logging in
   * - `'DISABLE_2FA'` — User is disabling 2FA
   * - Custom action type IDs or slugs configured in your Touchque Dashboard
   *
   * @example
   * // Basic login verification
   * const response = await tq.login.request({
   *   externalUsername: 'user@company.com',
   *   type: 'LOGIN'
   * });
   *
   * @example
   * // Protect a custom action using its Dashboard-configured ID or slug
   * const response = await tq.login.request({
   *   externalUsername: 'user@company.com',
   *   type: 'action_type_slug_or_id',
   *   referenceId: 'txn_abc123' // Your internal transaction ID
   * });
   *
   * @example
   * // Show the user what they are approving, where it came from
   * const response = await tq.login.request({
   *   externalUsername: 'user@company.com',
   *   type: 'WITHDRAW',
   *   clientIp: req.ip,
   *   userAgent: req.get('user-agent'),
   *   details: { Amount: '1,250.00 USD', Recipient: 'Jane Doe' },
   * });
   *
   * @example
   * // A payout to an IBAN: shown in full on the phone, flagged when it imitates
   * // one the user used before; rules can refuse it within 24 h of a 2FA change
   * const response = await tq.login.request({
   *   externalUsername: 'user@company.com',
   *   type: 'PAYOUT',
   *   destination: { kind: 'iban', value: 'TR33 0006 1005 1978 6457 8413 26', known: savedIbans },
   *   securityChanges: { password: user.passwordChangedAt },
   * });
   * if (response.destination?.lookalike.length) logSuspiciousPayee(response);
   *
   * @example
   * // Silent sign-ins: once approved, this browser is known (see `risk.check`)
   * const response = await tq.login.request({
   *   externalUsername: 'user@company.com',
   *   type: 'LOGIN',
   *   browserProof: req.get('x-touchque-browser'),
   * });
   *
   * @example
   * // The page's Device risk identification, and the silent check it follows
   * const risk = await tq.risk.check({ externalUsername: user, deviceRiskRequestId: req.body.touchque_request_id });
   * const response = await tq.login.request({
   *   externalUsername: user,
   *   type: 'LOGIN',
   *   deviceRiskRequestId: req.body.touchque_request_id,
   *   parentCorrelationId: risk.correlationId,
   * });
   */
  async request(options: LoginRequestOptions): Promise<LoginRequestResponse> {
    const deviceRiskRequestId = deviceRiskRequestIdOf(options.deviceRiskRequestId);
    return this.http.post<LoginRequestResponse>('/login/request', {
      externalUsername: options.externalUsername,
      type: options.type,
      ...(options.referenceId && { referenceId: options.referenceId }),
      ...(options.clientIp && { clientIp: options.clientIp }),
      ...(options.userAgent && { userAgent: options.userAgent }),
      ...(options.details && { details: options.details }),
      ...(options.requireBiometric && { requireBiometric: options.requireBiometric }),
      ...(options.requireNumberMatch && { requireNumberMatch: options.requireNumberMatch }),
      ...((options.challengeDigits === 2 || options.challengeDigits === 3) && { challengeDigits: options.challengeDigits }),
      ...(options.expiresIn !== undefined && { expiresIn: options.expiresIn }),
      ...(options.qrPairing && { qrPairing: options.qrPairing }),
      ...(options.reply && { reply: options.reply }),
      ...(options.browserProof && { browserProof: options.browserProof }),
      ...(options.clientSignals && { clientSignals: options.clientSignals }),
      ...(options.deviceRisk && { deviceRisk: options.deviceRisk }),
      ...(deviceRiskRequestId !== undefined && { deviceRiskRequestId }),
      ...(options.parentCorrelationId && { parentCorrelationId: options.parentCorrelationId }),
      ...(options.passkeyCapable === true && { passkeyCapable: true }),
      ...(options.context && { context: options.context }),
      ...(options.securityChanges && { securityChanges: securityChangesBody(options.securityChanges) }),
      ...(options.destination && { destination: options.destination }),
      ...(options.locale && { locale: options.locale }),
    });
  }

  /**
   * Check the current status of a login request.
   *
   * Returns: `'PENDING'` | `'CONFIRMED'` | `'REJECTED'` | `'EXPIRED'`
   *
   * @example
   * const { status } = await tq.login.status('request_id_here');
   * if (status === 'CONFIRMED') {
   *   // User approved — proceed with action
   * }
   */
  async status(requestId: string): Promise<LoginStatusResponse> {
    return this.http.get<LoginStatusResponse>(`/login/status/${encodeURIComponent(requestId)}`);
  }

  /**
   * Use an approved request exactly once. The first call on a CONFIRMED request
   * wins atomically; every later call (a replayed token, a retried form post)
   * throws `TouchqueAPIError` with `code: 'already_used'` (409). Compare the
   * answer's user, type, referenceId and details with what you asked for, or
   * use `tq.complete()`, which does both.
   *
   * @example
   * const approval = await tq.login.consume(requestId);
   * if (approval.externalUsername !== user) throw new Error('approval for someone else');
   */
  async consume(requestId: string): Promise<ConsumeResponse> {
    return this.http.post<ConsumeResponse>(`/login/${encodeURIComponent(requestId)}/consume`, {});
  }

  /**
   * Wait for the user to approve or reject a login request.
   *
   * This is a convenience method that polls the status endpoint
   * until the request is approved, rejected, or times out.
   *
   * **This is the recommended way to integrate Touchque into your routes.**
   *
   * @throws {TouchqueRejectedError} If the user rejects the request
   * @throws {TouchqueTimeoutError} If the request times out (user didn't respond)
   * @throws {TouchquePasskeyRequiredError} If the request now needs a passkey
   *   (`reason: 'step_up'`: the user approved on the phone during a call);
   *   finish it in the browser with `@touchque/web` `passkeys.approveLogin({ requestId })`
   *
   * @example
   * // Simple: Send request and wait for approval in one step
   * try {
   *   const loginReq = await tq.login.request({
   *     externalUsername: 'user@company.com',
   *     type: 'LOGIN'
   *   });
   *
   *   const result = await tq.login.waitForApproval({
   *     requestId: loginReq.requestId,
   *     timeout: 30000  // Wait up to 30 seconds
   *   });
   *
   *   if (result.approved) {
   *     // ✅ User approved — proceed
   *     proceedWithAction();
   *   }
   * } catch (err) {
   *   if (err instanceof TouchqueRejectedError) {
   *     // ❌ User rejected — cancel the action
   *   } else if (err instanceof TouchqueTimeoutError) {
   *     // ⏰ User didn't respond in time
   *   }
   * }
   */
  async waitForApproval(options: WaitForApprovalOptions): Promise<WaitForApprovalResult> {
    const timeout = options.timeout || 30000;
    const pollInterval = options.pollInterval || 400; // 0.4s default polling
    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
      const { status, requiresPasskey } = await this.status(options.requestId);

      if (status === 'CONFIRMED') {
        return { approved: true, status };
      }

      if (status === 'REJECTED') {
        throw new TouchqueRejectedError(options.requestId);
      }

      if (status === 'EXPIRED') {
        throw new TouchqueTimeoutError(options.requestId, timeout);
      }

      // Vishing Shield: the phone was on a call at the tap, so the request now
      // waits for a passkey in the browser; polling would only run into the timeout.
      if (status === 'PENDING' && requiresPasskey) {
        throw new TouchquePasskeyRequiredError(options.requestId, 'step_up');
      }

      // Wait before next poll
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    // Timeout reached
    throw new TouchqueTimeoutError(options.requestId, timeout);
  }

  /**
   * Convenience: Send a 2FA request AND wait for approval in one call.
   *
   * Perfect for protecting any action with a single function call.
   *
   * @throws {TouchqueRejectedError} User rejected
   * @throws {TouchqueTimeoutError} User didn't respond in time
   * @throws {TouchquePasskeyRequiredError} A passkey must approve it (policy, or the
   *   user tapped Approve during a call)
   *
   * With number matching (your `requireNumberMatch`, a workspace policy or
   * the risk engine can turn it on), the user must pick a number on the
   * phone: show `challengeCode` to the user from `onChallenge`, which runs
   * before verify() waits. Otherwise the user has to guess.
   *
   * @example
   * const result = await tq.login.verify({
   *   externalUsername: 'user@company.com',
   *   type: 'SEND_MONEY',
   *   referenceId: 'order_789',
   *   onChallenge: ({ challengeCode }) => {
   *     if (challengeCode) showOnScreen(`Pick ${challengeCode} on your phone`);
   *   },
   * });
   * // If we reach here, the user approved
   * executeAction();
   */
  async verify(
    options: VerifyOptions
  ): Promise<WaitForApprovalResult & { requestId: string; challengeCode?: string }> {
    const { timeout, pollInterval, onChallenge, ...requestOptions } = options;

    // Step 1: Send the 2FA request
    const loginReq = await this.request(requestOptions);
    // Passkey-only (phishing-resistant policy): nothing was pushed, so don't poll for 30 s.
    if (loginReq.requiresPasskey) throw new TouchquePasskeyRequiredError(loginReq.requestId);

    // Step 1b: the number to show, before waiting (the phone asks for it).
    if (onChallenge) {
      const challenge: VerifyChallenge = {
        requestId: loginReq.requestId,
        expiresAt: loginReq.expiresAt,
        ...(loginReq.challengeCode && { challengeCode: loginReq.challengeCode }),
        ...(loginReq.reasons && { reasons: loginReq.reasons }),
        ...(loginReq.caseCode && { caseCode: loginReq.caseCode }),
      };
      try {
        const out = onChallenge(challenge) as Promise<unknown> | undefined;
        if (out && typeof out.catch === 'function') {
          out.catch((err: unknown) => this.http.log.warn(`[Touchque] onChallenge failed: ${describeError(err)}`));
        }
      } catch (err) {
        this.http.log.warn(`[Touchque] onChallenge failed: ${describeError(err)}`);
      }
    }

    // Step 2: Wait for the user's response
    const result = await this.waitForApproval({
      requestId: loginReq.requestId,
      timeout,
      pollInterval,
    });

    return {
      ...result,
      requestId: loginReq.requestId,
      challengeCode: loginReq.challengeCode,
    };
  }

  /**
   * Approve a pending 2FA request using a Recovery Code.
   * Useful when a user loses their phone and needs to bypass 2FA
   * using one of the backup codes generated during setup.
   */
  async approveWithRecoveryCode(options: { requestId: string; code: string }): Promise<{ success: boolean; message: string }> {
    return this.http.post<{ success: boolean; message: string }>('/login/recovery', {
      requestId: options.requestId,
      code: options.code,
    });
  }

  /**
   * Report a request you later learned was fraud — a chargeback, a confirmed
   * account takeover, a scam the user was talked into. Touchque's risk engine
   * learns from it (it is the strongest signal it gets) and the report is
   * kept in your audit log. The request's status does not change. Safe to
   * call more than once: a repeat answers `alreadyReported: true`.
   */
  async reportFraud(requestId: string, options: ReportFraudOptions = {}): Promise<ReportFraudResponse> {
    if (!requestId) throw new Error('reportFraud() needs the request id');
    return this.http.post<ReportFraudResponse>(`/login/${encodeURIComponent(requestId)}/report-fraud`, {
      ...(options.reason && { reason: options.reason }),
      ...(options.note && { note: options.note }),
    });
  }
}

export type FraudReason = 'chargeback' | 'account_takeover' | 'social_engineering' | 'other';

export interface ReportFraudOptions {
  /** Default 'other'. */
  reason?: FraudReason;
  /** Free text for your audit log, at most 500 characters. */
  note?: string;
}

export interface ReportFraudResponse {
  reported: true;
  /** true when this request had already been reported. */
  alreadyReported: boolean;
  requestId: string;
}

// ─────────────────────────────────────────────────────────────
// From src/router.ts — touchqueRouter, the relay routes @touchque/web calls (public part)
// ─────────────────────────────────────────────────────────────

// src/router.ts
//
// A mountable Express Router that wires the ~9 relay routes every partner
// backend needs for classic push 2FA + passkeys — the exact routes
// `@touchque/web`'s README previously told every partner to hand-copy (see
// its "Minimal Express relay" example). Nothing here is
// partner-specific except how you resolve the signed-in user (`getUserId`)
// and what you do once someone is authenticated (`onAuthenticated`).
//
//   app.use('/touchque', touchqueRouter(tq, {
//     getUserId: (req) => req.session.user?.email,
//     onAuthenticated: (req, res, info) => { req.session.authenticated = true; },
//   }));
//
// Endpoints mounted (relative to wherever you app.use() this router):
//   POST   /enroll/start                    (auth required) -> GenerateSecretResponse (with the browser's IP / User-Agent, as /login sends them)
//   GET    /enroll/status                   (auth required) -> { linked, used, deviceId }
//   POST   /login                           (pre-auth) -> 202 { touchque: step, token } until approved (same contract as requireTouchque)
//   POST   /offline/challenge               (pre-auth, body.externalUsername) -> QR for a phone with no internet
//   POST   /offline/verify                  (pre-auth, body.challengeId/code)
//   POST   /offline/totp                    (pre-auth, body.externalUsername/code) -> time-based code fallback
//   POST   /passkey/authenticate/options    (pre-auth, body.email; none = any passkey, for autofill)
//   POST   /passkey/authenticate/verify     (pre-auth, body.attemptId/response)
//   POST   /passkey/login/options           (pre-auth, body.requestId — approve a pending 2FA request)
//   POST   /passkey/login/verify            (pre-auth, body.requestId/response[/externalUsername])
//   POST   /passkey/register/options        (auth required)
//   POST   /passkey/register/verify         (auth required)
//   GET    /passkey/credentials             (auth required)
//   DELETE /passkey/credentials/:id         (auth required)
//
// "auth required" routes 401 with UNAUTHORIZED_FOR_2FA if `getUserId(req)`
// returns nothing — put your own session/auth middleware in front of this
// router (or have `getUserId` itself check and return undefined).
//
// Pre-auth routes are rate limited per IP and per username by default
// (`rateLimit`), and Touchque itself caps approval pushes per user. Set
// `getLoginUser` so POST /login and the offline routes only work for a user
// who already passed YOUR first factor (password step): then nobody can make
// Touchque push to, or lock out, an arbitrary user through your server.
// The offline routes are OFF until you do (or explicitly opt out with
// `allowOfflineWithoutFirstFactor`): with the username taken from the body,
// anyone could burn a user's offline attempts and lock them out.

import type { Router, Request, Response } from 'express';
import { Touchque } from './index';
import { TouchqueRejectedError, TouchqueTimeoutError, TouchquePasskeyRequiredError, TouchqueAPIError } from './errors';
import {
  runGuard, guardInputFromHeaders, isStatusPoll, silentInputFromHeaders, guardResponse, SilentSignInOptions, GuardBody,
  deviceRiskInput, deviceRiskField, DeviceRiskSource, GUARD_HEADERS,
} from './guard';
import type { LoginRequestDetails } from './types';

/** Reserved action: the approval on the phone that unlocks adding a passkey. */
const PASSKEY_ENROLL_ACTION = 'PASSKEY_ENROLL';
import { FixedWindowLimiter, RateLimitOptions } from './rateLimiter';
import { logOf } from './internal';
import { describeError, type SdkLog } from './core/HttpClient';
import { expressRouter } from './middleware/loadExpress';

export interface TouchqueRouterOptions {
  /**
   * Resolve the signed-in user's identifier for the "auth required" routes
   * (enrollment, passkey registration/management). Return `undefined` if
   * there is no signed-in user — the route responds 401.
   */
  getUserId: (req: Request) => string | undefined;

  /**
   * STRONGLY RECOMMENDED. The user who has already passed your first factor
   * (e.g. the password step stored in the session). When set, POST /login,
   * POST /offline/challenge and POST /offline/totp use this user and IGNORE any
   * username in the request body; if it returns nothing they answer 401
   * FIRST_FACTOR_REQUIRED. Without it, anyone can type any user's email and
   * make Touchque push to that user's phone (push-bombing) or spend that
   * user's offline attempts.
   */
  getLoginUser?: (req: Request) => string | undefined | Promise<string | undefined>;

  /**
   * Built-in limits for the pre-auth routes (per client IP and per username,
   * per route). On by default: 20 requests per IP and 5 per username per
   * minute. Pass `false` if you already rate limit in front of this router.
   * `req.ip` must be the real client (configure Express `trust proxy`).
   */
  rateLimit?: RateLimitOptions | false;

  /**
   * The offline routes (/offline/challenge, /offline/verify, /offline/totp)
   * answer 403 OFFLINE_REQUIRES_FIRST_FACTOR unless `getLoginUser` is set.
   * Set this to `true` only if you really want them to trust the username in
   * the request body (e.g. your own gateway already authenticated the user).
   */
  allowOfflineWithoutFirstFactor?: boolean;

  /** LoginType passed to the classic-2FA POST /login route. Default: 'LOGIN'. */
  actionType?: string;

  /**
   * Silent sign-ins for POST /login (default off). When on, a new sign-in
   * whose browser sent its device-bound key proof (`X-Touchque-Browser`,
   * added by `@touchque/web` with `browserKey: true`) first asks Touchque
   * whether anything about it is new. If nothing is, it succeeds at once with
   * no push (`onAuthenticated` gets `via: 'silent'`; the answer's
   * `assurance.method` is `'silent'`). Otherwise, and on any error, the usual
   * push starts and its approval makes the browser known. Set `getLoginUser`
   * too: the user must have passed your password step. `{ maxAgeSeconds }`
   * sets your own limit on how long ago the last phone approval in that
   * browser may be.
   */
  silentSignIn?: boolean | SilentSignInOptions;

  /**
   * The page's Device risk identification, forwarded by POST /login (the push and the silent
   * check) and POST /passkey/authenticate/verify. Default: `req.body.touchque_request_id` (the
   * tag fills it in forms), then the `X-Touchque-Device` header (`@touchque/web` sends it).
   * `false` forwards nothing; a function is your own source. The offline routes need none:
   * Touchque links the push's.
   */
  deviceRisk?: DeviceRiskSource<Request>;

  /**
   * Your sign-in pages always carry the Device risk tag: a request without the identification is
   * sent as `''` (`device_identification_missing`, measured only). Default false.
   */
  deviceRiskRequired?: boolean;

  /** @deprecated no effect — POST /login no longer holds the request open; the page polls with the token. */
  loginTimeout?: number;

  /**
   * Optional transaction context for the classic-2FA POST /login push,
   * shown on the approval screen (see `LoginRequestOptions.details`). Build
   * it from your own server-side state — anything read from `req.body` here
   * is attacker-controlled.
   */
  getDetails?: (req: Request) => LoginRequestDetails | undefined | Promise<LoginRequestDetails | undefined>;

  /**
   * Called right before this router sends its own success response for
   * POST /login (once approved) or POST /passkey/authenticate/verify (once
   * verified) — the one place a partner almost always needs to do
   * something (open a session cookie, etc.). Mutate `res` here (e.g.
   * `res.cookie(...)`); do not call `res.json()`/`res.send()` yourself —
   * the router does that right after.
   */
  onAuthenticated?: (
    req: Request,
    res: Response,
    info: { externalUsername: string; requestId?: string; via: 'login' | 'passkey' | 'offline' | 'offline-totp' | 'silent' }
  ) => void | Promise<void>;
}

export function touchqueRouter(tq: Touchque, options: TouchqueRouterOptions): Router;  // implementation omitted

// ─────────────────────────────────────────────────────────────
// From src/guard.ts — runGuard, the framework-agnostic guard (run it inside a handler, after its own checks)
// ─────────────────────────────────────────────────────────────

export const GUARD_HEADERS = {
  token: 'x-touchque-token',
  offline: 'x-touchque-offline',
  code: 'x-touchque-code',
  codeType: 'x-touchque-code-type',
  browser: 'x-touchque-browser',
  device: 'x-touchque-device',
} as const;

/** The form or JSON field the Device risk tag fills with the page's identification. */
export const DEVICE_RISK_FIELD = 'touchque_request_id';

type MaybePromise<T> = T | Promise<T>;

/**
 * Where an adapter gets the page's Device risk identification (`deviceRisk` option): by default
 * the `touchque_request_id` field of the parsed body (adapters that have one), then the
 * `X-Touchque-Device` header. `false` forwards nothing; a function is your own source
 * (null or undefined: the page carried none).
 */
export type DeviceRiskSource<Req> = false | ((req: Req) => MaybePromise<string | null | undefined>);

const TOKEN_TTL_MS = 10 * 60 * 1000;
/** A first-time QR this close to its expiry is replaced, not kept on screen. */
const ENROLL_QR_MARGIN_MS = 15 * 1000;
/** A real proof is a few hundred characters; anything far larger is not one. */
const MAX_BROWSER_PROOF = 4096;

/** `silentSignIn: { maxAgeSeconds }`: your own limit on the age of the last phone approval in the browser. */
export interface SilentSignInOptions {
  /** Seconds (integer); 0 = always ask. Touchque never goes beyond its own limit (7 days). */
  maxAgeSeconds?: number;
}

export interface GuardInput {
  /** The user in YOUR system; undefined = not signed in → 401. */
  user?: string;
  /**
   * Issue a first-time linking QR (and recovery codes) when the user has no
   * phone yet (default true). Pass false whenever `user` is not proven by your
   * own sign-in, e.g. a typed username before the password step: the QR would
   * let anyone link their own phone to that account. Such a user then gets 202
   * `{ state: 'enroll', reason: 'enrollment_off' }`, a final answer: no QR,
   * nothing to poll.
   */
  enroll?: boolean;
  action: string;
  details?: LoginRequestDetails;
  referenceId?: string;
  ip?: string;
  userAgent?: string;
  token?: string;
  offline?: boolean;
  code?: string;
  codeType?: string;
  /**
   * Silent sign-ins: the browser's device-bound key proof (`X-Touchque-Browser`),
   * passed through untouched. Attached to the push, so its approval makes the
   * browser known.
   */
  browserProof?: string;
  /**
   * Silent sign-ins (default off). A new attempt that carries `browserProof`
   * first asks Touchque (`risk.check`); when it answers `prompt: false` the
   * guard approves at once, with no push (`assurance.method: 'silent'`,
   * `confirmedVia: 'SILENT'`, `reasons`). Otherwise, and on any error, the
   * usual push starts.
   */
  silentSignIn?: boolean | SilentSignInOptions;
  /** For your Touchque Actions only (`event.context`). Never shown on the phone. */
  context?: Record<string, unknown>;
  /**
   * The page's Device risk identification, as it came: the tag's `touchque_request_id` field or the
   * `X-Touchque-Device` header. A new attempt sends it as `deviceRiskRequestId` (on the push and on
   * the silent check); polls start nothing and send nothing. `''` says the page should have
   * carried one and did not (measured only); undefined: the page has no tag.
   */
  deviceRisk?: string;
  /**
   * Your page can run the passkey step (`state: 'passkey_required'`, e.g. `@touchque/web` with
   * `touchqueRouter` or `touchqueRelay` mounted): sent as `passkeyCapable`, so when Touchque's
   * risk check asks for a phishing-resistant approval and the user has a passkey, the step is the
   * passkey instead of a push. Default false.
   */
  passkeyCapable?: boolean;
  /**
   * For relays with a rate limit. Called at most once, only when a poll on a
   * first-time QR token is about to start something instead of keeping the QR
   * (the phone is linked, or the QR expired or is gone), so the relay can charge
   * it like a new attempt. A result it returns is the answer.
   */
  beforeStart?: () => GuardResult | undefined | Promise<GuardResult | undefined>;
}

export interface GuardBody {
  touchque: Step;
  token?: string;
  error?: { code: string; message: string };
}

export type GuardResult =
  | { approved: Approval; status: 200; body?: undefined }
  | { approved?: undefined; status: number; body: GuardBody };

/**
 * What an adapter's `errorBody` gets for every answer of status 400 or more
 * (401, 403, 408, 423, 429, 500, 503); never for a 202 step or an approval.
 */
export interface GuardRefusal {
  status: number;
  /** `error.code` when the guard set one (`unauthenticated`, `misconfigured`, `unavailable`), else the step's `reason`, else its `state`. */
  code: string;
  /** `error.message` when set, else a sentence for the state ("The approval was rejected."). */
  message: string;
  /** A copy of the step as it would be sent. An object answer always carries the step as `touchque`. */
  touchque: Step;
}

const STATUS: Record<StepState, number> = {
  waiting: 202, enroll: 202, passkey_required: 202, offline: 202,
  approved: 200, rejected: 403, blocked: 403, expired: 408, frozen: 423, rate_limited: 429,
};

/** The HTTP answer for a guard result that is not an approval (`guardResponse`). */
export interface GuardResponse {
  status: number;
  /**
   * `Cache-Control: no-store`; `Retry-After` on 423, 429 and a 503 that has `retryAfter`; on status 400 or
   * more `X-Touchque-State`, and `X-Touchque-Reason` when the step has a reason.
   */
  headers: Record<string, string>;
  /** A JSON value: the guard's body, or your `errorBody` shape. Send it with your framework's JSON. */
  body: unknown;
}

export interface GuardResponseOptions {
  /**
   * Your app's own error shape, as the adapters' `errorBody`: called for an
   * answer of status 400 or more with a `GuardRefusal`. What encodes to a JSON
   * object is sent with `touchque` set to the step; anything else as it is;
   * `undefined`, a throw or a result JSON cannot encode keeps the default body.
   */
  errorBody?: (refusal: GuardRefusal) => unknown;
  /** Gets `[Touchque] errorBody failed: …` when `errorBody` throws (`console`, pino …). Default: nothing is logged. */
  logger?: TouchqueLogger;
}

/**
 * The status, headers and JSON body for a `runGuard` result that is not an
 * approval, exactly as `requireTouchque` and `withTouchque` send them (they use
 * it too). Run the protected action instead when `result.approved` is set.
 *
 * @example
 * const result = await runGuard(null, { user: req.user?.email, action: 'SEND_MONEY', token: req.get(GUARD_HEADERS.token) });
 * if (!result.approved) {
 *   const { status, headers, body } = await guardResponse(result);
 *   return res.status(status).set(headers).json(body);
 * }
 */
export async function guardResponse(result: { status: number; body: GuardBody }, options: GuardResponseOptions = {}): Promise<GuardResponse> {
  return respond(result, options.errorBody, sdkLog({ logger: options.logger }));
}

/**
 * Runs the guard for one request. `tq` null or undefined: the default client,
 * built from TQ_API_KEY / TQ_API_SECRET and kept once built; until it can be
 * built the answer is 401 `unauthenticated` without a `user`, else 500
 * `misconfigured` (nothing is logged: there is no client to log through).
 */

/**
 * Runs the guard for one request. `tq` null or undefined: the default client,
 * built from TQ_API_KEY / TQ_API_SECRET and kept once built; until it can be
 * built the answer is 401 `unauthenticated` without a `user`, else 500
 * `misconfigured` (nothing is logged: there is no client to log through).
 */
export async function runGuard(tq: Touchque | null | undefined, input: GuardInput): Promise<GuardResult>;  // implementation omitted

/** The guard input an adapter adds for silent sign-ins: the proof header, only when the option is on. */
export function silentInputFromHeaders(option: boolean | SilentSignInOptions | undefined, get: (name: string) => string | undefined | null): Pick<GuardInput, 'silentSignIn' | 'browserProof'>;  // implementation omitted

/**
 * True when this request only polls an approval that is already on its way:
 * a valid token bound to this user/action/details, still waiting, and no
 * offline switch or typed code. Such a request can only read the status, never
 * start a push, so relays do not count it against the per-user push limit
 * (R1-03: with a 1.5 s poll the 6th poll was refused after 7.5 s). So is a poll
 * while the first-time QR is up (an `enroll` token whose expiry is more than
 * 15 s away): it reads whether the phone is linked and keeps the QR. When it
 * would start something instead (the phone is linked, or the QR is about to
 * expire), runGuard calls `beforeStart`, where the relay charges it like a new
 * attempt. `tq` null or undefined: the default client, as for runGuard; false
 * while it cannot be built.
 */
export function isStatusPoll(tq: Touchque | null | undefined, input: GuardInput): boolean;  // implementation omitted

/**
 * Reads the guard headers from any headers object (Node IncomingHttpHeaders or Fetch Headers).
 * `deviceRisk` is the `X-Touchque-Device` header as it came (`''` included), else undefined;
 * adapters then apply their `deviceRisk` options with deviceRiskInput().
 */
export function guardInputFromHeaders(get: (name: string) => string | undefined | null);  // implementation omitted

// ─────────────────────────────────────────────────────────────
// From src/middleware/express.ts — requireTouchque and its options (public part)
// ─────────────────────────────────────────────────────────────

export interface TouchqueMiddlewareOptions {
  /**
   * Client to use (default: one built from TQ_API_KEY / TQ_API_SECRET on the
   * first request). Without those, guarded routes answer 500 `misconfigured`
   * (401 when no one is signed in) and the handler never runs; nothing throws.
   */
  client?: Touchque;
  /**
   * Who is approving. Default: `req.user.email || req.user.id || req.user.username`
   * (set by your auth). For the login step, return the user who just passed
   * your password check, e.g. `(req) => req.session.passwordOk`.
   */
  user?: (req: Request) => MaybePromise<string | undefined | null>;
  /** What the phone shows and the approval is bound to (amount, recipient…). Build it from server-side state. */
  details?: (req: Request) => MaybePromise<LoginRequestDetails | undefined>;
  /** Your own transaction id, bound to the approval. */
  referenceId?: (req: Request) => MaybePromise<string | undefined>;
  /** For your Touchque Actions only (`event.context`): roles, plan, amount… Never shown on the phone. */
  context?: (req: Request) => MaybePromise<Record<string, unknown> | undefined>;
  /** @deprecated use `user` */
  getUserId?: (req: Request) => string | undefined;
  /** @deprecated use `details` */
  getDetails?: (req: Request) => MaybePromise<LoginRequestDetails | undefined>;
  /** @deprecated use `referenceId` */
  getReferenceId?: (req: Request) => string | undefined;
  /** @deprecated no effect — the page polls instead of the server holding the request open */
  timeout?: number;
  /**
   * Silent sign-ins (default off). When on, a new attempt whose browser sent
   * its device-bound key proof (`X-Touchque-Browser`, added by `@touchque/web`
   * with `browserKey: true`) first asks Touchque whether anything about it is
   * new. If nothing is, your handler runs at once with no push
   * (`touchque.assurance.method === 'silent'`, `touchque.reasons`). Otherwise,
   * and on any error, the usual push starts and its approval makes the
   * browser known. `{ maxAgeSeconds }` sets your own limit on how long ago the
   * last phone approval in that browser may be.
   */
  silentSignIn?: boolean | SilentSignInOptions;
  /**
   * The page's Device risk identification. Default: the `touchque_request_id` field of
   * `req.body` (the tag fills it in forms; parse the body before this middleware), then the
   * `X-Touchque-Device` header (`@touchque/web` sends it), forwarded as it came on a new attempt
   * (the push and the silent check). `false` forwards nothing; a function is your own source.
   */
  deviceRisk?: DeviceRiskSource<Request>;
  /**
   * This route's pages always carry the Device risk tag: a request without the identification
   * is sent as `''` (`device_identification_missing`, measured only). Default false.
   */
  deviceRiskRequired?: boolean;
  /**
   * Your page runs the passkey step (`@touchque/web` with `touchqueRouter` mounted, so
   * `passkeys.approveLogin` works): when Touchque's risk check asks for a phishing-resistant
   * approval and the user has a passkey, the step is the passkey instead of a push. Default false.
   */
  passkeyCapable?: boolean;
  /**
   * Your app's own error shape for every answer of status 400 or more (401,
   * 403, 408, 423, 429, 500, 503); never for a 202 step or an approval. Gets
   * `{ status, code, message, touchque }`. What encodes to a JSON object (a
   * class instance, `toJSON()`, a Map as its entries) is sent with `touchque`
   * set to the step, so `@touchque/web` still sees the state; anything else
   * (string, number, array, null) is sent as it is, and `undefined` keeps the
   * default body. Status and headers stay the same. If it throws, or JSON
   * cannot encode the result, the default body is sent and the client's logger
   * gets the error.
   *
   * @example
   * errorBody: (r) => ({ message: r.message, code: r.code })
   * // 403 {"message":"The approval was rejected.","code":"rejected","touchque":{"state":"rejected",…}}
   */
  errorBody?: (refusal: GuardRefusal) => unknown;
}

const defaultUser = (req: Request): string | undefined => {
  const u = (req as unknown as { user?: { email?: string; id?: string | number; username?: string } }).user;
  const id = u?.email ?? u?.id ?? u?.username;
  return id === undefined || id === null ? undefined : String(id);
};

/**
 * Protects a route with Touchque approval.
 *
 * @example
 * app.post('/transfer',
 *   requireTouchque('SEND_MONEY', { details: (req) => ({ Amount: `${req.body.amount} EUR`, To: req.body.iban }) }),
 *   (req, res) => res.json({ ok: true }));
 */
export function requireTouchque(action: string, options?: TouchqueMiddlewareOptions): (req: Request, res: Response, next: NextFunction) => Promise<void>;
/** @deprecated pass the client as `options.client` (or rely on the environment) */
export function requireTouchque(client: Touchque, action: string, options?: TouchqueMiddlewareOptions): (req: Request, res: Response, next: NextFunction) => Promise<void>;

// ─────────────────────────────────────────────────────────────
// From src/hostedLogin.ts — HostedLogin, Touchque Login (OpenID Connect) for the app's customers (public part)
// ─────────────────────────────────────────────────────────────

export class HostedLoginError extends TouchqueError {
  public readonly code: string;
  public readonly description: string | undefined;
  public readonly status: number | undefined;
  constructor(code: string, description?: string, status?: number) {
    super(description ? `${code}: ${description}` : code);
    this.name = 'HostedLoginError';
    this.code = code;
    this.description = description;
    this.status = status;
  }
}

export interface HostedLoginConfig {
  /** Your tenant's sign-in domain (acme.login.touchque.com) or full issuer URL (https://; http:// only on localhost). */
  domain: string;
  clientId: string;
  /** Apps with a server: the client secret. SPAs and native apps leave it out. */
  clientSecret?: string;
  /** Where Touchque sends users back; must be registered on the app. */
  redirectUri?: string;
  /** Default 'openid profile email'. Add 'offline_access' for a refresh token. */
  scope?: string;
  /** Your API's identifier, to get an access token for it. */
  audience?: string;
  /** Seconds of clock difference allowed when checking tokens. Default 60. */
  clockToleranceSec?: number;
  /** For tests or proxies. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

export interface AuthorizationUrlOptions {
  state?: string;
  nonce?: string;
  codeVerifier?: string;
  redirectUri?: string;
  scope?: string;
  audience?: string;
  /** 'login' (always show the page), 'none' (silent), 'consent', 'create' (sign-up page). */
  prompt?: 'none' | 'login' | 'consent' | 'select_account' | 'create';
  /** Pre-fills the email. */
  loginHint?: string;
  /** 'signup' opens the sign-up page. */
  screenHint?: 'signup' | 'login';
  /** 'tr', 'en'… */
  uiLocales?: string;
  /** Seconds since the last real sign-in; older sessions sign in again. */
  maxAge?: number;
  /** Go straight to a connection (google, apple, an enterprise one…). */
  connection?: string;
  organization?: string;
  invitation?: string;
  /** e.g. 'http://schemas.openid.net/pape/policies/2007/06/multi-factor' or 'phr' (passkey). */
  acrValues?: string;
  responseMode?: 'query' | 'form_post';
  extraParams?: Record<string, string>;
}

export interface AuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface CallbackChecks {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri?: string;
  /** Reject sign-ins older than this many seconds (with authorizationUrl's maxAge). */
  maxAge?: number;
}

export interface IdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  auth_time?: number;
  nonce?: string;
  amr?: string[];
  acr?: string;
  sid?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
  locale?: string;
  org_id?: string;
  org_name?: string;
  [claim: string]: unknown;
}

/** requested_token_type for the token vault (getConnectionToken). */
export const CONNECTION_TOKEN_TYPE = 'urn:touchque:params:oauth:token-type:connection-access-token';

export interface TokenSet {
  accessToken: string;
  tokenType: string;
  /** Unix seconds. */
  expiresAt: number;
  scope: string;
  idToken?: string;
  refreshToken?: string;
  /** The verified ID token's claims (when an ID token came back). */
  claims?: IdTokenClaims;
  /** What the user approved on the phone (CIBA with authorization_details). */
  authorizationDetails?: unknown[];
  /** Token exchange: always the access token type. */
  issuedTokenType?: string;
  /** getConnectionToken: the connection the provider token is for. */
  connection?: string;
}

export interface AskUserParams {
  /** The user's e-mail or id (usr_…). */
  loginHint: string;
  /** Scopes for the tokens (openid for an ID token too). */
  scope: string;
  /** Your API's identifier, for an access token to call it. */
  audience?: string;
  /** A short text (at most 64 characters) shown on the phone, marked as the app's own. */
  bindingMessage?: string;
  /** RFC 9396 details Touchque draws on the phone (payment_initiation, …). */
  authorizationDetails?: unknown[];
  /** Seconds the user has to answer: 30 to 300 (default 300). */
  requestedExpiry?: number;
}

export interface UserApprovalRequest {
  authReqId: string;
  /** Unix seconds. */
  expiresAt: number;
  /** Seconds between polls. */
  interval: number;
  /** The number the user picks on the phone: show it in your conversation. */
  bindingCode?: string;
}

export interface AccessTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  client_id: string;
  scope?: string;
  permissions?: string[];
  org_id?: string;
  [claim: string]: unknown;
}

interface Jwk { kty: string; kid?: string; n?: string; e?: string; alg?: string; use?: string }

const b64url = (buf: Buffer) => buf.toString('base64url');
const random = (bytes = 32) => b64url(randomBytes(bytes));

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function decodeJwt(token: string): { header: Record<string, unknown>; payload: Record<string, unknown>; input: string; signature: Buffer } {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new HostedLoginError('invalid_token', 'not a JWT');
  try {
    return {
      header: JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')),
      payload: JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')),
      input: `${parts[0]}.${parts[1]}`,
      signature: Buffer.from(parts[2], 'base64url'),
    };
  } catch {
    throw new HostedLoginError('invalid_token', 'malformed JWT');
  }
}

export class HostedLogin {
  public readonly issuer: string;
  public readonly clientId: string;
  public readonly redirectUri: string | undefined;
  constructor(config: HostedLoginConfig);
  /** The URL to send the browser to, and the values to keep until the callback. */
  authorizationUrl(opts: AuthorizationUrlOptions = {}): AuthorizationRequest;
  /**
   * Finishes the sign-in: checks state (and iss), exchanges the code with the
   * PKCE verifier, verifies the ID token. `input` is the callback URL (or its
   * query/form fields).
   */
  async handleCallback(input: string | URL | URLSearchParams | Record<string, string | undefined>, checks: CallbackChecks): Promise<TokenSet>;
  /** A new access token (and a rotated refresh token). Keep the new refresh token. */
  async refresh(refreshToken: string, { scope }: { scope?: string } = {}): Promise<TokenSet>;
  /**
   * A token for the My Account API (audience https://<domain>/me/) from the
   * refresh token a first-party app holds. The refresh token rotates: keep
   * the returned refreshToken. Scopes: read:me, update:me, manage:me:security, delete:me.
   */
  async myAccountToken(refreshToken: string, scope = 'read:me update:me'): Promise<TokenSet>;
  /** The My Account API for the person holding `accessToken` (from myAccountToken or a sign-in for that audience). */
  myAccount(accessToken: string): MyAccount;
  /** The hosted account page (profile, security, devices, privacy). */
  accountUrl(section?: 'security' | 'devices' | 'privacy'): string;
  /** Machine-to-machine: an access token for your API, with the app's own credentials. */
  async clientCredentials({ audience, scope }: { audience: string; scope?: string }): Promise<TokenSet>;
  /**
   * RFC 8693: a signed-in user's access token, traded for one to call
   * `audience` on their behalf (sub = the user, act.sub = this app). For a
   * confidential app the API grants scopes to; never longer than the user's token.
   */
  async exchangeToken(subjectToken: string, { audience, scope }: { audience: string; scope?: string }): Promise<TokenSet>;
  /**
   * Token vault: the provider's own access token (Google, Microsoft, GitHub…)
   * for the signed-in user, from a connection that stores tokens. Touchque
   * refreshes it; the refresh token never leaves. `userAccessToken` is the
   * user's token for this app (or for an app the connection lists).
   * HostedLoginError invalid_grant: the user has not signed in with the
   * connection since it started storing tokens, or they stopped app access.
   */
  async getConnectionToken(userAccessToken: string, { connection, scope }: { connection: string; scope?: string }): Promise<TokenSet>;
  /** CIBA: asks the user to approve on their phone. Show `bindingCode`, then `waitForUser`. */
  async askUser(p: AskUserParams): Promise<UserApprovalRequest>;
  /** Polls until the user answers: the tokens, or HostedLoginError access_denied / expired_token. */
  async waitForUser(r: UserApprovalRequest, { signal }: { signal?: AbortSignal } = {}): Promise<TokenSet>;
  /** Ends a refresh token (and its rotated family). */
  async revoke(token: string): Promise<void>;
  async userinfo(accessToken: string): Promise<Record<string, unknown>>;
  /** Where to send the browser to sign out of the hosted pages too. */
  logoutUrl({ idTokenHint, postLogoutRedirectUri, state }: { idTokenHint?: string; postLogoutRedirectUri?: string; state?: string } = {}): string;
  /**
   * For your API: checks an access token Touchque issued (signature, issuer,
   * audience, expiry, typ at+jwt) and, optionally, that it carries scopes.
   */
  async verifyAccessToken(token: string, { audience, requiredScopes = [] }: { audience: string; requiredScopes?: string[] }): Promise<AccessTokenClaims>;
  /** Verifies an ID token from this tenant for this app. */
  async verifyIdToken(idToken: string, { nonce, accessToken, maxAge }: { nonce?: string; accessToken?: string; maxAge?: number } = {}): Promise<IdTokenClaims>;
}

// ─────────────────────────────────────────────────────────────
// From src/crossAppAccess.ts — Cross App Access: ID-JAG request/redeem/verify, DPoP binding
// ─────────────────────────────────────────────────────────────

// src/crossAppAccess.ts
// Cross App Access: Identity Assertion JWT Authorization Grants (ID-JAG,
// draft-ietf-oauth-identity-assertion-authz-grant, an open standard). An
// organization's identity provider (Touchque SSO) decides which of its apps
// may reach which other service for its members; the app trades a member's
// ID token for an ID-JAG there, then the ID-JAG for an access token at the
// other service's authorization server, with no consent screen per member.
//
// Your app, signed in with Touchque SSO (an OpenID Connect app with a secret):
//   const { assertion } = await requestIdJag({ issuer: 'https://sso.touchque.com', clientId, clientSecret,
//                                              idToken, audience: 'https://auth.files.example' });
//   const tokens = await redeemIdJag({ tokenEndpoint: 'https://auth.files.example/token', clientId: 'acme', clientSecret, assertion });
//
// Your own authorization server, taking ID-JAGs from an organization's identity provider (build the
// verifier once, not per request: its used-once jti store and key cache live in it):
//   const idJag = new IdJagVerifier({ issuer: 'https://sso.touchque.com', audience: 'https://auth.files.example' });
//   const claims = await idJag.verify(req.body.assertion, { clientId: authenticatedClientId });
//   // claims.sub (the member at that identity provider), claims.email, claims.scopes, claims.resource, claims.tenant
//
// Sender-constrained with DPoP (RFC 9449), optional: give the same key to both calls. The ID-JAG
// is then bound to it (cnf.jkt) and is useless to anyone who copies it without the key.
//   const dpopKey = createIdJagDpopKey();
//   const { assertion } = await requestIdJag({ ...asAbove, dpopKey });
//   const tokens = await redeemIdJag({ ...asAbove, assertion, dpopKey });
// A token endpoint that asks for a nonce (use_dpop_nonce with a valid DPoP-Nonce header) gets the
// same request once more, with a new proof that carries it. A DPoP-bound access token goes to the
// resource with a proof for that method and URL that carries the token's hash (ath):
//   await fetch(url, { headers: { Authorization: `DPoP ${accessToken}`, DPoP: idJagDpopProof(dpopKey, url, { method: 'GET', accessToken }) } });
// An authorization server that checks DPoP proofs passes the proof key's thumbprint, after it has
// checked the proof and any nonce it requires (verify uses up the ID-JAG's jti):
//   await idJag.verify(assertion, { clientId, dpopJkt });   // a bound ID-JAG without it is refused

import * as crypto from 'crypto';
import { TouchqueConfigError } from './errors';
import { ALGS, b64urlJson, getJson, keyOf, safeUrl, verifyJws, type Jwk } from './jwsKeys';
import { jwkThumbprint } from './agent';

export const ID_JAG_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:id-jag';
export const ID_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:id_token';
export const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const JWT_BEARER_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const ID_JAG_TYP = 'oauth-id-jag+jwt';

/**
 * A refused ID-JAG or exchange; `code` is the OAuth error (invalid_grant for a bad ID-JAG,
 * temporarily_unavailable when a server could not be reached or its answer read).
 * From requestIdJag and redeemIdJag: a token endpoint answer outside 2xx (a redirect included) has
 * its `status`, and its JSON `error` as `code` when that is an OAuth error code (RFC 6749 error
 * characters, at most 128), else server_error; a 2xx whose body is not a JSON object is
 * invalid_response with its `status`; temporarily_unavailable has no `status` and fetch's error as
 * its `cause`.
 * `dpopNonce`: the latest valid DPoP-Nonce the server sent during the call (RFC 9449 section 8),
 * if any: the retry's answer's when it had one, else the first answer's; every IdJagError of the
 * call carries it. A proof from `idJagDpopProof(key, url, { nonce: err.dpopNonce })` carries it.
 */
export class IdJagError extends Error {
  constructor(public readonly code: string, message: string, public readonly status?: number, public readonly dpopNonce?: string) {
    super(message);
    this.name = 'IdJagError';
  }
}

export interface IdJagVerifierOptions {
  /** The identity provider's issuer, e.g. https://sso.touchque.com. */
  issuer: string;
  /** Your authorization server's issuer identifier: the ID-JAG's aud. */
  audience: string;
  /** Its JWKS, when not found from the issuer's /.well-known/openid-configuration. */
  jwksUri?: string;
  /** Seconds of clock skew allowed (default 60). */
  clockSkew?: number;
  /**
   * Records an ID-JAG's jti and says whether it is new (each is used once). Defaults to memory in
   * this process; give a shared store (Redis SET NX) when several processes take ID-JAGs.
   */
  firstUse?: (jti: string, expiresAt: number) => boolean | Promise<boolean>;
}

export interface IdJagClaims {
  iss: string;
  /** The member at the identity provider. */
  sub: string;
  aud: string;
  /** Your client_id of the app that presented it. */
  clientId: string;
  jti: string;
  issuedAt: number;
  expiresAt: number;
  scopes: string[];
  resource?: string;
  tenant?: string;
  email?: string;
  authTime?: number;
  amr?: string[];
  /** The DPoP key thumbprint the ID-JAG is bound to (cnf.jkt), when it is. */
  cnfJkt?: string;
  claims: Record<string, unknown>;
}

/** A DPoP key (RFC 9449, P-256) that binds an ID-JAG to its holder; keep it in this process. */
export interface IdJagDpopKey {
  privateKey: crypto.KeyObject;
  publicJwk: Jwk;
  /** RFC 7638 thumbprint: the ID-JAG's cnf.jkt. */
  thumbprint: string;
}

/** Makes a fresh DPoP key for requestIdJag and redeemIdJag. */
export function createIdJagDpopKey(): IdJagDpopKey {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = publicKey.export({ format: 'jwk' }) as Jwk;
  const publicJwk: Jwk = { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y };
  return { privateKey, publicJwk, thumbprint: jwkThumbprint(publicJwk) };
}

/** What a proof from idJagDpopProof is for, besides its URL. */
export interface IdJagDpopProofOptions {
  /**
   * The request's HTTP method, sent as htm: trimmed of ASCII whitespace only (space, tab, CR, LF,
   * VT and FF; not NUL or a Unicode space such as U+00A0), then uppercased; empty (or blank) means
   * POST. Anything but RFC 9110 token characters is a TouchqueConfigError.
   */
  method?: string;
  /** The DPoP-bound access token the request carries (Authorization: DPoP <token>): adds ath, its SHA-256. Empty: no ath. */
  accessToken?: string;
  /** The server's DPoP-Nonce (RFC 9449 section 8): adds the nonce claim, as given (not checked). Empty: no nonce. */
  nonce?: string;
}

// RFC 9110 token characters (tchar): an HTTP method, an auth-scheme or a parameter name.
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// What a method is trimmed of: ASCII whitespace (space, tab, CR, LF, VT, FF). String#trim would
// also take Unicode spaces such as U+00A0, which are not token characters: those are refused.
const ASCII_WHITESPACE = ' \t\r\n\v\f';

/** s without the given characters at either end; linear (a regular expression such as /[ \t]+$/ is not). */
function trimOf(s: string, chars: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && chars.includes(s[start])) start++;
  while (end > start && chars.includes(s[end - 1])) end--;
  return s.slice(start, end);
}

/** url as a URL when it is an absolute http or https URL, else undefined. */
function absoluteHttpUrl(url: string): URL | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A DPoP proof for one request to `url`, an absolute http or https URL (anything else is a
 * TouchqueConfigError): a POST to a token endpoint unless `options.method` says otherwise. For a
 * resource, give the method and the access token sent with it.
 * htu: scheme and host lowercased, the default port dropped, "/" for an empty path, the path kept
 * as given (its percent-encoding and case unchanged; like fetch, `new URL()` resolves "." and ".."
 * segments and percent-encodes characters a URL path cannot carry, such as spaces), no query or
 * fragment. The header's jwk is the key's kty, crv, x and y, nothing else.
 */
export function idJagDpopProof(key: IdJagDpopKey, url: string, options?: IdJagDpopProofOptions): string {
  const { method, accessToken, nonce } = options || {};
  // Checked before uppercasing, which can turn a character that is not a token character into ones that are (ß becomes SS).
  const given = trimOf(String(method ?? ''), ASCII_WHITESPACE);
  if (given && !TOKEN.test(given)) throw new TouchqueConfigError(`idJagDpopProof: method ${JSON.stringify(given)} is not an HTTP method (RFC 9110 token characters only)`);
  // Not echoed: a URL can carry credentials.
  const u = absoluteHttpUrl(url);
  if (!u) throw new TouchqueConfigError('idJagDpopProof: url must be an absolute http or https URL');
  // Rebuilt, never passed through: a key made by hand may carry d or other members in publicJwk.
  const { kty, crv, x, y } = key.publicJwk;
  const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
  const input = `${b64(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } }))}.${b64(JSON.stringify({
    htm: given ? given.toUpperCase() : 'POST', htu: `${u.protocol}//${u.host}${u.pathname}`, iat: Math.floor(Date.now() / 1000), jti: crypto.randomUUID(),
    ...(accessToken && { ath: b64(crypto.createHash('sha256').update(accessToken).digest()) }),
    ...(nonce && { nonce }),
  }))}`;
  return `${input}.${b64(crypto.sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }))}`;
}

export class IdJagVerifier {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly skew: number;
  private readonly firstUse: (jti: string, expiresAt: number) => boolean | Promise<boolean>;
  private jwksUri?: string;
  private keys = new Map<string, crypto.KeyObject>();
  private keysAt = 0;
  private triedAt = 0;
  private readonly seen = new Map<string, number>();

  constructor(options: IdJagVerifierOptions) {
    if (!options?.issuer || !options?.audience) throw new TouchqueConfigError('IdJagVerifier needs issuer (the identity provider) and audience (your authorization server\'s issuer)');
    this.issuer = options.issuer;
    this.audience = options.audience;
    this.jwksUri = options.jwksUri;
    this.skew = options.clockSkew ?? 60;
    this.firstUse = options.firstUse || ((jti, exp) => this.rememberOnce(jti, exp));
  }

  private rememberOnce(jti: string, expiresAt: number): boolean {
    const now = Math.floor(Date.now() / 1000);
    for (const [k, exp] of this.seen) if (exp < now) this.seen.delete(k);
    if (this.seen.has(jti)) return false;
    this.seen.set(jti, expiresAt + this.skew);
    return true;
  }

  private async loadKeys(): Promise<void> {
    if (!this.jwksUri) {
      const meta = await getJson(`${this.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
      if (meta.issuer !== this.issuer || typeof meta.jwks_uri !== 'string') throw new Error('the identity provider\'s metadata does not match its issuer');
      this.jwksUri = meta.jwks_uri;
    }
    const jwks = await getJson(this.jwksUri) as { keys?: Jwk[] };
    const keys = new Map<string, crypto.KeyObject>();
    for (const k of jwks.keys || []) if (k.kid) keys.set(k.kid, keyOf(k));
    this.keys = keys;
    this.keysAt = Date.now();
  }

  private async keyFor(kid: string): Promise<crypto.KeyObject | undefined> {
    if (!this.keysAt || Date.now() - this.keysAt > 600000) await this.loadKeys();
    if (!this.keys.has(kid) && Date.now() - this.triedAt > 60000) {
      this.triedAt = Date.now();
      await this.loadKeys();
    }
    return this.keys.get(kid);
  }

  /**
   * The ID-JAG an authenticated client presented (jwt-bearer grant), checked and used once.
   * `dpopJkt`: the thumbprint of the DPoP proof you verified on this request, if any; an ID-JAG
   * bound to a key (cnf.jkt) is refused without a matching one.
   */
  async verify(assertion: string, expected: { clientId: string; dpopJkt?: string }): Promise<IdJagClaims> {
    const bad = (message: string) => new IdJagError('invalid_grant', message);
    const parts = typeof assertion === 'string' ? assertion.split('.') : [];
    if (parts.length !== 3) throw bad('assertion is not a JWT');
    let head: Record<string, unknown>;
    let c: Record<string, unknown>;
    try {
      head = b64urlJson(parts[0]);
      c = b64urlJson(parts[1]);
    } catch {
      throw bad('assertion is not a JWT');
    }
    if (head.typ !== ID_JAG_TYP) throw bad('not an ID-JAG (typ oauth-id-jag+jwt)');
    if (!ALGS.includes(String(head.alg)) || typeof head.kid !== 'string') throw bad('unsupported signature');
    let key: crypto.KeyObject | undefined;
    try {
      key = await this.keyFor(head.kid);
    } catch (err) {
      throw new IdJagError('temporarily_unavailable', `the identity provider's keys could not be read: ${(err as Error).message}`);
    }
    if (!key || !verifyJws(`${parts[0]}.${parts[1]}`, Buffer.from(parts[2], 'base64url'), String(head.alg), key)) throw bad('signature does not verify');
    const now = Math.floor(Date.now() / 1000);
    const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (c.iss !== this.issuer) throw bad('another issuer');
    if (auds.length !== 1 || auds[0] !== this.audience) throw bad('not for this authorization server');
    if (typeof c.client_id !== 'string' || c.client_id !== expected?.clientId) throw bad('issued to another client');
    if (typeof c.exp !== 'number' || c.exp + this.skew < now) throw bad('expired');
    if (typeof c.iat !== 'number' || c.iat - this.skew > now) throw bad('issued in the future');
    if (typeof c.sub !== 'string' || typeof c.jti !== 'string') throw bad('sub and jti are required');
    // Before the jti is spent: a copy without the key cannot use the ID-JAG up.
    let cnfJkt: string | undefined;
    if (c.cnf !== undefined) {
      const cnf = c.cnf as Record<string, unknown> | null;
      if (!cnf || typeof cnf !== 'object' || typeof cnf.jkt !== 'string') throw bad('unsupported confirmation method (only DPoP cnf.jkt)');
      if (!expected?.dpopJkt) throw bad('bound to a DPoP key: a DPoP proof with that key is required');
      if (expected.dpopJkt !== cnf.jkt) throw bad('the DPoP proof was made with another key');
      cnfJkt = cnf.jkt;
    }
    if (!(await this.firstUse(c.jti, c.exp))) throw bad('already used');
    return {
      iss: c.iss as string, sub: c.sub, aud: auds[0] as string, clientId: c.client_id, jti: c.jti, issuedAt: c.iat, expiresAt: c.exp,
      scopes: typeof c.scope === 'string' && c.scope ? c.scope.split(' ') : [],
      ...(typeof c.resource === 'string' && { resource: c.resource }),
      ...(typeof c.tenant === 'string' && { tenant: c.tenant }),
      ...(typeof c.email === 'string' && { email: c.email }),
      ...(typeof c.auth_time === 'number' && { authTime: c.auth_time }),
      ...(Array.isArray(c.amr) && { amr: c.amr.map(String) }),
      ...(cnfJkt && { cnfJkt }),
      claims: c,
    };
  }
}

// RFC 9449 section 8: a nonce is 1*NQCHAR, printable ASCII but space, " and \ (%x21 / %x23-5B / %x5D-7E).
const NONCE = /^[\x21\x23-\x5B\x5D-\x7E]+$/;

/**
 * The answer's DPoP-Nonce when it is one valid nonce, else undefined (missing, empty or not nonce
 * syntax). fetch reads a header sent more than once as its values joined with ", " (a nonce has no
 * space, so the join is never inside one): it counts only when every value is the same valid
 * nonce, which is then the nonce. Spaces and tabs around a value are not part of it (RFC 9110
 * section 5.5); fetch keeps those after a value.
 */
function nonceOf(res: Response): string | undefined {
  const header = res.headers.get('dpop-nonce');
  if (header === null) return undefined;
  const [first, ...more] = header.split(', ').map((value) => trimOf(value, ' \t'));
  return NONCE.test(first) && more.every((value) => value === first) ? first : undefined;
}

/** The server wants a nonce in the proof (RFC 9449 section 8): 400 or 401 use_dpop_nonce. */
function asksForNonce(res: Response, data: Record<string, unknown>): boolean {
  if (res.status !== 400 && res.status !== 401) return false;
  if (data.error === 'use_dpop_nonce') return true;
  // A 401 may say it only in a DPoP challenge, the resource server's form (section 9): WWW-Authenticate: DPoP error="use_dpop_nonce".
  return res.status === 401 && challengeAsksForNonce(res.headers.get('www-authenticate') || '');
}

/**
 * Whether a WWW-Authenticate value (RFC 9110 section 11.6.1; fetch joins repeated headers with
 * ", ") has a DPoP challenge with error="use_dpop_nonce". Linear in its length: items split at
 * commas outside quoted strings; an item that is not name=value starts a challenge (its scheme,
 * then maybe its first parameter).
 */
function challengeAsksForNonce(header: string): boolean {
  let dpop = false;
  for (const item of splitOutsideQuotes(header)) {
    let [name, rest] = leadingToken(item);
    if (!name && !rest) continue; // an empty list element
    if (rest[0] !== '=') {
      dpop = name.toLowerCase() === 'dpop';
      [name, rest] = leadingToken(rest);
    }
    // Only spaces and tabs around the value (String#trim would take U+00A0 as well): exactly use_dpop_nonce.
    if (dpop && name.toLowerCase() === 'error' && rest[0] === '=' && paramValue(trimOf(rest.slice(1), ' \t')) === 'use_dpop_nonce') return true;
  }
  return false;
}

/** A header list split at the commas outside quoted strings (a quoted-pair's character is skipped). */
function splitOutsideQuotes(s: string): string[] {
  const items: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    if (quoted && s[i] === '\\') i++;
    else if (s[i] === '"') quoted = !quoted;
    else if (!quoted && s[i] === ',') {
      items.push(s.slice(start, i));
      start = i + 1;
    }
  }
  items.push(s.slice(start));
  return items;
}

/** The leading token of s (RFC 9110 tchar) and the rest, blanks around the token dropped. */
function leadingToken(s: string): [string, string] {
  const m = /^[ \t]*([!#$%&'*+\-.^_`|~0-9A-Za-z]*)[ \t]*/.exec(s) as RegExpExecArray;
  return [m[1], s.slice(m[0].length)];
}

/** An auth-param value: a quoted-string's content with its quoted-pairs undone, or the token as it is. */
const paramValue = (v: string) => (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"' ? v.slice(1, -1).replace(/\\([\s\S])/g, '$1') : v);

// RFC 6749 section 5.2: an error code is 1*( %x20-21 / %x23-5B / %x5D-7E ); taken from an answer up to 128 characters.
const ERROR_CODE = /^[\x20\x21\x23-\x5B\x5D-\x7E]{1,128}$/;

/**
 * POSTs a form to a token endpoint: its answer, a JSON object, and the latest valid DPoP-Nonce the
 * server sent. Anything else is an IdJagError: an answer outside 2xx (a redirect is not followed)
 * with its status, a 2xx that is not a JSON object (invalid_response), or no answer read in full
 * (temporarily_unavailable). Each carries that nonce.
 */
async function postForm(url: string, form: Record<string, string | undefined>, basic?: { id: string; secret: string }, dpopKey?: IdJagDpopKey): Promise<{ data: Record<string, unknown>; nonce?: string }> {
  const u = safeUrl(url);
  if (!u) throw new TouchqueConfigError(`${url} must be an https URL`);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) if (v !== undefined) body.set(k, v);
  // The latest valid DPoP-Nonce the server sent in this call; the retry's proof carries it.
  let nonce: string | undefined;
  // Not reached, no answer in 10 s, an answer fetch will not read (malformed headers; by default
  // Node's fetch refuses response headers over 16 KB) or a body cut short: an IdJagError, with
  // fetch's error as its cause.
  const unavailable = (err: unknown) => {
    const why = (err as { cause?: { message?: unknown } } | null)?.cause?.message || (err as { message?: unknown } | null)?.message || err;
    const failed = new IdJagError('temporarily_unavailable', `${url} could not be read: ${String(why)}`, undefined, nonce);
    Object.defineProperty(failed, 'cause', { value: err, configurable: true, writable: true });
    return failed;
  };
  // The same body and client authentication on every send; a new proof (jti, iat) each time.
  const send = async () => {
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
      ...(dpopKey && { DPoP: idJagDpopProof(dpopKey, u.toString(), { nonce }) }),
      ...(basic && { Authorization: `Basic ${Buffer.from(`${encodeURIComponent(basic.id)}:${encodeURIComponent(basic.secret)}`).toString('base64')}` }),
    };
    let res: Response;
    let text: string;
    try {
      // 'manual': a redirect is answered as it is (Node's fetch gives its status), never followed.
      res = await fetch(u, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), headers, body: body.toString() });
    } catch (err) {
      throw unavailable(err);
    }
    // Before the body: an answer whose body cannot be read still has its nonce on the error.
    nonce = nonceOf(res) ?? nonce;
    try {
      text = await res.text();
    } catch (err) {
      throw unavailable(err);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    // Only a JSON object is an answer. Anything else (null, a string, an array, not JSON) is read as
    // {} for the retry and a refusal, and is invalid_response in a 2xx.
    const object = json !== null && typeof json === 'object' && !Array.isArray(json);
    return { res, object, data: (object ? json : {}) as Record<string, unknown> };
  };
  let { res, object, data } = await send();
  // Asked for a nonce, with a valid one: once more with it, never in a loop. Without a key there
  // is no proof to retry. Before any retry, nonce is the first answer's.
  if (dpopKey && nonce && asksForNonce(res, data)) ({ res, object, data } = await send());
  if (!res.ok) {
    // The code only from the body's error (WWW-Authenticate only decides the retry).
    const code = typeof data.error === 'string' && ERROR_CODE.test(data.error) ? data.error : 'server_error';
    const description = typeof data.error_description === 'string' && data.error_description ? data.error_description : `${url} answered ${res.status}`;
    throw new IdJagError(code, description, res.status, nonce);
  }
  if (!object) throw new IdJagError('invalid_response', `${url} answered ${res.status} without a JSON object`, res.status, nonce);
  return { data, nonce };
}

const scopeText = (scope?: string | string[]) => (Array.isArray(scope) ? scope.join(' ') : scope);

export interface RequestIdJagOptions {
  /** The identity provider's issuer (its token endpoint is discovered), or give tokenEndpoint. */
  issuer?: string;
  tokenEndpoint?: string;
  /** Your app at the identity provider (tqapp_… at Touchque SSO) and its secret. */
  clientId: string;
  clientSecret: string;
  /** The member's ID token the identity provider issued to your app. */
  idToken: string;
  /** The other service's authorization server (its issuer). */
  audience: string;
  resource?: string;
  scope?: string | string[];
  /**
   * Binds the ID-JAG to this key (DPoP, RFC 9449); redeem it with the same key. A token endpoint
   * that asks for a nonce (use_dpop_nonce with a valid DPoP-Nonce) gets the request once more with it.
   */
  dpopKey?: IdJagDpopKey;
}

/** Trades a member's ID token for an ID-JAG at the identity provider (token exchange, client_secret_basic). */
export async function requestIdJag(o: RequestIdJagOptions): Promise<{ assertion: string; expiresIn?: number; scope?: string; dpopBound?: boolean }> {
  let endpoint = o.tokenEndpoint;
  if (!endpoint) {
    if (!o.issuer) throw new TouchqueConfigError('requestIdJag needs issuer or tokenEndpoint');
    const meta = await getJson(`${o.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    if (meta.issuer !== o.issuer || typeof meta.token_endpoint !== 'string') throw new TouchqueConfigError('the identity provider\'s metadata does not match its issuer');
    endpoint = meta.token_endpoint;
  }
  const { data, nonce } = await postForm(endpoint, {
    grant_type: TOKEN_EXCHANGE_GRANT, requested_token_type: ID_JAG_TOKEN_TYPE, subject_token: o.idToken, subject_token_type: ID_TOKEN_TYPE,
    audience: o.audience, resource: o.resource, scope: scopeText(o.scope),
  }, { id: o.clientId, secret: o.clientSecret }, o.dpopKey);
  if (data.issued_token_type !== ID_JAG_TOKEN_TYPE || typeof data.access_token !== 'string') throw new IdJagError('invalid_response', 'the identity provider did not answer with an ID-JAG', undefined, nonce);
  let dpopBound: boolean | undefined;
  if (o.dpopKey) {
    // An identity provider without DPoP support ignores the proof: say so instead of guessing.
    let cnf: unknown;
    try {
      cnf = (b64urlJson(data.access_token.split('.')[1] || '') as { cnf?: { jkt?: unknown } }).cnf;
    } catch {
      cnf = undefined;
    }
    dpopBound = Boolean(cnf && (cnf as { jkt?: unknown }).jkt === o.dpopKey.thumbprint);
  }
  return {
    assertion: data.access_token, ...(typeof data.expires_in === 'number' && { expiresIn: data.expires_in }), ...(typeof data.scope === 'string' && { scope: data.scope }),
    ...(dpopBound !== undefined && { dpopBound }),
  };
}

/**
 * Trades an ID-JAG for an access token at the other service's authorization server (jwt-bearer):
 * its 2xx answer, a JSON object. Any other status, a 2xx that is not a JSON object
 * (invalid_response) or no answer read (temporarily_unavailable) is an IdJagError.
 */
// With dpopKey (the key the ID-JAG is bound to), a DPoP proof goes along (once more with a valid nonce
// the server asks for); the access token is then DPoP-bound too: send it with idJagDpopProof(dpopKey, url, { method, accessToken }).
export async function redeemIdJag(o: { tokenEndpoint: string; clientId: string; clientSecret?: string; assertion: string; resource?: string; scope?: string | string[]; dpopKey?: IdJagDpopKey }): Promise<Record<string, unknown>> {
  const { data } = await postForm(o.tokenEndpoint, {
    grant_type: JWT_BEARER_GRANT, assertion: o.assertion, resource: o.resource, scope: scopeText(o.scope),
    ...(!o.clientSecret && { client_id: o.clientId }),
  }, o.clientSecret ? { id: o.clientId, secret: o.clientSecret } : undefined, o.dpopKey);
  return data;
}

// ─────────────────────────────────────────────────────────────
// From src/resources/Auth.ts — tq.auth: first-time QR (generateSecret/resetSecret with the browser's IP and User-Agent), setup context
// ─────────────────────────────────────────────────────────────

// Secret management — generate, reset

import { HttpClient } from '../core/HttpClient';
import {
  GenerateSecretOptions,
  GenerateSecretResponse,
  GetUserResponse,
  ResetSecretOptions,
  ResetSecretResponse,
  SetupContext,
  ValidateSecretOptions,
  ValidateSecretResponse,
} from '../types';

/** A JSON object (not an array), or null. */
const objectOf = (v: unknown): Record<string, unknown> | null =>
  (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
/** A string, or null for anything else (a number, an object, null…). */
const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * Reads the `setupContext` of a `POST /auth/secret/validate` answer, leniently:
 * a missing or null one, or one that is not an object, is null; inside it a
 * field that is missing, null or of another type is null (a `location` or
 * `device` that is not an object too), and unknown fields are dropped.
 * `requestedAt` stays the string Touchque sent. Never throws.
 */
export function parseSetupContext(raw: unknown): SetupContext | null {
  const c = objectOf(raw);
  if (!c) return null;
  const location = objectOf(c.location);
  const device = objectOf(c.device);
  return {
    ip: textOf(c.ip),
    location: location ? { city: textOf(location.city), country: textOf(location.country), countryCode: textOf(location.countryCode) } : null,
    device: device ? { browser: textOf(device.browser), os: textOf(device.os), model: textOf(device.model) } : null,
    requestedAt: textOf(c.requestedAt),
    farFromPhone: typeof c.farFromPhone === 'boolean' ? c.farFromPhone : null,
  };
}

export class Auth {
  constructor(private readonly http: HttpClient) {}

  /**
   * Generate a new setup secret for a user.
   * Show this secret to the user ONCE (e.g. as a QR code) so they can
   * link their Touchque app.
   *
   * The secret expires after 60 seconds if not used (scanned by the mobile app).
   * After expiry, calling this method again will automatically rotate the secret.
   *
   * Pass `clientIp` and `userAgent` from the browser's request, as for a login
   * request: Touchque records them with the secret (never in the QR), and the
   * phone shows where the QR was asked for before it links (`setupContext` on
   * `validateSecret`).
   *
   * @example
   * const { secret, expiresAt } = await tq.auth.generateSecret({
   *   externalUsername: 'user@company.com',
   *   clientIp: req.ip,
   *   userAgent: req.get('user-agent'),
   * });
   * // Show `secret` to user as QR code
   * // Secret expires at `expiresAt` if not scanned
   */
  async generateSecret(options: GenerateSecretOptions): Promise<GenerateSecretResponse> {
    return this.http.post<GenerateSecretResponse>('/auth/generate-secret', {
      externalUsername: options.externalUsername,
      // The same rule as login.request: only a value that is given (not empty), as given.
      ...(options.clientIp && { clientIp: options.clientIp }),
      ...(options.userAgent && { userAgent: options.userAgent }),
    });
  }


  /**
   * Reset (regenerate) a user's secret.
   * This invalidates the old secret and generates a new one.
   * Show the new secret to the user.
   *
   * `clientIp` and `userAgent`: the browser asking for the new QR, sent as
   * `generateSecret` sends them.
   *
   * @example
   * const { secret } = await tq.auth.resetSecret({
   *   externalUsername: 'user@company.com',
   *   clientIp: req.ip,
   *   userAgent: req.get('user-agent'),
   * });
   * // Show new secret to user
   */
  async resetSecret(options: ResetSecretOptions): Promise<ResetSecretResponse> {
    return this.http.post<ResetSecretResponse>('/auth/secret/reset', {
      externalUsername: options.externalUsername,
      ...(options.clientIp && { clientIp: options.clientIp }),
      ...(options.userAgent && { userAgent: options.userAgent }),
    });
  }

  /**
   * Validate a secret code.
   * Useful if you want to verify the user entered the correct setup secret.
   * Note: The backend allows this without an API key, but the SDK sends it for consistency.
   *
   * The answer's `setupContext` is where the QR was asked for (IP address,
   * place, browser and device, time), as the phone shows it before linking, or
   * null; see {@link parseSetupContext} for how it is read.
   */
  async validateSecret(options: ValidateSecretOptions): Promise<ValidateSecretResponse> {
    const res = await this.http.post<ValidateSecretResponse>('/auth/secret/validate', {
      secret: options.secret,
    });
    // Anything but a JSON object (never from the API) comes back as it came.
    if (!objectOf(res)) return res;
    return { ...res, setupContext: parseSetupContext(res.setupContext) };
  }

  /**
   * Look up a user's current link status — no push notification is sent.
   * Useful for detecting "the mobile app just linked this secret" (`used`
   * flips true, `deviceId` gets set) without sending a LOGIN challenge to
   * their device, e.g. while polling during enrollment.
   *
   * `device` is the linked phone's posture for device trust (`DevicePosture`:
   * OS version, screen lock, jailbreak/root, hardware key, `state`, `issues`),
   * or `null` before a phone is linked.
   *
   * @example
   * const { used, deviceId, device } = await tq.auth.getUser({
   *   externalUsername: 'user@company.com'
   * });
   * if (used && deviceId) {
   *   // Device has linked — no approval push needed to confirm this.
   * }
   * if (device?.state === 'compromised') {
   *   // The phone is jailbroken/rooted or tampered with.
   * }
   */
  async getUser(options: { externalUsername: string }): Promise<GetUserResponse> {
    return this.http.get<GetUserResponse>(`/users/${encodeURIComponent(options.externalUsername)}`);
  }

}

// ─────────────────────────────────────────────────────────────
// From src/resources/Identity.ts — tq.identity: Touchque Login admin: passkey domain, user store, custom domains
// ─────────────────────────────────────────────────────────────

// src/resources/Identity.ts
// Touchque Login Management API (tq.identity): your customers' accounts,
// roles, business-customer organizations, apps, APIs, connections and the
// tenant itself, from your server with your workspace key.
//
//   const { users } = await tq.identity.users.list({ q: 'ayse' });
//   await tq.identity.users.block(userId, { reason: 'chargeback' });
//   const job = await tq.identity.imports.start({ users: [{ email, passwordHash: '$2b$10$…' }] });

import { HttpClient } from '../core/HttpClient';
import { apiError } from '../errors';

const seg = (v: string) => encodeURIComponent(v);

export interface IdentityUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  blocked: boolean;
  hasPassword: boolean;
  /** Your own id for the customer, from your user store (`user.id` in its answer); null for others. */
  externalId?: string | null;
  /** Moved in from your user store at a first sign-in, reset, email code or sign-up. */
  fromUserStore?: boolean;
  connections: string[];
  createdAt: string;
  lastLoginAt: string | null;
  loginsCount: number;
  givenName?: string | null;
  familyName?: string | null;
  phone?: string | null;
  locale?: string | null;
  userMetadata?: Record<string, unknown>;
  appMetadata?: Record<string, unknown>;
  identities?: Array<{ id: string; connection: string; strategy: string; providerUserId: string; email: string | null }>;
  mfa?: { passkeys: number; touchqueApp: boolean; email: boolean };
  roles?: Array<{ id: string; name: string; organizationId: string | null }>;
  organizations?: Array<{ id: string; name: string; displayName: string }>;
}

/** An old system's hash, described the way Auth0's custom_password_hash is. */
export interface CustomPasswordHash {
  algorithm: 'bcrypt' | 'argon2' | 'pbkdf2' | 'scrypt' | 'sha256' | 'sha512' | 'sha1' | 'md5';
  hash: { value: string; encoding?: 'hex' | 'base64' | 'base64url' | 'utf8' };
  salt?: { value: string; encoding?: 'hex' | 'base64' | 'utf8'; position?: 'prefix' | 'suffix' };
  digest?: 'sha1' | 'sha256' | 'sha512';
  iterations?: number;
  keylen?: number;
  cost?: number;
  blockSize?: number;
  parallelization?: number;
}

export interface CreateIdentityUser {
  email: string;
  emailVerified?: boolean;
  password?: string;
  /** bcrypt ($2b$…) or argon2 ($argon2id$…) as it is */
  passwordHash?: string;
  customPasswordHash?: CustomPasswordHash;
  name?: string;
  givenName?: string;
  familyName?: string;
  nickname?: string;
  picture?: string;
  phone?: string;
  locale?: string;
  userMetadata?: Record<string, unknown>;
  appMetadata?: Record<string, unknown>;
  sendVerificationEmail?: boolean;
}

export interface IdentityJob {
  id: string;
  kind: 'users_import' | 'users_export';
  status: 'running' | 'done' | 'failed';
  summary: Record<string, unknown>;
  createdAt: string;
  finishedAt: string | null;
  fileReady?: boolean;
}

/** PUT /identity/delivery/{channel}: provider, from, and that provider's fields. */
export interface DeliveryProvider {
  provider: 'smtp' | 'ses' | 'postmark' | 'sendgrid' | 'twilio' | 'netgsm';
  /** An email address; for SMS the approved sender name, or (Twilio) a phone number. */
  from: string;
  fromName?: string;
  host?: string; port?: number; secure?: boolean; user?: string; password?: string;
  region?: string; accessKeyId?: string; secretAccessKey?: string;
  serverToken?: string; messageStream?: string;
  apiKey?: string;
  accountSid?: string; authToken?: string; messagingServiceSid?: string;
  usercode?: string;
}

/**
 * GET and PUT /identity/user-store: moving your customers in from your own user database. `lastCall` and `paused`
 * are what the Touchque server that answered has seen.
 */
export interface IdentityUserStore {
  /** Your endpoint; null until one is set. */
  url: string | null;
  /** Whether it is to be asked. */
  enabled: boolean;
  /** Asked now: enabled, and passwords on (`signInMethods.password`). */
  active: boolean;
  /** Accounts made from it so far. */
  movedIn: number;
  /** The latest call: `status` is your endpoint's HTTP status, `error` why it counted as unavailable. */
  lastCall: { at: string; event: string; ok: boolean; status: number | null; ms: number | null; error: string | null } | null;
  /** 5 unavailable answers in a row stop the asking for a minute. */
  paused: boolean;
  updatedAt: string | null;
  /** How the requests are signed. */
  signing: string;
}

/** `customDomains.overview()`: GET /identity/custom-domains as the API answers it. */
export interface IdentityCustomDomainsOverview {
  /**
   * Your custom domains, oldest first: each with `records` (what to put in its DNS), `dns` (what its DNS said at the
   * last check) and `autoCheckUntil`.
   */
  domains: Array<Record<string, unknown>>;
  /** Your organization's verified domains (Organization → Domains); null when they could not be read. */
  verifiedDomains: string[] | null;
  /** Customer passkeys made on `<slug>.login.touchque.com`: they belong to that name and do not work on a custom domain. */
  slugPasskeys: number;
}

/**
 * `customDomains.list()`, an alias of `customDomains.overview()`: the same answer, as the array of domains carrying
 * `verifiedDomains` and `slugPasskeys`.
 */
export type IdentityCustomDomainList = Array<Record<string, unknown>> & {
  /** Your organization's verified domains (Organization → Domains); null when they could not be read. */
  verifiedDomains: string[] | null;
  /** Customer passkeys made on `<slug>.login.touchque.com`: they belong to that name and do not work on a custom domain. */
  slugPasskeys: number;
};

type Q = Record<string, string | number | boolean>;
type Body = Record<string, unknown>;

class Users {
  constructor(private http: HttpClient) {}
  list(params: { q?: string; blocked?: boolean; emailVerified?: boolean; connection?: string; organization?: string; limit?: number; cursor?: string } = {}) {
    return this.http.get<{ users: IdentityUser[]; total: number; nextCursor: string | null }>('/identity/users', params as Q);
  }
  get(id: string) { return this.http.get<IdentityUser>(`/identity/users/${seg(id)}`); }
  create(user: CreateIdentityUser) { return this.http.post<IdentityUser>('/identity/users', user as unknown as Body); }
  /** Metadata is merged; a key set to null is removed. */
  update(id: string, changes: Partial<CreateIdentityUser> & { emailVerified?: boolean }) { return this.http.patch<IdentityUser>(`/identity/users/${seg(id)}`, changes as Body); }
  /** Erasure (KVKK/GDPR): the account and every workspace row that names it. */
  delete(id: string) { return this.http.delete<{ deleted: true; removed: Record<string, number> }>(`/identity/users/${seg(id)}`); }
  block(id: string, { reason }: { reason?: string } = {}) { return this.http.post<{ blocked: true; sessions: number; refreshTokens: number }>(`/identity/users/${seg(id)}/block`, { ...(reason && { reason }) }); }
  unblock(id: string) { return this.http.post<{ blocked: false }>(`/identity/users/${seg(id)}/unblock`); }
  /** Everything about the person (KVKK/GDPR access request); never hashes. */
  export(id: string) { return this.http.get<Record<string, unknown>>(`/identity/users/${seg(id)}/export`); }
  sessions(id: string) { return this.http.get<{ sessions: Array<Record<string, unknown>> }>(`/identity/users/${seg(id)}/sessions`); }
  signOutEverywhere(id: string) { return this.http.delete<{ sessions: number; refreshTokens: number }>(`/identity/users/${seg(id)}/sessions`); }
  endSession(id: string, sessionId: string) { return this.http.delete<void>(`/identity/users/${seg(id)}/sessions/${seg(sessionId)}`); }
  /** Removes passkeys, unlinks the Touchque app, turns email codes off, signs out everywhere. */
  resetMfa(id: string) { return this.http.delete<{ passkeysRemoved: number; appsUnlinked: number }>(`/identity/users/${seg(id)}/mfa`); }
  /** Accounts at providers whose tokens the vault keeps for the user (connections with tokenVault on). */
  connectedAccounts(id: string) {
    return this.http.get<{ connectedAccounts: Array<{ id: string; connection: string | null; displayName: string | null; strategy: string | null; scopes: string[]; canRefresh: boolean; createdAt: string; lastUsedAt: string | null }> }>(`/identity/users/${seg(id)}/connected-accounts`);
  }
  /** Deletes the stored tokens: apps stop using the account for the user; signing in with it stays. */
  disconnectAccount(id: string, accountId: string) { return this.http.delete<void>(`/identity/users/${seg(id)}/connected-accounts/${seg(accountId)}`); }
  unlinkIdentity(id: string, identityId: string, { force = false } = {}) { return this.http.delete<void>(`/identity/users/${seg(id)}/identities/${seg(identityId)}${force ? '?force=true' : ''}`); }
  sendVerificationEmail(id: string, { returnTo }: { returnTo?: string } = {}) { return this.http.post<{ sent: boolean }>(`/identity/users/${seg(id)}/verification-email`, { ...(returnTo && { returnTo }) }); }
  /** sendEmail false: the link comes back for you to deliver. */
  passwordReset(id: string, { sendEmail = true, ttlSec }: { sendEmail?: boolean; ttlSec?: number } = {}) {
    return this.http.post<{ sent?: boolean; url?: string }>(`/identity/users/${seg(id)}/password-reset`, { sendEmail, ...(ttlSec && { ttlSec }) });
  }
  roles(id: string) { return this.http.get<{ roles: Array<{ id: string; name: string; organizationId: string | null }> }>(`/identity/users/${seg(id)}/roles`); }
  addRoles(id: string, roleIds: string[], { organizationId }: { organizationId?: string } = {}) { return this.http.post(`/identity/users/${seg(id)}/roles`, { roleIds, ...(organizationId && { organizationId }) }); }
  removeRole(id: string, roleId: string, { organizationId }: { organizationId?: string } = {}) {
    return this.http.delete(`/identity/users/${seg(id)}/roles/${seg(roleId)}${organizationId ? `?organizationId=${seg(organizationId)}` : ''}`);
  }
  logs(id: string, { limit }: { limit?: number } = {}) { return this.http.get<{ logs: Array<Record<string, unknown>> }>(`/identity/users/${seg(id)}/logs`, limit ? { limit } : undefined); }
}

class Jobs {
  constructor(private http: HttpClient, private kind: 'imports' | 'exports') {}
  /** imports: { users, upsert }; exports: { format: 'csv' | 'json' } */
  start(body: { users?: Array<CreateIdentityUser & { blocked?: boolean; createdAt?: string }>; upsert?: boolean; format?: 'csv' | 'json' }) {
    return this.http.post<IdentityJob>(`/identity/users-${this.kind}`, body as Body);
  }
  get(id: string) { return this.http.get<IdentityJob>(`/identity/users-${this.kind}/${seg(id)}`); }
  /** Polls until the job is done or failed. */
  async wait(id: string, { intervalMs = 1000, timeoutMs = 10 * 60 * 1000 } = {}): Promise<IdentityJob> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const job = await this.get(id);
      if (job.status !== 'running' || Date.now() > end) return job;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
  /** exports only: the file (CSV text or JSON lines). */
  file(id: string) { return this.http.get<string>(`/identity/users-exports/${seg(id)}/file`); }
}

class Crud<T = Record<string, unknown>> {
  constructor(protected http: HttpClient, protected base: string, private listKey: string) {}
  async list(params?: Q): Promise<T[]> { return (await this.http.get<Record<string, T[]>>(this.base, params))[this.listKey]; }
  get(id: string) { return this.http.get<T>(`${this.base}/${seg(id)}`); }
  create(body: Body) { return this.http.post<T>(this.base, body); }
  update(id: string, body: Body) { return this.http.patch<T>(`${this.base}/${seg(id)}`, body); }
  delete(id: string) { return this.http.delete<void>(`${this.base}/${seg(id)}`); }
}

class Organizations extends Crud {
  constructor(http: HttpClient) { super(http, '/identity/organizations', 'organizations'); }
  members(id: string) { return this.http.get<{ members: Array<Record<string, unknown>> }>(`${this.base}/${seg(id)}/members`); }
  addMembers(id: string, userIds: string[]) { return this.http.post<{ added: number }>(`${this.base}/${seg(id)}/members`, { userIds }); }
  removeMember(id: string, userId: string) { return this.http.delete<void>(`${this.base}/${seg(id)}/members/${seg(userId)}`); }
  setConnections(id: string, connections: Array<{ connectionId: string; assignMembershipOnLogin?: boolean }>) { return this.http.put(`${this.base}/${seg(id)}/connections`, { connections }); }
  invitations(id: string) { return this.http.get<{ invitations: Array<Record<string, unknown>> }>(`${this.base}/${seg(id)}/invitations`); }
  /** The link opens the app's sign-in route (initiateLoginUri) with organization and invitation. */
  invite(id: string, body: { email: string; clientId: string; roleIds?: string[]; inviterName?: string; sendEmail?: boolean }) {
    return this.http.post<{ id: string; url: string; emailed: boolean; expiresAt: string }>(`${this.base}/${seg(id)}/invitations`, body);
  }
  revokeInvitation(id: string, invitationId: string) { return this.http.delete<void>(`${this.base}/${seg(id)}/invitations/${seg(invitationId)}`); }
}

/** Custom domains have no read by id: `get` finds the domain in the list. */
class CustomDomains extends Crud {
  constructor(http: HttpClient) { super(http, '/identity/custom-domains', 'domains'); }
  /** GET /identity/custom-domains as the API answers it: `{ domains, verifiedDomains, slugPasskeys }`. */
  overview(): Promise<IdentityCustomDomainsOverview> { return this.read(); }
  /**
   * An alias of `overview()`: the same answer, as the array of domains, which also carries `verifiedDomains` and
   * `slugPasskeys`.
   */
  async list(params?: Q): Promise<IdentityCustomDomainList> {
    const { domains, verifiedDomains, slugPasskeys } = await this.read(params);
    return Object.assign(domains, { verifiedDomains, slugPasskeys });
  }
  /**
   * The domain with this id, found in `list()` (the API has no read by id). With none, a `TouchqueAPIError` shaped
   * like the API's own 404: `status` 404, `err.data.error` `not_found`, `err.data.message` a sentence.
   */
  async get(id: string): Promise<Record<string, unknown>> {
    const domain = (await this.list()).find((d) => d.id === id);
    if (!domain) throw apiError(404, { error: 'not_found', message: 'No custom domain with this id' });
    return domain;
  }
  /**
   * POST /identity/custom-domains/{id}/verify: checks the DNS TXT record now (a domain on one your organization
   * verified needs none) and looks at the domain's DNS (`dns`). Answers the domain.
   */
  verify(id: string) { return this.http.post<Record<string, unknown>>(`${this.base}/${seg(id)}/verify`, {}); }

  private async read(params?: Q): Promise<IdentityCustomDomainsOverview> {
    const body = await this.http.get<Partial<IdentityCustomDomainsOverview> | null>(this.base, params);
    return {
      domains: Array.isArray(body?.domains) ? body.domains : [],
      verifiedDomains: Array.isArray(body?.verifiedDomains) ? body.verifiedDomains : null,
      slugPasskeys: typeof body?.slugPasskeys === 'number' ? body.slugPasskeys : 0,
    };
  }
}

class Clients extends Crud {
  constructor(http: HttpClient) { super(http, '/identity/clients', 'clients'); }
  /** The new secret is in the answer, this once. */
  rotateSecret(clientId: string) { return this.http.post<Record<string, unknown> & { clientSecret: string }>(`${this.base}/${seg(clientId)}/rotate-secret`); }
}

export class Identity {
  public readonly users: Users;
  public readonly imports: Jobs;
  public readonly exports: Jobs;
  public readonly roles: Crud;
  public readonly organizations: Organizations;
  public readonly clients: Clients;
  public readonly apis: Crud;
  public readonly connections: Crud;
  public readonly customDomains: CustomDomains;

  constructor(private http: HttpClient) {
    this.users = new Users(http);
    this.imports = new Jobs(http, 'imports');
    this.exports = new Jobs(http, 'exports');
    this.roles = new Crud(http, '/identity/roles', 'roles');
    this.organizations = new Organizations(http);
    this.clients = new Clients(http);
    this.apis = new Crud(http, '/identity/apis', 'apis');
    this.connections = new Crud(http, '/identity/connections', 'connections');
    this.customDomains = new CustomDomains(http);
  }

  /** The tenant (404 not_enabled until it is set up). */
  getTenant() { return this.http.get<Record<string, unknown>>('/identity/tenant'); }
  /** Turns Touchque Login on ({ slug, displayName }) or changes its settings. */
  updateTenant(body: Body) { return this.http.put<Record<string, unknown>>('/identity/tenant', body); }
  rotateSigningKey() { return this.http.post<{ kid: string }>('/identity/tenant/signing-keys/rotate'); }
  /**
   * The phone app the hosted pages tell customers to approve on ("Approve on the Acme app").
   * null: your brand name when the Mobile SDK is set up, else Touchque (`approverApp` in the tenant shows which).
   */
  setApproverAppName(name: string | null) { return this.http.put<Record<string, unknown>>('/identity/tenant', { branding: { approverAppName: name } }); }
  /**
   * Serve sign-in only on the primary custom domain: {slug}.login.touchque.com redirects page loads there and
   * refuses other calls. Turning it on needs a verified primary domain with a working certificate.
   */
  setCustomDomainOnly(on: boolean) { return this.http.put<Record<string, unknown>>('/identity/tenant', { customDomainOnly: on }); }
  /**
   * The passkey domain: the relying party ID customer passkeys are made for, so they work on it and on every host
   * under it. null (or '') for none: a passkey belongs to the host it was made on. Otherwise one of your verified
   * custom domains, or a domain above one that your organization verified under Organization → Domains (`acme.com`
   * for `login.acme.com`). Answers the tenant (`passkeyDomain`). A passkey belongs to its domain for good, so set it
   * before customers make passkeys.
   *
   * Refused with a `TouchqueAPIError`, the code in `err.data.error` and the field in `err.data.field`:
   * - 400 `invalid_request`, field `passkeyDomain`: not a domain;
   * - 409 `not_your_domain`: neither a verified custom domain nor a domain above one that your organization verified;
   * - 409 `organization_unavailable`: your organization's verified domains could not be read (try again);
   * - 409 `passkeys_exist`: the change would leave customer passkeys behind (how many in `err.data.count`);
   * - before Touchque Login is set up for the workspace: 400 `invalid_request` with field `slug` (set it up first
   *   with `updateTenant({ slug, displayName })`).
   */
  setPasskeyDomain(domain: string | null) { return this.http.put<Record<string, unknown>>('/identity/tenant', { passkeyDomain: domain }); }
  /** Checks a verified custom domain's certificate at the sign-in edge now (`certificate`: pending | active | error). */
  checkDomainCertificate(domainId: string) { return this.http.post<Record<string, unknown>>(`/identity/custom-domains/${seg(domainId)}/check-certificate`); }
  /** The delivery log. Message text only in the local dev inbox: real providers' codes and links are not kept. */
  outbox(params: { to?: string; limit?: number } = {}) { return this.http.get<{ messages: Array<Record<string, unknown>> }>('/identity/outbox', params as Q); }
  /** Attack protection: wrong passwords, suspicious addresses, bot challenge, breached passwords, new-browser notices, the risk engine. */
  getAttackProtection() { return this.http.get<Record<string, unknown>>('/identity/attack-protection'); }
  /** Partial; the bot challenge's `secret` is write-only. */
  setAttackProtection(settings: Body) { return this.http.put<Record<string, unknown>>('/identity/attack-protection', settings); }
  /** What attack protection caught lately. */
  attackEvents(params: { limit?: number } = {}) { return this.http.get<{ events: Array<{ id: string; at: string; kind: string | null; note: string; ip: string | null; userId: string | null }> }>('/identity/attack-protection/events', params as Q); }
  /** The email and SMS providers; secrets never come back (`secretsSet`). */
  getDelivery() { return this.http.get<Record<string, unknown>>('/identity/delivery'); }
  /** Your own provider: email smtp | ses | postmark | sendgrid; sms twilio | netgsm. A secret left out keeps its stored value. */
  setDelivery(channel: 'email' | 'sms', provider: DeliveryProvider) { return this.http.put<Record<string, unknown>>(`/identity/delivery/${channel}`, provider as unknown as Body); }
  /** Back to Touchque's transport. */
  removeDelivery(channel: 'email' | 'sms') { return this.http.delete<Record<string, unknown>>(`/identity/delivery/${channel}`); }
  /** One test message through the provider in use. */
  testDelivery(channel: 'email' | 'sms', to: string) { return this.http.post<{ ok: boolean; queued: boolean; status: string | null; provider: string | null; error: string | null }>(`/identity/delivery/${channel}/test`, { to }); }
  /**
   * Moving your customers in from your own user database. For an address with no account here yet, Touchque POSTs
   * to your endpoint `user_store.verify_password` { email, password } at a password sign-in and
   * `user_store.get_user` { email } at a password reset, an email code or a sign-up, signed like its webhooks: check
   * each request with `tq.webhook.verify({ rawBody, signature })`. Answer 200 `{ user: { id, email, ... } }` (`email`
   * the address asked about) or `{ user: null }` (404 counts as null; the same for an unknown address and a wrong
   * password) within 5 seconds. A checked password is kept here and that customer is not asked about again.
   */
  getUserStore() { return this.http.get<IdentityUserStore>('/identity/user-store'); }
  /**
   * Sets the endpoint (`url`: https, needed the first time) and whether it is asked (`enabled`, true the first time).
   * A field left out keeps its value. Refused: 400 `invalid_request` (`field` url or enabled), 409 `passwords_off`
   * (enabled while passwords are off).
   */
  setUserStore(store: { url?: string; enabled?: boolean }) { return this.http.put<IdentityUserStore>('/identity/user-store', store as unknown as Body); }
  /**
   * One signed `user_store.ping`: to `url`, or to the endpoint set when `url` is left out, null or '' (the body is
   * then `{}`). Answers `{ ok, error, ms }`: an endpoint that fails is `ok: false` with the reason, not an exception.
   * It shows in `lastCall` and neither waits for nor counts towards the pause.
   */
  testUserStore(url?: string | null) { return this.http.post<{ ok: boolean; error: string | null; ms: number }>('/identity/user-store/test', url ? { url } : {}); }
  /**
   * Stops asking your user database; accounts already moved in stay. Idempotent: 204 also when none is set. A 404 is
   * not "already removed": `not_enabled` means Touchque Login is not set up for this workspace.
   */
  removeUserStore() { return this.http.delete<void>('/identity/user-store'); }
}

// ─────────────────────────────────────────────────────────────
// From src/resources/ActionTypes.ts — tq.actionTypes: action types: define/list, the category (6.1)
// ─────────────────────────────────────────────────────────────

// src/resources/ActionTypes.ts
// Action types ("LOGIN", "SEND_MONEY", …) — what a user is asked to approve.
// Define them from code at start-up instead of clicking them into the Dashboard.
// (Before 4.0 this was `tq.actions`; `tq.actions` is Touchque Actions now.)

import { HttpClient } from '../core/HttpClient';

/** The Second Thought questions an action type can ask (at most two). */
export const SECOND_THOUGHT_QUESTIONS = [
  'someone_guiding',
  'safe_account',
  'remote_access',
  'asked_for_code',
  'support_call',
  'met_online',
  'promised_return',
  'know_recipient',
  'sim_in_hand',
] as const;

export type SecondThoughtQuestion = (typeof SECOND_THOUGHT_QUESTIONS)[number];

/**
 * The categories an action type can have. A fixed list, so the action type
 * statistics (dashboard → Action types → Statistics) group the same way for
 * every workspace. A request still names only its action type: the category
 * comes from the action type. The API matches them case-insensitively and
 * stores them lower-case.
 */
export const ACTION_TYPE_CATEGORIES = [
  'sign_in',
  'payment',
  'transfer',
  'account',
  'security',
  'data_access',
  'admin',
  'other',
] as const;

export type ActionTypeCategory = (typeof ACTION_TYPE_CATEGORIES)[number];

/**
 * Second Thought: short yes/no questions the phone asks before Approve, for
 * actions people get talked into ("Is someone on a call telling you to do
 * this right now?"). A risky answer never refuses: the approval comes back
 * `provisional: true`, the user's critical actions wait, and the phone asks
 * "Was this you?" later. Hold the action until it is reconfirmed.
 */
export interface SecondThought {
  questions: SecondThoughtQuestion[];
  /** Language on the phone (default `'tr'`). */
  locale?: 'tr' | 'en';
}

export interface ActionType {
  id: string;
  type: string;
  name: string;
  description: string;
  /** Critical actions always use number matching and never accept recovery / offline time-based codes. */
  critical: boolean;
  active: boolean;
  secondThought?: SecondThought | null;
  /** One of `ACTION_TYPE_CATEGORIES`, or `null` when none is set. Absent from older servers. */
  category?: ActionTypeCategory | null;
}

export interface DefineActionOptions {
  /** Shown on the phone and in the Dashboard (default: the slug). */
  name?: string;
  description?: string;
  /** Leave undefined to keep what the Dashboard has. */
  critical?: boolean;
  /** Questions the phone asks before Approve; `null` turns them off, undefined keeps what the Dashboard has. */
  secondThought?: SecondThought | null;
  /**
   * Groups the action type's statistics: one of `ACTION_TYPE_CATEGORIES`.
   * `null` clears it, undefined keeps what the Dashboard has. Any other value
   * is refused by the API: `TouchqueAPIError` 400 `invalid_request` with
   * `data.field === 'category'`.
   */
  category?: ActionTypeCategory | null;
}

export class ActionTypes {
  constructor(private readonly http: HttpClient) {}

  /**
   * Creates the action type, or updates its name, description, critical flag,
   * Second Thought questions and category.
   * Safe to call on every start-up: it never re-enables a type an admin disabled.
   *
   * @example
   * await tq.actionTypes.define('SEND_MONEY', { name: 'Send money', critical: true, category: 'transfer' });
   */
  async define(type: string, options: DefineActionOptions = {}): Promise<ActionType> {
    return this.http.post<ActionType>('/action-types', {
      type,
      name: options.name || type,
      ...(options.description !== undefined && { description: options.description }),
      ...(options.critical !== undefined && { critical: options.critical }),
      ...(options.secondThought !== undefined && { secondThought: options.secondThought }),
      ...(options.category !== undefined && { category: options.category }),
    });
  }

  async list(): Promise<ActionType[]> {
    return this.http.get<ActionType[]>('/action-types');
  }
}
