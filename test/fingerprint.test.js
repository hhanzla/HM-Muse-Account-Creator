/**
 * fingerprint.test.js — one stable fingerprint per account (v2 stealth).
 *
 * The city → timezone/locale mapping is pure data (no browser). The
 * generator is the real Apify fingerprint-generator (pure JS, no
 * browser needed). Injection is exercised against a stub browser
 * context that records what newInjectedContext passes it — the real
 * injector code runs, the browser does not.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "creator-fingerprint-"));
const STORE = path.join(tmpDir, "fingerprints.json");

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  FORCED_LOCALE,
  cityProfile,
  acceptLanguageFor,
  languagesFor,
  loadFingerprints,
  saveFingerprints,
  generateFingerprint,
  getOrCreateFingerprint,
  createStealthContext,
} = require("../lib/fingerprint");

test("cityProfile: known cities map to their timezone + coordinates; locale is always en-US", () => {
  const cases = [
    ["us-ash", "America/New_York", "en-US"],
    ["us-atl", "America/New_York", "en-US"],
    ["us-chi", "America/Chicago", "en-US"],
    ["us-dal", "America/Chicago", "en-US"],
    ["us-den", "America/Denver", "en-US"],
    ["us-phx", "America/Phoenix", "en-US"],
    ["us-lax", "America/Los_Angeles", "en-US"],
    ["us-bdn", "America/Los_Angeles", "en-US"],
    ["ca-tor", "America/Toronto", "en-US"],
    ["ca-van", "America/Vancouver", "en-US"],
    ["jp-tyo", "Asia/Tokyo", "en-US"],
    ["jp-osa", "Asia/Tokyo", "en-US"],
    ["sg-sin", "Asia/Singapore", "en-US"],
    ["mx-mex", "America/Mexico_City", "en-US"],
    ["au-syd", "Australia/Sydney", "en-US"],
    ["au-per", "Australia/Perth", "en-US"],
    ["au-mel", "Australia/Melbourne", "en-US"],
    ["gb-lon", "Europe/London", "en-US"],
    ["uk-lon", "Europe/London", "en-US"],
    // Non-Muse countries (signup VPN pool, 2026-12-06): the
    // fingerprint follows the signup exit city for timezone, not
    // for language — the page is always en-US (a Spanish exit IP
    // once rendered the signup page in Spanish).
    ["de-ber", "Europe/Berlin", "en-US"],
    ["fr-par", "Europe/Paris", "en-US"],
    ["in-mum", "Asia/Kolkata", "en-US"],
    ["br-sao", "America/Sao_Paulo", "en-US"],
    ["nl-ams", "Europe/Amsterdam", "en-US"],
    ["es-mad", "Europe/Madrid", "en-US"],
  ];
  for (const [id, tz, locale] of cases) {
    const p = cityProfile(id);
    assert.equal(p.timezoneId, tz, id + " timezone");
    assert.equal(p.locale, locale, id + " locale");
    assert.equal(typeof p.geolocation.latitude, "number", id + " has a latitude");
    assert.equal(typeof p.geolocation.longitude, "number", id + " has a longitude");
  }
  const ash = cityProfile("us-ash");
  assert.ok(Math.abs(ash.geolocation.latitude - 39.04) < 0.1, "Ashburn latitude is plausible");
  assert.ok(Math.abs(ash.geolocation.longitude + 77.49) < 0.1, "Ashburn longitude is plausible");
});

test("cityProfile: unknown city → country default; unknown country/empty → US default", () => {
  assert.deepEqual(cityProfile("us-zzz"), cityProfile("us-nyc"), "unknown US city → US default");
  assert.equal(cityProfile("ca-zzz").timezoneId, "America/Toronto", "unknown CA city → CA default");
  assert.equal(cityProfile("jp-zzz").locale, "en-US", "unknown JP city → forced en-US locale");
  assert.equal(cityProfile("xx-yyy").timezoneId, "America/New_York", "unknown country → US default");
  assert.equal(cityProfile("xx-yyy").locale, "en-US", "unknown country → US locale");
  assert.equal(cityProfile("").locale, "en-US", "empty id → US default");
  assert.equal(cityProfile(null).timezoneId, "America/New_York", "null id → US default");
});

test("FORCED_LOCALE: the page language is always en-US, whatever the exit city", () => {
  assert.equal(FORCED_LOCALE, "en-US");
  // A Spanish exit IP (the live 6 Dec 2026 bug: the signup page
  // rendered in Spanish) still gets an English page — timezone
  // follows Madrid, language does not.
  const madrid = cityProfile("es-mad");
  assert.equal(madrid.timezoneId, "Europe/Madrid", "timezone follows the signup city");
  assert.equal(madrid.locale, "en-US", "language is forced en-US");
  assert.ok(Math.abs(madrid.geolocation.latitude - 40.42) < 0.1, "Madrid latitude is plausible");
  assert.ok(Math.abs(madrid.geolocation.longitude + 3.7) < 0.1, "Madrid longitude is plausible");
  const tokyo = cityProfile("jp-tyo");
  assert.equal(tokyo.timezoneId, "Asia/Tokyo", "timezone follows the signup city");
  assert.equal(tokyo.locale, "en-US", "language is forced en-US");
});

test("acceptLanguageFor / languagesFor: headers and navigator agree with the locale", () => {
  assert.equal(acceptLanguageFor("en-US"), "en-US,en;q=0.9");
  assert.equal(acceptLanguageFor("en-GB"), "en-GB,en;q=0.9");
  assert.equal(acceptLanguageFor("ja-JP"), "ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7");
  assert.equal(acceptLanguageFor("es-MX"), "es-MX,es;q=0.9,en-US;q=0.8,en;q=0.7");
  assert.deepEqual(languagesFor("ja-JP"), ["ja-JP", "ja", "en-US", "en"]);
  assert.deepEqual(languagesFor("en-GB"), ["en-GB", "en"]);
});

test("generateFingerprint: desktop Windows Chrome, language forced to en-US", () => {
  const fp = generateFingerprint(cityProfile("jp-tyo"));
  const nav = fp.fingerprint.navigator;
  assert.match(nav.userAgent, /Windows NT 10\.0/, "Windows UA: " + nav.userAgent);
  assert.match(nav.userAgent, /Chrome\/\d+/, "Chrome UA: " + nav.userAgent);
  assert.equal(nav.platform, "Win32");
  assert.equal(nav.language, "en-US", "language is forced en-US even for a Tokyo exit IP");
  assert.deepEqual(nav.languages, ["en-US", "en"]);
  assert.ok(nav.hardwareConcurrency >= 2, "plausible core count");
  assert.ok(fp.fingerprint.screen.width >= 1280, "desktop screen width");
  assert.ok(fp.headers, "headers travel with the fingerprint");
});

test("getOrCreateFingerprint: generated once per mail, reused on re-runs", () => {
  const mail = "muse9xxxx@devlink.bond";
  const first = getOrCreateFingerprint({ mail, locationId: "us-ash", fingerprintsFile: STORE });
  assert.equal(first.isNew, true, "first run generates");
  assert.equal(first.profile.timezoneId, "America/New_York");
  const second = getOrCreateFingerprint({ mail, locationId: "us-ash", fingerprintsFile: STORE });
  assert.equal(second.isNew, false, "second run reuses the stored fingerprint");
  assert.equal(
    second.fingerprint.fingerprint.navigator.userAgent,
    first.fingerprint.fingerprint.navigator.userAgent,
    "same UA across runs — the identity is stable"
  );
  assert.deepEqual(second.fingerprint, first.fingerprint, "the whole fingerprint object is reused");

  const other = getOrCreateFingerprint({ mail: "muse10yyyy@myyportfolio.cyou", locationId: "us-ash", fingerprintsFile: STORE });
  assert.equal(other.isNew, true, "another mail gets its own fingerprint");
  const store = loadFingerprints(STORE);
  assert.equal(Object.keys(store).length, 2, "two accounts stored");
  assert.notDeepEqual(
    store["muse10yyyy@myyportfolio.cyou"].fingerprint,
    store[mail].fingerprint,
    "two accounts do not share one fingerprint"
  );
});

test("getOrCreateFingerprint: the language stays en-US when the city changes", () => {
  const mail = "muse11zzzz@sideproject.cyou";
  const us = getOrCreateFingerprint({ mail, locationId: "us-ash", fingerprintsFile: STORE });
  assert.equal(us.fingerprint.fingerprint.navigator.language, "en-US");
  const ua = us.fingerprint.fingerprint.navigator.userAgent;
  const jp = getOrCreateFingerprint({ mail, locationId: "jp-tyo", fingerprintsFile: STORE });
  assert.equal(jp.isNew, false, "same account, same identity");
  assert.equal(jp.fingerprint.fingerprint.navigator.userAgent, ua, "UA unchanged when the city changes");
  assert.equal(jp.fingerprint.fingerprint.navigator.language, "en-US", "language stays en-US on a Tokyo exit IP");
  assert.equal(jp.profile.timezoneId, "Asia/Tokyo", "timezone follows the new city");
  assert.equal(loadFingerprints(STORE)[mail].locale, "en-US", "the stored entry records the forced locale");
});

test("loadFingerprints: missing or corrupt file → empty store, never a throw", () => {
  assert.deepEqual(loadFingerprints(path.join(tmpDir, "nope.json")), {});
  const bad = path.join(tmpDir, "bad.json");
  fs.writeFileSync(bad, "{not json", "utf8");
  assert.deepEqual(loadFingerprints(bad), {});
});

test("saveFingerprints: atomic write (no half-written file)", () => {
  const file = path.join(tmpDir, "atomic.json");
  saveFingerprints({ a: { mail: "a" } }, file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { a: { mail: "a" } });
  assert.equal(fs.existsSync(file + ".tmp"), false, "no tmp file left behind");
});

test("createStealthContext: the real injector gets the city profile as context options", async () => {
  const seen = {};
  const fakeContext = {
    browser() {
      return { browserType: () => ({ name: () => "chromium" }) };
    },
    async setExtraHTTPHeaders(headers) {
      seen.extraHeaders = headers;
    },
    on() {},
    async addInitScript({ content }) {
      seen.initScript = content;
    },
  };
  const fakeBrowser = {
    async newContext(options) {
      seen.newContextOptions = options;
      return fakeContext;
    },
  };
  const logs = [];
  const { context, profile, isNew } = await createStealthContext(fakeBrowser, {
    mail: "muse12aaaa@devlink.bond",
    locationId: "au-per",
    fingerprintsFile: STORE,
    onLog: (m) => logs.push(m),
  });
  assert.equal(context, fakeContext, "returns the injected context");
  assert.equal(isNew, true);
  assert.equal(profile.timezoneId, "Australia/Perth");
  assert.equal(profile.locale, "en-US", "locale is forced en-US, timezone follows the VPN city");
  const opts = seen.newContextOptions;
  assert.equal(opts.timezoneId, "Australia/Perth", "timezone follows the VPN city");
  assert.equal(opts.locale, "en-US", "locale is forced en-US");
  assert.deepEqual(opts.geolocation, profile.geolocation, "geolocation follows the VPN city");
  assert.deepEqual(opts.permissions, ["geolocation"]);
  assert.equal(opts.extraHTTPHeaders["accept-language"], "en-US,en;q=0.9", "Accept-Language is en-US");
  assert.match(opts.userAgent, /Windows NT 10\.0/, "the generated UA is the context UA");
  assert.ok(typeof seen.initScript === "string" && seen.initScript.length > 100, "a fingerprint init script was attached");
  assert.ok(logs.some((m) => /Stealth context ready/.test(m)), "the setup is logged");
});

test("createStealthContext: a second run reuses the stored fingerprint in the context", async () => {
  const uas = [];
  const fakeBrowser = {
    async newContext(options) {
      uas.push(options.userAgent);
      return {
        browser() {
          return { browserType: () => ({ name: () => "chromium" }) };
        },
        async setExtraHTTPHeaders() {},
        on() {},
        async addInitScript() {},
      };
    },
  };
  const mail = "muse13bbbb@devlink.bond";
  await createStealthContext(fakeBrowser, { mail, locationId: "us-bos", fingerprintsFile: STORE });
  await createStealthContext(fakeBrowser, { mail, locationId: "us-bos", fingerprintsFile: STORE });
  assert.equal(uas.length, 2, "two contexts created");
  assert.equal(uas[0], uas[1], "the same UA on both runs — one identity per account");
});
