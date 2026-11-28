# @touchque/react-native

The Touchque Mobile SDK for React Native: your own app becomes the approver of your users (white-label). Requests
your backend sends (sign-ins, payments, a new delivery address, an AI agent's request) reach the app end-to-end
encrypted. The user approves with Face ID or BiometricPrompt, and the Secure Enclave or Android Keystore signs exactly
what was shown.

This package is a thin layer over the native SDKs,
[touchque-ios](https://github.com/Touchque/touchque-ios) and
[touchque-android](https://github.com/Touchque/touchque-android), so React Native apps get the same features:

- number matching;
- Vishing Shield (call and screen-share aware approvals) and Second Thought ("Was this you?", yes/no questions);
- Mirror Alarm (fake-site warning);
- offline codes;
- the drop-in native approval screens in your brand.

## Requirements

- iOS 16.0 or later. Android 8.0 (API 26) or later; the hardware-backed approval key needs Android 11 (API 30), and
  offline codes need Android 12 (API 31).
- React Native 0.88 or later (tested with 0.88.1). With Expo: SDK 58 or later (tested with SDK 58), in a development
  build or after `npx expo prebuild`. Expo Go cannot load the native module.
- Android builds: compileSdk 36 or higher and Kotlin 2.1 or higher (React Native 0.88 uses compileSdk 37 and
  Kotlin 2.2.0).
- A Touchque workspace with the Mobile SDK turned on (see [The Mobile SDK must be on](#the-mobile-sdk-must-be-on)) and
  your own backend, which holds the workspace's API key.

## Install

```bash
npm install @touchque/react-native
```

The native SDKs come from their own releases: the `Touchque` pod from the
[touchque-ios](https://github.com/Touchque/touchque-ios) repository (git tag `1.0.0`; the Expo plugin adds its Podfile
line, a React Native CLI app adds it by hand), and `com.touchque:touchque-android:1.0.0` from Maven Central (Gradle
resolves it).

### Expo

Add the config plugin to `app.json`, then run `npx expo prebuild` (or make a development build):

```json
{
  "expo": {
    "plugins": ["@touchque/react-native"]
  }
}
```

The plugin sets:

- the Touchque pod line in `ios/Podfile`;
- the Face ID text (`NSFaceIDUsageDescription`) and the `remote-notification` background mode;
- an iOS deployment target of at least 16.0;
- an Android `minSdkVersion` of at least 26.

It only raises a value that is lower than what the SDK needs, and never lowers a higher one (Expo SDK 58 already
targets iOS 16.4).

**With `expo-build-properties`, list `@touchque/react-native` first.** Expo applies the plugins' changes in reverse
order, so the plugin listed first in `plugins` writes last and has the final say. Listed after `expo-build-properties`,
the Touchque plugin's raise is overwritten without a warning: with `"android": { "minSdkVersion": 24 }` there,
`npx expo prebuild` writes `android.minSdkVersion=24`, below the SDK's 26, and the Android build fails. Listed first,
it writes 26. Either list it first:

```json
"plugins": [
  "@touchque/react-native",
  ["expo-build-properties", { "android": { "minSdkVersion": 24 } }]
]
```

or keep `expo-build-properties`' `android.minSdkVersion` at 26 or higher. For iOS, keep its `ios.deploymentTarget` at
or above Expo's own minimum (16.4 on SDK 58: `expo-build-properties` refuses a lower value), which is above the 16.0
the SDK needs.

Options:

```json
["@touchque/react-native", {
  "faceIDPermission": "Approve payments with Face ID.",
  "iosPod": { "git": "https://github.com/Touchque/touchque-ios.git", "tag": "1.0.0" },
  "androidMavenLocal": false
}]
```

- `faceIDPermission`: the Face ID text (default "Approve requests with Face ID.").
- `iosPod`: where the Touchque pod comes from, `{ git, tag }` or `{ path }` for a local checkout of touchque-ios.
- `androidMavenLocal`: adds your local Maven repository to the Android build, for a touchque-android you published
  there (`./gradlew :touchque:publishToMavenLocal`). Only the `com.touchque` group comes from it.

For pushes, the app also needs the Push Notifications capability (the `aps-environment` entitlement). The
`expo-notifications` plugin adds it, or set it under `ios.entitlements` in `app.json`.

### React Native CLI

**iOS.** In `ios/Podfile`, set the platform to 16.0 or later and add the Touchque pod inside your app target, then run
`pod install`:

```ruby
platform :ios, '16.0'

target 'YourApp' do
  config = use_native_modules!
  pod 'Touchque', :git => 'https://github.com/Touchque/touchque-ios.git', :tag => '1.0.0'
  # ...
end
```

Add the Face ID text and the background mode for silent pushes to `Info.plist`, and turn on the Push Notifications
capability in Xcode:

```xml
<key>NSFaceIDUsageDescription</key>
<string>Approve requests with Face ID.</string>
<key>UIBackgroundModes</key>
<array>
  <string>remote-notification</string>
</array>
```

**Android.** Autolinking adds the module, and `com.touchque:touchque-android` comes from Maven Central. Set
`minSdkVersion = 26` (or higher) in `android/build.gradle`. React Native's `ReactActivity` is a `FragmentActivity`, as
BiometricPrompt needs.

## The Mobile SDK must be on

The Mobile SDK must be turned on for your Touchque workspace. Until it is, Touchque refuses the calls with HTTP 403 and
the body `{ "error": "feature_off", "feature": "mobile_sdk", "message": "…" }`, where `error` is one of:

| Code | `featureRefusal` | Meaning |
| --- | --- | --- |
| `feature_off` | `off` | The Mobile SDK is not available for your workspace yet. Ask Touchque at https://support.touchque.com. |
| `feature_not_in_plan` | `not_in_plan` | Not in your organization's plan. An owner or admin adds it in the Touchque dashboard. |
| `feature_read_only` | `read_only` | Being turned off: reads work, changes are refused. |

Your backend's calls with the API key (`POST /mobile/enrollments`, the devices and settings calls) get `feature_off`
or `feature_not_in_plan`, and `feature_read_only` for a change while the Mobile SDK is being turned off. The app's own
calls get only `feature_off`, while the Mobile SDK is switched off on Touchque: `Touchque.enroll` then fails with a
`TouchqueError` whose `code` is `feature_off` and whose `featureRefusal` is `off`.

Retrying does not help. Keep your app's other sign-in steps, hide or disable "Approve with this phone", and tell the
user approvals in the app are not available. An enrollment already on the phone stays.

```ts
import { Touchque, TouchqueError } from '@touchque/react-native';

try {
  await Touchque.enroll(token);
} catch (error) {
  if (error instanceof TouchqueError && error.featureRefusal) {
    showNotice('Approving in the app is not available right now.');
  } else {
    throw error;
  }
}
```

## Use

```tsx
import { Touchque, useTouchque } from '@touchque/react-native';

// Once, at start-up: starts the native event stream and returns the state.
await Touchque.configure();                                   // { baseUrl } for another Touchque API address
await Touchque.presentApprovals({ accent: '#FF6A00', displayName: 'Your Shop' });

// The signed-in user turns approvals on: your backend asks Touchque for a one-time token for that user,
// and the app hands it to the SDK.
await Touchque.enroll(token);

// In components.
const { enrollment, requests, connectionState, onCall } = useTouchque();
```

Your backend gets the token with `POST /mobile/enrollments` `{ "externalUsername": "user-1842" }` (→ 201
`{ "enrollmentToken": "tqe_…", "expiresAt": "…" }`). Every Touchque server SDK has this call: `createEnrollment` in
Node, PHP and Java (for example `tq.mobile.createEnrollment({ externalUsername })` in `@touchque/node`),
`create_enrollment` in Python and Ruby, `Mobile.CreateEnrollment` in Go and `Mobile.CreateEnrollmentAsync` in .NET.
`externalUsername` is your own stable id for the user. The token works once and expires after 10 minutes by default
(`ttlSeconds`, 60–86400, or the workspace's `enrollTtlSeconds`).

A user who already approves from another phone gets 409 `already_enrolled`, and a user whose approvals are frozen
(they reported a request as not theirs) 409 `account_frozen`. Both need `"replace": true` on the backend's call,
which makes whoever spends the token the user's approver and stops the old phone. Ask the user first ("Another phone
approves for you. Move approvals to this phone?"), and check them again (a fresh sign-in or a step-up) before your
backend sends `replace`.

`presentApprovals` shows every request and "Was this you?" over your app, one at a time. These are the native SwiftUI
and Compose screens, themed by you:

- colors as `#RRGGBB` or `#RRGGBBAA`;
- `cornerRadius`, `displayName`, and `logo` (a `data:` URL or a file path);
- `strings`, for any text by name, with `%s` placeholders.

Every screen ends with a small "Secured by Touchque" line in your colors. You may translate it (`strings.securedBy`),
but it always names Touchque: a text without the name shows the English default.

### The Touchque API address

`configure({ baseUrl })` takes another Touchque API address (default `https://api.touchque.com`). It must be https; a
debug build also takes plain http to `localhost`, `127.0.0.1`, `[::1]` or `10.0.2.2`. Any other URL makes `configure`
fail with the code `insecure_base_url`, on both platforms.

Connections to `touchque.com` and its subdomains are pinned to the keys of the root certificates of Let's Encrypt
(ISRG Root X1, X2, YE and YR) and Google Trust Services (GTS Root R1 and R4), the two certificate authorities Touchque
uses. A connection whose chain has none of them fails with the code `tls_pin_mismatch` (not `network`): most likely
something is intercepting the connection (a proxy, an antivirus, a captive portal), and the SDK does not use it. A
`baseUrl` outside `touchque.com` uses the system's trust only.

### Push

A push wakes the app when a request arrives while it is not connected. It carries no request: the request itself comes
over the end-to-end encrypted connection. Touchque delivers it in one of two ways:

- **Touchque sends it.** Give Touchque your workspace's own APNs key and FCM service account (`PUT /mobile/settings`
  with `apns` and `fcm`, or the Mobile SDK page of the Touchque dashboard), and Touchque sends the push to the app
  itself.
- **Your backend sends it.** Without those keys, Touchque sends your backend a signed `MOBILE_PUSH` webhook with the
  device's push token and the data to send. Verify the webhook's signature first, then send the push with your own
  APNs or FCM key: its `data` unchanged (the `touchque` entry wakes the SDK), and your own notification text (the
  webhook's `alert` is only a suggested English text). Each server SDK has a helper that turns the webhook into the
  push: `mobilePushFromWebhook` in Node, `mobile_push_from_webhook` in Python, `MobilePushFromWebhook` in Go,
  `Mobile::pushFromWebhook` in PHP, `Mobile.pushFromWebhook` in Java, `Mobile.push_from_webhook` in Ruby
  (`Touchque::Resources::Mobile`) and `MobileResource.PushFromWebhook` in .NET.

In the app, hand over the push token and every notification's data:

```ts
await Touchque.setPushToken(apnsOrFcmToken);                  // APNs token (hex) or FCM token
await Touchque.handlePush(remoteMessage.data);                // resolves false when it is not Touchque's
Touchque.isTouchquePush(remoteMessage.data);                  // true for Touchque's pushes, without handling them
```

### Your own screens

Instead of the drop-in screens, take requests from `useTouchque().requests` (or `useTouchqueRequests()`) and answer
them:

```ts
const outcome = await Touchque.approve(request, { number: '42', answers: { someone_guiding: false } });
// { status: 'approved', provisional } | { status: 'rejected' } | { status: 'refused', code, message, retryable }
await Touchque.reject(request, 'coached');                    // 'decline' | 'not_me' | 'coached'
```

`not_me` and `coached` also freeze the user's approvals and tell your backend. An approval given during a call (or
with a risky answer) is provisional: "Was this you?" follows (`state.dueReconfirmation`, `Touchque.reconfirm`).

A `refused` outcome with `retryable: true` denied nothing: the request stays in `requests` until it is answered or
expires, so keep it on screen with "Try again". `message` is Touchque's text for developers; show your own. The codes
with `retryable: true`, the same on iOS and Android:

| Code | Why |
| --- | --- |
| `NOT_CONNECTED` | The phone had no secure connection to Touchque yet. |
| `TIMEOUT` | Touchque did not answer in time. |
| `RISK_ENGINE_UNAVAILABLE` | Touchque's risk check was unavailable for a moment. |
| `APPROVE_FAILED` | Touchque could not complete the approval. |
| `NOT_AUTHENTICATED` | The connection was not signed in as this phone yet. |
| `DEVICE_SECRET_UNAVAILABLE` | Touchque could not read this phone's secret for a moment. |
| `CHALLENGE_REQUIRED` | The number from the other screen was missing: the user types it and approves again. |
| `APPROVAL_TOKEN_REQUIRED`, `HARDWARE_SIGNATURE_REQUIRED`, `BIOMETRIC_ATTESTATION_REQUIRED`, `BIOMETRIC_ATTESTATION_EXPIRED` | A proof the phone sends with the approval was missing or too old: approving again sends a fresh one. |

A refusal with another code that Touchque marks as not final also comes with `retryable: true`, and its request stays
open as well. Other refusals end the request (`retryable: false`), for example `REQUEST_EXPIRED` or
`CHALLENGE_MISMATCH` (the wrong number).

The drop-in screens do this for you: they show an English line for each of these codes (never Touchque's developer
text) and keep the request open with "Try again". Translate the lines in `strings.refused` (by code) and the button in
`strings.tryAgain`.

### Offline codes

```ts
const codes = await Touchque.startOfflineCodes();             // one biometric prompt
codes.code.formatted;                                          // "ABC-DEFG"; await codes.next() after validUntil
await codes.stop();
await Touchque.showOfflineCode({ accent: '#FF6A00' });         // or the native screen

const challenge = await Touchque.openOfflineQR(scannedText);   // a Touchque offline QR, no prompt
const code = await Touchque.offlineQRCode(challenge, pick);    // one biometric prompt; pick: with number matching
```

They fail with these codes, the same on iOS and Android:

| Code | Meaning |
| --- | --- |
| `offline_not_ready` | The phone has no usable offline key: Android older than 12, the key not created yet (open the app once with an internet connection), or the key invalidated. |
| `offline_qr_invalid` | Not a Touchque offline QR: damaged, or of a version this SDK does not read. |
| `not_for_this_phone` | The QR was made for another phone or user. It may be fake: don't approve. |
| `offline_keys_renewed` | The QR was made for keys this phone has renewed since: make a new QR. |

### Events

`Touchque.addListener(listener)` receives every event (`state`, `request`, `outcome`, `unenrolled`) once `configure()`
has started the native event stream. `useTouchque()` re-renders on every state change. `state.screenShared` is
reported on iOS only (always false on Android).

### Errors

Errors are `TouchqueError` with a stable `code`, for example:

- `authentication_cancelled`;
- `not_enrolled`;
- `invalid_number`;
- `unanswered_questions`;
- `request_not_found`;
- `insecure_base_url` (see [The Touchque API address](#the-touchque-api-address));
- `tls_pin_mismatch` (the same);
- `offline_not_ready`, `offline_qr_invalid`, `not_for_this_phone`, `offline_keys_renewed` (see
  [Offline codes](#offline-codes));
- `no_activity` (Android: no activity to show the prompt in);
- `not_linked` (the native module is missing: rebuild the app);
- a code from the Touchque API, such as `feature_off`, `enrollment_used` or `enrollment_expired`.

## Example

[`example/`](https://github.com/Touchque/touchque-react-native/tree/main/example) is a small shop app: sign-in, "Approve
with this phone", a protected address change with the drop-in screens, and the offline code. Its backend,
`example/backend/server.mjs`, is one Node.js file for a separate test workspace; the example's README says how to run
both.

## Development

```bash
npm ci
npm run typecheck # the source and the tests
npm test          # the JavaScript layer against a stand-in native module, and the Expo plugin through Expo's mods
npm run build
```

The native work is tested in the iOS and Android SDKs.

## Links

- Documentation: https://support.touchque.com/docs
- Touchque iOS SDK: https://github.com/Touchque/touchque-ios
- Touchque Android SDK: https://github.com/Touchque/touchque-android
- Security reports: [SECURITY.md](https://github.com/Touchque/touchque-react-native/blob/main/SECURITY.md)

## License

MIT. See [LICENSE](https://github.com/Touchque/touchque-react-native/blob/main/LICENSE).
