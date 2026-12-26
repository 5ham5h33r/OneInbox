# OneInbox

An Android app I'm building for my own dual-SIM phone. It puts the SMS and RCS chats from both SIMs in one inbox and keeps Indian promotional senders out of the way.

In India, business senders end in a letter that says what they are: `-P` promotional, `-S` service, `-T` transactional, `-G` government. Google Messages doesn't sort by it, and its SIM filter is hidden in search. OneInbox has a tab for each kind, a SIM switch that is always on screen, and mutes `-P` senders by default.

Google Messages stays installed and does the sending and receiving. OneInbox pairs with it the way Messages for web does, using [libgm](https://github.com/mautrix/gmessages).

## Status

Version 0.3.1. Everything works with the built-in mock account.

Pairing with a real account is blocked for me right now. Since December 2026 Google asks some accounts for an extra security check (error 49), and OneInbox stops there instead of trying to get past it. So RCS, group chats with iPhones and sending from each SIM are untested with a real account.

## Building

You need Android Studio with SDK 36, and Go 1.26 or newer. The app runs on Android 11 and up.

1. Run `engine\build.bat`. It builds the Go engine for phones (arm64) and the emulator (x86_64). Run it again after changing anything in `engine/`, including the screens.
2. Open the folder in Android Studio and run the `release` or `debug` variant.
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

```
cd engine && go test ./...
pip install playwright && python tests/screens.py
```

The second one clicks through the screens in Chrome with the mock account.

## Before you use it

This isn't an official Google integration. Google can break it, sign you out or restrict the account, so use a spare one.

## License

AGPL-3.0, because it uses libgm.
