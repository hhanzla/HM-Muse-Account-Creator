/**
 * runner.test.js — a run shares one failed-locations set across accounts.
 *
 * Env is set BEFORE requiring the runner (it reads gaps + the results
 * path at require time). The browser work is stubbed: createFn records
 * what it was given, and the VPN is a stub with two locations.
 * The results file is a temp file — the real data/results.json is
 * never touched. The batch is the email.txt list: one mail per
 * account, in order — no creation Gmail, no count.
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

function createdRow(gmail, vpnLocation) {
  return {
    gmail,
    createdAt: "2026-12-01T06:00:00.000Z",
    accessedAt: "2026-12-01T06:02:00.000Z",
    status: "created",
    error: "",
    vpnLocation: vpnLocation || "us-lax",
  };
}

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
  assert.deepEqual(status.gmailConnected, { otp: false });
  assert.equal(typeof status.otpInbox, "string", "otpInbox is always a string");
  process.env.FORWARD_GMAIL = "hazzimasood@gmail.com";
  try {
    assert.equal(runner.getStatus().otpInbox, "hazzimasood@gmail.com", "FORWARD_GMAIL is the OTP inbox address");
  } finally {
    delete process.env.FORWARD_GMAIL;
  }
});

test("vpnFromStart is passed through to each account and reported in status", async () => {
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.vpnFromStart);
    return createdRow(opts.gmail, "us-lax");
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  // Fresh results file for this test (same tmp dir, new name) — the
  // shared file must stay clean for the failed-locations test below,
  // which asserts exactly 2 rows in it.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-vpnfromstart.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerVpn } = require("../lib/runner");
  const runner = new RunnerVpn({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"], vpnFromStart: true }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [true, true], "one flag per account");
  assert.equal(runner.vpnFromStart, true);
  assert.equal(runner.getStatus().vpnFromStart, true);
});

test("vpnFromStart defaults to off", async () => {
  const seen = [];
  const createFn = async (opts) => {
    seen.push(opts.vpnFromStart);
    return createdRow(opts.gmail, "us-lax");
  };
  const vpnFactory = () => ({
    locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "nyc.ovpn", files: ["nyc.ovpn"] }],
    disconnect: async () => {},
  });
  // Fresh results file for this test — same reason as above.
  process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results-vpnfromstart-off.json");
  delete require.cache[require.resolve("../lib/results")];
  delete require.cache[require.resolve("../lib/runner")];
  const { Runner: RunnerVpnOff } = require("../lib/runner");
  const runner = new RunnerVpnOff({ createFn, vpnFactory });
  assert.equal(runner.start({ emails: [MAIL1], countries: ["us"] }), true);
  await runner._runPromise;
  assert.deepEqual(seen, [false], "off unless the checkbox says so");
  assert.equal(runner.getStatus().vpnFromStart, false);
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
      return createdRow(opts.gmail, "us-lax");
    }
    return createdRow(opts.gmail, "us-lax");
  };
  const vpnFactory = () => ({
    locations: () => locations,
    disconnect: async () => {},
  });
  const runner = new Runner({ createFn, vpnFactory });

  assert.equal(runner.start({ emails: [MAIL1, MAIL2], countries: ["us"] }), true);
  await runner._runPromise;

  assert.equal(calls.length, 2);
  // Each account is created on its own muse-mail from email.txt.
  assert.equal(calls[0].gmail, MAIL1);
  assert.equal(calls[1].gmail, MAIL2);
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
  assert.ok(rows.every((r) => !("domainMail" in r)), "no domainMail field — the flow has no domain mail");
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
    seen.push(opts.gmail);
    return createdRow(opts.gmail, "us-nyc");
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
    return createdRow(opts.gmail, "us-nyc");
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
      return createdRow(opts.gmail, "us-nyc");
    }
    // Second account: us-nyc (the working one) failed during its bypass.
    opts.failedLocations.add("us-nyc");
    return createdRow(opts.gmail, "us-lax");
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
    return createdRow(opts.gmail, "us-nyc");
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
    return createdRow(opts.gmail, "us-nyc");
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
    return createdRow(opts.gmail, "us-nyc");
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
    return createdRow(opts.gmail, "us-nyc");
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
      return createdRow(opts.gmail, "");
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
