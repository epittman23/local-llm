# The app on a phone

local-llm on a phone is the web app itself, added to the home screen and
reached over [Tailscale](https://tailscale.com), a private network between
your own devices. There is nothing to install from an app store except
Tailscale. The design and the reasons are in
[docs/plans/mobile-app.md](../plans/mobile-app.md).

Set up on the owner's laptop (Ubuntu 26.04, Tailscale 1.106.6) and used from
an iPhone since 2026-12-30. Android should work, being the same standard web
features, but **has not been tried**.

The phone works only while the laptop is awake, online, and running the
backend (the desktop app or `make backend`).

## Setting up the laptop

Once per machine. Steps 1 and 2 need root.

1. Install Tailscale from its own package repository, with the steps for
   your release at https://pkgs.tailscale.com/stable/.
2. Let your user manage it without root:

   ```bash
   sudo tailscale set --operator=$USER
   ```

3. Join your network, and sign in at the link it prints with the account the
   phone uses:

   ```bash
   tailscale up --hostname=assistant
   ```

   The name becomes part of the app's address, and the certificate for that
   address is listed in a public log. Choose one that says nothing private.
4. With the backend running, publish it to your network:

   ```bash
   tailscale serve --bg 4000
   ```

   The first time, Tailscale prints a link for turning on Serve and HTTPS.
   **Leave Funnel off** if the page offers it: Funnel is what publishes to
   the open internet, and local-llm does not use it.
5. Read the address back:

   ```bash
   tailscale serve status
   ```

   It prints `https://<name>.<network>.ts.net` and must say
   **`(tailnet only)`**.

Serve stays on across restarts, so step 4 is not repeated. The laptop's
Tailscale sign-in does expire, by default after 180 days, and the phone then
cannot reach it. Renew it with
`tailscale up --force-reauth --hostname=assistant --operator=$USER` (`up` wants
the earlier settings repeated), or turn expiry off for this one machine on the
[Machines page](https://login.tailscale.com/admin/machines) (its menu,
**Disable key expiry**).

### Why this and not `LLLM_BACKEND_HOST`

The backend keeps listening on `127.0.0.1` only, and no port is opened on the
router or to the home network. `LLLM_BACKEND_HOST=0.0.0.0` would serve plain
HTTP, where a phone's browser offers no notifications. Tailscale passes the
address through unchanged, so the chat connection accepts the page as its
own (checked 2026-12-30) and `CORS_ALLOW_ORIGIN` needs no entry.

## Setting up a phone

1. Install the Tailscale app, sign in and turn it on.
2. On an iPhone or iPad open the address in **Safari**, on Android in
   Chrome.
3. Add it to the home screen: Share, then **Add to Home Screen** (Android:
   the browser's menu, then **Add to Home screen**).
4. Open it from the new icon and sign in to your local-llm account.
5. For notifications, open Settings > Notifications > **This device**, turn
   on **Reply notifications** and press **Send a test**. An iPhone or iPad
   needs iOS 16.4 or later, and offers them only in the app opened from its
   icon, not in a Safari tab.

What notifications say, when they are sent and what the push service can see
are in [features.md](features.md#reply-notifications).

## Adding someone in the household

They need two accounts: one that lets their phone reach the laptop, and one
in local-llm.

1. **Tailscale:** invite them from the
   [Users page](https://login.tailscale.com/admin/users) (**Invite external
   users**). An invitation works once and expires after 30 days. The free
   plan allows six users. They then join your network, so they can reach your
   other devices on it too, unless your access controls say otherwise.
2. **local-llm:** an admin creates their account in Admin > Users >
   **Add user**, with the `user` role. People cannot sign up themselves:
   sign-up turns off once the first admin account exists. They then set up
   their phone as above.

Tell them before they join:

- **An admin can open their chats.** This is on by default and the owner
  chose to keep it on (2026-12-30). Turning it off in the app takes two lines
  in `infra/.env` and a backend restart: `ENABLE_ADMIN_CHAT_ACCESS=false`, and
  `ENABLE_ADMIN_EXPORT=false`, since an admin can otherwise still export
  everyone's chats. Whoever runs the laptop can read its database either way.
- A local model answers one request at a time, so replies queue behind each
  other. A cloud model does not queue, but uses the owner's OpenRouter
  credit.

## A lost phone

A phone stays signed in to local-llm for up to four weeks by default, so do
both:

1. Remove the phone on Tailscale's
   [Machines page](https://login.tailscale.com/admin/machines). It can no
   longer reach the laptop.
2. Change that person's local-llm password. This ends all their sessions and
   stops notifications to all their devices, so they sign in and turn
   notifications on again on the ones they keep.

## When it does not work

| What you see | What to check |
|---|---|
| The browser's own error page | Tailscale is on, on the phone; the laptop is awake; `tailscale status` on the laptop lists both devices |
| A 502 error | Tailscale works but the backend does not: start the desktop app or `make backend` |
| It worked for months, then stopped | The laptop's Tailscale sign-in expired (above) |
| The first visit takes about half a minute | Normal once: the certificate is being issued |
| **This device** asks you to add the app to the home screen | It is open in a Safari tab: open it from its icon |
| The app looks older than on the computer | Close it fully and open it again: an app that is only in the background keeps the version it started with. A phone that last opened the app before the server had the fix of 2026-12-31 may keep its old copy for some hours, or for days if that copy was already weeks old, once. To skip the wait, remove the icon and add it again, then sign in and turn notifications on again |
| No notification, though the test arrives | None is sent to a phone with the app on screen, nor to any device while the page that asked is on screen and in use |

If the laptop's Tailscale name changes, or the backend moves to another
machine, the address changes: add the app to the home screen and turn
notifications on again.

## Undoing it

Stop publishing the app. Nothing else on the laptop changes:

```bash
tailscale serve reset
```

Leave the network altogether:

```bash
tailscale logout
```
