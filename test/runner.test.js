/**
 * runner.test.js — a run shares one failed-locations set across accounts.
 *
 * Env is set BEFORE requiring the runner (it reads gaps + the results
 * path at require time). The browser work is stubbed: createFn records
 * what it was given, and the VPN is a stub with two locations.
 * The results file is a temp file — the real data/results.json is
 * never touched. The batch is the email.txt list: one TARGET mail per
 * account, in order — every account is created with the SAME plain
 * creation Gmail (CREATOR_GMAIL), then Settings opens so the mail can
 * be changed to the next muse-mail.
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
  assert.ok(!("gmailVariants" in status), "no variants pool in status — the creation Gmail IS the signup identity");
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

test("every account is created with the same plain creation Gmail, and targets the next muse-mail in order", async () => {
  // Signup with a Gmail variant does not work (Hanzla, 2 Dec 2026):
  // every account signs up with the SAME plain creation Gmail
  // (CREATOR_GMAIL) — there is no per-account variant anymore. The
  // engine gets both mails; the result row's gmail stays the creation
  // Gmail until Hanzla changes it in Settings himself. There is no
  // start-VPN option anywhere.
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
    [CREATOR_GMAIL, CREATOR_GMAIL],
    "the same plain creation Gmail for every account — no variants"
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
  assert.deepEqual(rows.map((r) => r.signupGmail), [CREATOR_GMAIL, CREATOR_GMAIL], "the creation Gmail is recorded on each row");
});

test("direct domain signup: each account signs up with its own domain mail, the flag is passed through, and the row records it", async () => {
  // EXPERIMENT (2026-12-06): with directDomain: true the runner
  // hands the engine each account's OWN domain mail as the signup
  // mail (not the creation Gmail) and the flag, so the engine
  // skips the mail change + removal. The row records the domain
  // mail as the signup Gmail.
  const seen = [];
  const createFn = async (opts) => {
    seen.push({ gmail: opts.gmail, domainMail: opts.domainMail, directDomain: opts.directDomain });
    return { ...createdRow(opts.domainMail, "us-lax"), signupGmail: opts.gmail };
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-direct.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerDirect } = require("../lib/runner");
  const { loadResults: loadDirect } = require("../lib/results");
  const runner = new RunnerDirect({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"], directDomain: true, gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen.map((s) => s.gmail), [MAIL1, MAIL2], "each account signs up with its own domain mail");
  assert.deepEqual(seen.map((s) => s.domainMail), [MAIL1, MAIL2], "the target mails go in order");
  assert.deepEqual(seen.map((s) => s.directDomain), [true, true], "the flag reaches the engine");
  assert.equal(runner.getStatus().directDomain, true, "status reports direct mode for the run");
  assert.ok(runner.logLines.some((l) => /direct domain signup/.test(l.msg)), "the run start logs direct mode");
  const rows = loadDirect();
  assert.deepEqual(rows.map((r) => r.signupGmail), [MAIL1, MAIL2], "the domain mail is recorded as the signup Gmail");
});

test("direct domain signup is off by default — the creation Gmail is used and status reports it off", async () => {
  // No flag anywhere (env unset, no toggle): the default flow is
  // exactly today's — every account with the creation Gmail.
  delete process.env.SIGNUP_DIRECT_DOMAIN;
  const seen = [];
  const createFn = async (opts) => {
    seen.push({ gmail: opts.gmail, directDomain: opts.directDomain });
    return { ...createdRow(opts.domainMail, "us-lax"), signupGmail: opts.gmail };
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-direct-off.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerOff } = require("../lib/runner");
  const runner = new RunnerOff({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen.map((s) => s.gmail), [CREATOR_GMAIL], "the creation Gmail is used when the flag is off");
  assert.deepEqual(seen.map((s) => s.directDomain), [false], "the engine gets directDomain: false");
  assert.equal(runner.getStatus().directDomain, false, "status reports direct mode off");
});

test("direct domain signup: SIGNUP_DIRECT_DOMAIN=1 turns it on without the toggle, and the toggle overrides it", async () => {
  // The .env flag turns direct mode on for runs started without
  // the page; the webpage toggle (start's directDomain) wins when
  // it is sent — false here turns a flagged-on env back off.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-direct-env.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerEnv } = require("../lib/runner");
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.directDomain);
    return { ...createdRow(opts.domainMail, "us-lax"), signupGmail: opts.gmail };
  };
  process.env.SIGNUP_DIRECT_DOMAIN = "1";
  try {
    const runner = new RunnerEnv({ createFn, vpnFactory });
    assert.equal(runner.start({ emails: [MAIL1], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
    await runner._runPromise;
    assert.deepEqual(seen, [true], "the .env flag turns direct mode on");
    assert.equal(runner.getStatus().directDomain, true);
    // Same env, but the toggle says false: the toggle wins.
    const runner2 = new RunnerEnv({ createFn, vpnFactory });
    assert.equal(runner2.start({ emails: [MAIL2], countries: ["us"], directDomain: false, gapMinMs: 0, gapMaxMs: 0 }), true);
    await runner2._runPromise;
    assert.deepEqual(seen, [true, false], "the toggle overrides the env flag");
    assert.equal(runner2.getStatus().directDomain, false);
  } finally {
    delete process.env.SIGNUP_DIRECT_DOMAIN;
  }
});

test("a needs-change row is retried with the same creation Gmail — created rows are the only skip", async () => {
  // Fresh results file, pre-seeded: MAIL1 already created (skipped),
  // MAIL2 created_needs_email_change — its account still sits on the
  // creation Gmail, so it is attempted again, with the SAME Gmail.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-retry-needs-change.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { loadResults: loadRetry } = require("../lib/results");
  const { saveResults: saveRetry } = require("../lib/results");
  const { Runner: RunnerRetry } = require("../lib/runner");
  saveRetry([
    createdRow(MAIL1, "us-nyc", CREATOR_GMAIL),
    {
      gmail: CREATOR_GMAIL,
      domainMail: MAIL2,
      signupGmail: CREATOR_GMAIL,
      createdAt: "2026-12-01T06:00:00.000Z",
      accessedAt: "2026-12-01T06:02:00.000Z",
      status: "created_needs_email_change",
      error: "Settings opened — email change steps pending.",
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
  const runner = new RunnerRetry({ createFn, vpnFactory });
  // MAIL1 is already created → skipped as a target. MAIL2's row is
  // needs-change, not created → still attempted, with the same
  // creation Gmail as every other account.
  assert.equal(runner.start({ emails: [MAIL1, MAIL2, MAIL3], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [CREATOR_GMAIL, CREATOR_GMAIL], "MAIL2 + MAIL3 attempted, both with the creation Gmail");
  const rows = loadRetry();
  assert.equal(rows.filter((r) => r.domainMail === MAIL2).length, 2, "MAIL2 keeps its needs-change row and gains a new row");
  assert.equal(rows.filter((r) => r.domainMail === MAIL1).length, 1, "MAIL1 was never attempted again");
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
  // Each account is created with the same plain creation Gmail, then
  // targets its own muse-mail from email.txt.
  assert.equal(calls[0].gmail, CREATOR_GMAIL);
  assert.equal(calls[1].gmail, CREATOR_GMAIL);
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

// --- Signup VPN (IP rotation, 2026-12-06) ---

const SIGNUP_POOL = [
  { id: "de-ber", label: "DE BER", country: "de", file: "ber.ovpn", files: ["ber.ovpn"] },
  { id: "fr-par", label: "FR PAR", country: "fr", file: "par.ovpn", files: ["par.ovpn"] },
  { id: "nl-ams", label: "NL AMS", country: "nl", file: "ams.ovpn", files: ["ams.ovpn"] },
];
const BYPASS_LOCS = [
  { id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] },
];

function signupVpnFactory({ pool = SIGNUP_POOL, failIds = new Set() } = {}) {
  const connects = [];
  const vpn = {
    locations: () => BYPASS_LOCS,
    signupLocations: () => pool,
    connect: async (loc) => {
      connects.push(loc.id);
      if (failIds.has(loc.id)) throw new Error("tunnel failed for " + loc.id);
      return loc;
    },
    disconnect: async () => {},
  };
  vpn.connects = connects;
  return vpn;
}

test("signup VPN: each account draws a fresh non-Muse location, no repeat, and the row records it", async () => {
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-signup.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerSignup } = require("../lib/runner");
  const { loadResults: loadSignup } = require("../lib/results");
  const vpn = signupVpnFactory();
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.signupLocation ? opts.signupLocation.id : null);
    return { ...createdRow(opts.domainMail, "us-nyc"), signupGmail: opts.gmail };
  };
  const runner = new RunnerSignup({ createFn, vpnFactory: () => vpn });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2, MAIL3], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.equal(seen.length, 3, "all three accounts ran");
  assert.equal(new Set(seen).size, 3, "no signup location repeated: " + JSON.stringify(seen));
  assert.ok(seen.every((id) => ["de-ber", "fr-par", "nl-ams"].includes(id)), "only non-Muse locations drawn");
  assert.deepEqual(vpn.connects, seen, "one connect per account, in draw order");
  const rows = loadSignup();
  assert.deepEqual(rows.map((r) => r.signupVpnLocation), seen, "the row records the signup city");
  const status = runner.getStatus();
  assert.equal(status.signupVpn.poolCount, 3, "the pool size is visible in status");
  assert.equal(status.signupVpn.enabled, true);
  assert.equal(status.signupVpn.failedCount, 0);
});

test("signup VPN: an empty pool falls back to VPN-off signup", async () => {
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-signup-empty.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerEmpty } = require("../lib/runner");
  const { loadResults: loadEmpty } = require("../lib/results");
  const vpn = signupVpnFactory({ pool: [] });
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.signupLocation || null);
    return { ...createdRow(opts.domainMail, "us-nyc"), signupGmail: opts.gmail };
  };
  const runner = new RunnerEmpty({ createFn, vpnFactory: () => vpn });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [null, null], "no signup location — VPN-off, exactly as before");
  assert.deepEqual(vpn.connects, [], "no tunnel attempted");
  assert.ok(loadEmpty().every((r) => r.signupVpnLocation === ""), "rows record VPN-off");
  assert.ok(
    runner.logLines.some((l) => /no non-Muse \.ovpn files/.test(l.msg)),
    "the fallback is logged"
  );
});

test("signup VPN: a failed connect tries the next location and never hands the failed city out again", async () => {
  // Drive the connect directly with a fixed (unshuffled) deck so
  // the draw order is deterministic — the shuffled deck in a real
  // run would make "de-ber fails first" a matter of luck.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-signup-fail.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerFail } = require("../lib/runner");
  const vpn = signupVpnFactory({ failIds: new Set(["de-ber"]) });
  const runner = new RunnerFail({ createFn: async () => ({}), vpnFactory: () => vpn });
  runner._signupPool = [...SIGNUP_POOL];
  runner._signupDeck = [...SIGNUP_POOL]; // fixed order: de-ber first
  runner._signupFailed = new Set();
  runner._vpn = vpn;
  const first = await runner._connectSignupVpn();
  assert.equal(first && first.id, "fr-par", "the next location was tried after the failure");
  assert.ok(runner._signupFailed.has("de-ber"), "the failed city is remembered for the run");
  assert.deepEqual(vpn.connects, ["de-ber", "fr-par"], "one failed attempt, then the next city");
  const second = await runner._connectSignupVpn();
  assert.equal(second && second.id, "nl-ams", "the failed city is never handed out again");
});

test("signup VPN: when every draw fails, the account still signs up VPN-off", async () => {
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-signup-allfail.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerAllFail } = require("../lib/runner");
  const { loadResults: loadAllFail } = require("../lib/results");
  const vpn = signupVpnFactory({ failIds: new Set(["de-ber", "fr-par", "nl-ams"]) });
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.signupLocation || null);
    return { ...createdRow(opts.domainMail, "us-nyc"), signupGmail: opts.gmail };
  };
  const runner = new RunnerAllFail({ createFn, vpnFactory: () => vpn });
  assert.equal(runner.start({ emails: [MAIL1], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [null], "all draws failed — VPN-off, the account still ran");
  assert.equal(loadAllFail()[0].signupVpnLocation, "");
  assert.ok(
    runner.logLines.some((l) => /signing up VPN-off for this account/.test(l.msg)),
    "the fallback is logged"
  );
});

test("signup VPN: SIGNUP_VPN=0 turns it off entirely — no tunnel, no location passed", async () => {
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-signup-off.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerOff } = require("../lib/runner");
  const vpn = signupVpnFactory();
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.signupLocation || null);
    return { ...createdRow(opts.domainMail, "us-nyc"), signupGmail: opts.gmail };
  };
  process.env.SIGNUP_VPN = "0";
  try {
    const runner = new RunnerOff({ createFn, vpnFactory: () => vpn });
    assert.equal(runner.start({ emails: [MAIL1], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
    await runner._runPromise;
    assert.deepEqual(seen, [null], "no signup location when disabled");
    assert.deepEqual(vpn.connects, [], "no tunnel attempted when disabled");
    assert.equal(runner.getStatus().signupVpn.enabled, false);
  } finally {
    delete process.env.SIGNUP_VPN;
  }
});

test("signup VPN: the deck cycles instead of stopping when the run outlasts the pool", async () => {
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-signup-cycle.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerCycle } = require("../lib/runner");
  const vpn = signupVpnFactory({ pool: [SIGNUP_POOL[0]] }); // one location, three accounts
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.signupLocation ? opts.signupLocation.id : null);
    return { ...createdRow(opts.domainMail, "us-nyc"), signupGmail: opts.gmail };
  };
  const runner = new RunnerCycle({ createFn, vpnFactory: () => vpn });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2, MAIL3], countries: ["us"], gapMinMs: 0, gapMaxMs: 0 }), true);
  await runner._runPromise;
  assert.deepEqual(seen, ["de-ber", "de-ber", "de-ber"], "the single-location deck cycles");
});
