/**
 * server.test.js — the /api/start gap field.
 *
 * The server runs on an ephemeral port with a stubbed Runner (no
 * browser, no real VPN, no real Gmail). Env is set BEFORE requiring
 * the server (it reads the results path + .ovpn dir at require
 * time). A fake .ovpn file makes the /api/start .ovpn check pass.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "creator-server-"));
process.env.CREATE_GAP_MIN_MS = "5";
process.env.CREATE_GAP_MAX_MS = "10";
process.env.CREATOR_RESULTS_FILE = path.join(tmpDir, "results.json");
const ovpnDir = path.join(tmpDir, "ovpn");
fs.mkdirSync(ovpnDir, { recursive: true });
fs.writeFileSync(path.join(ovpnDir, "us-nyc.prod.surfshark.com.udp.ovpn"), "");
process.env.OVPN_DIR = ovpnDir;

const test = require("node:test");
const assert = require("node:assert/strict");
const { server, runner } = require("../server");
const { loadResults } = require("../lib/results");

// No browser, no tunnel: the run just records "created" rows.
runner._createFn = async (opts) => ({
  gmail: opts.gmail,
  domainMail: opts.domainMail,
  createdAt: "2026-12-01T06:00:00.000Z",
  accessedAt: "2026-12-01T06:01:00.000Z",
  status: "created",
  error: "",
  vpnLocation: "us-nyc",
});
runner._vpnFactory = () => ({
  locations: () => [{ id: "us-nyc", label: "US NYC", country: "us", file: "x.ovpn", files: ["x.ovpn"] }],
  disconnect: async () => {},
});

let port;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function postStart(body) {
  const r = await fetch(`http://127.0.0.1:${port}/api/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, body: d };
}

test("invalid gap values are rejected with 400 and no run starts", async () => {
  const bad = [
    { gapMinSec: -1, gapMaxSec: 0 },
    { gapMinSec: 0, gapMaxSec: -5 },
    { gapMinSec: 1.5, gapMaxSec: 2 },
    { gapMinSec: "abc", gapMaxSec: 0 },
    { gapMinSec: 10, gapMaxSec: 5 },
  ];
  for (let i = 0; i < bad.length; i++) {
    const { status, body } = await postStart({
      gmail: "g@gmail.com",
      mails: [`badgap${i}@x.com`],
      countries: ["us"],
      ...bad[i],
    });
    assert.equal(status, 400, "case " + JSON.stringify(bad[i]) + " should be 400, got " + status);
    assert.match(String(body.error || ""), /gap/i);
    assert.equal(runner.running, false);
  }
});

test("a batch naming a sale account is refused with 400", async () => {
  const { status, body } = await postStart({
    gmail: "g@gmail.com",
    mails: ["muse8upmd@myyportfolio.cyou", "muse14uoun@myyportfolio.cyou"],
    countries: ["us"],
    gapMinSec: 0,
    gapMaxSec: 0,
  });
  assert.equal(status, 400);
  assert.match(String(body.error || ""), /muse14uoun@myyportfolio\.cyou/);
  assert.match(String(body.error || ""), /sale/i);
  assert.equal(runner.running, false);
});

test("gap 0/0 starts a batch that runs back to back", async () => {
  const started = Date.now();
  const { status } = await postStart({
    gmail: "g@gmail.com",
    mails: ["gap0a@x.com", "gap0b@x.com"],
    countries: ["us"],
    gapMinSec: 0,
    gapMaxSec: 0,
  });
  assert.equal(status, 202);
  await runner._runPromise;
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, "gap-0 run took " + elapsed + "ms, expected < 2000ms");
  const rows = loadResults().filter((r) => r.domainMail.startsWith("gap0"));
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status === "created"));
});

test("no gap fields falls back to the .env gap", async () => {
  const { status } = await postStart({
    gmail: "g@gmail.com",
    mails: ["gapenv@x.com"],
    countries: ["us"],
  });
  assert.equal(status, 202);
  await runner._runPromise;
  const rows = loadResults().filter((r) => r.domainMail === "gapenv@x.com");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "created");
});

test("headed: true is accepted and forwarded to the run", async () => {
  const seen = [];
  const prev = runner._createFn;
  runner._createFn = async (opts) => {
    seen.push(opts.headed);
    return prev(opts);
  };
  try {
    const { status, body } = await postStart({
      gmail: "g@gmail.com",
      mails: ["headed1@x.com"],
      countries: ["us"],
      headed: true,
      gapMinSec: 0,
      gapMaxSec: 0,
    });
    assert.equal(status, 202);
    assert.equal(body.headed, true);
    await runner._runPromise;
    assert.deepEqual(seen, [true]);
  } finally {
    runner._createFn = prev;
  }
});

test("the form has a headed checkbox, off by default, sent with the batch", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /<input type="checkbox" id="headed">/);
  assert.ok(html.includes("Browser window dikhao"));
  assert.ok(!/id="headed"[^>]*checked/.test(html), "unchecked by default");
  assert.ok(html.includes('headed: $("headed").checked'));
});

test("the form defaults the gap to 0/0", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /id="gap-min"[^>]*value="0"/);
  assert.match(html, /id="gap-max"[^>]*value="0"/);
  assert.ok(html.includes("gapMinSec"));
  assert.ok(html.includes("gapMaxSec"));
});
