/**
 * creator.js — the Playwright engine: create ONE Muse account.
 * ============================================================
 * Hanzla's exact method, automated:
 *   1. VPN OFF. Open muse.ai, enter the Gmail, submit.
 *   2. Enter the signup OTP (auto from Gmail, or typed on the webpage).
 *      The moment the code is accepted, the account exists — that is
 *      `createdAt` (the panel's 48h timer runs from here).
 *   3. The waitlist page appears. VPN ON (a server in one of the
 *      countries where Muse is available — US first, then Canada,
 *      Japan, Singapore, Mexico, Australia, UK) + reload — the
 *      waitlist disappears. If a verification is asked for anyway,
 *      trim the URL (remove the verification part, keep up to
 *      "access") and reload. Keep switching servers until one
 *      works. The location that works is returned, so the runner can
 *      stay on it for the batch (one working location yields 10–20
 *      accounts).
 *   4. Once the chat loads, change the account's email in Settings to
 *      the domain mail. The OTP for the new mail arrives via forwarding
 *      to hazzimasood@gmail.com. If the email-change UI cannot be
 *      found, the account still counts as created — the result is
 *      "created_needs_email_change" and the next account goes on.
 *
 * The engine is defensive like the panel's muse.js: every step first
 * observes the page (URL, inputs, buttons) and throws a clear error
 * describing what it found when it cannot proceed. The OTP value is
 * passed only into the page form and is NEVER logged.
 *
 * The engine never disconnects the VPN — the runner owns the tunnel
 * across the batch (stay on the working location). The browser is
 * always closed in the finally block.
 *
 * playwright is required lazily (inside createAccount) so importing
 * this module never needs the browser installed.
 */
"use strict";

const { trimToAccess, classifyCreationPage } = require("./url");
const otpLib = require("./otp");
const { nextLocation } = require("./vpn");

const MUSE_BASE_URL = (process.env.MUSE_BASE_URL || "https://muse.ai").replace(/\/$/, "");
const OTP_POLL_MAX_MS = parseInt(process.env.OTP_POLL_MAX_MS || "120000", 10);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function stoppedError() {
  const err = new Error("Stopped.");
  err.code = "STOPPED";
  return err;
}

function isStoppedError(err) {
  return Boolean(err && (err.code === "STOPPED" || err.message === "Stopped."));
}

/** Sleep that a Stop can cut short (checks isStopped ~once a second). */
async function sleepInterruptible(ms, isStopped) {
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end) {
    if (isStopped && isStopped()) return false;
    await sleep(Math.min(1000, end - Date.now()));
  }
  return !(isStopped && isStopped());
}

function launchOptions() {
  const opts = {
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    opts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  return opts;
}

/** Compact, value-free inventory of a page's inputs + buttons (for debugging). */
async function pageInventory(page) {
  try {
    return await page.evaluate(() => {
      const describe = (el) => {
        const tag = el.tagName.toLowerCase();
        const type = el.getAttribute("type") || "";
        const name = el.getAttribute("name") || "";
        const ph = el.getAttribute("placeholder") || "";
        const label = el.getAttribute("aria-label") || "";
        const text = (el.innerText || "").trim().slice(0, 40);
        return [tag, type, name, ph, label, text].filter(Boolean).join("|");
      };
      const inputs = [...document.querySelectorAll("input, textarea")].slice(0, 12).map(describe);
      const buttons = [...document.querySelectorAll("button, a[role=button]")].slice(0, 12).map(describe);
      return { inputs, buttons };
    });
  } catch {
    return { inputs: [], buttons: [] };
  }
}

async function pageSnapshot(page) {
  const url = page.url();
  let title = "";
  let text = "";
  try {
    title = await page.title();
  } catch { /* ignore */ }
  try {
    text = (await page.evaluate(() => document.body?.innerText || "")).slice(0, 4000);
  } catch { /* ignore */ }
  return { url, title, text };
}

/** Click the first button/link/tab whose text, aria-label or title matches re. */
async function clickControlMatching(page, re) {
  const els = page.locator("button, a[role=button], a, [role=tab], [role=menuitem]");
  const count = await els.count();
  for (let i = 0; i < count; i++) {
    const el = els.nth(i);
    const text = ((await el.innerText().catch(() => "")) || "").trim();
    const label = (await el.getAttribute("aria-label").catch(() => "")) || "";
    const title = (await el.getAttribute("title").catch(() => "")) || "";
    if (re.test(text) || re.test(label) || re.test(title)) {
      await el.click().catch(() => {});
      return text || label || title || "control";
    }
  }
  return null;
}

async function findEmailInput(page) {
  const selectors = [
    'input[type="email"]',
    'input[inputmode="email"]',
    'input[name*="email" i]',
    'input[placeholder*="email" i]',
    'input[autocomplete="email"]',
  ];
  for (const sel of selectors) {
    const el = page.locator(sel).first();
    if (await el.count()) return el;
  }
  return null;
}

async function findCodeInput(page) {
  const single = page.locator(
    'input[inputmode="numeric"], input[maxlength="6"], input[name*="code" i], input[placeholder*="code" i]'
  );
  if (await single.count()) return { kind: "single", el: single.first() };
  const boxes = page.locator('input[maxlength="1"]');
  const n = await boxes.count();
  if (n >= 4) return { kind: "boxes", els: boxes };
  return null;
}

async function clickButtonMatching(page, re) {
  const buttons = page.locator("button, a[role=button], input[type=submit]");
  const count = await buttons.count();
  for (let i = 0; i < count; i++) {
    const b = buttons.nth(i);
    const text = ((await b.innerText().catch(() => "")) || "").trim();
    const value = (await b.getAttribute("value").catch(() => "")) || "";
    if (re.test(text) || re.test(value)) {
      await b.click().catch(() => {});
      return text || value || "button";
    }
  }
  return null;
}

/**
 * Get past the waitlist with the VPN. Tries cities one by one:
 * connect → reload → check. On a verification screen, first trims the
 * URL to "/access" and reloads; only if that still fails does it move
 * to the next city. Returns the working location object, or throws
 * when every city has been tried. `preferred` (the batch's working
 * location from earlier accounts) is tried first. `failedLocations`
 * is the RUN's set of city ids that already failed — shared across
 * accounts, so a city that failed once is never re-tried in this run.
 * (When the engine is used standalone, a fresh set is used per call.)
 */
async function bypassWaitlist({ page, vpn, locations, preferred, failedLocations, onLog, isStopped }) {
  const failed = failedLocations instanceof Set ? failedLocations : new Set();
  const tried = [];
  // Preferred location first (staying on the working one is the goal);
  // then the rest in list order.
  const ordered = [];
  if (preferred) ordered.push(preferred);
  for (const loc of locations || []) {
    if (!ordered.some((o) => o.id === loc.id)) ordered.push(loc);
  }
  let fromIndex = 0;
  for (;;) {
    if (isStopped && isStopped()) throw stoppedError();
    const picked = nextLocation(ordered, fromIndex, failed);
    if (!picked) break;
    const loc = picked.location;
    fromIndex = picked.index + 1;
    tried.push(loc.id);
    onLog("VPN: trying " + loc.label + " (" + loc.id + ") …");
    try {
      await vpn.connect(loc);
    } catch (err) {
      onLog("VPN " + loc.id + " failed: " + err.message);
      failed.add(loc.id);
      continue;
    }
    onLog("VPN connected (" + loc.id + ") — reloading …");
    await page.reload({ waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
    await sleep(4000);
    let snap = await pageSnapshot(page);
    let state = classifyCreationPage(snap);
    onLog("After reload: " + state.state + " — " + state.reason);
    if (state.state === "alive") return loc;
    if (state.state === "needs_verification") {
      // Hanzla's trim trick: drop the verification part, keep up to
      // "access", reload on the same location before giving up on it.
      const trimmed = trimToAccess(snap.url);
      if (trimmed !== snap.url) {
        onLog("Trimming URL to " + trimmed + " and reloading …");
        await page.goto(trimmed, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
        await sleep(4000);
        snap = await pageSnapshot(page);
        state = classifyCreationPage(snap);
        onLog("After trim: " + state.state + " — " + state.reason);
        if (state.state === "alive") return loc;
      }
    }
    if (state.state === "banned") {
      throw new Error("This account looks banned: " + state.reason);
    }
    if (state.state === "identity_verification") {
      throw new Error("Identity verification needed — Hanzla must do this himself, never via codes in chat.");
    }
    // Waitlist / verification / unknown on this location: try the next.
    failed.add(loc.id);
    onLog("Location " + loc.id + " did not get past the waitlist — trying the next one.");
  }
  throw new Error(
    "No location got past the waitlist (tried: " + (tried.join(", ") || "none") + ")."
  );
}

/**
 * Change the account's email in Settings to the domain mail.
 * Best-effort by design: the selectors are unproven against the live
 * Settings page, so every failure here returns { changed: false } with
 * a clear reason instead of failing the account — the account itself
 * is already created. The OTP for the new mail is fetched through
 * `otpProvider` (inbox "forward": hazzimasood's inbox).
 */
async function changeEmail({ page, domainMail, otpProvider, onLog, isStopped }) {
  try {
    const clicked = await clickControlMatching(page, /settings/i);
    if (!clicked) return { changed: false, reason: "Could not open Settings from the chat page." };
    await sleep(2000);
    // The email field may be on the Settings page directly, or under a
    // General / Account tab.
    let emailInput = await findEmailInput(page);
    if (!emailInput) {
      await clickControlMatching(page, /general|account/i);
      await sleep(2000);
      emailInput = await findEmailInput(page);
    }
    if (!emailInput) {
      const inv = await pageInventory(page);
      return {
        changed: false,
        reason:
          "No email field found in Settings. Inputs: " +
          JSON.stringify(inv.inputs) +
          ". Buttons: " +
          JSON.stringify(inv.buttons) +
          ".",
      };
    }
    onLog("Changing account email to the domain mail …");
    await emailInput.fill(domainMail);
    const submitted = await clickButtonMatching(page, /save|update|change|confirm|continue/i);
    if (!submitted) await emailInput.press("Enter").catch(() => {});
    await sleep(3000);
    if (isStopped && isStopped()) throw stoppedError();

    // Muse sends a code to the NEW address to confirm the change. It
    // lands in hazzimasood's inbox via HM Mails forwarding.
    const codeInput = await findCodeInput(page);
    if (!codeInput) {
      // No code asked — the change may have gone through directly.
      return { changed: true, reason: "Email updated — no confirmation code was asked." };
    }
    const attemptStart = new Date();
    const found = await otpProvider({ inbox: "forward", address: domainMail, after: attemptStart, purpose: "email-change" });
    onLog("OTP for the new mail found — entering it …");
    if (codeInput.kind === "single") {
      await codeInput.el.fill(found.code);
    } else {
      const digits = found.code.split("");
      const n = await codeInput.els.count();
      for (let i = 0; i < Math.min(n, digits.length); i++) {
        await codeInput.els.nth(i).fill(digits[i]);
      }
    }
    const confirmed = await clickButtonMatching(page, /confirm|verify|continue|save|submit/i);
    if (!confirmed) await page.keyboard.press("Enter").catch(() => {});
    await sleep(4000);
    return { changed: true, reason: "Email changed and confirmed with the forwarded OTP." };
  } catch (err) {
    if (isStoppedError(err)) throw err;
    return { changed: false, reason: "Email change failed: " + err.message };
  }
}

/**
 * Create ONE account. Returns a result row (see results.js):
 *   { gmail, domainMail, createdAt, accessedAt, status, error, vpnLocation }
 * `opts`:
 *   gmail          — the ONE Gmail to create with
 *   domainMail     — the muse mail to switch the account to
 *   vpn            — VpnController (or null: creation still runs, but
 *                    a waitlist cannot be bypassed)
 *   vpnLocations   — location list (from vpn.locations())
 *   preferredLocation — the batch's working location, tried first
 *   failedLocations — the run's shared Set of city ids that already
 *                    failed (never re-tried in this run)
 *   otpProvider    — async ({ inbox, address, after, purpose }) => { code }
 *   onLog          — (msg) progress lines (no OTP values, ever)
 *   isStopped      — () => true when the Stop button was pressed
 * Throws on hard failure (signup failed, waitlist unbeatable, stopped).
 * The email-change step never throws — it degrades to
 * "created_needs_email_change".
 */
async function createAccount(opts) {
  const {
    gmail,
    domainMail,
    vpn,
    vpnLocations,
    preferredLocation,
    failedLocations,
    otpProvider,
    onLog,
    isStopped,
  } = opts || {};
  const log = (msg) => {
    if (onLog) onLog(msg);
    else console.log("[create] " + msg);
  };
  if (!gmail) throw new Error("No creation Gmail given.");
  if (!domainMail) throw new Error("No domain mail given.");
  if (typeof otpProvider !== "function") throw new Error("No OTP provider given.");

  const { chromium } = require("playwright");
  let browser = null;
  let createdAt = null;
  let accessedAt = null;
  let workingLocation = null;
  try {
    // VPN OFF for the signup itself (Hanzla's method).
    if (vpn) {
      await vpn.disconnect().catch(() => {});
      log("VPN off — starting signup with VPN off.");
    }
    browser = await chromium.launch(launchOptions());
    const context = await browser.newContext();
    const page = await context.newPage();

    log("Opening " + MUSE_BASE_URL + " …");
    try {
      await page.goto(MUSE_BASE_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
    } catch (err) {
      throw new Error("Could not load muse.ai: " + err.message);
    }
    await sleep(3000);
    let snap = await pageSnapshot(page);
    log("Loaded: " + snap.url);

    // If a "Log in" entry button exists, open the login form first.
    let emailInput = await findEmailInput(page);
    if (!emailInput) {
      const clicked = await clickButtonMatching(page, /log ?in|sign ?in|continue with email/i);
      if (clicked) {
        log("Opened login form (" + clicked + ").");
        await sleep(2000);
        emailInput = await findEmailInput(page);
      }
    }
    if (!emailInput) {
      const inv = await pageInventory(page);
      throw new Error(
        "Signup form not found on this page (url: " + snap.url + "). " +
          "Inputs: " + JSON.stringify(inv.inputs) + ". " +
          "Buttons: " + JSON.stringify(inv.buttons) + ". " +
          "Page text: " + (snap.text || "").slice(0, 300)
      );
    }

    log("Entering Gmail …");
    await emailInput.fill(gmail);
    const submitted = await clickButtonMatching(page, /continue|next|log ?in|send( a)? code|get code/i);
    if (!submitted) {
      await emailInput.press("Enter").catch(() => {});
      log("Pressed Enter on the email field.");
    } else {
      log("Submitted email (" + submitted + ").");
    }
    await sleep(3000);
    if (isStopped && isStopped()) throw stoppedError();

    // The code entry must appear now. If the chat loads instead, this
    // Gmail already has an account and is logged in — that is not a
    // new account, so stop here rather than record a wrong createdAt.
    snap = await pageSnapshot(page);
    const alreadyIn = classifyCreationPage(snap);
    if (alreadyIn.state === "alive") {
      throw new Error("This Gmail is already logged in to an existing account — use a fresh signup, not a login.");
    }

    const codeInput = await findCodeInput(page);
    if (!codeInput) {
      const inv = await pageInventory(page);
      throw new Error(
        "Code entry not found after submitting the email (url: " + snap.url + "). " +
          "Inputs: " + JSON.stringify(inv.inputs) + ". " +
          "Buttons: " + JSON.stringify(inv.buttons) + ". " +
          "Page text: " + (snap.text || "").slice(0, 300)
      );
    }

    // Poll for the signup code (only codes newer than now).
    const attemptStart = new Date();
    const found = await otpProvider({ inbox: "creator", address: gmail, after: attemptStart, purpose: "signup" });
    log("OTP found — entering it …");
    const otpSubmittedAt = new Date();
    if (codeInput.kind === "single") {
      await codeInput.el.fill(found.code);
    } else {
      const digits = found.code.split("");
      const n = await codeInput.els.count();
      for (let i = 0; i < Math.min(n, digits.length); i++) {
        await codeInput.els.nth(i).fill(digits[i]);
      }
    }
    const confirmed = await clickButtonMatching(page, /confirm|verify|continue|log ?in|submit/i);
    if (confirmed) log("Submitted code (" + confirmed + ").");
    else await page.keyboard.press("Enter").catch(() => {});
    await sleep(5000);
    if (isStopped && isStopped()) throw stoppedError();

    // Did the code go through? The code form must be gone.
    snap = await pageSnapshot(page);
    const codeStillThere = await findCodeInput(page);
    if (codeStillThere) {
      throw new Error("The signup code was not accepted — the code form is still showing (url: " + snap.url + ").");
    }
    // The account now exists: the code was accepted.
    createdAt = otpSubmittedAt.toISOString();
    log("Signup code accepted — account created at " + createdAt + ".");

    // What does the page show now? Chat = done, no VPN needed.
    // Waitlist / verification = VPN bypass (below).
    let state = classifyCreationPage(snap);
    log("After signup: " + state.state + " — " + state.reason);
    if (state.state === "alive") {
      accessedAt = new Date().toISOString();
    } else if (state.state === "waitlist" || state.state === "needs_verification") {
      if (!vpn) {
        throw new Error("Waitlist is showing but no VPN is configured — add Surfshark .ovpn files to config/ovpn/.");
      }
      const locations = vpnLocations || vpn.locations();
      if (!locations.length) {
        throw new Error("Waitlist is showing but no .ovpn files were found for the selected countries in config/ovpn/.");
      }
      workingLocation = await bypassWaitlist({
        page,
        vpn,
        locations,
        preferred: preferredLocation,
        failedLocations,
        onLog: log,
        isStopped,
      });
      accessedAt = new Date().toISOString();
      log("Past the waitlist on " + workingLocation.id + " — chat loads.");
    } else if (state.state === "banned") {
      throw new Error("This account looks banned right after signup: " + state.reason);
    } else if (state.state === "identity_verification") {
      throw new Error("Identity verification needed — Hanzla must do this himself, never via codes in chat.");
    } else {
      throw new Error("Signup did not reach the chat or the waitlist. Final state: " + state.state + " — " + state.reason + " URL: " + snap.url);
    }

    // Step 2: switch the account's email to the domain mail.
    const change = await changeEmail({
      page,
      domainMail,
      otpProvider,
      onLog: log,
      isStopped,
    });
    if (change.changed) {
      log("Email changed: " + change.reason);
      return {
        gmail,
        domainMail,
        createdAt,
        accessedAt,
        status: "created",
        error: "",
        vpnLocation: workingLocation ? workingLocation.id : "",
      };
    }
    log("Email change did not happen: " + change.reason);
    return {
      gmail,
      domainMail,
      createdAt,
      accessedAt,
      status: "created_needs_email_change",
      error: change.reason,
      vpnLocation: workingLocation ? workingLocation.id : "",
    };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

module.exports = {
  createAccount,
  bypassWaitlist,
  changeEmail,
  trimToAccess,
  classifyCreationPage,
  isStoppedError,
  sleepInterruptible,
  MUSE_BASE_URL,
  OTP_POLL_MAX_MS,
};
