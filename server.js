/**
 * server.js — local control webpage for the account creator.
 * ===========================================================
 * Runs ONLY on this laptop (127.0.0.1, default port 8787). No login:
 * localhost is the barrier, like the HM B1NS panel's local mode.
 * Open http://127.0.0.1:8787 in the browser, enter how many accounts
 * to create, press Start, watch the log. Stop ends the run.
 *
 * API:
 *   GET  /                        — the control page
 *   GET  /api/status              — run state + log + Gmail/VPN status
 *   GET  /api/mails/next?count=N  — the next unused muse mails
 *   POST /api/start { gmail, mails[], countries[], gapMinSec, gapMaxSec, headed } — start a batch (202)
 *   POST /api/stop                — stop the run
 *   POST /api/otp { code }        — type a code by hand (manual fallback)
 *   GET  /api/results             — data/results.json rows
 *   GET  /api/auth/gmail?which=creator|forward — start Gmail OAuth
 *   GET  /api/auth/gmail/callback — Google redirects back here
 *
 * Nothing here talks to the panel or Firestore — the creator writes
 * only data/results.json, for import into the panel later.
 *
 * Run:  node server.js
 */
require("./env");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const { Runner, CREATE_GAP_MIN_MS, CREATE_GAP_MAX_MS } = require("./lib/runner");
const gmailLib = require("./lib/gmail");
const resultsLib = require("./lib/results");
const { parseCountryList, readLocations } = require("./lib/vpn");

const PORT = parseInt(process.env.CREATOR_PORT || "8787", 10);
const HOST = process.env.CREATOR_HOST || "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 64 * 1024;

const runner = new Runner();

const GMAIL_CALLBACK_PATH = "/api/auth/gmail/callback";
const GMAIL_STATE_TTL_MS = 10 * 60 * 1000;
const gmailAuthStates = new Map(); // token -> expiry timestamp (ms)

function redirectUri(req) {
  return `http://${req.headers.host}${GMAIL_CALLBACK_PATH}`;
}

function newGmailState() {
  const state = crypto.randomBytes(24).toString("hex");
  gmailAuthStates.set(state, Date.now() + GMAIL_STATE_TTL_MS);
  return state;
}

function consumeGmailState(state) {
  const expiry = gmailAuthStates.get(String(state || ""));
  if (!expiry) return false;
  gmailAuthStates.delete(String(state || ""));
  return expiry > Date.now();
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || "").trim());
}

const MAX_GAP_SEC = 3600; // 1h — a longer gap is never useful

/**
 * Parse one gap field from the batch form (seconds). Returns null
 * when the field was not sent (the caller wants the .env fallback),
 * { seconds } when valid, or { error } when invalid.
 */
function parseGapSec(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 0) {
    return { error: "Gap must be a whole number of seconds, 0 or more." };
  }
  return { seconds: Math.min(n, MAX_GAP_SEC) };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/") {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (req.method === "GET" && pathname === "/api/status") {
      sendJson(res, 200, runner.getStatus());
      return;
    }

    if (req.method === "GET" && pathname === "/api/results") {
      sendJson(res, 200, { results: resultsLib.loadResults() });
      return;
    }

    // The next unused muse mails, for prefilling the webpage.
    if (req.method === "GET" && pathname === "/api/mails/next") {
      const count = Math.max(1, Math.min(100, parseInt(url.searchParams.get("count") || "10", 10) || 10));
      const mails = resultsLib.nextUnusedMails({
        mails: resultsLib.loadMailList(),
        results: resultsLib.loadResults(),
        count,
      });
      sendJson(res, 200, { mails, count: mails.length });
      return;
    }

    if (req.method === "POST" && pathname === "/api/start") {
      if (runner.running) {
        sendJson(res, 409, { error: "A run is already going. Stop it first." });
        return;
      }
      const body = await readBody(req);
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        sendJson(res, 400, { error: "Invalid JSON body." });
        return;
      }
      const gmail = String((data && data.gmail) || process.env.CREATOR_GMAIL || "").trim().toLowerCase();
      if (!isEmail(gmail)) {
        sendJson(res, 400, { error: "Enter the creation Gmail (CREATOR_GMAIL in .env, or in the form)." });
        return;
      }
      const mails = [...new Set((Array.isArray(data && data.mails) ? data.mails : []).map((m) => String(m).trim().toLowerCase()).filter(Boolean))];
      if (!mails.length) {
        sendJson(res, 400, { error: "Enter at least one domain mail to create." });
        return;
      }
      // VPN countries for this run (US first by default). The list is
      // the countries where Muse is available — see VPN_COUNTRIES.
      const countries = parseCountryList(data && data.countries);
      if (!countries.length) {
        sendJson(res, 400, { error: "Pick at least one VPN country." });
        return;
      }
      const ovpnDir = process.env.OVPN_DIR || path.join(__dirname, "config", "ovpn");
      if (!readLocations(ovpnDir, countries).length) {
        sendJson(res, 400, { error: "No .ovpn files found for " + countries.join(", ").toUpperCase() + " — add Surfshark configs for those countries to config/ovpn/ first." });
        return;
      }
      const bad = mails.filter((m) => !isEmail(m));
      if (bad.length) {
        sendJson(res, 400, { error: "Not valid email addresses: " + bad.join(", ") });
        return;
      }
      // Refuse mails that are already created (results.json is the record).
      const done = new Set(
        resultsLib.loadResults()
          .filter((r) => r.status === "created" || r.status === "created_needs_email_change")
          .map((r) => String(r.domainMail || "").toLowerCase())
      );
      const already = mails.filter((m) => done.has(m));
      if (already.length) {
        sendJson(res, 400, { error: "Already created — pick fresh mails: " + already.join(", ") });
        return;
      }
      // Refuse the 10 sale accounts — they already have Muse accounts
      // and must never be creation targets (2026-12-01: muse14 was
      // offered in a batch because it had no results row).
      const sale = mails.filter((m) => resultsLib.isSaleAccount(m));
      if (sale.length) {
        sendJson(res, 400, { error: "Sale accounts — they already have Muse accounts, pick fresh mails instead: " + sale.join(", ") });
        return;
      }
      // Gap after each account (seconds, from the form). 0/0 = no gap.
      // A missing field falls back to the .env CREATE_GAP values.
      const gapMin = parseGapSec(data && data.gapMinSec);
      const gapMax = parseGapSec(data && data.gapMaxSec);
      if ((gapMin && gapMin.error) || (gapMax && gapMax.error)) {
        sendJson(res, 400, { error: (gapMin && gapMin.error) || (gapMax && gapMax.error) });
        return;
      }
      const gapMinMs = gapMin ? gapMin.seconds * 1000 : CREATE_GAP_MIN_MS;
      const gapMaxMs = gapMax ? gapMax.seconds * 1000 : CREATE_GAP_MAX_MS;
      if (gapMaxMs < gapMinMs) {
        sendJson(res, 400, { error: "The max gap must be at least the min gap." });
        return;
      }
      runner.start({ mails, gmail, countries, gapMinMs, gapMaxMs, headed: data && data.headed === true });
      sendJson(res, 202, { ok: true, started: true, total: mails.length, gmail, countries, headed: runner.headed });
      return;
    }

    if (req.method === "POST" && pathname === "/api/stop") {
      const stopped = await runner.stop();
      sendJson(res, 200, { ok: true, stopped });
      return;
    }

    // Type a code by hand when Gmail auto-fetch is not set up.
    if (req.method === "POST" && pathname === "/api/otp") {
      const body = await readBody(req);
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        sendJson(res, 400, { error: "Invalid JSON body." });
        return;
      }
      const result = runner.provideManualOtp(data && data.code);
      if (result === "bad-code") {
        sendJson(res, 400, { error: "Enter the 6-digit code." });
        return;
      }
      if (!result) {
        sendJson(res, 409, { error: "No OTP is being waited for right now." });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // Start Gmail OAuth for one inbox ("creator" or "forward").
    if (req.method === "GET" && pathname === "/api/auth/gmail") {
      const which = url.searchParams.get("which") || "creator";
      if (which !== "creator" && which !== "forward") {
        sendJson(res, 400, { error: "which must be creator or forward." });
        return;
      }
      try {
        const auth = gmailLib.authUrl({ which, redirectUri: redirectUri(req), state: newGmailState() });
        res.writeHead(302, { Location: auth });
        res.end();
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // Google redirects back here with ?code=…&state=creator:<token> —
    // exchange the code, save the token for that inbox, go back.
    if (req.method === "GET" && pathname === GMAIL_CALLBACK_PATH) {
      const redirectBack = (result) => {
        res.writeHead(302, { Location: "/?gmail=" + result });
        res.end();
      };
      if (url.searchParams.get("error")) {
        redirectBack("denied");
        return;
      }
      const code = url.searchParams.get("code") || "";
      const state = url.searchParams.get("state") || "";
      const sep = state.indexOf(":");
      const which = sep > 0 ? state.slice(0, sep) : "";
      const token = sep > 0 ? state.slice(sep + 1) : "";
      if (!code || (which !== "creator" && which !== "forward") || !consumeGmailState(token)) {
        redirectBack("bad_state");
        return;
      }
      try {
        await gmailLib.exchangeCode({ redirectUri: redirectUri(req), code, which });
        console.log("Gmail connected for '" + which + "' — token saved in config/ (laptop only).");
        redirectBack("connected_" + which);
      } catch (err) {
        console.error("Gmail connect failed:", err.message);
        redirectBack("failed");
      }
      return;
    }

    sendJson(res, 404, { error: "Not found." });
  } catch (err) {
    console.error("Creator error:", err.message);
    sendJson(res, 500, { error: "Server error." });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`🛠️  HM Muse Account Creator: http://${HOST}:${PORT}`);
    console.log(`📧 Creation Gmail: ${process.env.CREATOR_GMAIL || "(not set — fill CREATOR_GMAIL in .env)"}`);
    console.log(`📁 Results: data/results.json (import into the panel later)`);
    if (!process.env.SURFSHARK_USER || !process.env.SURFSHARK_PASS) {
      console.warn("⚠️  SURFSHARK_USER / SURFSHARK_PASS are not set — add them to .env before creating.");
    }
  });
}

module.exports = { server, runner };
