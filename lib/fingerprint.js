/**
 * fingerprint.js — one stable, plausible browser fingerprint per
 * account (v2 stealth).
 * ================================
 * The rule every source agrees on: rotate fingerprints per session,
 * never per request or page load, and keep every attribute
 * consistent inside one session. A fingerprint that changes mid-
 * session — or a canvas/WebGL hash that differs between two renders
 * of the same page — is a stronger detection signal than any single
 * common value. So this module does three things and nothing more:
 *
 * 1. Generate ONE fingerprint per account with Apify's
 *    fingerprint-generator (Bayesian network over real-world
 *    telemetry, so OS ↔ screen ↔ fonts ↔ GPU all agree),
 *    constrained to desktop + Windows + Chrome.
 * 2. Persist it in data/fingerprints.json (gitignored, like
 *    data/results.json; never committed) keyed by the account's
 *    domain mail, so a re-run of the same account reuses the SAME
 *    fingerprint. The generator exposes no seed, so persistence —
 *    not seeded generation — is what makes a fingerprint stable
 *    across runs. Language follows the CURRENT run's VPN city on
 *    every load (the identity stays stable, the locale follows
 *    the exit IP).
 * 3. Inject it into a fresh Playwright context with
 *    fingerprint-injector's newInjectedContext, with the context's
 *    timezoneId / locale / geolocation set from the account's VPN
 *    exit city — a US IP with a PK timezone is a mismatch tell.
 *
 * Canvas / WebGL / audio are deliberately NOT touched: the injected
 * fingerprint carries the generator's real sampled values, and real
 * Chrome on a real GPU renders a genuine, stable hash for free.
 * No fake plugin arrays, no hardcoded hardwareConcurrency, no
 * navigator.languages getters, no webdriver delete — less faking
 * is more consistent.
 *
 * The VPN city is known only at the waitlist bypass, which runs
 * AFTER the context is created — so the caller passes the EXPECTED
 * city: the batch's working location when one exists, else the
 * first location in the ordered list (US first). A city-level
 * mismatch inside the same country (e.g. New York timezone with a
 * Los Angeles IP) is coherent at country level; a cross-country
 * mismatch is what must never happen, and the country default
 * below guarantees it.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
// CREATOR_FINGERPRINTS_FILE overrides the path (used by the tests
// so they never touch the real data/fingerprints.json).
const FINGERPRINTS_FILE =
  process.env.CREATOR_FINGERPRINTS_FILE || path.join(DATA_DIR, "fingerprints.json");

// Per-country defaults: timezone + locale + the main city's
// coordinates. An unknown city in a known country falls back here;
// an unknown country falls back to the US default.
const COUNTRY_DEFAULTS = {
  us: { timezoneId: "America/New_York", locale: "en-US", latitude: 40.7128, longitude: -74.006 },
  ca: { timezoneId: "America/Toronto", locale: "en-CA", latitude: 43.6532, longitude: -79.3832 },
  jp: { timezoneId: "Asia/Tokyo", locale: "ja-JP", latitude: 35.6762, longitude: 139.6503 },
  sg: { timezoneId: "Asia/Singapore", locale: "en-SG", latitude: 1.3521, longitude: 103.8198 },
  mx: { timezoneId: "America/Mexico_City", locale: "es-MX", latitude: 19.4326, longitude: -99.1332 },
  au: { timezoneId: "Australia/Sydney", locale: "en-AU", latitude: -33.8688, longitude: 151.2093 },
  gb: { timezoneId: "Europe/London", locale: "en-GB", latitude: 51.5074, longitude: -0.1278 },
};

// Known Surfshark city codes → timezone + coordinates. The locale
// comes from the country default above. City ids look like
// "us-ash" (Ashburn VA), "ca-tor", "jp-tyo", "au-per".
const CITY_TIMEZONES = {
  // US — Eastern (America/New_York)
  "us-ash": { timezoneId: "America/New_York", latitude: 39.0438, longitude: -77.4874 },
  "us-atl": { timezoneId: "America/New_York", latitude: 33.749, longitude: -84.388 },
  "us-bos": { timezoneId: "America/New_York", latitude: 42.3601, longitude: -71.0589 },
  "us-buf": { timezoneId: "America/New_York", latitude: 42.8864, longitude: -78.8784 },
  "us-cha": { timezoneId: "America/New_York", latitude: 35.2271, longitude: -80.8431 },
  "us-cin": { timezoneId: "America/New_York", latitude: 39.1031, longitude: -84.512 },
  "us-cle": { timezoneId: "America/New_York", latitude: 41.4993, longitude: -81.6944 },
  "us-col": { timezoneId: "America/New_York", latitude: 39.9612, longitude: -82.9988 },
  "us-det": { timezoneId: "America/New_York", latitude: 42.3314, longitude: -83.0458 },
  "us-ind": { timezoneId: "America/New_York", latitude: 39.7684, longitude: -86.1581 },
  "us-mia": { timezoneId: "America/New_York", latitude: 25.7617, longitude: -80.1918 },
  "us-nyc": { timezoneId: "America/New_York", latitude: 40.7128, longitude: -74.006 },
  "us-orl": { timezoneId: "America/New_York", latitude: 28.5383, longitude: -81.3792 },
  "us-pit": { timezoneId: "America/New_York", latitude: 40.4406, longitude: -79.9959 },
  "us-rdu": { timezoneId: "America/New_York", latitude: 35.7796, longitude: -78.6382 },
  "us-rich": { timezoneId: "America/New_York", latitude: 37.5407, longitude: -77.436 },
  "us-tpa": { timezoneId: "America/New_York", latitude: 27.9506, longitude: -82.4572 },
  // US — Central (America/Chicago)
  "us-aus": { timezoneId: "America/Chicago", latitude: 30.2672, longitude: -97.7431 },
  "us-bna": { timezoneId: "America/Chicago", latitude: 36.1627, longitude: -86.7816 },
  "us-chi": { timezoneId: "America/Chicago", latitude: 41.8781, longitude: -87.6298 },
  "us-dal": { timezoneId: "America/Chicago", latitude: 32.7767, longitude: -96.797 },
  "us-hou": { timezoneId: "America/Chicago", latitude: 29.7604, longitude: -95.3698 },
  "us-kc": { timezoneId: "America/Chicago", latitude: 39.0997, longitude: -94.5786 },
  "us-mem": { timezoneId: "America/Chicago", latitude: 35.1495, longitude: -90.049 },
  "us-mil": { timezoneId: "America/Chicago", latitude: 43.0389, longitude: -87.9065 },
  "us-msp": { timezoneId: "America/Chicago", latitude: 44.9778, longitude: -93.265 },
  "us-okc": { timezoneId: "America/Chicago", latitude: 35.4676, longitude: -97.5164 },
  "us-stl": { timezoneId: "America/Chicago", latitude: 38.627, longitude: -90.1994 },
  // US — Mountain (America/Denver; Phoenix has no DST)
  "us-den": { timezoneId: "America/Denver", latitude: 39.7392, longitude: -104.9903 },
  "us-phx": { timezoneId: "America/Phoenix", latitude: 33.4484, longitude: -112.074 },
  "us-slc": { timezoneId: "America/Denver", latitude: 40.7608, longitude: -111.891 },
  // US — Pacific (America/Los_Angeles)
  "us-bdn": { timezoneId: "America/Los_Angeles", latitude: 44.0582, longitude: -121.3153 },
  "us-las": { timezoneId: "America/Los_Angeles", latitude: 36.1699, longitude: -115.1398 },
  "us-lax": { timezoneId: "America/Los_Angeles", latitude: 34.0522, longitude: -118.2437 },
  "us-pdx": { timezoneId: "America/Los_Angeles", latitude: 45.5152, longitude: -122.6784 },
  "us-sac": { timezoneId: "America/Los_Angeles", latitude: 38.5816, longitude: -121.4944 },
  "us-sd": { timezoneId: "America/Los_Angeles", latitude: 32.7157, longitude: -117.1611 },
  "us-sea": { timezoneId: "America/Los_Angeles", latitude: 47.6062, longitude: -122.3321 },
  "us-sfo": { timezoneId: "America/Los_Angeles", latitude: 37.7749, longitude: -122.4194 },
  "us-sjc": { timezoneId: "America/Los_Angeles", latitude: 37.3387, longitude: -121.8853 },
  // Canada
  "ca-cal": { timezoneId: "America/Edmonton", latitude: 51.0447, longitude: -114.0719 },
  "ca-edm": { timezoneId: "America/Edmonton", latitude: 53.5461, longitude: -113.4938 },
  "ca-hal": { timezoneId: "America/Halifax", latitude: 44.6488, longitude: -63.5752 },
  "ca-mon": { timezoneId: "America/Toronto", latitude: 45.5017, longitude: -73.5673 },
  "ca-ott": { timezoneId: "America/Toronto", latitude: 45.4215, longitude: -75.6972 },
  "ca-tor": { timezoneId: "America/Toronto", latitude: 43.6532, longitude: -79.3832 },
  "ca-van": { timezoneId: "America/Vancouver", latitude: 49.2827, longitude: -123.1207 },
  "ca-win": { timezoneId: "America/Winnipeg", latitude: 49.8951, longitude: -97.1384 },
  // Japan
  "jp-osa": { timezoneId: "Asia/Tokyo", latitude: 34.6937, longitude: 135.5023 },
  "jp-tyo": { timezoneId: "Asia/Tokyo", latitude: 35.6762, longitude: 139.6503 },
  // Singapore
  "sg-sin": { timezoneId: "Asia/Singapore", latitude: 1.3521, longitude: 103.8198 },
  // Mexico
  "mx-gdl": { timezoneId: "America/Mexico_City", latitude: 20.6597, longitude: -103.3496 },
  "mx-mex": { timezoneId: "America/Mexico_City", latitude: 19.4326, longitude: -99.1332 },
  // Australia
  "au-ade": { timezoneId: "Australia/Adelaide", latitude: -34.9285, longitude: 138.6007 },
  "au-bne": { timezoneId: "Australia/Brisbane", latitude: -27.4698, longitude: 153.0251 },
  "au-can": { timezoneId: "Australia/Sydney", latitude: -35.2809, longitude: 149.13 },
  "au-mel": { timezoneId: "Australia/Melbourne", latitude: -37.8136, longitude: 144.9631 },
  "au-per": { timezoneId: "Australia/Perth", latitude: -31.9505, longitude: 115.8605 },
  "au-syd": { timezoneId: "Australia/Sydney", latitude: -33.8688, longitude: 151.2093 },
  // United Kingdom
  "gb-edi": { timezoneId: "Europe/London", latitude: 55.9533, longitude: -3.1883 },
  "gb-gla": { timezoneId: "Europe/London", latitude: 55.8642, longitude: -4.2518 },
  "gb-lon": { timezoneId: "Europe/London", latitude: 51.5074, longitude: -0.1278 },
  "gb-man": { timezoneId: "Europe/London", latitude: 53.4808, longitude: -2.2426 },
};

/**
 * The context profile for a VPN location id ("us-ash", "ca-tor",
 * "uk-lon" — "uk" is the Surfshark spelling of "gb"): timezoneId,
 * locale and geolocation, all agreeing with the exit city.
 * Unknown city → its country default; unknown/empty id → US default.
 */
function cityProfile(locationId) {
  const id = String(locationId || "").trim().toLowerCase();
  const m = id.match(/^([a-z]{2})-/);
  const country = m ? (m[1] === "uk" ? "gb" : m[1]) : "";
  const def = COUNTRY_DEFAULTS[country] || COUNTRY_DEFAULTS.us;
  const city = CITY_TIMEZONES[id];
  if (city) {
    return {
      timezoneId: city.timezoneId,
      locale: def.locale,
      geolocation: { latitude: city.latitude, longitude: city.longitude },
    };
  }
  return {
    timezoneId: def.timezoneId,
    locale: def.locale,
    geolocation: { latitude: def.latitude, longitude: def.longitude },
  };
}

/** Accept-Language header value matching a locale ("ja-JP" → "ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7"). */
function acceptLanguageFor(locale) {
  const loc = String(locale || "en-US");
  const lang = loc.split("-")[0];
  if (lang === "en") return loc + ",en;q=0.9";
  return loc + "," + lang + ";q=0.9,en-US;q=0.8,en;q=0.7";
}

/** navigator.languages matching a locale: [locale, lang, "en-US", "en"] (en locales: [locale, "en"]). */
function languagesFor(locale) {
  const loc = String(locale || "en-US");
  const lang = loc.split("-")[0];
  if (lang === "en") return [loc, "en"];
  return [loc, lang, "en-US", "en"];
}

/** Load the persisted fingerprint store ({ mail → entry }); {} when missing/corrupt. */
function loadFingerprints(fingerprintsFile) {
  const file = fingerprintsFile || FINGERPRINTS_FILE;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

/** Save the store atomically (tmp file + rename, like results.json). */
function saveFingerprints(store, fingerprintsFile) {
  const file = fingerprintsFile || FINGERPRINTS_FILE;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

/**
 * Generate one fingerprint (desktop + Windows + Chrome) and bend its
 * language to the profile locale so navigator.language, languages
 * and the Accept-Language header all agree with the VPN city.
 * `generatorModule` is injectable for tests (defaults to the real
 * fingerprint-generator).
 */
function generateFingerprint(profile, generatorModule) {
  const { FingerprintGenerator } = generatorModule || require("fingerprint-generator");
  const generator = new FingerprintGenerator({
    devices: ["desktop"],
    operatingSystems: ["windows"],
    browsers: ["chrome"],
  });
  const fp = generator.getFingerprint();
  fp.fingerprint.navigator.language = profile.locale;
  fp.fingerprint.navigator.languages = languagesFor(profile.locale);
  return fp;
}

/**
 * The stored fingerprint for an account mail, or a freshly generated
 * one (saved at once). The identity (UA, screen, hardware, GPU) is
 * stable across runs; the language follows the CURRENT run's VPN
 * city, and the stored entry is updated when it changes.
 * Returns { fingerprint, profile, isNew }.
 */
function getOrCreateFingerprint({ mail, locationId, fingerprintsFile, generatorModule } = {}) {
  const key = String(mail || "").trim().toLowerCase();
  if (!key) throw new Error("No account mail given for the fingerprint.");
  const profile = cityProfile(locationId);
  const store = loadFingerprints(fingerprintsFile);
  const existing = store[key];
  // The stored value is the BrowserFingerprintWithHeaders wrapper
  // ({ headers, fingerprint }) — the navigator lives one level in.
  const stored = existing && existing.fingerprint;
  if (stored && stored.fingerprint && stored.fingerprint.navigator) {
    stored.fingerprint.navigator.language = profile.locale;
    stored.fingerprint.navigator.languages = languagesFor(profile.locale);
    existing.locationId = locationId || existing.locationId || "";
    existing.timezoneId = profile.timezoneId;
    existing.locale = profile.locale;
    saveFingerprints(store, fingerprintsFile);
    return { fingerprint: stored, profile, isNew: false };
  }
  const fingerprint = generateFingerprint(profile, generatorModule);
  store[key] = {
    mail: key,
    locationId: locationId || "",
    timezoneId: profile.timezoneId,
    locale: profile.locale,
    savedAt: new Date().toISOString(),
    fingerprint,
  };
  saveFingerprints(store, fingerprintsFile);
  return { fingerprint, profile, isNew: true };
}

/**
 * Create a Playwright browser context with the account's fingerprint
 * injected: the generated UA + viewport + headers, the VPN city's
 * timezone/locale/geolocation, and the matching Accept-Language.
 * Returns { context, fingerprint, profile, isNew }.
 * `injectorModule` / `generatorModule` are injectable for tests.
 */
async function createStealthContext(browser, { mail, locationId, fingerprintsFile, onLog, injectorModule, generatorModule } = {}) {
  const log = (msg) => {
    if (onLog) onLog(msg);
  };
  const { fingerprint, profile, isNew } = getOrCreateFingerprint({
    mail,
    locationId,
    fingerprintsFile,
    generatorModule,
  });
  const { newInjectedContext } = injectorModule || require("fingerprint-injector");
  const context = await newInjectedContext(browser, {
    fingerprint,
    newContextOptions: {
      timezoneId: profile.timezoneId,
      locale: profile.locale,
      geolocation: profile.geolocation,
      permissions: ["geolocation"],
      extraHTTPHeaders: { "accept-language": acceptLanguageFor(profile.locale) },
    },
  });
  log(
    "Stealth context ready (" +
      profile.timezoneId +
      ", " +
      profile.locale +
      (isNew ? ", new fingerprint" : ", saved fingerprint") +
      ")."
  );
  return { context, fingerprint, profile, isNew };
}

module.exports = {
  cityProfile,
  acceptLanguageFor,
  languagesFor,
  loadFingerprints,
  saveFingerprints,
  generateFingerprint,
  getOrCreateFingerprint,
  createStealthContext,
  COUNTRY_DEFAULTS,
  CITY_TIMEZONES,
  FINGERPRINTS_FILE,
};
