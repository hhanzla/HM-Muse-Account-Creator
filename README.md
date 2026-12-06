# HM Muse Account Creator

Creates Muse accounts automatically on a Windows laptop, one per
mail in `email.txt`. Each account is created with **one plain Gmail**
(the creation Gmail, `CREATOR_GMAIL` in `.env`) — the same Gmail for
every account — then its mail is changed to the account's own domain
mail and the creation Gmail is removed from the account, all
automatically. Results land in `data/results.json` for import
elsewhere.

## What it does, per account

1. **Sign up with the creation Gmail** — VPN OFF, open muse.ai,
   wait for the page to load (the script only touches the form once
   Continue is visible AND enabled), enter the creation Gmail
   (`CREATOR_GMAIL`) and Continue. The signup OTP is fetched
   automatically from the creation Gmail's own inbox via the Gmail
   API (OAuth, connected once on the webpage) — or typed by hand in
   the webpage's OTP box when no Gmail is connected. Signup with a
   dot- or plus-trick variant of the creation Gmail does **not**
   work: every account signs up with the plain Gmail. A profile
   form can ask for first name, last name and date of birth —
   filled with a random 18+ identity (the accounts are handed on,
   no real identity is used; the step is conditional — if the page
   goes straight to the waitlist, no profile form is waited for).
   An account that already exists shows "Continue with your Meta
   Account" instead of the profile form — the script clicks
   Continue and that mail is done. The activation view ("What would
   you like to call me?") is completed too.
2. **Beat the waitlist with Surfshark** — VPN ON, to a server in
   one of the countries where Muse is available (US first, then
   Canada, Japan, Singapore, Mexico, Australia, UK — see
   "VPN rotation" below) → reload → the waitlist disappears. A
   disclosure screen can appear after the reload — the script
   clicks its Continue button. If a verification screen is asked
   for, the script trims the URL (removes the verification part,
   keeps up to `access`) and reloads; if that fails it switches to
   the next server.
3. **Change the mail to the account's own domain mail** — the
   script opens Meta Accounts Center directly at the contact-info
   page, adds the next domain mail from `email.txt`, and confirms
   it with the code sent to that mail. The code arrives in the OTP
   inbox (`FORWARD_GMAIL` — the domain mails forward there) and is
   fetched automatically, or typed by hand in the OTP box. After
   the code is entered the script clicks Next and waits for the
   page to reload itself with the domain mail as the default
   contact.
4. **Remove the creation Gmail from the account** — the script
   removes the creation Gmail from the account's contact info
   (delete → confirm), so the account ends up with only its own
   domain mail. After the removal the account is logged out; the
   script does **not** log back in — it saves the row as
   `created`, closes the browser and starts the next account.

If a mail shows a popup saying "you can't create account right
now", the script clicks OK, closes, marks that account **failed**
in the results (with the reason), and moves on to the next
account — the batch never stops on that popup.

A small local webpage (`http://127.0.0.1:8787`) controls it:
Start / Stop, live log, manual OTP box, results table.

## What it does NOT do

- **Creation only.** No bot, no redemptions, no token operations.
- It never writes to any other app's database. Results go only to
  `data/results.json` (the domain mail, `createdAt`, status, plus
  the creation Gmail used as `signupGmail`).
- `createdAt` is the moment the signup OTP is accepted — the 48h
  claim timer runs from there.
- **Re-runs are idempotent:** mails that already have a `created`
  row in `data/results.json` are skipped. Rows marked
  `created_needs_email_change` or `created_needs_removal` are
  retried — the script probes the account's actual contact state
  first (one mail → add the domain mail; two mails → remove the
  old one) instead of blindly re-adding.

## Requirements

- **Windows** laptop (the script runs OpenVPN and Playwright
  there). Run the terminal as **Administrator** — OpenVPN needs
  it.
- **Node.js 20+** (`node --version` to check).
- **OpenVPN for Windows** installed. If `openvpn` is not on your
  PATH, set `OPENVPN_BIN` in `.env` (e.g.
  `C:\Program Files\OpenVPN\bin\openvpn.exe`).
- **Surfshark `.ovpn` files** — download the manual OpenVPN
  configs from your Surfshark account and drop **ALL** of them
  into `config/ovpn/` — every server file for every country, not a
  small subset (the US alone has dozens of cities). The script
  rotates across cities, tries several servers per city when the
  tunnel fails, and remembers which cities failed for the whole
  run — so a big set is handled gracefully.
- **Two Gmails:**
  - **Creation Gmail** (`CREATOR_GMAIL` in `.env`,
    e.g. `your-creation@gmail.com`) — every account signs up
    with this SAME plain Gmail; its signup OTPs land in its own
    inbox. Connect it once on the webpage (OAuth).
  - **OTP inbox** (`FORWARD_GMAIL` in `.env`,
    e.g. `your-otp-inbox@gmail.com`) — the domain mails forward
    their mail here, so the email-change confirmation OTP lands
    in this inbox. Connect it once on the webpage (OAuth).
- **A Google OAuth client for this script** — type **Desktop
  app**, made fresh for this script in Google Cloud (do NOT reuse
  another project's client). Put the client ID + secret in `.env`
  (`GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`) and
  enable the **Gmail API** in that same GCP project. Without it,
  OTPs must be typed by hand on the webpage (that works too — the
  manual box appears automatically).
- **`email.txt`** — one domain mail per line, in this folder (your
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
  (`FORWARD_GMAIL`, email-change OTPs). Each opens Google's
  consent screen once; the tokens are saved in `config/` on this
  laptop only. Without a connection, the page asks you to type
  each OTP by hand instead (a box appears with a countdown).
- **Mails** — the page shows the `email.txt` status: how many
  mails, how many already created, how many to go.
- **Creation Gmail / OTP inbox** — the page shows the creation
  Gmail every account signs up with and whether each Gmail is
  connected.
- **New batch** — the VPN countries to use (checkboxes, US first —
  a country with no `.ovpn` files shows disabled), the gap after
  each account in seconds (Min / Max, 0 = no gap), and a
  **Show browser window** checkbox to watch the browser work in a
  visible window instead of headless.
- **Start / Stop** — Start runs the whole `email.txt` list in the
  background (already-created mails are skipped). Stop ends the
  run after the current step: the browser closes and the VPN
  drops.
- **Show browser window (headed mode)** — tick the checkbox on the
  New-batch form (or set `CREATOR_HEADED=1` in `.env`) to watch
  the browser work in a visible window. It runs in slow motion
  (150ms between actions) so the clicks and typing are followable
  live. If an account fails, its window stays open so you can see
  exactly what happened — close the window and the next account
  starts (or it continues on its own after 5 minutes). Headless
  stays the default when both are off.
- **OTP box** — when a code is needed and Gmail auto-fetch is not
  set up, an "OTP Needed" box appears with a 6-digit field, a Send
  Code button and a countdown (120s for auto-fetch, 5 min for a
  hand-typed code).
- **Live log** — every step, with attempts + seconds left while
  waiting for an OTP. Nothing ever spins forever: OTP waits cap
  at 120s, manual OTPs at 5 min.
- **Results** — the table at the bottom mirrors
  `data/results.json`.

## `email.txt` — the mail list

One domain mail per line, in this folder. Blank lines are skipped,
duplicates are dropped, and a bad line stops the run before any
browser opens (the file is read at Start and the error is shown on
the page). The file is **gitignored** — it lives on the laptop
only and is never committed. If it is missing or empty, Start
fails with a clear message and nothing opens.

## Results file (`data/results.json`)

One row per mail:

```json
{
  "gmail": "account1@example.com",
  "signupGmail": "your-creation@gmail.com",
  "createdAt": "2026-12-01T06:00:00.000Z",
  "accessedAt": "2026-12-01T06:02:00.000Z",
  "status": "created",
  "vpnLocation": "us-nyc",
  "finishedAt": "2026-12-01T06:03:00.000Z"
}
```

Statuses: `created` · `created_needs_email_change` ·
`created_needs_removal` · `failed` · `stopped`.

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
- The tunnel stays up across the whole batch and is disconnected
  only when the run ends or is stopped.

## Safety — secrets never leave the laptop

- **No credentials anywhere in the repo.** `.env`, `email.txt`,
  `config/` (except its README), `data/`, `*.ovpn` and `*.log`
  are gitignored. The Surfshark password is written to a temp
  file for OpenVPN only and deleted the moment the tunnel goes
  down. OTPs and passwords are never logged or printed.
- **One Gmail + one mail, one account** — each account signs up
  with the creation Gmail and targets one domain mail; a re-run
  skips mails already marked `created`.
- **Gaps between creations** — a random gap after each account,
  set on the webpage ("Gap — Min / Max", seconds, 0 = no gap, the
  default). The `.env` values `CREATE_GAP_MIN_MS` /
  `CREATE_GAP_MAX_MS` (2–5 min) are only the fallback when the
  form sends no gap.
- **Always the latest OTP** — Gmail fetches only accept codes
  newer than the moment the code was requested, so a stale code
  from an earlier attempt is never used.
- **Localhost only** — the webpage binds to 127.0.0.1. There is no
  login because only this laptop can reach it.

## Known limits (read before the first live run)

- The flow has been run live many times on a laptop and works end
  to end (signup → waitlist bypass → email change → removal), but
  Meta changes its pages without warning — if a step stops
  matching, the run logs exactly what the page looked like (URL,
  inputs, buttons — never values), so the flow can be fixed from
  the log.
- OpenVPN needs Administrator rights on Windows; without them the
  VPN step fails and the waitlist cannot be bypassed.
- Meta has banned farmed Muse accounts in bulk before. A robot
  check ("you can't create a new account right now", or a redirect
  back to the login page) can appear mid-batch — the script marks
  that account `failed` and moves on, but a burned creation Gmail
  or IP cluster does not recover by retrying. In practice, one
  creation Gmail on one IP lasted roughly 19 accounts before the
  robot check appeared; a fresh Gmail lasted fewer. Treat that as
  observed behaviour, not a promise — your mileage will differ.
- The script creates accounts one at a time, in sequence. Parallel
  creation is not supported: multiple OpenVPN tunnels do not run
  cleanly on one laptop, and simultaneous signups are riskier.

## Legacy files (unused — do not build on them)

- `gmail-variants.txt` + `lib/gmailvariants.js` — dot/plus variants
  of the creation Gmail. Signup with a variant does not work, so
  the run never reads these files. They stay in the repo,
  untouched, in case they are ever needed again.
- `EMAIL-CHANGE-STEPS.md` — the working notes the email-change
  and removal steps were built from (dictated steps + live-run
  observations). Useful background for contributors; not a
  user guide.

## Tests

```bat
npm test
```

254 unit tests for the pure logic (URL trimming, location
rotation, OTP parsing/selection, `createdAt` handling, output
JSON shape, the `email.txt` list reader, the Settings /
Accounts Center steps, the "can't create" popup path, and the
batch runner's skip-on-rerun). The browser parts are mocked out —
no Chromium or network needed. All 254 must pass before a PR is
opened (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) — fork, branch, small
focused PRs, tests green first, and never commit a secret.
