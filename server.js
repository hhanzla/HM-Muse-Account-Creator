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
 *   POST /api/start { gmail, count, countries[], gapMinSec, gapMaxSec, headed } — start a batch (202)
 *   POST /api/stop                — stop the run
 *   POST /api/otp { code }        — type a code by hand (manual fallback)
 *   GET  /api/results             — data/results.json rows
 *   GET  /api/auth/gmail?which=creator — start Gmail OAuth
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
      // How many accounts to attempt on the ONE creation Gmail
      // (1–100; a batch is N attempts on the same Gmail — accounts
      // after the first fail at the already-logged-in guard, which
      // is expected).
      const countRaw = data && data.count;
      const count = countRaw === undefined || countRaw === null || countRaw === "" ? 10 : Number(countRaw);
      if (!Number.isInteger(count) || count < 1 || count > 100) {
        sendJson(res, 400, { error: "How many must be a whole number from 1 to 100." });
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
      runner.start({ count, gmail, countries, gapMinMs, gapMaxMs, headed: data && data.headed === true });
      sendJson(res, 202, { ok: true, started: true, total: count, gmail, countries, headed: runner.headed });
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

    // Start Gmail OAuth for the creator inbox.
    if (req.method === "GET" && pathname === "/api/auth/gmail") {
      const which = url.searchParams.get("which") || "creator";
      if (which !== "creator") {
        sendJson(res, 400, { error: "which must be creator." });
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
      if (!code || which !== "creator" || !consumeGmailState(token)) {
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
