/**
 * gmailvariants.js — one signup Gmail per account, from gmail-variants.txt.
 * =======================================================================
 * Muse blocks repeated signups on the SAME Gmail, so every account is
 * created with a DIFFERENT variant of the creation Gmail — one per
 * account, in list order. The list (gmail-variants.txt in this folder)
 * holds 100 unique variants of hanzlahorror@gmail.com: 50 dot-trick
 * (h.an.z.laho.r.r.or@gmail.com — Gmail ignores dots, so the mail
 * still lands in the hanzlahorror inbox) and 50 plus-trick
 * (hanzlahorror+abc123@gmail.com — Gmail ignores everything after
 * the +, same inbox). All 100 are different addresses to Muse, but
 * every OTP lands in the one hanzlahorror inbox, read through the
 * single creator Gmail connect.
 *
 * The runner takes the next UNUSED variant per account, in order:
 * a variant is used when it already has a "created" or
 * "created_needs_email_change" row in data/results.json (its
 * signupGmail). When the list runs out, the run stops with a clear
 * "gmail variants exhausted" log line instead of failing silently.
 *
 * The file SHIPS with the repo (committed, not gitignored — the
 * variants are not secrets, just spellings of his own Gmail).
 * Missing or empty file = fail fast with a clear human message,
 * before any browser opens. Invalid lines fail fast too, naming
 * the lines — a typo must not silently become a skipped variant.
 * CREATOR_GMAIL_VARIANTS_FILE overrides the path (used by the tests).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const GMAIL_VARIANTS_FILE =
  process.env.CREATOR_GMAIL_VARIANTS_FILE || path.join(__dirname, "..", "gmail-variants.txt");

const GMAIL_RE = /^[A-Za-z0-9._%+-]+@gmail\.com$/;

/**
 * Parse gmail-variants.txt text into the ordered, de-duplicated
 * variant list. Throws on an empty list or on lines that are not
 * Gmail addresses (naming them), so a bad file never starts a run.
 */
function parseGmailVariantsText(text) {
  const seen = new Set();
  const variants = [];
  const invalid = [];
  for (const rawLine of String(text || "").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!GMAIL_RE.test(line)) {
      invalid.push(line);
      continue;
    }
    const variant = line.toLowerCase();
    if (!seen.has(variant)) {
      seen.add(variant);
      variants.push(variant);
    }
  }
  if (invalid.length) {
    throw new Error(
      "gmail-variants.txt has " + invalid.length + " line(s) that are not Gmail addresses: " +
        invalid.slice(0, 5).join(", ") +
        (invalid.length > 5 ? " (+" + (invalid.length - 5) + " more)" : "") +
        " — fix or remove those lines."
    );
  }
  if (!variants.length) {
    throw new Error("gmail-variants.txt is empty — put one Gmail variant per line in it.");
  }
  return variants;
}

/**
 * Read the variant list from disk. Throws a clear message when the
 * file is missing (it ships with the repo, next to server.js).
 */
function readGmailVariants(filePath) {
  const file = filePath || GMAIL_VARIANTS_FILE;
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new Error(
      "gmail-variants.txt not found (" + file + ") — it ships with the repo; pull the latest code."
    );
  }
  return parseGmailVariantsText(text);
}

module.exports = { GMAIL_VARIANTS_FILE, parseGmailVariantsText, readGmailVariants };
