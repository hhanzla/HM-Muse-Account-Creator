/**
 * creator.test.js — the signup submit must click the form's own
 * submit button, never a header "Log in" button, and the code-entry
 * wait must poll + retry instead of failing after one check.
 * (2026-12-01: all 4 accounts in a batch failed because the submit
 * clicked the header "Log in" button, so the code entry never
 * appeared — "Code entry not found after submitting the email".)
 *
 * The OTP cutoff must be captured BEFORE the email is submitted:
 * Muse sends the code at submit time, so a cutoff taken after the
 * code input appears is already later than the mail and the just-sent
 * code is filtered out as stale forever (2026-12-01: muse9 polled
 * the full 120s while the code sat in the inbox).
 *
 * No browser: a tiny in-memory fake page implements the Playwright
 * locator subset creator.js uses (locator/count/nth/first/innerText/
 * getAttribute/click/fill/press, plus evaluate for the page inventory).
 * createAccount/changeEmail are driven with a stubbed `playwright`
 * module (Module._load interception — the package is not installed
 * in this VM, and the stub works with or without it).
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const {
  createAccount,
  changeEmail,
  findEmailInput,
  findCodeInput,
  findProfileForm,
  fillProfileForm,
  randomProfile,
  FIRST_NAMES,
  LAST_NAMES,
  MONTH_NAMES,
  submitFormForInput,
  waitForCodeInput,
  launchOptions,
  isHeadedEnv,
  waitForBrowserClosed,
  HEADED_SLOW_MO_MS,
  HEADED_LEAVE_OPEN_TIMEOUT_MS,
} = require("../lib/creator");
const { pickLatestOtp } = require("../lib/otp");

// ---------- tiny fake DOM ----------

class FakeEl {
  constructor({ tag = "div", attrs = {}, text = "", options = [], onClick = null, onEnter = null } = {}) {
    this.tag = String(tag).toLowerCase();
    this.attrs = { ...attrs };
    this.text = text;
    this.value = attrs.value || "";
    // <select> options (allowed values) + the chosen one.
    this.options = [...options];
    this.selectedValue = "";
    this.children = [];
    this.parent = null;
    this.onClick = onClick;
    this.onEnter = onEnter;
    this.clicked = 0;
    this.enterPressed = 0;
  }
  get tagName() {
    return this.tag.toUpperCase();
  }
  get innerText() {
    return this.text;
  }
  getAttribute(name) {
    const v = this.attrs[String(name).toLowerCase()];
    return v === undefined ? null : v;
  }
  append(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...kids) {
    this.children = [];
    for (const k of kids) this.append(k);
  }
  click() {
    this.clicked++;
    if (this.onClick) this.onClick(this);
  }
  fill(v) {
    this.value = v;
  }
  // Playwright's selectOption matches by value or label; the fake
  // only knows the option values it was built with, and throws when
  // the value is not among them — like the real one.
  selectOption(v) {
    const val = typeof v === "string" ? v : (v && (v.value ?? v.label)) || "";
    if (this.options.length && !this.options.includes(val)) {
      throw new Error("No option with value or label: " + val);
    }
    this.selectedValue = val;
    this.value = val;
  }
  press(key) {
    if (key === "Enter") {
      this.enterPressed++;
      if (this.onEnter) this.onEnter(this);
    }
  }
  closest(tag) {
    let el = this.parent;
    while (el) {
      if (el.tag === tag) return el;
      el = el.parent;
    }
    return null;
  }
}

function parseAttr(raw) {
  const m = raw
    .trim()
    .match(/^([a-zA-Z-]+)\s*(\*?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))\s*(i)?$/);
  if (!m) return null;
  return {
    name: m[1].toLowerCase(),
    contains: m[2] === "*=",
    value: m[3] ?? m[4] ?? m[5] ?? "",
    ci: Boolean(m[6]),
  };
}

function matchesSimple(el, sel) {
  const s = sel.trim();
  const bracket = s.indexOf("[");
  let tag = "*";
  let attr = null;
  if (bracket === -1) {
    tag = s.toLowerCase();
  } else {
    tag = (s.slice(0, bracket).trim() || "*").toLowerCase();
    attr = parseAttr(s.slice(bracket + 1, s.lastIndexOf("]")));
    if (!attr) return false;
  }
  if (tag !== "*" && el.tag !== tag) return false;
  if (!attr) return true;
  const actual = el.getAttribute(attr.name);
  if (actual === null || actual === undefined) return false;
  const a = String(actual);
  if (attr.contains) {
    return attr.ci ? a.toLowerCase().includes(attr.value.toLowerCase()) : a.includes(attr.value);
  }
  return attr.ci ? a.toLowerCase() === attr.value.toLowerCase() : a === attr.value;
}

function walk(el, out) {
  for (const child of el.children) {
    out.push(child);
    walk(child, out);
  }
  return out;
}

function selectAll(root, selector) {
  const parts = String(selector)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const el of walk(root, [])) {
    if (parts.some((p) => matchesSimple(el, p)) && !out.includes(el)) out.push(el);
  }
  return out;
}

class FakeLocator {
  constructor(page, els) {
    this._page = page;
    this._els = els;
  }
  async count() {
    return this._els.length;
  }
  nth(i) {
    return new FakeLocator(this._page, this._els[i] ? [this._els[i]] : []);
  }
  first() {
    return this.nth(0);
  }
  async innerText() {
    return this._els[0] ? this._els[0].innerText : "";
  }
  async getAttribute(name) {
    return this._els[0] ? this._els[0].getAttribute(name) : null;
  }
  async click() {
    if (this._els[0]) this._els[0].click();
  }
  async fill(v) {
    if (this._els[0]) this._els[0].fill(v);
  }
  async selectOption(v) {
    if (this._els[0]) this._els[0].selectOption(v);
  }
  async press(key) {
    if (this._els[0]) this._els[0].press(key);
  }
  async inputValue() {
    return this._els[0] ? this._els[0].value : "";
  }
  locator(sub) {
    if (typeof sub === "string" && sub.startsWith("xpath=ancestor::form")) {
      const form = this._els[0] ? this._els[0].closest("form") : null;
      return new FakeLocator(this._page, form ? [form] : []);
    }
    const out = [];
    for (const el of this._els) out.push(...selectAll(el, sub));
    return new FakeLocator(this._page, out);
  }
}

class FakePage {
  constructor(root, { url = "https://muse.ai/", bodyText = "" } = {}) {
    this._root = root;
    this._url = url;
    this._bodyText = bodyText;
    this.waitedStates = [];
    this.keyboard = { press: async () => {} };
  }
  url() {
    return this._url;
  }
  async waitForLoadState(state) {
    this.waitedStates.push(state);
  }
  setState(url, bodyText) {
    this._url = url;
    this._bodyText = bodyText;
  }
  async goto(url) {
    this._url = url;
  }
  // Tests may set page._onReload to swap the page state (the VPN
  // bypass reloads after connecting).
  async reload() {
    if (this._onReload) await this._onReload();
  }
  async title() {
    return "";
  }
  locator(sel) {
    return new FakeLocator(this, selectAll(this._root, sel));
  }
  async evaluate(fn, ...args) {
    // The helpers pass functions that read the global `document` —
    // give them this page's fake document for the duration.
    const prev = globalThis.document;
    globalThis.document = {
      querySelectorAll: (sel) => selectAll(this._root, sel),
      body: { innerText: this._bodyText },
    };
    try {
      return await fn(...args);
    } finally {
      if (prev === undefined) delete globalThis.document;
      else globalThis.document = prev;
    }
  }
}

// ---------- page builders ----------

// The muse.ai shape from the live failure: a header "Log in" button
// (first in DOM order) + a form with the email input and a "Continue"
// submit button.
function loginPage({ continueType = "submit" } = {}) {
  const root = new FakeEl({ tag: "div" });
  const header = root.append(new FakeEl({ tag: "header" }));
  const headerLogin = header.append(new FakeEl({ tag: "button", text: "Log in" }));
  const form = root.append(new FakeEl({ tag: "form" }));
  const email = form.append(
    new FakeEl({ tag: "input", attrs: { type: "email", placeholder: "Mobile number or email" } })
  );
  const cont = form.append(new FakeEl({ tag: "button", attrs: { type: continueType }, text: "Continue" }));
  const page = new FakePage(root, { url: "https://muse.ai/", bodyText: "Log in Muse, AI that gets…" });
  return { page, root, headerLogin, form, email, cont };
}

function codeEl() {
  return new FakeEl({
    tag: "input",
    attrs: { inputmode: "numeric", maxlength: "6", placeholder: "Enter code" },
  });
}

const SUBMIT_RE = /continue|next|send( a)? code|get code/i;

// ---------- submitFormForInput ----------

test("submitFormForInput: clicks the form's Continue submit, not the header Log in", async () => {
  const { page, headerLogin, cont } = loginPage();
  const emailInput = await findEmailInput(page);
  assert.ok(emailInput, "email input found");
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  assert.equal(cont.clicked, 1);
  assert.equal(headerLogin.clicked, 0);
});

test("submitFormForInput: a text-matching button inside the form is used when there is no submit-type button", async () => {
  const { page, cont } = loginPage({ continueType: "button" });
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  assert.equal(cont.clicked, 1);
});

test("submitFormForInput: without a form it falls back to the page-wide text match, never Log in", async () => {
  const root = new FakeEl({ tag: "div" });
  const headerLogin = root.append(new FakeEl({ tag: "button", text: "Log in" }));
  const email = root.append(
    new FakeEl({ tag: "input", attrs: { type: "email", placeholder: "Mobile number or email" } })
  );
  const cont = root.append(new FakeEl({ tag: "button", attrs: { type: "button" }, text: "Continue" }));
  const page = new FakePage(root, { url: "https://muse.ai/" });
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  assert.equal(cont.clicked, 1);
  assert.equal(headerLogin.clicked, 0);
});

test("submitFormForInput: with only a Log in button it presses Enter and never clicks Log in", async () => {
  const root = new FakeEl({ tag: "div" });
  const headerLogin = root.append(new FakeEl({ tag: "button", text: "Log in" }));
  const email = root.append(
    new FakeEl({ tag: "input", attrs: { type: "email", placeholder: "Mobile number or email" } })
  );
  const page = new FakePage(root, { url: "https://muse.ai/" });
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Enter");
  assert.equal(headerLogin.clicked, 0);
  assert.equal(email.enterPressed, 1);
});

test("submitFormForInput: the code form's own Verify submit is used", async () => {
  const root = new FakeEl({ tag: "div" });
  root.append(new FakeEl({ tag: "button", text: "Log in" }));
  const form = root.append(new FakeEl({ tag: "form" }));
  form.append(codeEl());
  const verify = form.append(new FakeEl({ tag: "button", attrs: { type: "submit" }, text: "Verify" }));
  const page = new FakePage(root, { url: "https://muse.ai/" });
  const found = await findCodeInput(page);
  assert.ok(found, "code input found");
  const clicked = await submitFormForInput(page, found.el, /confirm|verify|continue|submit/i);
  assert.equal(clicked, "Verify");
  assert.equal(verify.clicked, 1);
});

// ---------- waitForCodeInput ----------

test("waitForCodeInput: finds a code input that appears after the submit click (polls)", async () => {
  const { page, form, email, cont } = loginPage();
  const code = codeEl();
  // The form advances a moment after Continue is clicked.
  cont.onClick = () => {
    setTimeout(() => form.replaceChildren(code), 50);
  };
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  const found = await waitForCodeInput(page, emailInput, {
    submittedLabel: clicked,
    timeoutMs: 1000,
    retryAfterMs: 5000,
    pollMs: 10,
  });
  assert.equal(found.kind, "single");
  assert.equal(email.enterPressed, 0, "no Enter retry needed when the form advances");
});

test("waitForCodeInput: presses Enter once when the email form is still showing, then finds the code input", async () => {
  const { page, form, email } = loginPage();
  const code = codeEl();
  // Continue does nothing; Enter in the email field advances the form.
  email.onEnter = () => {
    form.replaceChildren(code);
  };
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  const found = await waitForCodeInput(page, emailInput, {
    submittedLabel: clicked,
    timeoutMs: 1000,
    retryAfterMs: 50,
    pollMs: 10,
  });
  assert.equal(found.kind, "single");
  assert.equal(email.enterPressed, 1, "Enter pressed exactly once");
});

test("waitForCodeInput: throws naming the clicked button when the form never advances", async () => {
  const { page } = loginPage();
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  await assert.rejects(
    () =>
      waitForCodeInput(page, emailInput, {
        submittedLabel: clicked,
        timeoutMs: 200,
        retryAfterMs: 50,
        pollMs: 10,
      }),
    (err) => {
      assert.match(err.message, /Continue/);
      assert.match(err.message, /never advanced/);
      assert.match(err.message, /muse\.ai/);
      // No fill happened in this test, so the field holds nothing.
      assert.match(err.message, /Email field still has a value: no/);
      return true;
    }
  );
});

test("waitForCodeInput: the timeout error reports the email value as present when the fill stuck", async () => {
  const { page } = loginPage();
  const emailInput = await findEmailInput(page);
  await emailInput.fill("creator@example.com");
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  await assert.rejects(
    () =>
      waitForCodeInput(page, emailInput, {
        submittedLabel: clicked,
        timeoutMs: 200,
        retryAfterMs: 50,
        pollMs: 10,
      }),
    (err) => {
      assert.match(err.message, /never advanced/);
      assert.match(err.message, /Email field still has a value: yes/);
      return true;
    }
  );
});

test("waitForCodeInput: a submit that lands before hydration is re-clicked after hydration and finds the code input", async () => {
  const { page, form, email, cont } = loginPage();
  const code = codeEl();
  let clicks = 0;
  // The first click lands before hydration (does nothing); the
  // second click — after hydration — advances the form.
  cont.onClick = () => {
    clicks++;
    if (clicks >= 2) form.replaceChildren(code);
  };
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  const found = await waitForCodeInput(page, emailInput, {
    submittedLabel: clicked,
    resubmit: () => submitFormForInput(page, emailInput, SUBMIT_RE),
    timeoutMs: 1000,
    retryAfterMs: 50,
    pollMs: 10,
  });
  assert.equal(found.kind, "single");
  assert.equal(clicks, 2, "submit clicked twice: once before hydration, once after");
  assert.equal(email.enterPressed, 0, "no Enter needed — the re-click already advanced the form");
});

test("waitForCodeInput: when the re-click does not advance the form, Enter is still pressed once", async () => {
  const { page, form, email } = loginPage();
  const code = codeEl();
  // The submit button does nothing at all; Enter in the email field advances the form.
  email.onEnter = () => {
    form.replaceChildren(code);
  };
  const emailInput = await findEmailInput(page);
  const clicked = await submitFormForInput(page, emailInput, SUBMIT_RE);
  assert.equal(clicked, "Continue");
  const found = await waitForCodeInput(page, emailInput, {
    submittedLabel: clicked,
    resubmit: () => submitFormForInput(page, emailInput, SUBMIT_RE),
    timeoutMs: 1000,
    retryAfterMs: 50,
    pollMs: 10,
  });
  assert.equal(found.kind, "single");
  assert.equal(email.enterPressed, 1, "Enter pressed exactly once");
});

// ---------- OTP cutoff: captured BEFORE the submit ----------

// Stub the `playwright` module createAccount requires lazily, so the
// whole signup flow runs against the fake page. Works whether or not
// the real package is installed (it is not, in this VM).
// `browser` is an optional fake Browser (see FakeBrowser) — the
// default is already "disconnected", so a headed failure never hangs
// a test on the leave-open wait.
function stubPlaywright(page, browser) {
  const fakeBrowser = browser || {
    newContext: async () => ({ newPage: async () => page }),
    close: async () => {},
    isConnected: () => false,
    on: () => {},
    off: () => {},
  };
  const fakeChromium = {
    launch: async () => fakeBrowser,
  };
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "playwright") return { chromium: fakeChromium };
    return origLoad.call(this, request, parent, isMain);
  };
  return () => {
    Module._load = origLoad;
  };
}

// A fake Playwright Browser: an EventEmitter with isConnected().
class FakeBrowser extends EventEmitter {
  constructor(page) {
    super();
    this._page = page;
    this._connected = true;
    this.closed = 0;
  }
  isConnected() {
    return this._connected;
  }
  disconnect() {
    this._connected = false;
    this.emit("disconnected");
  }
  async close() {
    this.closed++;
    this._connected = false;
  }
  async newContext() {
    return { newPage: async () => this._page };
  }
}

// A login page whose Continue click "sends" the OTP mail at click time
// and swaps the form to the code entry a moment later; Verify swaps
// the page to the chat. (The live shape: muse9's code arrived in the
// creator inbox seconds after Continue, while the code input was
// still appearing.)
function signupFlow() {
  const { page, form, cont } = loginPage();
  let sentAt = null;
  const code = codeEl();
  const verify = new FakeEl({ tag: "button", attrs: { type: "submit" }, text: "Verify" });
  cont.onClick = () => {
    sentAt = Date.now();
    setTimeout(() => form.replaceChildren(code, verify), 50);
  };
  verify.onClick = () => {
    form.replaceChildren();
    page.setState("https://muse.ai/", "Ask Muse anything — new chat");
  };
  return { page, sentAt: () => sentAt };
}

// The real provider's contract, reduced: apply the stale-code filter
// to one candidate mail and throw when nothing passes it.
function recordingProvider(seen, makeMail) {
  return async ({ after }) => {
    seen.push(new Date(after));
    const found = pickLatestOtp([makeMail()], Number(new Date(after)));
    if (!found) throw new Error("No OTP arrived within 120s.");
    return found;
  };
}

const SIGNUP_OPTS = {
  gmail: "creator@example.com",
  domainMail: "muse8upmd@myyportfolio.cyou",
  vpn: null,
  vpnLocations: [],
  onLog: () => {},
  isStopped: () => false,
};

test("createAccount: a code sent at submit time is picked (cutoff is before the submit)", async () => {
  const { page, sentAt } = signupFlow();
  const seen = [];
  const provider = recordingProvider(seen, () => ({
    code: "399912",
    dateMs: sentAt() + 50,
    from: "notification@email.meta.com",
    subject: "Use code 399912 to log in",
  }));
  const restore = stubPlaywright(page);
  try {
    const row = await createAccount({ ...SIGNUP_OPTS, otpProvider: provider });
    // Signup completed (the code was accepted); the email change is
    // skipped here because the fake page has no Settings button.
    assert.equal(row.status, "created_needs_email_change");
    assert.ok(row.createdAt, "createdAt recorded — the code was accepted");
    assert.equal(seen.length, 1, "OTP fetched once");
    assert.ok(
      seen[0].getTime() <= sentAt(),
      "cutoff (" + seen[0].toISOString() + ") predates the sent code"
    );
    assert.ok(page.waitedStates.includes("networkidle"), "page settled (network idle) before the form was touched");
  } finally {
    restore();
  }
});

test("createAccount: a code from before the submit is still rejected (stale protection kept)", async () => {
  const { page } = signupFlow();
  const seen = [];
  const staleMs = Date.now() - 10 * 60 * 1000; // a previous account's code, 10 min ago
  const provider = recordingProvider(seen, () => ({
    code: "111111",
    dateMs: staleMs,
    from: "notification@email.meta.com",
    subject: "Use code 111111 to log in",
  }));
  const restore = stubPlaywright(page);
  try {
    await assert.rejects(
      () => createAccount({ ...SIGNUP_OPTS, otpProvider: provider }),
      (err) => {
        assert.match(err.message, /No OTP arrived within 120s/);
        return true;
      }
    );
    assert.equal(seen.length, 1);
    assert.ok(seen[0].getTime() > staleMs, "cutoff is after the stale code");
  } finally {
    restore();
  }
});

test("changeEmail: a code sent at the email-change submit is picked (cutoff is before the submit)", async () => {
  const root = new FakeEl({ tag: "div" });
  let sentAt = null;
  const settingsBtn = root.append(new FakeEl({ tag: "button", text: "Settings" }));
  const form = new FakeEl({ tag: "form" });
  const email = new FakeEl({ tag: "input", attrs: { type: "email", placeholder: "Email" } });
  const save = new FakeEl({ tag: "button", attrs: { type: "submit" }, text: "Save" });
  const code = codeEl();
  const confirm = new FakeEl({ tag: "button", attrs: { type: "submit" }, text: "Confirm" });
  settingsBtn.onClick = () => {
    root.append(form);
    form.append(email);
    form.append(save);
  };
  save.onClick = () => {
    sentAt = Date.now();
    setTimeout(() => form.replaceChildren(code, confirm), 50);
  };
  confirm.onClick = () => {
    form.replaceChildren();
  };
  const page = new FakePage(root, { url: "https://muse.ai/", bodyText: "Ask Muse anything — new chat" });
  const seen = [];
  const provider = recordingProvider(seen, () => ({
    code: "222222",
    dateMs: sentAt + 50,
    from: "notification@email.meta.com",
    subject: "Use code 222222 to log in",
  }));
  const out = await changeEmail({
    page,
    domainMail: "muse8upmd@myyportfolio.cyou",
    otpProvider: provider,
    onLog: () => {},
    isStopped: () => false,
  });
  assert.equal(out.changed, true);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].getTime() <= sentAt, "cutoff predates the sent code");
});

// ---------- settle wait + value-stick check ----------

test("createAccount: a form that hydrates while the page settles submits on the first click", async () => {
  const { page, form, cont } = loginPage();
  const code = codeEl();
  const verify = new FakeEl({ tag: "button", attrs: { type: "submit" }, text: "Verify" });
  let hydrated = false;
  // Hydration completes while the page settles (network idle).
  page.waitForLoadState = async (state) => {
    page.waitedStates.push(state);
    await new Promise((r) => setTimeout(r, 30));
    hydrated = true;
  };
  cont.onClick = () => {
    // Before hydration the click does nothing; after it, the form advances.
    if (hydrated) setTimeout(() => form.replaceChildren(code, verify), 10);
  };
  verify.onClick = () => {
    form.replaceChildren();
    page.setState("https://muse.ai/", "Ask Muse anything — new chat");
  };
  const provider = recordingProvider([], () => ({
    code: "399912",
    dateMs: Date.now(),
    from: "notification@email.meta.com",
    subject: "Use code 399912 to log in",
  }));
  const restore = stubPlaywright(page);
  try {
    const row = await createAccount({ ...SIGNUP_OPTS, otpProvider: provider });
    assert.equal(row.status, "created_needs_email_change");
    assert.ok(row.createdAt, "createdAt recorded — the first click landed after hydration");
    assert.ok(page.waitedStates.includes("networkidle"));
  } finally {
    restore();
  }
});

test("createAccount: an email value that does not stick fails with a clear error", async () => {
  const { page, email } = loginPage();
  email.fill = () => {}; // the form swallows the value (not hydrated)
  const restore = stubPlaywright(page);
  try {
    await assert.rejects(
      () =>
        createAccount({
          ...SIGNUP_OPTS,
          otpProvider: async () => {
            throw new Error("must not be called");
          },
        }),
      (err) => {
        assert.match(err.message, /would not stay in the field/);
        return true;
      }
    );
  } finally {
    restore();
  }
});

// ---------- headed mode ----------

test("launchOptions: headed gives a visible browser with slowMo; headless has no slowMo", async () => {
  const prev = process.env.CREATOR_HEADED;
  delete process.env.CREATOR_HEADED;
  try {
    const headed = launchOptions({ headed: true });
    assert.equal(headed.headless, false);
    assert.equal(headed.slowMo, HEADED_SLOW_MO_MS);
    const headless = launchOptions({ headed: false });
    assert.equal(headless.headless, true);
    assert.equal("slowMo" in headless, false, "headless runs stay exactly as fast as before");
    const def = launchOptions({});
    assert.equal(def.headless, true, "env unset + no flag = headless");
  } finally {
    if (prev === undefined) delete process.env.CREATOR_HEADED;
    else process.env.CREATOR_HEADED = prev;
  }
});

test("launchOptions: CREATOR_HEADED=1 is the env fallback when no flag is passed", async () => {
  const prev = process.env.CREATOR_HEADED;
  process.env.CREATOR_HEADED = "1";
  try {
    assert.equal(launchOptions({}).headless, false);
    assert.equal(launchOptions().headless, false);
    assert.equal(launchOptions({ headed: false }).headless, true, "an explicit false wins over env");
    assert.equal(isHeadedEnv(), true);
  } finally {
    if (prev === undefined) delete process.env.CREATOR_HEADED;
    else process.env.CREATOR_HEADED = prev;
  }
});

test("waitForBrowserClosed: returns at once when the browser is already disconnected", async () => {
  const b = new FakeBrowser(null);
  b.disconnect();
  const logs = [];
  await waitForBrowserClosed(b, { timeoutMs: 1000, onLog: (m) => logs.push(m) });
  assert.equal(logs.length, 0, "no leave-open line when already closed");
});

test("waitForBrowserClosed: waits until the window is closed, then resolves", async () => {
  const b = new FakeBrowser(null);
  const logs = [];
  const p = waitForBrowserClosed(b, { timeoutMs: 5000, onLog: (m) => logs.push(m) });
  assert.ok(logs.some((m) => /Browser khula chhora hai/.test(m)), "the leave-open line is logged");
  setTimeout(() => b.disconnect(), 30);
  await p;
  assert.equal(b.isConnected(), false);
});

test("waitForBrowserClosed: resolves on the timeout when the window stays open", async () => {
  const b = new FakeBrowser(null);
  const started = Date.now();
  await waitForBrowserClosed(b, { timeoutMs: 50 });
  assert.ok(Date.now() - started < 2000, "resolved on the timeout");
  assert.equal(b.isConnected(), true, "still open — the caller closes it afterwards");
});

test("waitForBrowserClosed: a Stop ends the wait early", async () => {
  const b = new FakeBrowser(null);
  let stopped = false;
  const p = waitForBrowserClosed(b, { timeoutMs: 5000, isStopped: () => stopped });
  setTimeout(() => {
    stopped = true;
  }, 30);
  const started = Date.now();
  await p;
  assert.ok(Date.now() - started < 2000, "stop cut the wait short");
});

test("createAccount in headed mode: on failure the browser is left for inspection, then closed, and the error still propagates", async () => {
  const { page, email } = loginPage();
  email.fill = () => {}; // the value never sticks — fails before any submit
  const browser = new FakeBrowser(page);
  browser.disconnect(); // window already closed: the leave-open wait returns at once
  const restore = stubPlaywright(page, browser);
  try {
    await assert.rejects(
      () =>
        createAccount({
          ...SIGNUP_OPTS,
          headed: true,
          otpProvider: async () => {
            throw new Error("must not be called");
          },
        }),
      (err) => {
        assert.match(err.message, /would not stay in the field/);
        return true;
      }
    );
    assert.equal(browser.closed, 1, "browser closed after the (instant) leave-open wait");
  } finally {
    restore();
  }
});

test("HEADED_LEAVE_OPEN_TIMEOUT_MS is 5 minutes", () => {
  assert.equal(HEADED_LEAVE_OPEN_TIMEOUT_MS, 5 * 60 * 1000);
});

// ---------- profile form (first name, last name, date of birth) ----------
// (2026-12-01, Hanzla from his own manual signup: after the code,
// muse.ai asks for first name, last name and date-of-birth dropdowns
// BEFORE the waitlist — the script used to have no handling for it.)

const PROFILE_TEXT = "Tell us about yourself First name Last name Date of birth Continue";
const WAITLIST_TEXT = "You're on the waitlist. We'll let you know when you can join.";
const CHAT_TEXT = "Ask Muse anything — new chat";

function ageOf(dob, nowMs = Date.now()) {
  const n = new Date(nowMs);
  let age = n.getFullYear() - dob.year;
  if (n.getMonth() + 1 < dob.month || (n.getMonth() + 1 === dob.month && n.getDate() < dob.day)) age--;
  return age;
}

function profileFormEl({ dobKind = "selects", monthOptions = null } = {}) {
  const form = new FakeEl({ tag: "form" });
  const first = form.append(
    new FakeEl({ tag: "input", attrs: { name: "firstName", placeholder: "First name", autocomplete: "given-name" } })
  );
  const last = form.append(
    new FakeEl({ tag: "input", attrs: { name: "lastName", placeholder: "Last name", autocomplete: "family-name" } })
  );
  let month, day, year;
  if (dobKind === "selects") {
    const years = [];
    for (let y = 1960; y <= 2008; y++) years.push(String(y));
    month = form.append(
      new FakeEl({
        tag: "select",
        attrs: { name: "birthMonth" },
        options: monthOptions || ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"],
      })
    );
    day = form.append(
      new FakeEl({
        tag: "select",
        attrs: { name: "birthDay" },
        options: Array.from({ length: 31 }, (_, i) => String(i + 1)),
      })
    );
    year = form.append(new FakeEl({ tag: "select", attrs: { name: "birthYear" }, options: years }));
  } else {
    month = form.append(new FakeEl({ tag: "input", attrs: { name: "birthMonth", placeholder: "Month" } }));
    day = form.append(new FakeEl({ tag: "input", attrs: { name: "birthDay", placeholder: "Day" } }));
    year = form.append(new FakeEl({ tag: "input", attrs: { name: "birthYear", placeholder: "Year" } }));
  }
  const cont = form.append(new FakeEl({ tag: "button", attrs: { type: "submit" }, text: "Continue" }));
  return { form, first, last, month, day, year, cont };
}

test("randomProfile: the date of birth is always 18–45 years old", () => {
  const nowMs = new Date(2026, 11, 1, 12).getTime(); // local noon, 1 Dec 2026
  for (const r of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.999]) {
    const p = randomProfile({ rng: () => r, nowMs });
    assert.ok(FIRST_NAMES.includes(p.firstName), "first name from the list");
    assert.ok(LAST_NAMES.includes(p.lastName), "last name from the list");
    const age = ageOf(p.dob, nowMs);
    assert.ok(age >= 18 && age <= 45, "age " + age + " for rng " + r + " (dob " + JSON.stringify(p.dob) + ")");
  }
});

test("randomProfile: deterministic with a fixed rng", () => {
  const nowMs = new Date(2026, 11, 1, 12).getTime();
  const p = randomProfile({ rng: () => 0, nowMs });
  assert.equal(p.firstName, FIRST_NAMES[0]);
  assert.equal(p.lastName, LAST_NAMES[0]);
  assert.deepEqual(p.dob, { day: 1, month: 12, year: 1981 });
});

test("findProfileForm: returns null when the form is not there", async () => {
  const { page } = loginPage();
  assert.equal(await findProfileForm(page), null);
});

test("fillProfileForm: fills names + DOB dropdowns and submits the form's Continue", async () => {
  const root = new FakeEl({ tag: "div" });
  const headerLogin = root.append(new FakeEl({ tag: "button", text: "Log in" }));
  const prof = profileFormEl();
  root.append(prof.form);
  const page = new FakePage(root, { url: "https://muse.ai/", bodyText: PROFILE_TEXT });
  const got = await fillProfileForm({ page, onLog: () => {}, isStopped: () => false });
  assert.ok(FIRST_NAMES.includes(got.firstName));
  assert.ok(LAST_NAMES.includes(got.lastName));
  assert.equal(prof.first.value, got.firstName);
  assert.equal(prof.last.value, got.lastName);
  assert.equal(prof.month.selectedValue, String(got.dob.month));
  assert.equal(prof.day.selectedValue, String(got.dob.day));
  assert.equal(prof.year.selectedValue, String(got.dob.year));
  assert.equal(prof.cont.clicked, 1, "the form's Continue was submitted");
  assert.equal(headerLogin.clicked, 0, "the header Log in button is never a submit");
  const age = ageOf(got.dob);
  assert.ok(age >= 18 && age <= 45, "filled DOB is 18–45 (age " + age + ")");
});

test("fillProfileForm: a month dropdown with month-name options falls back to the name", async () => {
  const root = new FakeEl({ tag: "div" });
  const prof = profileFormEl({ monthOptions: [...MONTH_NAMES] });
  root.append(prof.form);
  const page = new FakePage(root, { url: "https://muse.ai/", bodyText: PROFILE_TEXT });
  const got = await fillProfileForm({ page, onLog: () => {}, isStopped: () => false });
  assert.equal(prof.month.selectedValue, MONTH_NAMES[got.dob.month - 1]);
  assert.equal(prof.cont.clicked, 1);
});

test("fillProfileForm: text-input DOB fallback fills month/day/year inputs", async () => {
  const root = new FakeEl({ tag: "div" });
  const prof = profileFormEl({ dobKind: "inputs" });
  root.append(prof.form);
  const page = new FakePage(root, { url: "https://muse.ai/", bodyText: PROFILE_TEXT });
  const got = await fillProfileForm({ page, onLog: () => {}, isStopped: () => false });
  assert.equal(prof.month.value, String(got.dob.month));
  assert.equal(prof.day.value, String(got.dob.day));
  assert.equal(prof.year.value, String(got.dob.year));
  assert.equal(prof.cont.clicked, 1);
});

// Full signup flow with the profile step: login → code → profile →
// waitlist → VPN bypass (reload → chat) → email change skipped (no
// Settings button on the fake page).
function signupFlowWithProfile({ profileStuck = false } = {}) {
  const { page, root, form, cont } = loginPage();
  let sentAt = null;
  const code = codeEl();
  const verify = new FakeEl({ tag: "button", attrs: { type: "submit" }, text: "Verify" });
  const prof = profileFormEl();
  cont.onClick = () => {
    sentAt = Date.now();
    setTimeout(() => form.replaceChildren(code, verify), 50);
  };
  verify.onClick = () => {
    // Code accepted → the profile form appears (before the waitlist).
    root.replaceChildren(prof.form);
    page.setState("https://muse.ai/", PROFILE_TEXT);
  };
  if (!profileStuck) {
    prof.cont.onClick = () => {
      root.replaceChildren();
      page.setState("https://muse.ai/", WAITLIST_TEXT);
    };
  }
  return { page, root, prof, sentAt: () => sentAt };
}

test("createAccount: profile form after the code is filled, then the waitlist branch runs", async () => {
  const { page, prof, sentAt } = signupFlowWithProfile();
  let vpnConnects = 0;
  const vpn = {
    disconnect: async () => {},
    connect: async () => {
      vpnConnects++;
    },
  };
  // The VPN reload lands on the chat.
  page._onReload = async () => {
    page.setState("https://muse.ai/", CHAT_TEXT);
  };
  const provider = recordingProvider([], () => ({
    code: "399912",
    dateMs: sentAt() + 50,
    from: "notification@email.meta.com",
    subject: "Use code 399912 to log in",
  }));
  const restore = stubPlaywright(page);
  try {
    const row = await createAccount({
      ...SIGNUP_OPTS,
      vpn,
      vpnLocations: [{ id: "us-nyc", label: "US NYC" }],
      otpProvider: provider,
    });
    // Profile was filled with a random 18+ identity…
    assert.ok(FIRST_NAMES.includes(prof.first.value), "first name filled from the list");
    assert.ok(LAST_NAMES.includes(prof.last.value), "last name filled from the list");
    assert.ok(prof.month.selectedValue, "month picked");
    assert.ok(prof.day.selectedValue, "day picked");
    assert.ok(prof.year.selectedValue, "year picked");
    assert.equal(prof.cont.clicked, 1, "profile submitted once");
    // …and the flow continued past the waitlist (VPN bypass ran)…
    assert.equal(vpnConnects, 1, "one VPN location tried");
    assert.ok(row.accessedAt, "chat reached after the bypass");
    assert.ok(row.createdAt, "createdAt recorded — the code was accepted");
    // …then the email change is skipped (no Settings button here).
    assert.equal(row.status, "created_needs_email_change");
  } finally {
    restore();
  }
});

test("createAccount: a profile form that does not advance fails with the profile error", async () => {
  const { page, sentAt } = signupFlowWithProfile({ profileStuck: true });
  const provider = recordingProvider([], () => ({
    code: "399912",
    dateMs: sentAt() + 50,
    from: "notification@email.meta.com",
    subject: "Use code 399912 to log in",
  }));
  const restore = stubPlaywright(page);
  try {
    await assert.rejects(
      () =>
        createAccount({
          ...SIGNUP_OPTS,
          vpn: { disconnect: async () => {}, connect: async () => {} },
          vpnLocations: [{ id: "us-nyc", label: "US NYC" }],
          otpProvider: provider,
        }),
      (err) => {
        assert.match(err.message, /Profile step did not advance/);
        assert.match(err.message, /firstName/, "inventory shows the profile fields");
        return true;
      }
    );
  } finally {
    restore();
  }
});
