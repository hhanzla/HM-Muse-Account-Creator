/**
 * human.test.js — human-like input (v2 stealth).
 *
 * Pure functions + small fakes: no browser, no Playwright. The
 * delays are log-normal (never fixed), the typing is char by char,
 * and every helper degrades to the old instant action when the
 * human layer is unavailable (no keyboard.type / cursor / mouse).
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  keyDelayMs,
  wordBoundaryDelayMs,
  humanPauseMs,
  humanPause,
  typeHumanly,
  humanClick,
} = require("../lib/human");

// Deterministic rng: always 0.5 (a fixed point in the log-normal).
const half = () => 0.5;

function fakeEl({ value = "", hasInputValue = false } = {}) {
  const el = {
    value,
    filled: null,
    clicked: 0,
    async fill(v) {
      this.filled = v;
      this.value = v;
    },
    async click() {
      this.clicked++;
    },
  };
  if (hasInputValue) el.inputValue = async () => el.value;
  return el;
}

function fakeKeyboard() {
  return {
    typed: [],
    async type(ch) {
      this.typed.push(ch);
    },
  };
}

test("keyDelayMs: always 30–150ms, log-normal (never a fixed delay)", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const d = keyDelayMs(Math.random);
    assert.ok(d >= 30 && d <= 150, "delay " + d + "ms out of range");
    seen.add(d);
  }
  assert.ok(seen.size > 20, "delays vary: " + seen.size + " distinct values in 200 samples");
  assert.equal(keyDelayMs(half), keyDelayMs(half), "same rng input → same delay (deterministic)");
});

test("wordBoundaryDelayMs: 80–300ms, longer than a keystroke gap", () => {
  for (let i = 0; i < 50; i++) {
    const d = wordBoundaryDelayMs(Math.random);
    assert.ok(d >= 80 && d <= 300, "delay " + d + "ms out of range");
  }
  assert.ok(wordBoundaryDelayMs(half) > keyDelayMs(half), "a word boundary costs more than a keystroke");
});

test("humanPauseMs: 400–1000ms by default, respects the given range", () => {
  for (let i = 0; i < 50; i++) {
    const d = humanPauseMs(Math.random);
    assert.ok(d >= 400 && d <= 1000, "pause " + d + "ms out of range");
  }
  assert.equal(humanPauseMs(half, 0, 0), 0, "a zero range pauses for zero ms");
});

test("humanPause: sleeps about the sampled time, and a Stop cuts it short", async () => {
  const slept = [];
  const sleep = async (ms) => {
    slept.push(ms);
  };
  const ok = await humanPause({ sleep, rng: half });
  assert.equal(ok, true, "not stopped → true");
  assert.ok(slept.length > 0, "it slept");
  assert.ok(slept.reduce((a, b) => a + b, 0) >= 400, "total pause is in the 400–1000ms range");

  let stopped = false;
  const ok2 = await humanPause({ sleep, rng: half, isStopped: () => stopped });
  assert.equal(ok2, true, "not stopped yet → true");
  stopped = true;
  const ok3 = await humanPause({ sleep, rng: half, isStopped: () => stopped });
  assert.equal(ok3, false, "stopped → false at once");
});

test("typeHumanly: types char by char with gaps, longer at word boundaries", async () => {
  const el = fakeEl();
  const kb = fakeKeyboard();
  const delays = [];
  const sleep = async (ms) => {
    delays.push(ms);
  };
  const res = await typeHumanly(el, "ab cd", { keyboard: kb, rng: half, sleep });
  assert.equal(res, "typed");
  assert.deepEqual(kb.typed, ["a", "b", " ", "c", "d"], "one keyboard.type per character");
  assert.equal(el.clicked, 1, "clicked to focus first");
  assert.equal(delays.length, 5, "one delay per character");
  assert.ok(delays[2] > delays[0], "the space costs an extra word-boundary pause");
  delays.forEach((d) => assert.ok(d >= 30 && d <= 450, "delay " + d + "ms in range"));
});

test("typeHumanly: no keyboard.type → instant fill, same as before", async () => {
  const el = fakeEl();
  const res = await typeHumanly(el, "muse9xxxx@devlink.bond", { page: { keyboard: { press: async () => {} } } });
  assert.equal(res, "filled");
  assert.equal(el.filled, "muse9xxxx@devlink.bond");
});

test("typeHumanly: a field that already holds a value is filled, not appended to", async () => {
  const el = fakeEl({ value: "stale", hasInputValue: true });
  const kb = fakeKeyboard();
  const res = await typeHumanly(el, "new", { keyboard: kb });
  assert.equal(res, "filled", "fill() clears the stale value");
  assert.equal(kb.typed.length, 0, "nothing typed");
  assert.equal(el.filled, "new");
});

test("typeHumanly: a Stop mid-typing stops at once", async () => {
  const el = fakeEl();
  const kb = fakeKeyboard();
  let stopped = false;
  const res = await typeHumanly(el, "abcdefghij", {
    keyboard: kb,
    rng: half,
    sleep: async () => {
      stopped = true;
    },
    isStopped: () => stopped,
  });
  assert.equal(res, "stopped");
  assert.ok(kb.typed.length < 10, "stopped before the whole text: " + kb.typed.length + " chars");
});

test("humanClick: no cursor → plain locator click, as before", async () => {
  const locator = {
    clicked: 0,
    async click(opts) {
      this.clicked++;
      this.lastOpts = opts;
    },
  };
  assert.equal(await humanClick(locator, null), "clicked");
  assert.equal(locator.clicked, 1);
  assert.equal(locator.lastOpts.timeout, 5000, "the 5s cap is kept");
});

test("humanClick: with a cursor it moves along a path and clicks a random point in the box", async () => {
  const moved = [];
  const cursor = {
    actions: {
      async move(point) {
        moved.push(point);
      },
    },
  };
  const mouseClicked = [];
  const locator = {
    clicked: 0,
    async click() {
      this.clicked++;
    },
    page() {
      return { mouse: { async click(x, y) { mouseClicked.push([x, y]); } } };
    },
    async boundingBox() {
      return { x: 100, y: 200, width: 80, height: 30 };
    },
  };
  assert.equal(await humanClick(locator, cursor), "cursor-clicked");
  assert.equal(moved.length, 1, "the cursor moved once");
  assert.ok(moved[0].x >= 116 && moved[0].x <= 164, "random point inside the box (x): " + moved[0].x);
  assert.ok(moved[0].y >= 206 && moved[0].y <= 224, "random point inside the box (y): " + moved[0].y);
  assert.deepEqual(mouseClicked, [[moved[0].x, moved[0].y]], "clicked exactly where the cursor stopped");
  assert.equal(locator.clicked, 0, "no plain click happened");
});

test("humanClick: a cursor failure falls back to a plain click", async () => {
  const cursor = {
    actions: {
      async move() {
        throw new Error("mouse gone");
      },
    },
  };
  const locator = {
    clicked: 0,
    async click() {
      this.clicked++;
    },
    page() {
      return { mouse: { async click() {} } };
    },
    async boundingBox() {
      return { x: 0, y: 0, width: 10, height: 10 };
    },
  };
  assert.equal(await humanClick(locator, cursor), "clicked");
  assert.equal(locator.clicked, 1, "fell back to the plain click");
});
