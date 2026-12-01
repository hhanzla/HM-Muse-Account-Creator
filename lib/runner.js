/**
 * runner.js — the batch run: state, gaps, OTP provider, Stop.
 * ==========================================================
 * One run = every mail in email.txt (one per line), one at a time,
 * in order: create an account on that mail, record the result, then
 * wait the batch's gap before the next one. Each account is created
 * with a DIFFERENT Gmail variant (one per account, in order, from
 * gmail-variants.txt — dot- and plus-trick spellings of the creation
 * Gmail, all landing in the one hanzlahorror inbox), then its email
 * is changed to the target muse-mail. The run is idempotent:
 * mails that already have a "created" row in data/results.json are
 * skipped, and variants that already have a "created" or
 * "created_needs_email_change" row are never reused, so a re-run
 * only attempts the mails still missing, with fresh variants. When
 * the variants run out, the run stops with a clear log line instead
 * of failing silently.
 * The gap is set on the webpage ("Gap after each account",
 * seconds, 0 = no gap, the default) — the .env CREATE_GAP_MIN/MAX_MS
 * values are only the fallback when the batch sends no gap.
 * The batch remembers the US location that worked and tries it first
 * for the next account (one working location yields 10–20 accounts).
 * The VPN tunnel stays up across the batch and is disconnected only
 * when the run ends or is stopped.
 *
 * OTP provider: for each code the engine needs, the runner tries the
 * Gmail auto-fetch first (when the relevant Gmail is connected on the
 * webpage — the creation Gmail for signup OTPs, the OTP inbox
 * hazzimasood@gmail.com for email-change OTPs, where the muse-mails
 * forward); otherwise it asks the webpage — a manual OTP box appears,
 * Hanzla types the code, POST /api/otp resolves it. Every wait is
 * visible in the log with attempts + time left, and the Stop button
 * ends any wait within ~1s.
 *
 * OTP values are never stored in the log — only "OTP found" lines.
 */
"use strict";

const creator = require("./creator");
const gmailLib = require("./gmail");
const otpLib = require("./otp");
const resultsLib = require("./results");
const emailListLib = require("./emaillist");
const gmailVariantsLib = require("./gmailvariants");
const { VpnController, parseCountryList, readLocations, groupByCountry, COUNTRY_NAMES, DEFAULT_COUNTRIES } = require("./vpn");

const CREATE_GAP_MIN_MS = parseInt(process.env.CREATE_GAP_MIN_MS || "120000", 10);
const CREATE_GAP_MAX_MS = parseInt(process.env.CREATE_GAP_MAX_MS || "300000", 10);
const MANUAL_OTP_TIMEOUT_MS = parseInt(process.env.MANUAL_OTP_TIMEOUT_MS || "300000", 10);
const OTP_POLL_MAX_MS = parseInt(process.env.OTP_POLL_MAX_MS || "120000", 10);
const MAX_LOG_LINES = 1000; // a whole 10-account run stays visible on the webpage (was 200 — early lines vanished)

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function randomGapMs(min, max) {
  const lo = Math.max(0, min);
  const hi = Math.max(lo, max);
  return Math.round(lo + Math.random() * (hi - lo));
}

class Runner {
  constructor({ createFn, vpnFactory } = {}) {
    this._createFn = createFn || creator.createAccount;
    this._vpnFactory = vpnFactory || ((opts) => new VpnController(opts));
    this.running = false;
    this.stopped = false;
    this.current = null; // { index, total, gmail, step }
    this.logLines = []; // [{ t, msg }]
    this.workingLocation = null;
    this.failedLocations = new Set(); // city ids that failed in this run — never re-tried
    this.countries = null; // country codes for the current run (null = default list)
    this.pendingOtp = null; // { id, address, purpose, resolve, reject, deadlineMs }
    this.headed = false; // show the browser window this run (checkbox or CREATOR_HEADED=1)
    this._vpn = null;
    this._runPromise = null;
  }

  /** The .ovpn folder (OVPN_DIR or config/ovpn). */
  ovpnDir() {
    return process.env.OVPN_DIR || require("path").join(__dirname, "..", "config", "ovpn");
  }

  /** The ONE Gmail every account is created with (CREATOR_GMAIL in .env, default hanzlahorror@gmail.com). */
  creatorGmail() {
    return process.env.CREATOR_GMAIL || "hanzlahorror@gmail.com";
  }

  /** Countries this run (or the next one) uses, in priority order. */
  selectedCountries() {
    return this.countries || parseCountryList(process.env.VPN_COUNTRIES);
  }

  /**
   * Available locations on disk, grouped by country (for the webpage).
   * All seven Muse-available countries are listed, in priority order,
   * even when a country has no .ovpn files yet (count 0 — the
   * webpage shows it disabled).
   */
  vpnCountrySummary() {
    const all = readLocations(this.ovpnDir(), DEFAULT_COUNTRIES);
    const counts = new Map(groupByCountry(all).map((g) => [g.code, g.count]));
    return DEFAULT_COUNTRIES.map((code) => ({
      code,
      name: COUNTRY_NAMES[code] || code.toUpperCase(),
      count: counts.get(code) || 0,
    }));
  }

  log(msg) {
    const line = { t: new Date().toISOString(), msg: String(msg) };
    this.logLines.push(line);
    if (this.logLines.length > MAX_LOG_LINES) this.logLines.shift();
    console.log("[creator] " + msg);
  }

  isStopped() {
    return this.stopped;
  }

  /**
   * The OTP provider the engine calls. `inbox` is "creator" (the
   * creation Gmail — hanzlahorror@gmail.com; signup OTPs arrive in
   * its own inbox) or "otp" (the OTP inbox — hazzimasood@gmail.com,
   * where the muse-mails forward, so email-change confirmation OTPs
   * land there). Auto-fetch when that inbox is connected; otherwise
   * wait for a code typed on the webpage (pendingOtp). Throws on
   * stop/timeout.
   */
  async otpProvider({ inbox, address, after, purpose }) {
    if (this.isStopped()) {
      const err = new Error("Stopped.");
      err.code = "STOPPED";
      throw err;
    }
    if (gmailLib.isConnected(inbox)) {
      this.log("Fetching OTP from Gmail (" + inbox + ") …");
      return otpLib.waitForOtp(
        (a) => gmailLib.findLatestOtp({ which: inbox, address, after: a }),
        after,
        {
          onLog: (m) => this.log(m),
          isStopped: () => this.isStopped(),
          maxMs: OTP_POLL_MAX_MS,
        }
      );
    }
    // Manual fallback: the webpage shows an OTP box.
    this.log("Gmail (" + inbox + ") is not connected — waiting for the code to be typed on the webpage (" + purpose + ", " + address + ").");
    return this._waitForManualOtp({ address, purpose });
  }

  _waitForManualOtp({ address, purpose }) {
    if (this.pendingOtp) {
      throw new Error("An OTP is already being waited for — answer it on the webpage first.");
    }
    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).slice(2, 10);
      const deadlineMs = Date.now() + MANUAL_OTP_TIMEOUT_MS;
      const timer = setTimeout(() => {
        if (this.pendingOtp && this.pendingOtp.id === id) {
          this.pendingOtp = null;
          reject(new Error("No OTP was typed within " + Math.ceil(MANUAL_OTP_TIMEOUT_MS / 1000) + "s."));
        }
      }, MANUAL_OTP_TIMEOUT_MS);
      this.pendingOtp = {
        id,
        address,
        purpose,
        deadlineMs,
        resolve: (code) => {
          clearTimeout(timer);
          this.pendingOtp = null;
          resolve({ code });
        },
        reject: (err) => {
          clearTimeout(timer);
          this.pendingOtp = null;
          reject(err);
        },
      };
    });
  }

  /** Resolve the pending manual OTP with the code typed on the webpage. Returns false when there is none. */
  provideManualOtp(code) {
    const pending = this.pendingOtp;
    if (!pending) return false;
    const clean = String(code || "").trim();
    if (!/^\d{6}$/.test(clean)) return "bad-code";
    pending.resolve(clean);
    return true;
  }

  /** Cancel a pending manual OTP wait (e.g. when stopping). */
  _cancelPendingOtp() {
    if (this.pendingOtp) {
      const err = new Error("Stopped.");
      err.code = "STOPPED";
      this.pendingOtp.reject(err);
    }
  }

  async _makeVpn() {
    const ovpnDir = this.ovpnDir();
    const countries = this.selectedCountries();
    const vpn = this._vpnFactory({
      ovpnDir,
      user: process.env.SURFSHARK_USER || "",
      pass: process.env.SURFSHARK_PASS || "",
      // Stream the openvpn process output live into the run log
      // (2026-12-01: "sare logs print").
      onLog: (m) => this.log(m),
    });
    const locations = vpn.locations(countries);
    if (!locations.length) {
      this.log("WARNING: no .ovpn files found for " + countries.join(", ").toUpperCase() + " in " + ovpnDir + " — a waitlist cannot be bypassed until you add them.");
      return { vpn: null, locations: [] };
    }
    const byCountry = groupByCountry(locations)
      .map((g) => g.name + " " + g.count)
      .join(", ");
    this.log("VPN: " + locations.length + " location(s) ready — " + byCountry + ".");
    return { vpn, locations };
  }

  /**
   * Start a batch. `emails` is the mail list from email.txt (the
   * server reads the file and passes it in) — the TARGET mails: each
   * account is created with the creation Gmail (CREATOR_GMAIL) and
   * then its email is changed to the next mail in this list.
   * `countries` (optional) is the list of country codes this run may
   * use, in priority order (US first by default). `gapMinMs`/`gapMaxMs`
   * (optional) override the gap for this run in milliseconds — 0/0
   * means no gap at all; omitted means the .env CREATE_GAP_MIN/MAX_MS
   * values. `headed` (optional) shows the browser window in slow
   * motion; it is on when true OR CREATOR_HEADED=1 in .env.
   * Fire-and-forget: the server calls this without awaiting; progress
   * lives in getStatus(). Returns false when a run is already going
   * or the mail list is empty.
   */
  start({ emails, countries, gapMinMs, gapMaxMs, headed }) {
    if (this.running) return false;
    if (!Array.isArray(emails) || !emails.length) return false;
    this.running = true;
    this.stopped = false;
    this.workingLocation = null;
    this.failedLocations = new Set();
    this.countries = countries && countries.length ? parseCountryList(countries) : null;
    // Headed (visible browser): the form checkbox OR the .env
    // CREATOR_HEADED=1 fallback — either one opts in.
    this.headed = headed === true || creator.isHeadedEnv();
    // Per-batch gap override (ms). Undefined = fall back to the .env
    // CREATE_GAP_MIN/MAX_MS values. 0/0 = no gap at all.
    this.gapMinMs = gapMinMs;
    this.gapMaxMs = gapMaxMs;
    this._runPromise = this._run({ emails }).finally(() => {
      this.running = false;
      this.current = null;
    });
    return true;
  }

  async _run({ emails }) {
    // Idempotent re-runs: a mail that already has a "created" row in
    // results.json is skipped — only the mails still missing are
    // attempted. (A mail that failed before is re-tried: its row
    // says failed, not created.)
    const created = new Set(
      resultsLib.loadResults()
        .filter((r) => r.status === "created")
        .map((r) => String(r.gmail || "").toLowerCase())
    );
    const skipped = emails.filter((m) => created.has(String(m).toLowerCase()));
    const todo = emails.filter((m) => !created.has(String(m).toLowerCase()));
    const total = todo.length;
    // One Gmail variant per account, in list order, never reused:
    // a variant is spent when it already has a "created" or
    // "created_needs_email_change" row (its signupGmail). A missing
    // or broken variants file ends the run before any browser opens
    // (the server also validates it at /api/start).
    let variants;
    try {
      const used = new Set(this._usedVariants());
      variants = gmailVariantsLib.readGmailVariants().filter((v) => !used.has(v.toLowerCase()));
    } catch (err) {
      this.log("Cannot start — " + err.message);
      this.log("Run finished.");
      return;
    }
    let variantIndex = 0;
    const summary = []; // one row per attempted account, for the end-of-run summary
    this.log(
      "Run started — " + total + " mail(s) from email.txt" +
        (skipped.length ? " (" + skipped.length + " already created — skipping)" : "") +
        " (creating with one Gmail variant per account; " + variants.length + " variant(s) unused)."
    );
    if (skipped.length) {
      for (const mail of skipped) this.log("Skipping " + mail + " — already created.");
    }
    const { vpn, locations } = await this._makeVpn();
    this._vpn = vpn;
    try {
      for (let i = 0; i < total; i++) {
        const domainMail = todo[i];
        if (this.isStopped()) {
          this.log("Stopped before account " + (i + 1) + ".");
          break;
        }
        // Next unused Gmail variant, in order. When the list runs
        // out, stop the run with a clear line — the remaining mails
        // are not attempted (no rows), and a re-run with a refilled
        // list picks them up.
        const gmail = variants[variantIndex++];
        if (!gmail) {
          this.log(
            "gmail variants exhausted — " + (total - i) + " mail(s) left without a variant (" +
              todo.slice(i).join(", ") + "). Add more variants to gmail-variants.txt and re-run."
          );
          break;
        }
        this.current = { index: i + 1, total, gmail: domainMail, step: "creating" };
        this.log("— Account " + (i + 1) + "/" + total + " (" + domainMail + ", created with " + gmail + ") —");
        let row;
        try {
          row = await this._createFn({
            gmail,
            domainMail,
            vpn,
            vpnLocations: locations,
            preferredLocation: this.workingLocation,
            failedLocations: this.failedLocations,
            otpProvider: (args) => this.otpProvider(args),
            onLog: (m) => this.log(m),
            isStopped: () => this.isStopped(),
            headed: this.headed,
          });
          if (row.vpnLocation) {
            const found = locations.find((l) => l.id === row.vpnLocation);
            if (found) this.workingLocation = found;
          }
          // The working city failed later in this account's bypass:
          // drop it so the next account does not try it again.
          if (this.workingLocation && this.failedLocations.has(this.workingLocation.id)) {
            this.log("Working location " + this.workingLocation.id + " failed — dropping it for the rest of the run.");
            this.workingLocation = null;
          }
        } catch (err) {
          if (creator.isStoppedError(err) || (err && err.code === "STOPPED")) {
            this.log("Stopped during account " + (i + 1) + ".");
            const stoppedRow = {
              gmail: domainMail,
              domainMail,
              signupGmail: gmail,
              createdAt: null,
              accessedAt: null,
              status: "stopped",
              error: "Stopped by admin.",
              vpnLocation: "",
            };
            resultsLib.appendResult(stoppedRow);
            summary.push(stoppedRow);
            break;
          }
          this.log("FAILED account " + (i + 1) + "/" + total + ": " + err.message);
          row = {
            gmail: domainMail,
            domainMail,
            signupGmail: gmail,
            createdAt: null,
            accessedAt: null,
            status: "failed",
            error: String(err.message || err).slice(0, 300),
            vpnLocation: "",
          };
        }
        resultsLib.appendResult(row);
        summary.push(row);
        this.log(
          "Result account " + (i + 1) + "/" + total + ": " + row.status +
            (row.createdAt ? " (created " + row.createdAt + ")" : "") +
            (row.error ? " — " + row.error : "")
        );
        // Gap before the next account. No gap after the last account.
        // 0 = no gap: the next account starts straight away. A Stop
        // during the gap ends the run.
        if (i < total - 1 && !this.isStopped()) {
          const gapMin = this.gapMinMs ?? CREATE_GAP_MIN_MS;
          const gapMax = this.gapMaxMs ?? CREATE_GAP_MAX_MS;
          const gap = randomGapMs(gapMin, gapMax);
          if (gap > 0) {
            this.log("Waiting " + Math.round(gap / 1000) + "s before the next account …");
            const waited = await creator.sleepInterruptible(gap, () => this.isStopped());
            if (!waited) {
              this.log("Stopped during the gap.");
              break;
            }
          } else {
            this.log("No gap — moving straight to the next account.");
          }
        }
      }
    } finally {
      if (this._vpn) {
        await this._vpn.disconnect().catch(() => {});
        this._vpn = null;
        this.log("VPN disconnected.");
      }
      // End-of-run summary (2026-12-01: "sare logs print") — every
      // account's outcome plus the totals, so the terminal shows the
      // whole run at a glance instead of only the last account.
      if (summary.length || skipped.length) {
        const createdCount = summary.filter((r) => r.status === "created").length;
        const needsChange = summary.filter((r) => r.status === "created_needs_email_change").length;
        const failed = summary.filter((r) => r.status === "failed").length;
        const stopped = summary.filter((r) => r.status === "stopped").length;
        this.log("— Run summary —");
        summary.forEach((r, idx) => {
          const reason = r.error ? " — " + String(r.error).slice(0, 120) : "";
          this.log("Account " + (idx + 1) + "/" + summary.length + ": " + r.status + reason);
        });
        this.log(
          "Total: " + createdCount + " created" +
            (needsChange ? ", " + needsChange + " created — email change pending" : "") +
            ", " + failed + " failed" +
            (stopped ? ", " + stopped + " stopped" : "") +
            (skipped.length ? ", " + skipped.length + " skipped (already created)" : "") + "."
        );
      }
      this.log("Run finished.");
    }
  }

  /**
   * Drop the VPN tunnel right now (the Ctrl+C handler in server.js).
   * Safe when no tunnel is up; the run's own finally also
   * disconnects, which is a no-op afterwards.
   */
  async disconnectVpn() {
    if (!this._vpn) return;
    await this._vpn.disconnect().catch(() => {});
    this._vpn = null;
  }

  /** Stop the run: the engine stops at its next check (~1s), the gap ends, the browser closes, the VPN drops. */
  async stop() {
    if (!this.running) return false;
    this.stopped = true;
    this._cancelPendingOtp();
    if (this._runPromise) await this._runPromise.catch(() => {});
    return true;
  }

  /**
   * The email.txt list as the dashboard shows it: how many mails
   * the file holds, how many already have a "created" row (skipped
   * on a re-run), and how many are still to do. Never throws — a
   * missing/empty file reports { available: false, error } so the
   * dashboard can say so instead of breaking /api/status.
   */
  emailListStatus() {
    try {
      const emails = emailListLib.readEmailList();
      const created = new Set(
        resultsLib.loadResults()
          .filter((r) => r.status === "created")
          .map((r) => String(r.gmail || "").toLowerCase())
      );
      const done = emails.filter((m) => created.has(m)).length;
      return { available: true, total: emails.length, created: done, remaining: emails.length - done, error: "" };
    } catch (err) {
      return { available: false, total: 0, created: 0, remaining: 0, error: err.message };
    }
  }

  /**
   * The gmail-variants.txt list as the dashboard shows it: how many
   * variants the file holds, how many are already used (a "created"
   * or "created_needs_email_change" row carries their signupGmail),
   * and how many are still free. Never throws — a missing/empty file
   * reports { available: false, error } so the dashboard can say so
   * instead of breaking /api/status.
   */
  variantListStatus() {
    try {
      const variants = gmailVariantsLib.readGmailVariants();
      const used = new Set(this._usedVariants());
      const unused = variants.filter((v) => !used.has(v.toLowerCase())).length;
      return { available: true, total: variants.length, used: variants.length - unused, remaining: unused, error: "" };
    } catch (err) {
      return { available: false, total: 0, used: 0, remaining: 0, error: err.message };
    }
  }

  /**
   * The Gmail variants already spent: every signupGmail on a
   * "created" or "created_needs_email_change" row, plus the gmail
   * on a "created_needs_email_change" row (that account still sits
   * on its variant). Lowercased, for comparison with the list.
   */
  _usedVariants() {
    const used = [];
    for (const r of resultsLib.loadResults()) {
      if (r.status !== "created" && r.status !== "created_needs_email_change") continue;
      if (r.signupGmail) used.push(String(r.signupGmail).toLowerCase());
      if (r.status === "created_needs_email_change" && r.gmail) used.push(String(r.gmail).toLowerCase());
    }
    return used;
  }

  getStatus() {
    const results = resultsLib.loadResults();
    return {
      running: this.running,
      stopped: this.stopped,
      current: this.current,
      log: this.logLines.slice(-MAX_LOG_LINES), // the full retained log — never just the last 80 (2026-12-01: "sare logs print")
      resultsCount: results.length,
      createdCount: results.filter((r) => r.status === "created").length,
      workingLocation: this.workingLocation ? this.workingLocation.id : null,
      failedLocations: [...this.failedLocations],
      selectedCountries: this.selectedCountries(),
      vpnCountries: this.vpnCountrySummary(),
      pendingOtp: this.pendingOtp
        ? { address: this.pendingOtp.address, purpose: this.pendingOtp.purpose, deadlineMs: this.pendingOtp.deadlineMs }
        : null,
      gmailConnected: { creator: gmailLib.isConnected("creator"), otp: gmailLib.isConnected("otp") },
      // The creation Gmail (.env CREATOR_GMAIL) and the OTP inbox
      // (.env FORWARD_GMAIL); the connected inboxes are what are
      // actually read — see the Gmail cards in the dashboard.
      creatorGmail: this.creatorGmail(),
      otpInbox: process.env.FORWARD_GMAIL || "",
      emailList: this.emailListStatus(),
      gmailVariants: this.variantListStatus(),
      headed: Boolean(this.headed),
      results,
    };
  }
}

module.exports = { Runner, randomGapMs, CREATE_GAP_MIN_MS, CREATE_GAP_MAX_MS, MANUAL_OTP_TIMEOUT_MS, OTP_POLL_MAX_MS };
