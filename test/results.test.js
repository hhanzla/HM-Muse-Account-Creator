/**
 * results.test.js — output shape, mail picking, createdAt handling.
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadResults, appendResult, loadMailList, nextUnusedMails, SALE_ACCOUNT_MAILS, isSaleAccount } = require("../lib/results");

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "creator-results-")), "results.json");
}

test("appendResult/loadResults: round-trip keeps the full row shape", () => {
  const file = tmpFile();
  const row = appendResult(
    {
      gmail: "creator@gmail.com",
      domainMail: "muse8upmd@myyportfolio.cyou",
      createdAt: "2026-12-01T06:00:00.000Z",
      accessedAt: "2026-12-01T06:02:00.000Z",
      status: "created",
      error: "",
      vpnLocation: "us-nyc",
    },
    file
  );
  assert.equal(row.gmail, "creator@gmail.com");
  assert.equal(row.domainMail, "muse8upmd@myyportfolio.cyou");
  assert.equal(row.createdAt, "2026-12-01T06:00:00.000Z");
  assert.equal(row.accessedAt, "2026-12-01T06:02:00.000Z");
  assert.equal(row.status, "created");
  assert.equal(row.vpnLocation, "us-nyc");
  assert.ok(row.finishedAt, "finishedAt is stamped");
  const loaded = loadResults(file);
  assert.equal(loaded.length, 1);
  assert.deepEqual(loaded[0], row);
});

test("appendResult: missing fields default safely (failed row, no createdAt)", () => {
  const file = tmpFile();
  const row = appendResult({ gmail: "g@gmail.com", domainMail: "muse9raxr@sideproject.cyou", status: "failed", error: "No OTP arrived." }, file);
  assert.equal(row.createdAt, null);
  assert.equal(row.accessedAt, null);
  assert.equal(row.vpnLocation, "");
  assert.equal(row.status, "failed");
});

test("loadResults: missing or broken file is an empty list, never a crash", () => {
  assert.deepEqual(loadResults(path.join(os.tmpdir(), "does-not-exist-" + Date.now() + ".json")), []);
  const broken = tmpFile();
  fs.writeFileSync(broken, "{not json", "utf8");
  assert.deepEqual(loadResults(broken), []);
});

test("nextUnusedMails: skips created + needs-email-change, keeps failed/stopped", () => {
  const mails = ["a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com"];
  const results = [
    { domainMail: "a@x.com", status: "created" },
    { domainMail: "B@X.COM", status: "created_needs_email_change" },
    { domainMail: "c@x.com", status: "failed" },
    { domainMail: "d@x.com", status: "stopped" },
  ];
  assert.deepEqual(nextUnusedMails({ mails, results, count: 0 }), ["c@x.com", "d@x.com", "e@x.com"]);
  assert.deepEqual(nextUnusedMails({ mails, results, count: 2 }), ["c@x.com", "d@x.com"]);
  assert.deepEqual(nextUnusedMails({ mails, results: [], count: 0 }), mails);
});

test("nextUnusedMails: the 10 sale accounts are never offered, even with no results", () => {
  const mails = [...SALE_ACCOUNT_MAILS, "muse8upmd@myyportfolio.cyou", "muse9raxr@sideproject.cyou"];
  assert.deepEqual(nextUnusedMails({ mails, results: [], count: 0 }), [
    "muse8upmd@myyportfolio.cyou",
    "muse9raxr@sideproject.cyou",
  ]);
  assert.equal(SALE_ACCOUNT_MAILS.length, 10);
  assert.ok(SALE_ACCOUNT_MAILS.every((m) => isSaleAccount(m)));
  assert.ok(isSaleAccount("MUSE14UOUN@MYYPORTFOLIO.CYOU"), "case-insensitive");
  assert.equal(isSaleAccount("muse8upmd@myyportfolio.cyou"), false);
});

test("sale accounts in code match mails.txt, and the first offered mail is muse8", () => {
  const all = loadMailList(); // the real mails.txt
  for (const m of SALE_ACCOUNT_MAILS) {
    assert.ok(all.includes(m), m + " is not in mails.txt — the list drifted");
  }
  const next = nextUnusedMails({ mails: all, results: [], count: 3 });
  assert.deepEqual(next, [
    "muse8upmd@myyportfolio.cyou",
    "muse9raxr@sideproject.cyou",
    "muse10jgzg@devlink.bond",
  ]);
});

test("loadMailList: skips comments and blanks", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "creator-mails-")), "mails.txt");
  fs.writeFileSync(file, "# comment\n\nmuse1@devlink.bond\n  muse2@myyportfolio.cyou  \n# another\n", "utf8");
  assert.deepEqual(loadMailList(file), ["muse1@devlink.bond", "muse2@myyportfolio.cyou"]);
  assert.deepEqual(loadMailList(path.join(os.tmpdir(), "nope-" + Date.now() + ".txt")), []);
});

test("createdAt: the 48h window is derivable from the stored value", () => {
  // The panel's rule: fuel-fresh only while age < 48h. A row created
  // 10h ago is fresh; one created 50h ago is expired.
  const now = Date.now();
  const freshAt = new Date(now - 10 * 60 * 60 * 1000).toISOString();
  const oldAt = new Date(now - 50 * 60 * 60 * 1000).toISOString();
  const ageH = (iso) => (now - Date.parse(iso)) / 3600000;
  assert.ok(ageH(freshAt) < 48);
  assert.ok(ageH(oldAt) >= 48);
});
