/**
 * runner.test.js — a run shares one failed-locations set across accounts.
 *
 * Env is set BEFORE requiring the runner (it reads gaps + the results
 * path at require time). The browser work is stubbed: createFn records
 * what it was given, and the VPN is a stub with two locations.
 * The results file is a temp file — the real data/results.json is
 * never touched. The batch is the email.txt list: one TARGET mail per
 * account, in order — each account is created with the creation
 * Gmail (CREATOR_GMAIL), then switched to the next muse-mail.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "creator-runner-"));
process.env.CREATE_GAP_MIN_MS = "5";
process.env.CREATE_GAP_MAX_MS = "10";
process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results.json");
process.env.OVPN_DIR = path.join(tmpDir, "ovpn"); // empty — no real VPN
// A sample gmail-variants.txt for the variant tests (known variants,
// in order — the real file ships 100; tests use 10 so exhaustion
// never triggers by accident in the other tests).
const variantsFile = path.join(tmpDir, "gmail-variants.txt");
fs.writeFileSync(
  variantsFile,
  Array.from({ length: 10 }, (_, i) => "hanzlahorror+var" + (i + 1) + "@gmail.com").join("\n") + "\n"
);
process.env.CREATOR_GMAIL_VARIANTS_FILE = variantsFile;
// A sample email.txt for the getStatus/emailList tests.
const emailListFile = path.join(tmpDir, "email.txt");
fs.writeFileSync(
  emailListFile,
  "muse9xxxx@devlink.bond\nmuse10yyyy@myyportfolio.cyou\nmuse11zzzz@sideproject.cyou\n"
);
process.env.CREATOR_EMAIL_LIST_FILE = emailListFile;

const test = require("node:test");
const assert = require("node:assert/strict");
const { Runner } = require("../lib/runner");
const { loadResults } = require("../lib/results");

const MAIL1 = "muse9xxxx@devlink.bond";
const MAIL2 = "muse10yyyy@myyportfolio.cyou";
const MAIL3 = "muse11zzzz@sideproject.cyou";
const MAIL4 = "muse12aaaa@devlink.bond";

function createdRow(gmail, vpnLocation, signupGmail) {
  return {
    gmail,
    domainMail: gmail,
    signupGmail: signupGmail || "",
    createdAt: "2026-12-01T06:00:00.000Z",
    accessedAt: "2026-12-01T06:02:00.000Z",
    status: "created",
    error: "",
    vpnLocation: vpnLocation || "us-lax",
  };
}

const CREATOR_GMAIL = "hanzlahorror@gmail.com";
const VAR1 = "hanzlahorror+var1@gmail.com";
const VAR2 = "hanzlahorror+var2@gmail.com";
const VAR3 = "hanzlahorror+var3@gmail.com";
const VAR4 = "hanzlahorror+var4@gmail.com";

test("getStatus reports the email.txt list and the OTP inbox", () => {
  // Runs before any batch: the results file is still empty, so all
  // 3 mails in the sample email.txt are still to do.
  const runner = new Runner({
    createFn: async () => ({}),
    vpnFactory: () => ({ locations: () => [], disconnect: async () => {} }),
  });
  const status = runner.getStatus();
  assert.deepEqual(status.emailList, {
    available: true,
    total: 3,
    created: 0,
    remaining: 3,
    error: "",
  });
  assert.deepEqual(status.gmailConnected, { creator: false, otp: false });
  assert.equal(typeof status.otpInbox, "string", "otpInbox is always a string");
  assert.equal(status.creatorGmail, CREATOR_GMAIL, "the creation Gmail defaults to hanzlahorror@gmail.com");
  assert.deepEqual(
    status.gmailVariants,
    { available: true, total: 10, used: 0, remaining: 10, error: "" },
    "all 10 test variants unused before any run"
  );
  process.env.FORWARD_GMAIL = "hazzimasood@gmail.com";
  try {
    assert.equal(runner.getStatus().otpInbox, "hazzimasood@gmail.com", "FORWARD_GMAIL is the OTP inbox address");
  } finally {
    delete process.env.FORWARD_GMAIL;
  }
  process.env.CREATOR_GMAIL = "other-creator@gmail.com";
  try {
    assert.equal(runner.getStatus().creatorGmail, "other-creator@gmail.com", "CREATOR_GMAIL overrides the creation Gmail");
    assert.equal(runner.creatorGmail(), "other-creator@gmail.com");
  } finally {
    delete process.env.CREATOR_GMAIL;
  }
});

test("each account is created with a different Gmail variant, in order, and switched to the next muse-mail", async () => {
  // Gmail-first flow (restored 2 Dec 2026) + one variant per account:
  // every account is created with a DIFFERENT variant of the creation
  // Gmail (in list order, never reused), then its email is changed to
  // the next muse-mail from email.txt. The engine gets both mails;
  // the result row's gmail is the muse-mail once the change succeeds,
  // and signupGmail records the variant used. There is no start-VPN
  // option anywhere.
  const seen = [];
  const createFn = async (opts) => {
    seen.push({ gmail: opts.gmail, domainMail: opts.domainMail, vpnFromStart: opts.vpnFromStart });
    return { ...createdRow(opts.domainMail, "us-lax"), signupGmail: opts.gmail };
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  // Fresh results file for this test (same tmp dir, new name) — the
  // shared file must stay clean for the failed-locations test below,
  // which asserts exactly 2 rows in it.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-gmailfirst.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerGmail } = require("../lib/runner");
  const { loadResults: loadGmail } = require("../lib/results");
  const runner = new RunnerGmail({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"] }), true);
  await runner._runPromise;
  assert.deepEqual(
    seen.map((s) => s.gmail),
    [VAR1, VAR2],
    "one Gmail variant per account, in list order, never repeated"
  );
  assert.deepEqual(
    seen.map((s) => s.domainMail),
    [MAIL1, MAIL2],
    "the target muse-mails go in order"
  );
  assert.ok(seen.every((s) => s.vpnFromStart === undefined), "no start-VPN option is passed to the engine");
  assert.equal(runner.getStatus().creatorGmail, CREATOR_GMAIL);
  assert.ok(!("vpnFromStart" in runner.getStatus()), "no start-VPN field in status");
  const rows = loadGmail();
  assert.deepEqual(rows.map((r) => r.gmail), [MAIL1, MAIL2], "one row per muse-mail, in order");
  assert.deepEqual(rows.map((r) => r.domainMail), [MAIL1, MAIL2]);
  assert.deepEqual(rows.map((r) => r.signupGmail), [VAR1, VAR2], "the variant used is recorded on each row");
});

test("variants already used in results.json are skipped — created and needs-change rows both spend their variant", async () => {
  // Fresh results file, pre-seeded: VAR1 spent by a created row,
  // VAR2 spent by a created_needs_email_change row (that account
  // still sits on VAR2, so it must never be reused either).
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-skip-variants.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { loadResults: loadSkipV } = require("../lib/results");
  const { saveResults: saveSkipV } = require("../lib/results");
  const { Runner: RunnerSkipV } = require("../lib/runner");
  saveSkipV([
    createdRow(MAIL1, "us-nyc", VAR1),
    {
      gmail: VAR2,
      domainMail: MAIL2,
      signupGmail: VAR2,
      createdAt: "2026-12-01T06:00:00.000Z",
      accessedAt: "2026-12-01T06:02:00.000Z",
      status: "created_needs_email_change",
      error: "No email field found in Settings.",
      vpnLocation: "us-nyc",
    },
  ]);
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.gmail);
    return { ...createdRow(opts.domainMail, "us-nyc"), signupGmail: opts.gmail };
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  const runner = new RunnerSkipV({ createFn, vpnFactory });
  // MAIL1 is already created → skipped as a target. MAIL2's row is
  // needs-change, not created → still attempted, with the next FREE
  // variant (VAR3, not VAR2).
  assert.equal(runner.start({ emails: [MAIL1, MAIL2, MAIL3], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [VAR3, VAR4], "VAR1 + VAR2 are spent — the run starts at VAR3");
  const rows = loadSkipV();
  assert.equal(rows.filter((r) => r.signupGmail === VAR3).length, 1);
  assert.equal(rows.filter((r) => r.signupGmail === VAR4).length, 1);
});

test("when the variants run out, the run stops with a clear log line — the rest are not attempted", async () => {
  // A variants file with exactly ONE variant, for a 2-mail batch.
  const oneVariantFile = path.join(tmpDir, "gmail-variants-one.txt");
  fs.writeFileSync(oneVariantFile, "hanzlahorror+only1@gmail.com\n");
  const prevVariantsFile = process.env.CREATOR_GMAIL_VARIANTS_FILE;
  process.env.CREATOR_GMAIL_VARIANTS_FILE = oneVariantFile;
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-exhausted.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  delete require.cache[require.resolve("../lib/gmailvariants")];
  const { loadResults: loadEx } = require("../lib/results");
  const { Runner: RunnerEx } = require("../lib/runner");
  let n = 0;
  const createFn = async (opts) => {
    n++;
    return { ...createdRow(opts.domainMail, "us-nyc"), signupGmail: opts.gmail };
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  const runner = new RunnerEx({ createFn, vpnFactory });
  try {
    assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
    await runner._runPromise;
    assert.equal(n, 1, "only the first mail was attempted");
    assert.ok(
      runner.logLines.some((l) => /gmail variants exhausted/.test(l.msg)),
      "the exhaustion is logged clearly: " + JSON.stringify(runner.logLines.map((l) => l.msg))
    );
    assert.ok(
      runner.logLines.some((l) => /1 mail\(s\) left without a variant/.test(l.msg)),
      "the log names how many mails are left"
    );
    const rows = loadEx();
    assert.equal(rows.length, 1, "no row for the unattempted mail");
    assert.equal(rows[0].gmail, MAIL1);
  } finally {
    process.env.CREATOR_GMAIL_VARIANTS_FILE = prevVariantsFile;
    // The 1-variant module must not stay cached: later tests
    // re-require the runner and must read the real variants file
    // again (without this, every later run sees 1 variant and stops
    // after the first account).
    delete require.cache[require.resolve("../lib/gmailvariants")];
  }
});

test("start returns false for an empty mail list", () => {
  const runner = new Runner({
    createFn: async () => ({}),
    vpnFactory: () => ({ locations: () => [], disconnect: async () => {} }),
  });
  assert.equal(runner.start({ emails: [] }), false);
  assert.equal(runner.start({ emails: "not-an-array" }), false);
  assert.equal(runner.running, false);
});

test("a run shares one failed-locations set across accounts", async () => {
  const calls = [];
  const locations = [
    { id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] },
    { id: "us-lax", label: "US LAX", country: "us", file: "lax.ovpn", files: ["lax.ovpn"] },
  ];
  const createFn = async (opts) => {
    calls.push(opts);
    if (calls.length === 1) {
      // First account: us-nyc failed during its bypass.
      opts.failedLocations.add("us-nyc");
      return { ...createdRow(opts.domainMail, "us-lax"), signupGmail: opts.gmail };
    }
    return { ...createdRow(opts.domainMail, "us-lax"), signupGmail: opts.gmail };
  };
  const vpnFactory = () => ({
    locations: () => locations,
    disconnect: async () => {},
  });
  const runner = new Runner({ createFn, vpnFactory });

  assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"] }), true);
  await runner._runPromise;

  assert.equal(calls.length, 2);
  // Each account is created with a different Gmail variant, then
  // switched to its own target muse-mail from email.txt.
  assert.equal(calls[0].gmail, VAR1);
  assert.equal(calls[1].gmail, VAR2);
  assert.equal(calls[0].domainMail, MAIL1);
  assert.equal(calls[1].domainMail, MAIL2);
  // The SAME Set object is passed to both accounts…
  assert.equal(calls[0].failedLocations, calls[1].failedLocations);
  // …and the second account sees the first account's failure.
  assert.ok(calls[1].failedLocations.has("us-nyc"));
  // The working location (us-lax) is tried first for the second account.
  assert.equal(calls[1].preferredLocation && calls[1].preferredLocation.id, "us-lax");
  assert.equal(runner.workingLocation && runner.workingLocation.id, "us-lax");

  const rows = loadResults();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.gmail), [MAIL1, MAIL2], "one row per muse-mail, in order");
  assert.deepEqual(rows.map((r) => r.domainMail), [MAIL1, MAIL2], "the target mail is recorded on every row");
  assert.ok(rows.every((r) => r.status === "created"));
});

test("a re-run skips mails already marked created in results.json", async () => {
  // Fresh results file, pre-seeded with a created row for MAIL1.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-skip.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { loadResults: loadSkip } = require("../lib/results");
  const { saveResults: saveSkip } = require("../lib/results");
  const { Runner: RunnerSkip } = require("../lib/runner");
  saveSkip([createdRow(MAIL1, "us-nyc")]);
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.domainMail);
    return createdRow(opts.domainMail, "us-nyc");
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  const runner = new RunnerSkip({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2, MAIL3], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [MAIL2, MAIL3], "the already-created mail is never attempted again");
  assert.ok(
    runner.logLines.some((l) => /Skipping .* — already created/.test(l.msg)),
    "the skip is logged"
  );
  const rows = loadSkip();
  assert.equal(rows.length, 3, "seeded row + 2 new rows, no duplicate for the skipped mail");
  assert.equal(rows.filter((r) => r.gmail === MAIL1).length, 1);
  assert.ok(rows.every((r) => r.status === "created"));
});

test("a mail refused with CANT_CREATE is marked failed and the batch goes on", async () => {
  // Hanzla, 1 Dec 2026: the "you can't create account right now"
  // popup — OK is clicked, the mail is failed with the reason, and
  // the batch moves to the next mail, never stopping.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-cantcreate.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { loadResults: loadCant } = require("../lib/results");
  const { Runner: RunnerCant } = require("../lib/runner");
  let n = 0;
  const createFn = async (opts) => {
    n++;
    if (n === 1) {
      const err = new Error("Muse said this account can't be created right now — OK clicked, moving to the next mail.");
      err.code = "CANT_CREATE";
      throw err;
    }
    return createdRow(opts.domainMail, "us-nyc");
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  const runner = new RunnerCant({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.equal(n, 2, "the second mail still ran after the popup");
  const rows = loadCant();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].gmail, MAIL1);
  assert.equal(rows[0].status, "failed");
  assert.match(rows[0].error, /can't be created right now/);
  assert.equal(rows[1].gmail, MAIL2);
  assert.equal(rows[1].status, "created");
  const msgs = runner.logLines.map((l) => l.msg);
  assert.ok(msgs.some((m) => m === "Total: 1 created, 1 failed."), "summary counts the refused mail as failed");
});

test("a working location that fails later in the run is dropped", async () => {
  const locations = [
    { id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] },
    { id: "us-lax", label: "US LAX", country: "us", file: "lax.ovpn", files: ["lax.ovpn"] },
  ];
  let n = 0;
  const createFn = async (opts) => {
    n++;
    if (n === 1) {
      return createdRow(opts.domainMail, "us-nyc");
    }
    // Second account: us-nyc (the working one) failed during its bypass.
    opts.failedLocations.add("us-nyc");
    return createdRow(opts.domainMail, "us-lax");
  };
  const vpnFactory = () => ({
    locations: () => locations,
    disconnect: async () => {},
  });
  // Fresh results file for this test (same tmp dir, new name).
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results2.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: Runner2 } = require("../lib/runner");
  const runner = new Runner2({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2] }), true);
  await runner._runPromise;
  assert.equal(n, 2);
  // us-nyc failed in account 2, so it is no longer the working location.
  assert.equal(runner.workingLocation && runner.workingLocation.id, "us-lax");
  assert.ok(runner.failedLocations.has("us-nyc"));
});

test("headed is forwarded to the create function (checkbox), and CREATOR_HEADED=1 is the env fallback", async () => {
  const locations = [
    { id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] },
  ];
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.headed);
    return createdRow(opts.domainMail, "us-nyc");
  };
  const vpnFactory = () => ({ locations: () => locations, disconnect: async () => {} });

  // Explicit headed: true from the form.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-headed.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerHeaded } = require("../lib/runner");
  const runner = new RunnerHeaded({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1], headed: true }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [true]);
  assert.equal(runner.headed, true);

  // No flag + env set: the env fallback opts in.
  process.env.CREATOR_HEADED = "1";
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-headed-env.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerEnv } = require("../lib/runner");
  const runnerEnv = new RunnerEnv({ createFn, vpnFactory });
  try {
    assert.equal(runnerEnv.start({ emails: [MAIL1] }), true);
    await runnerEnv._runPromise;
    assert.deepEqual(seen, [true, true]);
  } finally {
    delete process.env.CREATOR_HEADED;
  }

  // No flag + no env: headless.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-headless.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerHeadless } = require("../lib/runner");
  const runnerHeadless = new RunnerHeadless({ createFn, vpnFactory });
  assert.equal(runnerHeadless.start({ emails: [MAIL1] }), true);
  await runnerHeadless._runPromise;
  assert.deepEqual(seen, [true, true, false]);
});

test("gap 0/0 skips the wait entirely — accounts run back to back", async () => {
  const locations = [
    { id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] },
  ];
  let n = 0;
  const createFn = async (opts) => {
    n++;
    return createdRow(opts.domainMail, "us-nyc");
  };
  const vpnFactory = () => ({ locations: () => locations, disconnect: async () => {} });
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-gap0.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerGap0 } = require("../lib/runner");
  const { loadResults: loadResultsGap0 } = require("../lib/results");
  const runner = new RunnerGap0({ createFn, vpnFactory });
  const started = Date.now();
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  const elapsed = Date.now() - started;
  assert.equal(n, 2);
  assert.ok(elapsed < 1500, "gap-0 run took " + elapsed + "ms, expected < 1500ms");
  assert.ok(runner.logLines.some((l) => /No gap/.test(l.msg)));
  const rows = loadResultsGap0();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status === "created"));
});

test("a gap range is respected — the run waits inside [min, max]", async () => {
  const locations = [
    { id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] },
  ];
  let n = 0;
  const createFn = async (opts) => {
    n++;
    return createdRow(opts.domainMail, "us-nyc");
  };
  const vpnFactory = () => ({ locations: () => locations, disconnect: async () => {} });
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-gaprange.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerGap } = require("../lib/runner");
  const runner = new RunnerGap({ createFn, vpnFactory });
  const started = Date.now();
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], gapMinMs: 1000, gapMaxMs: 1000 }), true);
  await runner._runPromise;
  const elapsed = Date.now() - started;
  assert.equal(n, 2);
  assert.ok(elapsed >= 900, "gap run took " + elapsed + "ms, expected >= 900ms for a 1s gap");
  assert.ok(elapsed < 4000, "gap run took " + elapsed + "ms, expected < 4000ms");
  assert.ok(runner.logLines.some((l) => /Waiting 1s before the next account/.test(l.msg)));
});

test("stop during the gap ends the run within ~1s", async () => {
  const locations = [
    { id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] },
  ];
  let n = 0;
  const createFn = async (opts) => {
    n++;
    return createdRow(opts.domainMail, "us-nyc");
  };
  const vpnFactory = () => ({ locations: () => locations, disconnect: async () => {} });
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-gapstop.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerStop } = require("../lib/runner");
  const { loadResults: loadResultsStop } = require("../lib/results");
  const runner = new RunnerStop({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], gapMinMs: 30000, gapMaxMs: 30000 }), true);
  // Stop 300ms into the 30s gap (the first account finishes instantly).
  setTimeout(() => { runner.stop().catch(() => {}); }, 300);
  const started = Date.now();
  await runner._runPromise;
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, "stop took " + elapsed + "ms, expected < 3000ms");
  assert.equal(n, 1); // the second account never started
  assert.equal(loadResultsStop().length, 1);
});

test("getStatus returns the full log, not just the last 80 lines", async () => {
  // 2026-12-01 "sare logs print": a 10-account run's early lines
  // disappeared from the webpage (slice(-80)).
  const runner = new Runner({
    createFn: async () => ({}),
    vpnFactory: () => ({ locations: () => [], disconnect: async () => {} }),
  });
  for (let i = 1; i <= 150; i++) runner.log("line " + i);
  const status = runner.getStatus();
  assert.equal(status.log.length, 150, "all 150 lines, not the last 80");
  assert.equal(status.log[0].msg, "line 1", "the earliest line is still there");
  assert.equal(status.log[149].msg, "line 150");
});

test("a finished run prints a per-account summary with totals", async () => {
  let n = 0;
  const createFn = async (opts) => {
    n++;
    if (n === 1) {
      return createdRow(opts.domainMail, "");
    }
    throw new Error("Profile step did not advance after submitting it");
  };
  const vpnFactory = () => ({ locations: () => [], disconnect: async () => {} });
  const runner = new Runner({ createFn, vpnFactory });
  // MAIL3/MAIL4: fresh mails for this test — MAIL1/MAIL2 already
  // have created rows in the shared results file from the first
  // run test, so a re-run would skip them.
  assert.equal(runner.start({ emails: [MAIL3, MAIL4], countries: ["us"] }), true);
  await runner._runPromise;
  const msgs = runner.logLines.map((l) => l.msg);
  assert.ok(msgs.some((m) => m === "— Run summary —"), "summary header printed");
  assert.ok(msgs.some((m) => m === "Account 1/2: created"), "created account in summary");
  assert.ok(
    msgs.some((m) => /^Account 2\/2: failed — Profile step did not advance/.test(m)),
    "failed account with its reason in summary"
  );
  assert.ok(msgs.some((m) => m === "Total: 1 created, 1 failed."), "totals printed");
  assert.ok(
    msgs.indexOf("— Run summary —") < msgs.indexOf("Run finished."),
    "summary prints before the run ends"
  );
});

test("disconnectVpn: drops the tunnel now, and is a no-op without one", async () => {
  // The Ctrl+C handler in server.js calls this: the tunnel must be
  // down before the process exits, or the orphaned openvpn keeps
  // holding the ovpn-dco adapter (2026-12-01 live incident).
  const runner = new Runner({
    createFn: async () => ({}),
    vpnFactory: () => ({ locations: () => [], disconnect: async () => {} }),
  });
  let disconnected = false;
  runner._vpn = { disconnect: async () => { disconnected = true; } };
  await runner.disconnectVpn();
  assert.equal(disconnected, true, "the tunnel disconnect runs");
  assert.equal(runner._vpn, null, "the vpn handle is cleared");
  await runner.disconnectVpn(); // no tunnel — no throw, no-op
  assert.equal(disconnected, true, "second call does not disconnect again");
});
