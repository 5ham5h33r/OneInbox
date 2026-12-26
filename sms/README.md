# OneInbox SMS alpha

This edition reads ordinary texts from Android's SMS provider. It uses the existing OneInbox layout and runs on Android 11 or later. Its app ID is `com.shamsheer.oneinbox.sms`, so it installs alongside the original OneInbox.

## Install

Build the release APK from the project root with:

```powershell
.\gradlew.bat :sms:assembleRelease
```

The APK is in `sms/build/outputs/apk/release`. For this alpha, install it through Android Studio or with ADB so the Android installer can allowlist the restricted SMS permissions:

```powershell
adb install -r sms/build/outputs/apk/release/sms-release.apk
```

Open OneInbox SMS and grant SMS access. Phone permission lets it label and select active SIMs. Contacts and notification permissions are optional. Google Messages can remain the default SMS app. If both apps show SMS alerts, set their notification preferences in Android.

## Inbox

- Choose Both or an active SIM at the bottom. Messages to the same person on different SIMs have separate threads. Texts whose SIM Android did not record appear under Both.
- The Promotions, Service, Transactions, and Government tabs use the Indian TRAI sender suffixes. Promotions stay out of All and are muted in OneInbox by default.
- Search the visible list by sender, number, or latest message. You can add custom tabs, mute a thread, and mark it read inside OneInbox.
- Open a thread or enter a recipient to send an SMS. With two active SIMs, check the Sending on control before sending. Notifications can open a conversation or reply when Android grants SMS sending permission.

OneInbox keeps its settings and read markers locally. Android keeps the SMS history. Read markers and muting apply to this edition. Google Messages continues to handle MMS and RCS. Search covers conversation previews in the inbox.

The alpha builds directly against Android SDK 36. It uses the project's local signing configuration when available and needs no Go build.

## Tested in the emulator

On Android 16, OneInbox read incoming SMS with Google Messages as the default app. I checked all four TRAI tabs, promotional hiding, new conversation creation, Android's sent status, and background SMS alerts. The emulator had one active SIM. Sending from both physical SIMs still needs a phone test.
