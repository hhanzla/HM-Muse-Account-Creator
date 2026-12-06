/**
 * human.js — human-like input for the creator script (v2 stealth).
 * ================================================================
 * Two facts drive this module:
 *
 * 1. Automation types and clicks at machine-uniform speed; humans
 *    type per character with variable gaps (30–150ms, longer at
 *    word boundaries) and move the mouse along curved paths. The
 *    delays here are log-normal — the shape real keystroke timings
 *    follow — never a fixed delay (a fixed delay is itself a tell).
 * 2. Nothing here may break the flow when the human layer is
 *    unavailable: every helper degrades to the old instant action
 *    (fill / plain click) when there is no real keyboard, mouse or
 *    cursor — which is also what keeps the test fakes working
 *    unchanged (they have no keyboard.type / boundingBox / cursor).
 *
 * No fingerprint values are touched here — canvas/WebGL/audio are
 * left REAL (see lib/fingerprint.js): a genuine GPU gives a genuine,
 * stable hash for free, and per-load noise is flagged as tampering.
 */
"use strict";

function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** One standard-normal sample (Box–Muller). `rng` is injectable for tests. */
function normalSample(rng) {
  const random = rng || Math.random;
  let u = 0;
  let v = 0;
  while (u === 0) u = random();
  while (v === 0) v = random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/** Log-normal sample with the given median and sigma, clamped to [min, max]. */
function lognormalSample(rng, median, sigma, min, max) {
  const value = median * Math.exp(sigma * normalSample(rng));
  return Math.min(max, Math.max(min, value));
}

/** One inter-keystroke delay: 30–150ms, median ~65ms. */
function keyDelayMs(rng) {
  return Math.round(lognormalSample(rng || Math.random, 65, 0.45, 30, 150));
}

/** Extra pause at a word boundary (space, @, ., -): 80–300ms. */
function wordBoundaryDelayMs(rng) {
  return Math.round(lognormalSample(rng || Math.random, 160, 0.4, 80, 300));
}

/** One idle pause between actions: 400–1000ms, median ~600ms. */
function humanPauseMs(rng, minMs = 400, maxMs = 1000) {
  return Math.round(lognormalSample(rng || Math.random, 600, 0.4, minMs, maxMs));
}

/**
 * Wait a human-like idle pause between actions (log-normal,
 * 400–1000ms by default). Interruptible: a Stop cuts it short.
 * `sleep` is injectable for tests (defaults to a real sleep).
 * Returns false when stopped, true otherwise.
 */
async function humanPause({ isStopped, sleep, rng, minMs = 400, maxMs = 1000 } = {}) {
  const ms = humanPauseMs(rng || Math.random, minMs, maxMs);
  const doSleep = sleep || defaultSleep;
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end) {
    if (isStopped && isStopped()) return false;
    await doSleep(Math.min(250, end - Date.now()));
  }
  return !(isStopped && isStopped());
}

/**
 * Type `text` into an input the way a human would: click to focus,
 * then one character at a time through page.keyboard with log-normal
 * gaps, plus a longer pause at word boundaries (space, @, ., -).
 * Returns "typed", "filled" (no real keyboard — instant fill, same
 * as before), "skipped" (no fillable element) or "stopped".
 * When the field already holds a value, fill() is used instead —
 * typing would append to the stale value.
 * `keyboard` defaults to page.keyboard; `sleep` / `rng` are
 * injectable for tests.
 */
async function typeHumanly(el, text, { page, keyboard, rng, isStopped, sleep } = {}) {
  const value = String(text ?? "");
  if (!el || typeof el.fill !== "function") return "skipped";
  const kb = keyboard || (page && page.keyboard);
  if (!kb || typeof kb.type !== "function") {
    await el.fill(value);
    return "filled";
  }
  if (typeof el.inputValue === "function") {
    const current = await el.inputValue().catch(() => "");
    if (current) {
      await el.fill(value);
      return "filled";
    }
  }
  if (typeof el.click === "function") {
    await el.click().catch(() => {});
  }
  const random = rng || Math.random;
  const doSleep = sleep || defaultSleep;
  for (let i = 0; i < value.length; i++) {
    if (isStopped && isStopped()) return "stopped";
    const ch = value[i];
    await kb.type(ch);
    let delay = keyDelayMs(random);
    if (ch === " " || ch === "@" || ch === "." || ch === "-") delay += wordBoundaryDelayMs(random);
    await doSleep(delay);
  }
  return "typed";
}

/**
 * Click a locator the way a human would: move the ghost cursor along
 * a curved path to a random point inside the element, then click
 * there with the real mouse. Falls back to a plain locator click
 * when there is no cursor, no bounding box or no mouse (tests, or
 * cursor creation failed) — and again when the cursor path throws.
 * Returns "cursor-clicked" or "clicked".
 */
async function humanClick(locator, cursor) {
  const plainClick = async () => {
    await locator.click({ timeout: 5000 }).catch(() => {});
    return "clicked";
  };
  if (!cursor || !cursor.actions || typeof cursor.actions.move !== "function") {
    return plainClick();
  }
  try {
    const page = typeof locator.page === "function" ? locator.page() : null;
    const box = typeof locator.boundingBox === "function" ? await locator.boundingBox() : null;
    if (!page || !page.mouse || typeof page.mouse.click !== "function" || !box) {
      return plainClick();
    }
    const x = box.x + box.width * (0.2 + Math.random() * 0.6);
    const y = box.y + box.height * (0.2 + Math.random() * 0.6);
    await cursor.actions.move({ x, y });
    await page.mouse.click(x, y);
    return "cursor-clicked";
  } catch {
    return plainClick();
  }
}

module.exports = {
  lognormalSample,
  normalSample,
  keyDelayMs,
  wordBoundaryDelayMs,
  humanPauseMs,
  humanPause,
  typeHumanly,
  humanClick,
};
