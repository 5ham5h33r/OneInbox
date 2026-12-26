# OneInbox

**Abandoned for now.** I'll pick this up again if I find a supported way to pair OneInbox with Google Messages.

This branch also builds [OneInbox SMS](sms/README.md), a separate Android app that reads the phone's SMS inbox.

I built OneInbox for my own dual-SIM phone, with one Indian SIM and one US SIM. The idea was to put SMS and RCS chats from both numbers in one inbox and keep Indian promotional senders out of the way.

In India, business senders end in a letter that says what they are: `-P` promotional, `-S` service, `-T` transactional, `-G` government. Google Messages doesn't sort by it, and its SIM filter is hidden in search. OneInbox has a tab for each kind, a SIM switch that is always on screen, and mutes `-P` senders by default.

Google Messages stays installed and does the sending and receiving. OneInbox tries to pair with it the way Messages for web does, using [libgm](https://github.com/mautrix/gmessages/tree/9c9295b) at commit `9c9295b`.

## Where I stopped

I tested version 0.3.1 (version code 4) on Android Studio's Android 16 emulator (API 36, x86_64). The old hand-built APK opened to a blank screen because it passed foreground-service type `0` and Android refused to start the engine. The signed Gradle release used the `remoteMessaging` service type and launched. I also verified the release build after moving the signing settings to `signing/key.properties`.

With the mock account, I tested both SIM filters, the TRAI tabs, custom tabs, search, group creation, quoted replies, reactions, and photo and file attachments. I also tested Android's keyboard and file picker, notification replies, delivery while OneInbox was off screen, and engine startup after a reboot. The desktop browser suite passed 90 checks against the mock account.

I signed in with Google from OneInbox on the emulator. The app reached the pairing flow, then Google returned error 49. The library reports it as `ErrAttestationRequired`, and OneInbox ends the attempt. My phone can pair through the official Messages for web client. Google did not disclose why it required the check for this attempt. [Pairing code](engine/pairing.go) [Maintainer's error report](https://github.com/mautrix/gmessages/pull/195)

Live SMS and RCS, sending on each physical SIM, iPhone group interoperability, and notification delivery after an hour of idle time still need a real-phone test.

## Token options

- **Google token.** Google account sign-in gets OneInbox to the pairing service. Error 49 asks for proof about the pairing client itself. Google's web client can complete the BotGuard check in its own session. A direct OneInbox token flow would need a supported way for Google to authorize this client to pair. I found no public OAuth scope for personal Google Messages SMS or RCS. Using microG for Google account sign-in would still leave the pairing client check in place. OneInbox's local WebView token only protects its server on the phone. [Google OAuth scopes](https://developers.google.com/identity/protocols/oauth2/scopes) [Google's pairing instructions](https://support.google.com/messages/answer/7611075?hl=en)
- **Beeper API token.** Beeper supports Google Messages and publishes an API for reading chats and sending replies. If Beeper can pair with my phone, OneInbox could use a Beeper API token to call that API. Beeper Desktop or Beeper Server would need to stay running on a device the phone can reach. Beeper says it can receive on both numbers but offers limited dual-SIM support. I still need to check whether its API identifies the receiving SIM and lets me choose the sending SIM. [Beeper's Google Messages guide](https://help.beeper.com/en_US/chat-networks/google-messages-getting-started-guide) [Beeper API](https://developers.beeper.com/desktop-api)

## Other routes I looked at

- **Other bridges.** The Windows My Phone RCS bridge also uses the `libgm` library. [My Phone RCS bridge](https://github.com/JustCallMeAD/myphone-rcs-bridge)
- **Messages for web and Firefox.** The official web client handles sign-in and pairing. A browser add-on could filter conversation rows that the official site already displays. Firefox for Android supports add-ons, but Google's help covers computers and Android tablets, so pairing in Firefox on the same phone still needs a test. Firefox for Android also lacks the desktop native messaging API that lets an add-on talk to a separate app. Opening the official page in a Custom Tab keeps the session inside the browser. Putting the page in OneInbox's WebView still leaves it subject to Google's check. [Messages for web](https://support.google.com/messages/answer/7611075?hl=en) [Firefox for Android](https://www.mozilla.org/en-US/firefox/browsers/mobile/android/) [Native messaging support](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/runtime/connectNative#browser_compatibility)
- **Android's text messaging APIs.** The public SMS provider covers SMS and MMS. Android's native RCS interface is for privileged messaging apps that ship with the device. Google's RCS for Business API lets businesses message customers. I found no personal Google Messages inbox API in those options. [Android Telephony API](https://developer.android.com/reference/android/provider/Telephony) [Android RCS integration](https://source.android.com/docs/core/connect/ims-single-registration) [RCS for Business](https://developers.google.com/business-communications/rcs-business-messaging/guides/get-started)
- **Android Notification Access.** OneInbox could sort incoming Google Messages notifications and use the reply action when Google Messages provides one. Full history, attachments, and group management would stay in Google Messages. Before building it, I'd test one SMS to each SIM, a `-P` message, and an RCS reply in an iPhone group. That would show whether the notifications include the SIM, the full sender header, and a reply action. Android can redact OTPs from notifications. [Notification Access](https://developer.android.com/reference/android/service/notification/NotificationListenerService) [OTP redaction](https://developer.android.com/about/versions/15/behavior-changes-all#otp-redaction)

## Building

You need Android Studio with SDK 36, and Go 1.26 or newer. The app runs on Android 11 and up.

1. Run `engine\build.bat`. It builds the Go engine for phones (arm64) and the emulator (x86_64). Run it again after changing anything in `engine/`, including the screens.
2. Open the folder in Android Studio and run the `release` or `debug` variant. From PowerShell, `./gradlew.bat assembleRelease` builds the release APK.
3. Tap **Use a mock account**. Settings > Try it out makes test messages arrive.

Builds use the debug key unless there is a `signing/key.properties`:

```properties
storeFile=signing/your-key.jks
storePassword=...
keyAlias=...
keyPassword=...
```

## How it works

- `engine/` is a Go program that runs on the phone. It handles pairing, chats, sorting and alert rules, and serves the screens on `127.0.0.1` behind a token that changes on every start.
- `engine/web/` has the screens in plain HTML, CSS and JavaScript. Colours and sizes are at the top of `app.css`.
- `app/` is a small Java app around it: the WebView, the background service, notifications with reply, and Google's sign-in page.

Messages aren't stored. They are read from the phone each time. The Google sign-in is encrypted with a key held by the Android Keystore and left out of backups.

## Tests

```powershell
cd engine
go test ./...
cd ..
python -m pip install playwright
python tests/screens.py
```

The Python script clicks through the screens in Chrome with the mock account.

## Before you use it

This isn't an official Google integration. Google can break it, sign you out or restrict the account, so use a spare one.

## License

AGPL-3.0, because it uses libgm.
