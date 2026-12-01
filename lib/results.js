/**
 * results.js — the creator's output file + mail picking.
 * ======================================================
 * Every account the script creates (or fails on) is appended to
 * data/results.json — one line per account, written atomically
 * (tmp file + rename) so a crash can never half-write it:
 *   {
 *     gmail,            // the Gmail the account was created with
 *     domainMail,       // the muse mail it was switched to ("" if the
 *                       // email-change step did not happen)
 *     createdAt,        // ISO time the signup OTP was accepted — the
 *                       // account's creation time. The panel's 48h
 *                       // timer runs from here. null when creation failed.
 *     accessedAt,       // ISO time the chat first loaded (waitlist
 *                       // bypassed) — null when it never did.
 *     status,           // created | created_needs_email_change |
 *                       // failed | stopped
 *     error,            // short error text when status is failed
 *     vpnLocation,      // US location id that worked ("" when none)
 *     finishedAt        // ISO time this row was written
 *   }
 *
 * This file is the import source for the panel: Hanzla (or a later
 * import step) reads it and adds the accounts to the panel with their
 * createdAt. The script NEVER writes to the panel's Firestore —
 * no panel credentials live on the laptop.
 *
 * Mail picking: the webpage defaults to the next unused muse mails
 * from mails.txt (the 100 claimed mails). A mail is "used" when it
 * appears in results.json with status "created" or
 * "created_needs_email_change" — and the 10 sale accounts below are
 * never offered at all (they already have Muse accounts).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
// CREATOR_RESULTS_FILE overrides the path (used by the runner test so
// it never touches the real data/results.json).
const RESULTS_FILE = process.env.CREATOR_RESULTS_FILE || path.join(DATA_DIR, "results.json");
const MAILS_FILE = path.join(__dirname, "..", "mails.txt");

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadResults(resultsFile) {
  const file = resultsFile || RESULTS_FILE;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveResults(rows, resultsFile) {
  const file = resultsFile || RESULTS_FILE;
  ensureDataDir();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(rows, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

/** Append one result row (adds finishedAt) and return the row. */
function appendResult(row, resultsFile) {
  const rows = loadResults(resultsFile);
  const full = {
    gmail: row.gmail || "",
    domainMail: row.domainMail || "",
    createdAt: row.createdAt || null,
    accessedAt: row.accessedAt || null,
    status: row.status || "failed",
    error: row.error || "",
    vpnLocation: row.vpnLocation || "",
    finishedAt: new Date().toISOString(),
  };
  rows.push(full);
  saveResults(rows, resultsFile);
  return full;
}

/** Read the mail list (one address per line, # comments + blanks skipped). */
function loadMailList(mailsFile) {
  const file = mailsFile || MAILS_FILE;
  try {
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && l.includes("@"));
  } catch {
    return [];
  }
}

/**
 * The 10 sale accounts Hanzla created himself (muse1–7 + muse12–14).
 * They are listed in mails.txt but must NEVER be creation targets —
 * they already have Muse accounts and are sold as sale accounts.
 * Verified against mails.txt AND Hanzla's saved-accounts page
 * (2026-12-01): muse2 is @myyportfolio.cyou, muse3 is
 * @sideproject.cyou, muse4 is @devlink.bond, muse5 is
 * @myyportfolio.cyou, muse7 is @devlink.bond — do not "fix" these
 * domains from memory; mails.txt is the source of truth.
 * (2026-12-01: a batch offered muse14uoun because the old code only
 * excluded mails with a "created" row in results.json — the sale
 * accounts were created by hand, so they had no rows.)
 */
const SALE_ACCOUNT_MAILS = [
  "muse1vtjo@devlink.bond",
  "muse2sjim@myyportfolio.cyou",
  "muse3jnss@sideproject.cyou",
  "muse4mnfe@devlink.bond",
  "muse5ttdz@myyportfolio.cyou",
  "muse6wrxl@sideproject.cyou",
  "muse7uurb@devlink.bond",
  "muse12llvw@sideproject.cyou",
  "muse13epjm@devlink.bond",
  "muse14uoun@myyportfolio.cyou",
];
const SALE_ACCOUNT_SET = new Set(SALE_ACCOUNT_MAILS);

/** True when the mail is one of the 10 sale accounts (case-insensitive). */
function isSaleAccount(mail) {
  return SALE_ACCOUNT_SET.has(String(mail || "").trim().toLowerCase());
}

/**
 * The next unused mails, in list order. A mail counts as used when it
 * has a "created" or "created_needs_email_change" row in results —
 * and the 10 sale accounts are never returned, even with no results.
 * Returns at most `count` addresses (all remaining when count is 0).
 */
function nextUnusedMails({ mails, results, count }) {
  const used = new Set(
    (results || [])
      .filter((r) => r.status === "created" || r.status === "created_needs_email_change")
      .map((r) => String(r.domainMail || "").toLowerCase())
  );
  const fresh = (mails || []).filter((m) => !used.has(String(m).toLowerCase()) && !isSaleAccount(m));
  return count > 0 ? fresh.slice(0, count) : fresh;
}

module.exports = {
  DATA_DIR,
  RESULTS_FILE,
  MAILS_FILE,
  SALE_ACCOUNT_MAILS,
  isSaleAccount,
  loadResults,
  saveResults,
  appendResult,
  loadMailList,
  nextUnusedMails,
};
