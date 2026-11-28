# touchque_flutter

The Touchque Mobile SDK for Flutter: your own app becomes the approver of your
users (white-label). Requests your backend sends (sign-ins, payments, a new
delivery address, an AI agent's request) reach the app end-to-end encrypted.
The user approves with Face ID or BiometricPrompt, and the Secure Enclave or
Android Keystore signs exactly what was shown. Your users never install another
app.

The plugin is a thin layer over the native SDKs,
[touchque-ios](https://github.com/Touchque/touchque-ios) and
[touchque-android](https://github.com/Touchque/touchque-android), so Flutter
apps get the same features:

- number matching;
- Vishing Shield (call and screen-share aware approvals) and Second Thought
  ("Was this you?", yes/no questions);
- Mirror Alarm (a warning, and no approval, when the request came from a fake
  site);
- offline codes;
- drop-in native approval screens (SwiftUI and Jetpack Compose) in your brand.

Documentation: https://support.touchque.com/docs

## Requirements

- Flutter 3.44 or later (Dart 3.12 or later).
- iOS 16.0 or later.
- Android 8.0 (API 26) or later; the app builds with compileSdk 36 or later and
  Kotlin 2.1 or later. Hardware-signed approvals need Android 11 (API 30) and
  offline codes Android 12 (API 31); on older versions approvals use a
  device-secret proof.
- A Touchque workspace with the Mobile SDK enabled (see
  [Enable the Mobile SDK](#enable-the-mobile-sdk)), and a backend that keeps
  your Touchque API key. The key never goes into the app.

## Install

```bash
flutter pub add touchque_flutter
```

or in `pubspec.yaml`:

```yaml
dependencies:
  touchque_flutter: ^1.0.0
```

### Android

Your `MainActivity` must extend `FlutterFragmentActivity`, because
BiometricPrompt needs a FragmentActivity:

```kotlin
import io.flutter.embedding.android.FlutterFragmentActivity

class MainActivity : FlutterFragmentActivity()
```

Set `minSdk = 26` in `android/app/build.gradle.kts` (`minSdkVersion 26` in a
Groovy `build.gradle`). The native SDK,
`com.touchque:touchque-android`, comes from Maven Central, which Flutter apps
already use.

### iOS

Set the deployment target to 16.0 and add `NSFaceIDUsageDescription` to
`ios/Runner/Info.plist`:

```xml
<key>NSFaceIDUsageDescription</key>
<string>Approve requests with Face ID.</string>
```

The native SDK comes from https://github.com/Touchque/touchque-ios:

- **Swift Package Manager** (Flutter's default): nothing more to do. The
  plugin's package depends on touchque-ios 1.0.x.
- **CocoaPods:** add the Touchque pod to `ios/Podfile`, inside
  `target 'Runner' do`, and set `platform :ios, '16.0'`:

  ```ruby
  pod 'Touchque', :git => 'https://github.com/Touchque/touchque-ios.git', :tag => '1.0.0'
  ```

## Enable the Mobile SDK

The Mobile SDK must be enabled for the Touchque workspace your backend's API
key belongs to. The setup steps are in the Touchque dashboard under
**Customer products → Mobile SDK**. If it is not available for your organization, ask
Touchque at https://support.touchque.com.

Until it is enabled, Touchque answers 403 with
`{ "error", "feature": "mobile_sdk", "message" }`:

- **Your backend's calls** (`POST /mobile/enrollments` and the other API-key
  calls under `/mobile`) get `error` `feature_off` while the Mobile SDK is
  switched off on Touchque, `feature_not_in_plan` when it is not in your
  organization's plan, and `feature_read_only` while it is being turned off
  (reads still work; changes, such as new enrollment tokens, are refused).
- **The SDK's own calls** get only `feature_off`, while the Mobile SDK is
  switched off on Touchque: `enroll` throws a `TouchqueException` with the code
  `feature_off`, whose `featureRefusal` is `TouchqueFeatureRefusal.off`.
  `refreshEnrollment` and `unenroll` do not throw it.

An enrollment already on the phone stays. If your backend passes its refusal on
to the app as a `TouchqueException` with Touchque's code, `featureRefusal` reads
`feature_not_in_plan` and `feature_read_only` too (`.notInPlan`, `.readOnly`).
Keep your current sign-in checks and hide the option to approve with the app:

```dart
try {
  await Touchque.instance.enroll(token);
} on TouchqueException catch (e) {
  if (e.featureRefusal == null) rethrow;
  // The Mobile SDK is not enabled for this workspace: do not offer approvals in the app.
}
```

## Use

### 1. Configure once, at start-up

```dart
import 'package:touchque_flutter/touchque_flutter.dart';

final touchque = Touchque.instance;
await touchque.configure();   // https://api.touchque.com
// The drop-in screens: every request and "Was this you?" shows over your app.
await touchque.presentApprovals(const TouchqueTheme(accent: '#FF6A00', displayName: 'Demo Shop'));
```

`baseUrl`, for a Touchque API other than https://api.touchque.com, must be
https; debug builds also take plain http for localhost, 127.0.0.1, ::1 and
10.0.2.2. Anything else makes `configure` throw a `TouchqueException` with the
code `insecure_base_url`. For touchque.com and all its subdomains the native
SDKs pin the TLS root keys of Let's Encrypt (ISRG) and Google Trust Services:
a connection that shows neither fails with `tls_pin_mismatch`. A `baseUrl`
outside touchque.com uses the system's trust only.

### 2. Enroll a signed-in user

Your backend asks Touchque for a one-time token for the user it signed in,
with `POST /mobile/enrollments` (`{ "externalUsername": "<your id for the user>" }`),
and returns it to the app. Every Touchque server SDK has this call:
`createEnrollment` in Node, PHP and Java, `create_enrollment` in Python and
Ruby, `Mobile.CreateEnrollment` in Go and `Mobile.CreateEnrollmentAsync` in
.NET. The token works once and expires after 10 minutes by default
(`ttlSeconds`, 60–86400, or the workspace's `enrollTtlSeconds`).

```dart
await touchque.enroll(tokenFromYourBackend);
```

The SDK creates its hardware key, proves your app when it can, and becomes the
user's approver. The backend call answers 409 `already_enrolled` when the user
already approves from another phone, and 409 `account_frozen` when the user
reported a request as not theirs. Both need `replace: true`, which makes
whoever spends the token the user's approver and stops the old phone: ask the
user first ("Another phone approves for you. Move approvals to this phone?"),
and check them again (a fresh sign-in or a step-up) before your backend sends
`replace: true`. When the user signs out of your app:
`await touchque.unenroll()`.

### 3. Ask for approvals

Your backend asks as it does for any Touchque approval, with
`POST /login/request` (or a server SDK). The request reaches the app; while the
app is in the foreground it is connected and requests arrive without a push.

### 4. Push notifications

Touchque reaches the phone in one of two ways, per platform:

- **Touchque sends the push.** Give Touchque your APNs key (.p8) and your
  Firebase service account on the dashboard's Mobile SDK page (Customer
  products → Mobile SDK) or with `PUT /mobile/settings` (`apns`, `fcm`; set
  `apns.production` for App Store and TestFlight builds). Touchque then sends
  the alert and the `touchque` wake-up data itself. The keys are stored
  encrypted and never returned.
- **Your backend sends the push.** For a platform without a key, Touchque sends
  your backend a signed `MOBILE_PUSH` webhook with `pushToken`, `alert` and
  `data`. It goes to the workspace's webhook URL (2FA API → Webhooks), which
  must be https: Touchque sends webhooks only to https URLs. Verify the
  signature like any Touchque webhook, then send `data` unchanged with your own
  APNs or FCM. The `alert` is a suggested English text: send your own,
  translated as you like. The server SDKs read the webhook for you:
  `mobilePushFromWebhook` in Node, `mobile_push_from_webhook` in Python,
  `MobilePushFromWebhook` in Go, `Mobile::pushFromWebhook` in PHP,
  `Mobile.pushFromWebhook` in Java, `Mobile.push_from_webhook` in Ruby and
  `MobileResource.PushFromWebhook` in .NET.

The push carries no secret, no details and no number: the SDK reads the
request over its encrypted connection.

In the app, hand over the push token: on iOS the APNs device token as hex, on
Android the address FCM delivers to (with your own `MOBILE_PUSH` delivery, the
token your backend pushes to). Pass each notification's data to `handlePush`,
which makes the SDK connect at once. When the user taps a notification, your
app opens and connects, so a waiting request shows up even if you do not pass
the push on. With
[firebase_messaging](https://pub.dev/packages/firebase_messaging) 17:

```dart
final messaging = FirebaseMessaging.instance;
await messaging.requestPermission();
if (Platform.isIOS) {
  // The APNs device token; it can come a moment after launch.
  for (var i = 0; i < 10; i++) {
    final apnsToken = await messaging.getAPNSToken();
    if (apnsToken != null) {
      await touchque.setPushToken(apnsToken);
      break;
    }
    await Future<void>.delayed(const Duration(seconds: 3));
  }
} else {
  // This app's Firebase Installation ID (FID), again whenever it changes.
  messaging.onRegistered.listen(touchque.setPushToken);
  await messaging.register();
}

FirebaseMessaging.onMessage.listen((message) => touchque.handlePush(message.data));
FirebaseMessaging.onMessageOpenedApp.listen((message) => touchque.handlePush(message.data));
```

firebase_messaging 17 deprecates `getToken()` and `onTokenRefresh` in favour
of `register()` and `onRegistered`, whose Firebase Installation ID it documents
as the direct-send target for this app instance. Touchque sends its push with
the FCM HTTP v1 API to exactly the token you hand over. With firebase_messaging
16 or older, hand over `getToken()` and `onTokenRefresh` instead.

`touchque.isTouchquePush(data)` tells Touchque's notifications from yours. On
iOS, enable the Push Notifications capability, and add the
`remote-notification` background mode if you send silent pushes.

### 5. Watch the state

```dart
ValueListenableBuilder<TouchqueState>(
  valueListenable: touchque.state,
  builder: (context, state, _) => Text('${state.requests.length} waiting'),
);
```

`touchque.events` reports new requests, outcomes and the end of an enrollment.

## The drop-in screens

`presentApprovals` shows every request and "Was this you?" over your app, one
at a time. These are the native SwiftUI and Compose screens, themed by you:

- colors as `#RRGGBB` or `#RRGGBBAA`;
- `cornerRadius`, `displayName`, and `logo` (a data: URL or a file path);
- `strings`, for any text by name, with `%s` placeholders.

Every screen ends with a small "Secured by Touchque" line in your colors. You
may translate it (`strings['securedBy']`), but it always names Touchque: a text
without the name shows the English default.

When an answer can be tried again (a dropped connection, a timeout, a check the
server wants once more), the screen says so in plain English and keeps the
request open with "Try again".

`showOfflineCode(theme)` shows the native offline code screen.

## Headless

You can build the screens yourself instead. Take requests from
`touchque.state.value.requests` and answer them:

```dart
final outcome = await touchque.approve(request.id, number: '42', answers: {'someone_guiding': false});
switch (outcome) {
  case TouchqueApproved(:final provisional):
    // provisional: approved during a call; "Was this you?" follows.
    print(provisional ? 'Approved for now' : 'Approved');
  case TouchqueRejected():
    print('Rejected');
  case TouchqueRefused(:final code, :final retryable):
    // retryable: the request is still waiting (for example NOT_CONNECTED,
    // TIMEOUT, RISK_ENGINE_UNAVAILABLE); show "Try again". Otherwise it is over
    // (for example CHALLENGE_MISMATCH, REQUEST_EXPIRED).
    print(retryable ? 'Not sent ($code): try again' : 'Refused: $code');
}
await touchque.reject(request.id, reason: TouchqueRejectReason.coached);
```

`retryable` is true when the same request can be answered again: the
connection dropped, the answer timed out, or the server wants a check done once
more. The request then stays in `touchque.state.value.requests`. `message` is
the server's or the SDK's text for your logs: show the user your own words, as
the drop-in screens do.

Offline codes:

```dart
final codes = await touchque.startOfflineCodes();   // one biometric prompt
print(codes.code.formatted);                        // "ABC-DEFG"; call codes.next() after validUntil
await codes.stop();
```

## Errors

Calls throw `TouchqueException` with a stable `code`, the same on iOS and
Android, for example:

- `insecure_base_url`: `configure` does not take this `baseUrl` (see
  [Configure once, at start-up](#1-configure-once-at-start-up));
- `tls_pin_mismatch`: the connection to touchque.com did not show a pinned
  key, so something between the phone and Touchque replaced its certificate
  (told apart from `network`, no connection);
- `authentication_cancelled`;
- `not_enrolled`;
- `invalid_number`;
- `unanswered_questions`;
- `request_not_found`;
- `no_activity` (Android: no activity, or it is not a `FlutterFragmentActivity`);
- offline codes and QRs:
  - `offline_not_ready`: no usable offline key on this phone (Android 11 or
    older, the key is not made yet, or it was invalidated);
  - `not_for_this_phone`: the QR was made for another phone or user;
  - `offline_qr_invalid`: not a Touchque offline QR, damaged, or a version this
    SDK does not read;
  - `offline_keys_renewed`: the QR was made for keys this phone has renewed
    since; make a new QR;
- `enroll`: Touchque's code, such as `enrollment_expired`, `enrollment_used`,
  `enrollment_not_found`, `already_enrolled`, `account_frozen`,
  `app_not_allowed`, `attestation_required` or `attestation_invalid`;
- `feature_off` (see [Enable the Mobile SDK](#enable-the-mobile-sdk));
- a server code.

## Example

The [example app](https://github.com/Touchque/touchque-flutter/tree/main/example)
is a small shop with its own demo backend: sign-in, enrollment, a protected
address change with the drop-in screen, a payment approved from the shop's
website, and the offline code. Run its backend with an API key of a separate
test workspace.

## Versions

touchque_flutter 1.0.x uses the native SDKs 1.0.x: exactly
`com.touchque:touchque-android:1.0.0` on Android, and touchque-ios from 1.0.0 up
to the next minor version on iOS (Swift Package Manager; CocoaPods `~> 1.0.0`).
The plugin is released together with the native SDKs.

## Contributing and security

See [CONTRIBUTING.md](https://github.com/Touchque/touchque-flutter/blob/main/CONTRIBUTING.md)
for building against local clones of the native SDKs and running the tests.
Report security issues to security@touchque.com, as
[SECURITY.md](https://github.com/Touchque/touchque-flutter/blob/main/SECURITY.md)
describes.

## License

MIT
