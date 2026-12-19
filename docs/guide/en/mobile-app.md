# Remyral: installing the console as a phone app and push notifications (PWA)

> Translated from [the Turkish guide](../tr/mobil-uygulama.md). Labels are those of the console's English language
> setting.

## What is it?
The console can be **installed as an app** on a phone (and on a computer): its own icon, a full-screen window, and
**push notifications** that arrive even while the app is closed. Approvals, following jobs and chat all work from the
phone (the bar at the bottom: **Home · Chat · Needs you · Jobs · All**).

## Installing
- **Android (Chrome):** Settings → **Devices** → **Install the app** (or Chrome's menu → *Install app* / *Add to Home
  screen*).
- **iPhone / iPad (Safari):** **Share** → **Add to Home Screen**. Then open Remyral from the icon on the home screen.
- **Computer (Chrome / Edge):** the install icon in the address bar, or Settings → Devices → **Install the app**.

## Turning on notifications
1. In the app: **Settings → Devices → This device → Turn on push notifications**.
2. The browser asks for permission → **Allow**.
3. Adding a new device asks for a **verification code** from your authenticator app (so a stolen session cannot add a
   device of its own).
4. On your first device these notifications are turned on for push automatically: approvals waiting for you,
   approvals about to expire, failed jobs, deployments waiting for approval and automations waiting for approval. Pick
   the rest in the **Push** column of **Settings → Notifications**.
5. Try it with **Send a test notification**.

Tapping a notification opens the page it is about (for example the approval). A notification carries only a short
title and one line of text; secrets, prompts or job output are **never** sent. Open the app for the details.

## iPhone note
- Notifications work **only in the app added to the Home Screen**, and need **iOS / iPadOS 16.4 or later**. In a
  Safari tab you see a notice to add Remyral to the Home Screen first.
- Give the permission from inside the Home Screen app, by tapping the button.
- Focus modes and the notification summary follow your iOS settings.

## Managing devices
**Settings → Devices → Push devices** lists every browser or installed app that receives notifications; **Remove**
takes one off. These also stop notifications automatically:
- **Sign out** on a device (that device stops), **Sign out everywhere** or a password change (all of them stop);
- removing a trusted device (under **Trusted devices**) stops the push registered from it;
- an app that has not been opened for **30 days**.

## Updates and offline
- When a new version is out, a bar at the top says "**A new version of Remyral is ready.**" with a **Reload**
  button; the page reloads when you press it (never by itself, so a half-filled form is not lost).
- Without a connection you see a "**You are offline**" page. Nothing of your account is stored on the device; only the
  app's own files (code, fonts) are cached.

## What setup needs (administrator, once)
- A Web Push (VAPID) key. The simplest way: **Settings → Server settings → Notifications**: **Web Push key (VAPID)** →
  **Generate on the server**, and set **Web Push contact** to `mailto:<operator address>` (or an `https://` URL).
- Alternatively, with environment variables: put the key in the secrets folder as `vapid.pem` (EC P-256, read only by
  the master) and set `PUSH_VAPID_PRIVATE_KEY_FILE=/run/secrets/remyral/vapid.pem` and
  `PUSH_VAPID_SUBJECT=mailto:<operator address>`. Without a key and a contact, push is off and the console says so.
- If the key changes, everyone has to turn notifications on again (the console warns how many devices are affected);
  back the key up with the other keys.

Technical details: [docs/design/p8-pwa.md](../../design/p8-pwa.md).
