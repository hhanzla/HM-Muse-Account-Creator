# HM Muse Account Creator — Phase 2

Creates Muse accounts on Hanzla's Windows laptop, automatically.
One Gmail, switched to a domain mail each time — the same two steps
Hanzla does by hand:

1. **Create with a Gmail** — Muse accounts can ONLY be created with
   Gmail. VPN OFF → muse.ai → Gmail → OTP → a profile form asks for
   first name, last name and date of birth (filled with a random 18+
   identity — the accounts are sold on, no real identity is used) →
   the waitlist page appears.
2. **Beat the waitlist with Surfshark** — VPN ON (a server in one
   of the countries where Muse is available — US first, then Canada,
   Japan, Singapore, Mexico, Australia, UK) → reload → the waitlist
   disappears. If a verification is asked for, the script trims the
   URL (removes the verification part, keeps up to `access`) and
   reloads; if that fails it switches to the next server. One working
   location yields 10–20 accounts, so the script stays on it for the
   batch. The country list is Muse-availability-driven, not
   arbitrary (Hanzla confirmed Muse is available in exactly these
   countries) — it lives in `VPN_COUNTRIES` in `.env`, and the
   webpage lets you pick which countries a run uses.
3. **Change the email in Settings to the domain mail** — the OTP for
   the new mail arrives via HM Mails forwarding to
   hazzimasood@gmail.com. Then the NEXT account is created on the
   SAME Gmail again. Repeat.

A small local webpage (`http://127.0.0.1:8787`) controls it: how many
accounts, which mails, Start / Stop, live log, manual OTP box.

**Creation only.** No bot, no redemptions, no token operations —
the Telegram bot is Phase 3 and comes later. The script NEVER writes
to the panel's Firestore: results land in `data/results.json`
(email, domain mail, `createdAt`, status) for import into the panel
later. `createdAt` is the moment the signup OTP is accepted — the
panel's 48h timer runs from there.

## What Hanzla still needs to provide

1. **Surfshark `.ovpn` files** — download the manual OpenVPN configs
   from your Surfshark account and drop **ALL** of them into
   `config/ovpn/` — every server file for every country, not a small
   subset (the US alone has dozens of cities). The script rotates
   across cities, tries several servers per city when the tunnel
   fails, and remembers which cities failed for the whole run — so a
   big set is handled gracefully, not one file at a time.
2. **Surfshark login** — `SURFSHARK_USER` and `SURFSHARK_PASS` in
   `.env`. (Sent via secure form, never chat — same as before.)
3. **Which Gmail to create with** — `CREATOR_GMAIL` in `.env`
   (the ONE Gmail every account is created with).
4. **A Google OAuth client for this script** — type **Desktop app**,
   made fresh for this script in Google Cloud (do NOT reuse the
   panel's or the OTP site's client — separation rule). Put the client
   ID + secret in `.env` (`GOOGLE_OAUTH_CLIENT_ID` /
   `GOOGLE_OAUTH_CLIENT_SECRET`) and enable the **Gmail API** in that
   same GCP project. Without it, OTPs must be typed by hand on the
   webpage (that works too — the manual box appears automatically).
5. **OpenVPN installed** — install OpenVPN for Windows, and run the
   terminal as **Administrator** (OpenVPN needs it). If `openvpn`
   is not on your PATH, set `OPENVPN_BIN` in `.env`
   (e.g. `C:\Program Files\OpenVPN\bin\openvpn.exe`).

## Setup (on the laptop)

```bat
:: 1. Node.js 20+ (https://nodejs.org), then in this folder:
npm install

:: 2. Playwright's browser (downloads Chromium once):
npx playwright install chromium

:: 3. Config — copy the template and fill it in:
copy .env.example .env
::    Fill CREATOR_GMAIL, SURFSHARK_USER, SURFSHARK_PASS,
::    GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET.

:: 4. Drop ALL your Surfshark .ovpn files into config\ovpn\
::    (every server for every country — see "VPN rotation" below)

:: 5. Run it (as Administrator, so OpenVPN can start):
npm start
::    Open http://127.0.0.1:8787 in the browser.
```

## How the webpage works

- **Gmail connect** — two buttons: connect the creation Gmail and
  connect hazzimasood (forward). Each opens Google's consent screen
  once; the token is saved in `config/gmail-<which>-token.json` on
  this laptop only. Without a connection, the page asks you to type
  each OTP by hand instead (a box appears with a countdown).
- **New batch** — the creation Gmail, how many accounts, the VPN
  countries to use (checkboxes, US first — a country with no .ovpn
  files shows disabled), and the domain mails (one per line). "Fill
  next unused" picks the next unused mails from `mails.txt` (the 100
  claimed muse mails) — mails already created are never offered again.
- **Start / Stop** — Start runs the batch in the background. The "Gap after each account" field sets the wait between accounts in seconds (min–max, default 0 = no gap, so accounts run back to back). Stop ends the run after the current step: the browser closes and the VPN drops.
- **Browser window dikhao (headed mode)** — tick the checkbox on the New-batch form to watch the browser work in a visible window instead of headless. It runs in slow motion (300ms between actions) so the clicks and typing are followable live. If an account fails, its window stays open so you can see exactly what happened — close the window and the next account starts (or it continues on its own after 5 minutes). Same thing via `.env`: `CREATOR_HEADED=1` turns headed on for every run; either the checkbox or the env var opts in. Headless stays the default when both are off.
- **Live log** — every step, with attempts + seconds left while
  waiting for an OTP. Nothing ever spins forever: OTP waits cap at
  120s, manual OTPs at 5 min.
- **Results** — the table at the bottom mirrors `data/results.json`.

## Results file (`data/results.json`)

One row per account:

```json
{
  "gmail": "creator@gmail.com",
  "domainMail": "muse8upmd@myyportfolio.cyou",
  "createdAt": "2026-12-01T06:00:00.000Z",
  "accessedAt": "2026-12-01T06:02:00.000Z",
  "status": "created",
  "error": "",
  "vpnLocation": "us-nyc",
  "finishedAt": "2026-12-01T06:03:00.000Z"
}
```

Statuses: `created` · `created_needs_email_change` (account exists,
still on the Gmail — the Settings email-change step could not find
its UI; retry it by hand or re-run) · `failed` · `stopped`.

## VPN rotation (large sets)

`config/ovpn/` is expected to hold **hundreds** of files — all
servers for all seven countries. Rotation is city-level, not
file-level:

- One entry per city, tried in country order (US, Canada, Japan,
  Singapore, Mexico, Australia, UK), then alphabetically — so
  attempts spread across cities instead of hammering one city's
  servers.
- A city keeps all its server files: if the tunnel fails to come up
  on one file, the next file for the same city is tried (up to 3)
  before the city is written off.
- Cities that fail are remembered for the **whole run** (not per
  account) — a later account never re-tries a city that already
  failed in this run. The working city is tried first for the next
  account, and dropped the moment it fails.

- **No credentials anywhere in the repo.** `.env`, `config/`,
  `data/` and `*.ovpn` are gitignored. The Surfshark password is
  written to a temp file for OpenVPN only and deleted the moment the
  tunnel goes down. OTPs and passwords are never logged or printed.
- **One Gmail, reused** — the script creates with the same Gmail
  every time, exactly like Hanzla does by hand.
- **Gaps between creations** — a random gap after each account, set on the webpage ("Gap after each account", seconds, 0 = no gap, the default). The .env values `CREATE_GAP_MIN_MS` / `CREATE_GAP_MAX_MS` (2–5 min) are only the fallback when the form sends no gap.
- **Always the latest OTP** — Gmail fetches only accept codes newer
  than the moment the code was requested, so a stale code from an
  earlier attempt is never used.
- **Localhost only** — the webpage binds to 127.0.0.1. There is no
  login because only this laptop can reach it.

## Known limits (read before the first live run)

- The signup + waitlist selectors are defensive but **unproven
  against the live muse.ai pages** — this machine cannot reach
  muse.ai at all, so the first live run on the laptop is the real
  test. Every failure logs exactly what the page looked like
  (URL, inputs, buttons — never values), so the flow can be fixed
  from the log. (2026-12-01 fixes: the signup submit used to click the
  header "Log in" button instead of the form's Continue button, so
  the code entry never appeared — submits now use the form's own
  submit button, poll for the code entry for up to 20s, and press
  Enter once as a retry. Then the form still never advanced after a
  correct Continue click — the click was landing before React
  hydrated the form — so the page now waits for network idle before
  the form is touched, the filled email is read back to confirm it
  stuck, and the submit is clicked again at ~5s if the form has not
  advanced. If it still stalls, the error says whether the email
  field still holds a value.)
- The 10 sale accounts (muse1–7 + muse12–14) are never creation
  targets: the webpage never offers them and a batch naming one is
  refused with a 400.
- The **email-change step in Settings is the least proven part** —
  its UI has never been seen. If it cannot find the email field it
  degrades to `created_needs_email_change` instead of failing the
  account; the account is still created and usable on the Gmail.
- OpenVPN needs Administrator rights on Windows; without them the
  VPN step fails and the waitlist cannot be bypassed.
- Meta has banned farmed Muse accounts in bulk before. Fuel
  accounts are disposable by design (they are single-use), but the
  10 sale accounts are NEVER touched by this script — it only
  creates new accounts on the domain mails you give it.

## Tests

```bat
npm test
```

Unit tests for the pure logic (URL trimming, US-location rotation,
OTP parsing/selection, `createdAt` handling, output JSON shape).
The browser parts are mocked out — no Chromium or network needed.
