# Contributing to HM Muse Account Creator

Contributions are welcome — bug fixes, selector updates when Meta
changes a page, better logging, test coverage. This guide is the
short version of how to do it well here.

## Ground rules

- **Never commit a secret.** No `.env` values, no Gmail addresses
  you actually use, no `email.txt` contents, no `.ovpn` files, no
  OAuth tokens, no passwords, no OTPs. The `.gitignore` already
  excludes `.env`, `email.txt`, `config/` (except its README),
  `data/`, `*.ovpn` and `*.log` — check `git status` before you
  push and make sure nothing from that list is in the commit.
  Use placeholders (`your-creation@gmail.com`,
  `your-otp-inbox@gmail.com`, `account1@example.com`) in docs,
  comments and tests.
- **Keep the scope creation-only.** This repo creates accounts and
  changes/removes their mail. No bot, no redemptions, no token
  operations, no writing to any other app's database.
- **Plain Node, no new dependencies without a reason.** The runtime
  deps are `playwright` and `googleapis`. If a fix needs a new
  package, say why in the PR — a hand-rolled 20-line helper beats a
  new dependency.

## Workflow

1. **Fork** the repo and clone your fork.
2. Create a branch from `main` with a short, descriptive name,
   e.g. `fix-waitlist-selector` or `log-vpn-city-on-retry`.
3. Set it up like a normal run (see the README): `npm install`,
   `npx playwright install chromium`, `copy .env.example .env`
   and fill it in with **your own** values. You need your own
   Surfshark account, your own two Gmails and your own Google
   OAuth Desktop client — never reuse anyone else's.
4. Make the change. Keep PRs **small and focused** — one fix or
   one feature per PR, so it can be reviewed and reverted on its
   own.
5. **Run the tests before opening a PR:**

   ```bat
   npm test
   ```

   All **254 tests must pass**. The browser parts are mocked, so
   the suite needs no Chromium and no network. If your change
   touches a flow the tests cover, add or update tests for it —
   a fix without a test that proves it is half a fix.
6. Open a pull request against `main`. In the description say:
   - **What changed** and why (link the issue if there is one).
   - **Test result** — the `npm test` outcome (e.g. "254/254
     pass").
   - **Live-run note** if you tested it on a real laptop run:
     what happened, on how many accounts. If you did not live-test
     it, say so plainly — do not claim a live test you did not run.

## Discuss big changes first

If the change is big — a new flow, a new dependency, parallel
creation, a different VPN provider, anything that changes how
accounts are created — **open an issue first** and describe the
plan before writing code. Small, obvious fixes (a broken selector,
a typo, a clearer log line) can go straight to a PR.

## Code style

- Match the existing style: plain Node.js (`"use strict"` at the
  top of each module), small focused functions, comments that say
  *why* something is done (especially the workarounds for Meta's
  pages — future readers need the reason, not just the code).
- Fail loudly with a clear message. A step that silently
  pretends to succeed is worse than a step that fails: the live
  log is how a broken flow gets diagnosed from the laptop.
- Never log values — URLs, labels and counts only. No OTPs, no
  passwords, no mail contents, no cookie values.

## License

There is currently **no LICENSE file** in this repo, so
contributions are accepted under the repo's terms as-is. The
maintainer may add a license later; if that happens, it will
apply to the repo from that point on.
