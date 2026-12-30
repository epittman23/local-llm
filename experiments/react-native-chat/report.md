# A native phone app in React Native

2026-12-30. **Status: written, not yet run on a phone.** Phase 6 of
[the phone app plan](../../docs/plans/mobile-app.md). The question: is a
native client worth its cost, next to the installed web app?

## What was built

`app/`: sign in, the chat list, and one chat whose reply streams, in Expo
SDK 58.1.5 and React Native 0.88.2, against the unchanged backend. It is an
experiment, not a product, and nothing in the repository depends on it.

- The password goes over HTTPS only (or to the same machine). The session is
  kept in the phone's keychain; the password is not kept.
- A reply streams over the same socket as the web app. On reconnecting, or
  on coming back to the app, the chat is read again from the server; if that
  happens in the middle of a reply, some of its text can be missing until it
  ends.
- It uses the server's default model for a new chat, and the chat's own model
  after that.

Left out: Markdown, maths and code display (a reply shows its source text),
attachments, voice, stopping a reply, regenerating, branches, search,
folders, choosing a model, questions a model asks, tools, notifications and
the server pages. A question asked here does not carry the files attached
earlier in the chat, nor the chat's or the user's own system prompt, so a
chat that relies on them answers differently from the web app. A chat whose reply was cut off by a server crash stays
"being written" and cannot be continued here.

## What was checked

On the cloud machine that wrote it, with no phone:

- Types, and the production iOS bundle: it builds, 1.6 MB of bytecode.
- `scripts/check-thread.ts` (`bun scripts/check-thread.ts`): what each socket
  event does to a chat, and which server addresses are accepted.
- The same screens in a browser through Expo's web target, against a real
  backend with a stub model: a refused address, a wrong password, signing in,
  a reply that grew about 12 characters at a time, a failed reply, a question
  that could not be sent and then was, reopening a chat, a deleted chat,
  signing out, and the server stopping and coming back with a draft typed. The web target needs three things this
  folder leaves out: `react-dom`, `react-native-web`, and a stand-in for the
  keychain, which browsers do not have.

A browser says nothing about how it feels on a phone, which is the question.

## To run it on the iPhone

It needs the phone set up as in [the phone guide](../../docs/guides/phone.md), and
Expo Go from the App Store. Expo Go runs one SDK version: on 2026-12-30 the
App Store had 58.0.10, which matches this project. A later Expo Go may not.

1. On the laptop: `cd experiments/react-native-chat/app && npm install && npx expo start`.
   No lock file is kept, so packages below the ones pinned here may be newer.
2. Scan its code with the phone's camera. Phone and laptop must be on the
   same network; if the phone cannot reach the laptop, start it with
   `REACT_NATIVE_PACKAGER_HOSTNAME=<the laptop's Tailscale address>`
   (not tried).
3. Sign in with the `https://` address the web app opens at.

These steps create `node_modules/`, `package-lock.json` and `.expo/` in
`app/`, which git does not ignore here: do not commit them.

## The comparison

To be filled in by using both, on the same phone and the same chats:

| | Installed web app | This prototype |
|---|---|---|
| Opening it, until a chat can be read | not measured | not measured |
| Scrolling a long chat | not measured | not measured |
| The keyboard: does the message box stay in view, does the chat stay put | not measured | not measured |
| Watching a long reply stream | not measured | not measured |
| Coming back to a reply still being written | not measured | not measured |

Expo Go runs a development build, which is slower than a released app, so
its start time counts against the prototype unfairly.

## What the full app would take

- **Size.** This is about 750 lines. The web app's chat page and its logic
  are about 18,000 lines without tests (`routes/chat` and `lib/chat`), of
  about 120,000 in all. The logic could partly be shared; every screen would
  be written again, and each later feature built twice.
- **The hard parts** are the ones a browser gives for free: Markdown with
  tables, highlighted code and maths; the document viewer; sandboxed pages.
- **Money.** Installing it for daily use needs Apple's paid membership, 99
  USD a year. Free signing lasts 7 days and has no notifications. The plan
  has the sources.

## Conclusion

None yet: it waits for the comparison. Until then the plan's default stands,
which is that the installed web app is the product.
