/**
 * url.test.js — trimToAccess + classifyCreationPage.
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { trimToAccess, classifyCreationPage } = require("../lib/url");

test("trimToAccess: drops everything after /access", () => {
  assert.equal(trimToAccess("https://muse.ai/access/verify?x=1"), "https://muse.ai/access");
  assert.equal(trimToAccess("https://muse.ai/access/verify#step"), "https://muse.ai/access");
  assert.equal(trimToAccess("https://muse.ai/access/"), "https://muse.ai/access");
  assert.equal(trimToAccess("https://muse.ai/access"), "https://muse.ai/access");
});

test("trimToAccess: no /access segment — unchanged", () => {
  assert.equal(trimToAccess("https://muse.ai/"), "https://muse.ai/");
  assert.equal(trimToAccess("https://muse.ai/login?next=/x"), "https://muse.ai/login?next=/x");
  assert.equal(trimToAccess(""), "");
});

test("trimToAccess: only the FIRST /access counts", () => {
  assert.equal(trimToAccess("https://muse.ai/access/access/verify"), "https://muse.ai/access");
});

test("classifyCreationPage: waitlist", () => {
  const r = classifyCreationPage({ url: "https://muse.ai/", title: "", text: "You're on the waitlist. We'll let you know when you can join." });
  assert.equal(r.state, "waitlist");
});

test("classifyCreationPage: alive chat", () => {
  const r = classifyCreationPage({ url: "https://muse.ai/", title: "Muse", text: "Ask Muse anything… New chat" });
  assert.equal(r.state, "alive");
});

test("classifyCreationPage: verification by URL and by text", () => {
  assert.equal(classifyCreationPage({ url: "https://muse.ai/verification", title: "", text: "hello" }).state, "needs_verification");
  assert.equal(classifyCreationPage({ url: "https://muse.ai/", title: "", text: "Verification required — complete verification to continue." }).state, "needs_verification");
});

test("classifyCreationPage: banned beats verification", () => {
  const r = classifyCreationPage({ url: "https://muse.ai/verification", title: "", text: "Muse is disabled for this account." });
  assert.equal(r.state, "banned");
});

test("classifyCreationPage: identity verification", () => {
  const r = classifyCreationPage({ url: "https://muse.ai/", title: "", text: "Verify your identity to continue." });
  assert.equal(r.state, "identity_verification");
});

test("classifyCreationPage: login page", () => {
  assert.equal(classifyCreationPage({ url: "https://muse.ai/login", title: "", text: "Welcome back" }).state, "login");
  assert.equal(classifyCreationPage({ url: "https://muse.ai/", title: "", text: "Log in to Muse to continue" }).state, "login");
});

test("classifyCreationPage: profile form (first name, last name, date of birth)", () => {
  const r = classifyCreationPage({
    url: "https://muse.ai/",
    title: "",
    text: "Tell us about yourself — First name, Last name, Date of birth. Continue.",
  });
  assert.equal(r.state, "profile");
});

test("classifyCreationPage: profile needs all three signals", () => {
  assert.notEqual(
    classifyCreationPage({ url: "https://muse.ai/", title: "", text: "First name, Last name — continue." }).state,
    "profile"
  );
});

test("classifyCreationPage: profile beats the waitlist text", () => {
  const r = classifyCreationPage({
    url: "https://muse.ai/",
    title: "",
    text: "First name Last name Date of birth — join the waitlist after this step.",
  });
  assert.equal(r.state, "profile");
});

test("classifyCreationPage: unknown when nothing matches", () => {
  const r = classifyCreationPage({ url: "https://muse.ai/", title: "", text: "Something entirely different." });
  assert.equal(r.state, "unknown");
  assert.match(r.reason, /https:\/\/muse\.ai\//);
});
