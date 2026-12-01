/**
 * creator.test.js — the signup submit must click the form's own
 * submit button, never a header "Log in" button, and the code-entry
 * wait must poll + retry instead of failing after one check.
 * (2026-12-01: all 4 accounts in a batch failed because the submit
 * clicked the header "Log in" button, so the code entry never
 * appeared — "Code entry not found after submitting the email".)
 *
 * No browser: a tiny in-memory fake page implements the Playwright
 * locator subset creator.js uses (locator/count/nth/first/innerText/
 * getAttribute/click/fill/press, plus evaluate for the page inventory).
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  findEmailInput,
  findCodeInput,
  submitFormForInput,
  waitForCodeInput,
} = require("../lib/creator");

// ---------- tiny fake DOM ----------

class FakeEl {
  constructor({ tag = "div", attrs = {}, text = "", onClick = null, onEnter = null } = {}) {
    this.tag = String(tag).toLowerCase();
    this.attrs = { ...attrs };
    this.text = text;
    this.value = attrs.value || "";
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
  async press(key) {
    if (this._els[0]) this._els[0].press(key);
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
    this.keyboard = { press: async () => {} };
  }
  url() {
    return this._url;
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
      return true;
    }
  );
});
