# HM Muse Account Creator — Phase 2

Creates Muse accounts on Hanzla's Windows laptop, automatically.
Each account is created **with the plain creation Gmail**
`hanzlahorror@gmail.com` (CREATOR_GMAIL) — the SAME Gmail for every
account: signup with a dot- or plus-trick variant of it does NOT
work. After the account is created, the script only OPENS Settings
(Meta Accounts Center) — Hanzla changes the mail to one of his own
muse-mails from `email.txt` (one mail per line) there himself, for
now; he will dictate the steps later. The same steps Hanzla does by
hand, per account:

1. **Sign up on the creation Gmail** — over a VPN in a country
   where Muse is NOT available (IP rotation, 2026-12-06): a fresh
   location per account, drawn from a shuffled deck of every
   non-Muse country in `config/ovpn/` — so the signup IP changes
   every time instead of every account signing up from Hanzla's own
   IP (the robot check hit after ~19 accounts on one Gmail and
   after 5 on the next — same IP both times). Until the non-Muse
   server files are downloaded, signup stays VPN-off exactly as
   before; `SIGNUP_VPN=0` turns the signup VPN off entirely.
   Then muse.ai → wait for the
   page to load (the Continue button is greyed out while it loads;
   the script only touches the form once Continue is visible AND
   enabled) → enter the creation Gmail (`hanzlahorror@gmail.com`)
   → Continue → the OTP is fetched automatically from the creation
   Gmail's inbox (see below) and entered. A profile form can ask for first name, last name and
   date of birth — filled with a random 18+ identity (the accounts
   are sold on, no real identity is used; the step is conditional —
   if the page goes straight to the waitlist, no profile form is
   waited for) → the waitlist page appears.
2. **Beat the waitlist with Surfshark** — VPN ON (a server in one
   of the countries where Muse is available — US first, then Canada,
   Japan, Singapore, Mexico, Australia, UK) → reload → the waitlist
   disappears. A disclosure screen can appear after the reload —
   the script clicks its Continue button. If a verification is asked for, the script trims the
   URL (removes the verification part, keeps up to `access`) and
   reloads; if that fails it switches to the next server. One working
   location yields 10–20 accounts, so the script stays on it for the
   batch. The country list is Muse-availability-driven, not
   arbitrary (Hanzla confirmed Muse is available in exactly these
   countries) — it lives in `VPN_COUNTRIES` in `.env`, and the
   webpage lets you pick which countries a run uses.
3. **Open Settings** — after the account is created, the script
   opens the chat's Settings (Meta Accounts Center, usually a new
   tab, which the script follows) and stops there. Hanzla changes
   the mail to the next muse-mail from `email.txt` himself, for now
   — he will dictate the steps later. In headed mode the window is
   held open on Settings until it is closed by hand, so the change
   can be done right there. The account stays on the creation Gmail
   with status `created_needs_email_change` until the change is
   done. (If the account is already on its target mail — the
   same-mail skip — no Settings step runs and the status is
   `created`.)
4. **Done — the account exists on the creation Gmail.** The window
   closes and the next account starts (same Gmail + next mail).
   An already-created
   mail shows "Continue with your Meta Account" instead of the
   profile form — the script clicks Continue and that mail is done
   (no disclosure on already-created accounts). The activation view
   ("What would you like to call me?") is also done.

If a mail shows a popup saying "you can't create account right now",
the script clicks OK, closes, marks that account **failed** in the
results (with the reason), and moves on to the next account — the batch
never stops on that popup.

A small local webpage (`http://127.0.0.1:8787`) controls it: Start /
Stop, live log, manual OTP box.

**Creation only.** No bot, no redemptions, no token operations —
the Telegram bot is Phase 3 and comes later. The script NEVER writes
to the panel's Firestore: results land in `data/results.json`
(the muse-mail, `createdAt`, status, plus the creation Gmail used as
`signupGmail`) for import into the panel
later. `createdAt` is the moment the signup OTP is accepted — the
panel's 48h timer runs from there. **Re-runs are idempotent:**
mails that already have a `created` row in `data/results.json`
are skipped.

## email.txt — the mail list

One muse-mail per line, in this folder. Blank lines are skipped,
duplicates are dropped, and a bad line stops the run before any
browser opens (the file is read at Start and the error is shown on
the page). The file is **gitignored** — it lives on the laptop only
and is never committed. If it is missing or empty, Start fails with
a clear message and nothing opens.

## gmail-variants.txt — no longer used for signup

100 Gmail variants of `hanzlahorror@gmail.com` (dot and plus tricks),
one per line, committed in the repo. Signup with a variant does NOT
work (Hanzla, 2 Dec 2026) — every account signs up with the plain
creation Gmail instead — so the run no longer reads this file. It
stays in the repo, untouched, in case it is ever needed again.

## The two Gmail inboxes

Two Gmails are connected once each on the webpage (OAuth):

- **Creation Gmail** (`CREATOR_GMAIL` in `.env`, `hanzlahorror@gmail.com`) —
  the signup OTP lands here (every account signs up with this Gmail);
  the script reads it straight from here
  (latest code only, Muse-only filter).
- **OTP inbox** (`FORWARD_GMAIL` in `.env`, `hazzimasood@gmail.com`) —
  the muse-mails forward their mail here; the email-change OTP will
  be read from this inbox once Hanzla dictates the mail-change steps.

Without a connection, the page asks you to type each OTP by hand
instead (a box appears with a countdown).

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
3. **The two Gmails** — `CREATOR_GMAIL` (`hanzlahorror@gmail.com`, for signup
   OTPs) and `FORWARD_GMAIL` in `.env` (the Gmail the
   muse-mails forward to, for email-change OTPs), and connect both
   once on the webpage.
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
6. **`email.txt`** — one muse-mail per line, in this folder (his
   local file; gitignored, never committed).

## Setup (on the laptop)

```bat
:: 1. Node.js 20+ (https://nodejs.org), then in this folder:
npm install

:: 2. Playwright's browser (downloads Chromium once):
npx playwright install chromium

:: 3. Config — copy the template and fill it in:
copy .env.example .env
::    Fill CREATOR_GMAIL, FORWARD_GMAIL, SURFSHARK_USER, SURFSHARK_PASS,
::    GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET.

:: 4. Drop ALL your Surfshark .ovpn files into config\ovpn\
::    (every server for every country — see "VPN rotation" below)

:: 5. Put your mails in email.txt (one per line, in this folder).

:: 6. Run it (as Administrator, so OpenVPN can start):
npm start
::    Open http://127.0.0.1:8787 in the browser.
```

## How the webpage works

- **Gmail connects** — two buttons: connect the creation Gmail
  (`CREATOR_GMAIL`, signup OTPs) and the OTP inbox
  (`FORWARD_GMAIL`, email-change OTPs — for the mail-change steps
  Hanzla will dictate later). Each opens Google's consent
  screen once; the tokens are saved in `config/` on this laptop
  only. Without a connection, the page asks you to type each OTP by
  hand instead (a box appears with a countdown).
- **Mails** — the page shows the `email.txt` status: how many mails,
  how many already created, how many to go.
- **Creation Gmail** — the page shows the creation Gmail
  (`CREATOR_GMAIL`) every account signs up with, and whether it is
  connected.
- **New batch** — the VPN countries to use (checkboxes, US first —
  a country with no .ovpn files shows disabled).
- **Start / Stop** — Start runs the whole `email.txt` list in the
  background (already-created mails are skipped). The "Gap after
  each account" field sets the wait between accounts in seconds
  (min–max, default 0 = no gap, so accounts run back to back).
  Stop ends the run after the current step: the browser closes and
  the VPN drops.
- **Browser window dikhao (headed mode)** — tick the checkbox on the New-batch form to watch the browser work in a visible window instead of headless. It runs in slow motion (300ms between actions) so the clicks and typing are followable live. If an account fails, its window stays open so you can see exactly what happened — close the window and the next account starts (or it continues on its own after 5 minutes). After an account is created, its window also stays open on Settings, so the mail can be changed right there — close the window and the next account starts the same way. Same thing via `.env`: `CREATOR_HEADED=1` turns headed on for every run; either the checkbox or the env var opts in. Headless stays the default when both are off.
- **Live log** — every step, with attempts + seconds left while
  waiting for an OTP. Nothing ever spins forever: OTP waits cap at
  120s, manual OTPs at 5 min.
- **Results** — the table at the bottom mirrors `data/results.json`.

## Results file (`data/results.json`)

One row per mail:

```json
{
  "gmail": "hanzlahorror@gmail.com",
  "signupGmail": "hanzlahorror@gmail.com",
  "createdAt": "2026-12-01T06:00:00.000Z",
  "accessedAt": "2026-12-01T06:02:00.000Z",
  "status": "created_needs_email_change",
  "error": "Settings opened — email change steps pending.",
  "vpnLocation": "us-nyc",
  "finishedAt": "2026-12-01T06:03:00.000Z"
}
```

Statuses: `created` · `created_needs_email_change` · `failed` · `stopped`.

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

- **Signup rotation (2026-12-06)** — the signup pool is the
  opposite of the bypass pool: every `.ovpn` country in the folder
  EXCEPT the seven Muse countries. Each account draws the next
  location from a shuffled deck (no repeat until the pool cycles,
  then it reshuffles); a city that fails to connect is skipped for
  the rest of the run, and after 3 failed draws the account signs
  up VPN-off instead of failing. The fingerprint's timezone
  follows the signup city; the page language is ALWAYS en-US
  (a Spanish exit IP once rendered the whole signup page in
  Spanish and the script's English labels matched nothing — the
  name fields are also filled by position and the DOB by option
  index as a safety net, so a non-English page still fills).
  The bypass countries (and the webpage checkboxes) are
  untouched — they still control the waitlist bypass only.

- **Direct domain signup (EXPERIMENT, 2026-12-06)** — the
  creation Gmails are burning fast (hanzlahorror ~19 accounts,
  darknet 5, monkeybhai 1 — each robot check can escalate to a
  48-hour face verification), and the mail-change + removal flow
  is the most fragile part of the run. With
  `SIGNUP_DIRECT_DOMAIN=1` (or the webpage toggle "Sign up with
  the domain mail directly") each account signs up DIRECTLY with
  its own domain mail from email.txt and the mail change +
  removal are skipped — the account keeps its own mail from the
  start. The signup code is sent to the domain mail, which
  forwards to the OTP inbox, so connect the OTP INBOX on the
  webpage (which=otp) before a direct run; the creation Gmail is
  not needed for it. Default OFF — the Gmail flow is exactly as
  before. Reversing is just flipping the flag (or the toggle)
  back — no code change. Whether Meta accepts a domain mail at
  signup at all is still unproven — that is what the experiment
  tests.

- **No credentials anywhere in the repo.** `.env`, `email.txt`,
  `config/`, `data/` and `*.ovpn` are gitignored. The Surfshark
  password is written to a temp file for OpenVPN only and deleted
  the moment the tunnel goes down. OTPs and passwords are never
  logged or printed.
- **One Gmail + one mail, one account** — each account signs up with
  the creation Gmail and targets one muse-mail; a re-run skips mails
  already marked `created`.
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
- OpenVPN needs Administrator rights on Windows; without them the
  VPN step fails and the waitlist cannot be bypassed.
- Meta has banned farmed Muse accounts in bulk before.

## Tests

```bat
npm test
```

Unit tests for the pure logic (URL trimming, US-location rotation,
OTP parsing/selection, `createdAt` handling, output JSON shape,
the `email.txt` list reader, the Gmail-variant list reader (kept,
unused by the run), the Settings open-only step, the "can't create" popup path, and the
batch runner's skip-on-rerun). The browser parts are mocked out —
no Chromium or network needed.
