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
 *    across runs. The page language is ALWAYS en-US (2026-12-06:
 *    a signup over a Spanish VPN exit rendered the whole signup
 *    page in Spanish and the script's English labels matched
 *    nothing); the timezone still follows the CURRENT run's VPN
 *    city on every load.
 * 3. Inject it into a fresh Playwright context with
 *    fingerprint-injector's newInjectedContext, with the context's
 *    timezoneId / geolocation set from the account's VPN exit city
 *    and the locale forced to en-US — a US IP with a PK timezone is
 *    a mismatch tell, but an English-speaking browser on a foreign
 *    IP is ordinary (travellers, English preference), so forcing
 *    the language costs nothing.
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

// The page language, forced for every account (2026-12-06): the
// signup runs over a VPN in a non-Muse country, and a Spanish /
// German / ... exit IP makes Meta render the signup page in that
// language — the script's English labels then match nothing (live
// 6 Dec 2026: Spanish form, month "diciembre", script stuck at the
// DOB step). An English-speaking browser on a foreign IP is
// ordinary, so forcing en-US costs nothing; timezone and
// geolocation still follow the VPN exit city, and the DOB month
// and the name fields are also filled by position/index as a
// safety net (see lib/creator.js).
const FORCED_LOCALE = "en-US";

// Per-country defaults: timezone + the main city's coordinates,
// plus the city's local language (retained for reference only —
// cityProfile() forces FORCED_LOCALE, see above). An unknown city
// in a known country falls back here; an unknown country falls
// back to the US default.
const COUNTRY_DEFAULTS = {
  us: { timezoneId: "America/New_York", locale: "en-US", latitude: 40.7128, longitude: -74.006 },
  ca: { timezoneId: "America/Toronto", locale: "en-CA", latitude: 43.6532, longitude: -79.3832 },
  jp: { timezoneId: "Asia/Tokyo", locale: "ja-JP", latitude: 35.6762, longitude: 139.6503 },
  sg: { timezoneId: "Asia/Singapore", locale: "en-SG", latitude: 1.3521, longitude: 103.8198 },
  mx: { timezoneId: "America/Mexico_City", locale: "es-MX", latitude: 19.4326, longitude: -99.1332 },
  au: { timezoneId: "Australia/Sydney", locale: "en-AU", latitude: -33.8688, longitude: 151.2093 },
  gb: { timezoneId: "Europe/London", locale: "en-GB", latitude: 51.5074, longitude: -0.1278 },
  // Non-Muse countries (signup VPN pool, 2026-12-06): the
  // fingerprint's timezone follows the signup exit city, so these
  // need their own defaults too — an unknown country falls back
  // to the US default, which would mismatch a non-US signup IP.
  // Timezone = the capital's IANA zone; coordinates = the capital.
  // (The locale is forced to en-US for every country, see above.)
  de: { timezoneId: "Europe/Berlin", locale: "de-DE", latitude: 52.52, longitude: 13.405 },
  fr: { timezoneId: "Europe/Paris", locale: "fr-FR", latitude: 48.8566, longitude: 2.3522 },
  nl: { timezoneId: "Europe/Amsterdam", locale: "nl-NL", latitude: 52.3676, longitude: 4.9041 },
  es: { timezoneId: "Europe/Madrid", locale: "es-ES", latitude: 40.4168, longitude: -3.7038 },
  it: { timezoneId: "Europe/Rome", locale: "it-IT", latitude: 41.9028, longitude: 12.4964 },
  se: { timezoneId: "Europe/Stockholm", locale: "sv-SE", latitude: 59.3293, longitude: 18.0686 },
  no: { timezoneId: "Europe/Oslo", locale: "nb-NO", latitude: 59.9139, longitude: 10.7522 },
  dk: { timezoneId: "Europe/Copenhagen", locale: "da-DK", latitude: 55.6761, longitude: 12.5683 },
  fi: { timezoneId: "Europe/Helsinki", locale: "fi-FI", latitude: 60.1699, longitude: 24.9384 },
  pl: { timezoneId: "Europe/Warsaw", locale: "pl-PL", latitude: 52.2297, longitude: 21.0122 },
  ch: { timezoneId: "Europe/Zurich", locale: "de-CH", latitude: 47.3769, longitude: 8.5417 },
  at: { timezoneId: "Europe/Vienna", locale: "de-AT", latitude: 48.2082, longitude: 16.3738 },
  be: { timezoneId: "Europe/Brussels", locale: "nl-BE", latitude: 50.8503, longitude: 4.3517 },
  ie: { timezoneId: "Europe/Dublin", locale: "en-IE", latitude: 53.3498, longitude: -6.2603 },
  pt: { timezoneId: "Europe/Lisbon", locale: "pt-PT", latitude: 38.7223, longitude: -9.1393 },
  cz: { timezoneId: "Europe/Prague", locale: "cs-CZ", latitude: 50.0755, longitude: 14.4378 },
  hu: { timezoneId: "Europe/Budapest", locale: "hu-HU", latitude: 47.4979, longitude: 19.0402 },
  gr: { timezoneId: "Europe/Athens", locale: "el-GR", latitude: 37.9838, longitude: 23.7275 },
  tr: { timezoneId: "Europe/Istanbul", locale: "tr-TR", latitude: 41.0082, longitude: 28.9784 },
  ro: { timezoneId: "Europe/Bucharest", locale: "ro-RO", latitude: 44.4268, longitude: 26.1025 },
  bg: { timezoneId: "Europe/Sofia", locale: "bg-BG", latitude: 42.6977, longitude: 23.3219 },
  hr: { timezoneId: "Europe/Zagreb", locale: "hr-HR", latitude: 45.815, longitude: 15.9819 },
  sk: { timezoneId: "Europe/Bratislava", locale: "sk-SK", latitude: 48.1486, longitude: 17.1077 },
  si: { timezoneId: "Europe/Ljubljana", locale: "sl-SI", latitude: 46.0569, longitude: 14.5058 },
  lt: { timezoneId: "Europe/Vilnius", locale: "lt-LT", latitude: 54.6872, longitude: 25.2797 },
  lv: { timezoneId: "Europe/Riga", locale: "lv-LV", latitude: 56.9496, longitude: 24.1052 },
  ee: { timezoneId: "Europe/Tallinn", locale: "et-EE", latitude: 59.437, longitude: 24.7536 },
  is: { timezoneId: "Atlantic/Reykjavik", locale: "is-IS", latitude: 64.1466, longitude: -21.9426 },
  lu: { timezoneId: "Europe/Luxembourg", locale: "fr-LU", latitude: 49.6116, longitude: 6.1319 },
  mt: { timezoneId: "Europe/Malta", locale: "en-MT", latitude: 35.8989, longitude: 14.5146 },
  ua: { timezoneId: "Europe/Kyiv", locale: "uk-UA", latitude: 50.4501, longitude: 30.5234 },
  rs: { timezoneId: "Europe/Belgrade", locale: "sr-RS", latitude: 44.7866, longitude: 20.4489 },
  al: { timezoneId: "Europe/Tirane", locale: "sq-AL", latitude: 41.3275, longitude: 19.8187 },
  md: { timezoneId: "Europe/Chisinau", locale: "ro-MD", latitude: 47.0105, longitude: 28.8638 },
  ge: { timezoneId: "Asia/Tbilisi", locale: "ka-GE", latitude: 41.7151, longitude: 44.8271 },
  am: { timezoneId: "Asia/Yerevan", locale: "hy-AM", latitude: 40.1792, longitude: 44.4991 },
  az: { timezoneId: "Asia/Baku", locale: "az-AZ", latitude: 40.4093, longitude: 49.8671 },
  in: { timezoneId: "Asia/Kolkata", locale: "en-IN", latitude: 28.6139, longitude: 77.209 },
  id: { timezoneId: "Asia/Jakarta", locale: "id-ID", latitude: -6.2088, longitude: 106.8456 },
  th: { timezoneId: "Asia/Bangkok", locale: "th-TH", latitude: 13.7563, longitude: 100.5018 },
  vn: { timezoneId: "Asia/Ho_Chi_Minh", locale: "vi-VN", latitude: 10.8231, longitude: 106.6297 },
  ph: { timezoneId: "Asia/Manila", locale: "en-PH", latitude: 14.5995, longitude: 120.9842 },
  my: { timezoneId: "Asia/Kuala_Lumpur", locale: "ms-MY", latitude: 3.139, longitude: 101.6869 },
  kr: { timezoneId: "Asia/Seoul", locale: "ko-KR", latitude: 37.5665, longitude: 126.978 },
  tw: { timezoneId: "Asia/Taipei", locale: "zh-TW", latitude: 25.032, longitude: 121.5654 },
  hk: { timezoneId: "Asia/Hong_Kong", locale: "zh-HK", latitude: 22.3193, longitude: 114.1694 },
  nz: { timezoneId: "Pacific/Auckland", locale: "en-NZ", latitude: -41.2865, longitude: 174.7762 },
  za: { timezoneId: "Africa/Johannesburg", locale: "en-ZA", latitude: -26.2041, longitude: 28.0473 },
  br: { timezoneId: "America/Sao_Paulo", locale: "pt-BR", latitude: -23.5558, longitude: -46.6396 },
  ar: { timezoneId: "America/Argentina/Buenos_Aires", locale: "es-AR", latitude: -34.6037, longitude: -58.3816 },
  cl: { timezoneId: "America/Santiago", locale: "es-CL", latitude: -33.4489, longitude: -70.6693 },
  co: { timezoneId: "America/Bogota", locale: "es-CO", latitude: 4.711, longitude: -74.0721 },
  pe: { timezoneId: "America/Lima", locale: "es-PE", latitude: -12.0464, longitude: -77.0428 },
  il: { timezoneId: "Asia/Jerusalem", locale: "he-IL", latitude: 31.7683, longitude: 35.2137 },
  ae: { timezoneId: "Asia/Dubai", locale: "ar-AE", latitude: 25.2048, longitude: 55.2708 },
  sa: { timezoneId: "Asia/Riyadh", locale: "ar-SA", latitude: 24.7136, longitude: 46.6753 },
  eg: { timezoneId: "Africa/Cairo", locale: "ar-EG", latitude: 30.0444, longitude: 31.2357 },
  ng: { timezoneId: "Africa/Lagos", locale: "en-NG", latitude: 6.5244, longitude: 3.3792 },
  ke: { timezoneId: "Africa/Nairobi", locale: "en-KE", latitude: -1.2921, longitude: 36.8219 },
  kz: { timezoneId: "Asia/Almaty", locale: "kk-KZ", latitude: 43.222, longitude: 76.8512 },
};

// Known Surfshark city codes → timezone + coordinates. The locale
// is FORCED_LOCALE for every city (2026-12-06). City ids look like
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
 * "uk-lon" — "uk" is the Surfshark spelling of "gb"): timezoneId
 * and geolocation follow the exit city; the locale is ALWAYS
 * FORCED_LOCALE (en-US, 2026-12-06 — a non-English exit IP must
 * never render a non-English page). Unknown city → its country
 * default; unknown/empty id → US default.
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
      locale: FORCED_LOCALE,
      geolocation: { latitude: city.latitude, longitude: city.longitude },
    };
  }
  return {
    timezoneId: def.timezoneId,
    locale: FORCED_LOCALE,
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
 * stable across runs; the language is always FORCED_LOCALE (en-US)
 * and the timezone follows the CURRENT run's VPN city, and the
 * stored entry is updated when either changes.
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
 * timezone/geolocation, the forced en-US locale, and the matching
 * Accept-Language. Returns { context, fingerprint, profile, isNew }.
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
  FORCED_LOCALE,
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
