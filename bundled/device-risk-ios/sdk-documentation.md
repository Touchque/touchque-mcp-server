# Touchque Device Risk for iOS

Touchque Device Risk recognises the install of your app that signs in, signs
up, resets a password or approves something, and tells your server what it
found. `identify()` sends Touchque an encrypted report of this install,
sealed by a Secure Enclave key that Apple App Attest certifies as your app's,
and returns a `requestId`. Your server sends that `requestId` to Touchque
(`POST /device-risk/check`) and gets the trusted result.

- iOS 16+, Xcode 16 or later (Swift 5.9+), no dependencies (CryptoKit,
  DeviceCheck, Security, UIKit).
- No IDFV, no advertising identifier, no fingerprinting, no tracking.
- Works in app extensions, where reports are sealed but never attested (see
  [App extensions](#app-extensions)).

## Install

**Swift Package Manager** (the published channel):

```swift
// Package.swift
dependencies: [
    .package(url: "https://github.com/Touchque/touchque-device-risk-ios.git", from: "1.0.0"),
],
targets: [
    .target(name: "YourApp", dependencies: [
        .product(name: "TouchqueDeviceRisk", package: "touchque-device-risk-ios"),
    ]),
]
```

In Xcode: File → Add Package Dependencies…, enter the URL, and add the
product `TouchqueDeviceRisk` to your app target. The module is
`TouchqueDeviceRisk`; its entry point is `DeviceRisk`.

**CocoaPods** (via git):

```ruby
pod 'TouchqueDeviceRisk', :git => 'https://github.com/Touchque/touchque-device-risk-ios.git', :tag => '1.0.0'
```

Release tags are plain semantic versions with no `v` prefix (`1.0.0`).

## Before you start: list your app

In the Touchque dashboard, open **Device risk → Settings → Apps** and add your
iOS app as `TEAMID.bundle.id` (your Apple Team ID, a dot, your bundle id).
A workspace that lists no iOS app refuses app reports with
`server(status: 403, code: "app_not_listed")`.

Turn on **Accept development builds** only while you test builds signed for
development (see App Attest below).

## Use

```swift
import TouchqueDeviceRisk

// At launch (for example in your App's init or application(_:didFinishLaunchingWithOptions:)):
do {
    try DeviceRisk.configure(siteKey: "tqpk_…")
} catch {
    // invalidSiteKey or insecureApiBase: a mistake in your build, never a network error.
}

// At sign-in:
do {
    let id = try await DeviceRisk.identify(purpose: .signIn)
    // Send id.requestId to your server with the sign-in request.
} catch {
    // Send no requestId. Your server's check then answers
    // device_identification_missing (a step-up), never a pass.
}
```

With a completion handler (called once, on the main queue):

```swift
DeviceRisk.identify(purpose: .signUp, timeout: 5) { result in
    switch result {
    case .success(let id): submit(requestId: id.requestId)
    case .failure: submit(requestId: nil)
    }
}
```

Your server then asks Touchque about the identification with any Touchque
Device Risk server SDK (`check` or `getEvent`), using the `requestId`. Never
trust the `visitorId` or `confidence` the app sees on their own.

### API

| | |
|---|---|
| `configure(siteKey:apiBase:) throws` | Your workspace's Device risk site key (`tqpk_…`). Starts preparing this install's keys in the background. `apiBase` defaults to `https://api.touchque.com`. Throws `invalidSiteKey` or `insecureApiBase` (code `insecure_base_url`) and then keeps the previous configuration, if any. |
| `identify(purpose:timeout:)` | `async throws -> Identification`. `purpose`: `.signIn` (default), `.signUp`, `.passwordReset`, `.approval`. `timeout`: seconds for the whole call (default 5). |
| `identify(purpose:timeout:completion:)` | The same with a completion handler on the main queue. |
| `reset() async` | Deletes the install id, the seal key and the App Attest state from this phone. See [How long the identifiers last](#how-long-the-identifiers-last). |
| `Identification` | `requestId`, `visitorId`, `confidence` (0 to 1). |

`apiBase`: release builds accept only https on `touchque.com` or a
subdomain. DEBUG builds also accept any https host, and plain http to
`localhost`, `127.0.0.1`, `::1` and `10.0.2.2`, for a local backend. The
scheme and host are kept in lowercase. The release rule is stricter than in
the Touchque 2FA SDKs (which accept any https `baseURL`) on purpose: Touchque
refuses app reports that come through a proxy (`app_not_proxied`), so no
other host can work.

### Errors (`TouchqueDeviceRiskError`)

Every error has a stable snake_case `code` and a `localizedDescription`.

| Case | `code` | Meaning |
|---|---|---|
| `notConfigured` | `not_configured` | `configure` was not called, or it threw. |
| `invalidSiteKey` | `invalid_site_key` | Not a Device risk site key (`tqpk_` and 32 characters). |
| `insecureApiBase` | `insecure_base_url` | The `apiBase` is not allowed in this build. |
| `timeout` / `cancelled` | `timeout` / `cancelled` | The call took longer than `timeout`, or its task was cancelled. |
| `network(String)` | `network` | Touchque could not be reached. |
| `tlsPinMismatch` | `tls_pin_mismatch` | The connection presented a certificate that does not chain to a pinned root key: a proxy or a network that inspects TLS. Nothing was sent. |
| `server(status:code:)` | Touchque's code (`server_error` if none) | Touchque refused the call, for example `app_not_listed`, `unknown_site_key`, `device_risk_off`, or `report_stale` (400: the report's time is too far from Touchque's; the SDK uses the time of Touchque's challenge, so a wrong phone clock does not cause it). |
| `rateLimited(retryAfter:)` | `rate_limited` | Too many calls: try again after `retryAfter` seconds (from `Retry-After`, in seconds or as an HTTP date). |

A redirect is never followed: a 3xx answer is `server(status: 3xx, code: "redirect")`.

On every error, send no `requestId`.

## App Attest

Add the **App Attest** capability to your app target (Xcode → Signing &
Capabilities). It adds the App Attest Environment entitlement
(`com.apple.developer.devicecheck.appattest-environment`):

- Builds signed for development use Apple's **development** environment.
  Touchque accepts them only for apps with **Accept development builds** on.
- App Store, TestFlight and Enterprise builds always use **production**.

The SDK attests once per install, in the background, right after
`configure`: it makes an App Attest key, asks Touchque for a one-time
challenge and sends Apple's attestation at once. Apple's service is called
once per new install, so a large app should ship the release with Apple's
**phased release** so attestations ramp up gradually. While an attestation
is pending, reports are sealed but not yet attested; Touchque knows that
the attestation is under way.

What happens when it fails:

- Apple unavailable (`DCError.serverUnavailable`): the same key is retried
  after an hour, also when Touchque asks for an attestation in the meantime,
  and reports carry the `attest_unavailable` flag so Touchque can tell an
  Apple outage from forgery. A new App Attest key is made only when Touchque
  asks for an attestation of a key the SDK already had attested.
- An invalid key or input: one new key is made.
- Touchque refuses the attestation: retried at most once a day.
- A 429: retried after `Retry-After`; network errors: retried once at once,
  then later. Neither counts as a failure.
- App extensions (`.appex`), the simulator and devices without App Attest:
  no attestation; reports are sealed (unsealed in the simulator, which has
  no Secure Enclave).
- A retry time is never more than a day away, even after the phone's clock
  was set far ahead.

### App extensions

`identify()` works in an app extension, but its reports are never attested
and never carry an assertion, even when the extension shares the app's
Keychain access group (the App Attest state is kept per bundle id). So:

- List the extension's own app id (`TEAMID.extension.bundle.id`) in
  **Device risk → Settings → Apps**, or its reports give
  `device_app_wrong_app`.
- Expect `device_app_untrusted` (a step-up) for every identification made in
  an extension. Identify in the app itself where you can.

## What the SDK collects, and why

Each report carries:

- **Install id** (`sid`): a random `tq2_…` value made on first use and kept
  in this app's Keychain on this device only (see below how long it lasts).
- **Seal key**: the public half of a P-256 key made in the Secure Enclave
  (the private half never leaves it), and Apple's App Attest result for it.
  The App Attest key is random per install.
- **App**: your bundle id and the purpose of the identification.
- **Phone**: the OS name, form factor (phone or tablet), screen size in
  points and its scale, time zone and its offset, up to three preferred
  languages.
- **Flags** (booleans only): `emulator` (simulator), `debugger` (a debugger
  is attached), `screen_captured` (the screen is recorded, mirrored or
  shared), `key_pending` (the Keychain was not readable yet),
  `attest_unavailable`.

It does not collect the IDFV, the advertising identifier, the device model,
hardware details, contacts or any assistive-technology state, and it reads
no Location Services data. Touchque also sees the IP address of each
request, as with any server, and derives a coarse location (the country)
from it.

Everything is used for fraud prevention and account security only, in the
shared Device risk data of your workspace, with your workspace's retention.

### How long the identifiers last

The install id, the seal key (its Secure Enclave handle) and the App Attest
state are Keychain items, readable after the first unlock, on this device
only, never in a backup. iOS normally keeps an app's Keychain items when the
app is deleted, so a reinstall on the same phone usually shows the same
install to Touchque. They are removed when the phone is erased (Settings →
General → Transfer or Reset iPhone → Erase All Content and Settings), and
when your app calls:

```swift
await DeviceRisk.reset()
```

Call `reset()` when the user deletes their account or opts out of Device
risk. It deletes the three items and the SDK's copies in memory; the next
identification starts as a new install (a new install id and seal key, and a
new attestation). Say in your privacy disclosures that the identifier can
outlive the app, and how the user can clear it.

### App Store privacy label

The SDK ships a privacy manifest (`PrivacyInfo.xcprivacy`) with no tracking,
no tracking domains and no required-reason APIs. It declares **Device ID**,
**Other Diagnostic Data** and **Coarse Location**, so Xcode's privacy report
lists them. In App Store Connect, declare the same three:

- **Device ID** and **Other Diagnostic Data**: collected, linked to the
  user, used for **App Functionality**, not used for tracking. No App
  Tracking Transparency prompt is needed.
- **Coarse Location**: collected, linked to the user, used for **App
  Functionality**, not used for tracking, because Touchque derives the
  country from the IP address.

Update your privacy policy to say that you use Touchque for fraud prevention
on sign-in and similar steps, and assess whether a prominent in-app
disclosure is needed in your markets.

## Security

- The report is end-to-end encrypted for Touchque (the `tqe1` envelope:
  P-256 ECDH, HKDF-SHA256, AES-256-GCM) and sealed by the install's Secure
  Enclave key, whose App Attest key signs an assertion over every report.
  A changed byte makes it unreadable or unverifiable.
- Transport: an ephemeral `URLSession` (no cookies, no cache), https.
  Redirects are not followed, so the challenge, the attestation and the
  report only ever go to `apiBase`.
- TLS pinning: connections to `touchque.com` and its subdomains must first
  pass the system's own trust checks, and then one certificate in the
  validated chain must carry one of the pinned root keys (SHA-256 of the
  SubjectPublicKeyInfo): Let's Encrypt's ISRG Root X1, X2, YE, YR and Google
  Trust Services' GTS Root R1, R4, the same keys the Touchque 2FA mobile SDKs
  pin. A user-installed or corporate CA therefore can't read or change the
  attestation or the answers that steer the SDK. A failure is
  `tlsPinMismatch`, never a silent fallback to the system's answer. DEBUG
  builds talking to a local server (`localhost`, `127.0.0.1`, `::1`,
  `10.0.2.2`) or another non-Touchque https host get the system's trust
  only. The pins change only with an SDK release: keep the SDK up to date.
- One identification runs at a time, so App Attest assertion counters reach
  Touchque in order.

### Limits

- It recognises an install, not a person, and cannot link one phone across
  different companies' apps.
- It does not survive erasing the phone or `DeviceRisk.reset()`. It usually
  survives deleting and reinstalling the app (Keychain items stay), but
  Apple does not promise that, so a reinstall may also look like a new
  install.
- It does not reliably detect a jailbreak, hooking tools or a modified OS: a
  hooked genuine app on a jailbroken phone can still vouch for its key.
- App Attest is absent in the simulator and in app extensions.

## Example app

`Example/DeviceRiskExample.xcodeproj` is a SwiftUI app with the App Attest
capability (development environment). Set your Team in Signing &
Capabilities and change the bundle id to one of yours.

- **Real iPhone**: list `TEAMID.your.bundle.id` in the workspace with
  **Accept development builds** on, set `TQ_SITE_KEY` in the scheme's
  environment (or type it in the app), run, tap **Identify**. The first
  report is sealed; App Attest runs in the background and the following
  reports carry an assertion. Check the identification in the dashboard
  (Device risk → Identifications): platform iOS, "Attested app".
- **Simulator**: the same steps; reports are unsealed and flagged
  `emulator`, and there is no attestation ("Unattested app").
- The example talks to `https://api.touchque.com`. A DEBUG build can point
  `TQ_API_BASE` at another API base (any https host, or http on
  `localhost`). `TQ_IDENTIFY_ON_LAUNCH=1` identifies
  once at launch, for command-line runs:

  ```sh
  xcrun simctl install booted <path>/DeviceRiskExample.app
  SIMCTL_CHILD_TQ_SITE_KEY=tqpk_… SIMCTL_CHILD_TQ_IDENTIFY_ON_LAUNCH=1 \
  xcrun simctl launch --console-pty booted com.example.devicerisk
  ```

## Development

```sh
# Unit tests (vectors, body, Keychain fake, App Attest flow, assertion order, privacy checks)
xcodebuild test -scheme TouchqueDeviceRisk -destination 'platform=iOS Simulator,name=<an iPhone simulator>' CODE_SIGNING_ALLOWED=NO

# Build for the simulator with SwiftPM
swift build --sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" --triple arm64-apple-ios16.0-simulator

# No API that needs a privacy-manifest reason (also run by the tests)
scripts/check-forbidden-apis.sh
```

The tests reproduce the shared test vectors in
`fixtures/device-risk-mobile-vectors.json` byte for byte (the same vectors
check Touchque's server and the Android SDK). See
[CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
