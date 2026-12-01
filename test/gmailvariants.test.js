/**
 * gmailvariants.test.js — one Gmail variant per account, from gmail-variants.txt.
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { parseGmailVariantsText, readGmailVariants } = require("../lib/gmailvariants");

function tmpFile(text) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "creator-variants-")), "gmail-variants.txt");
  fs.writeFileSync(file, text, "utf8");
  return file;
}

test("parseGmailVariantsText: blanks + # comments skipped, duplicates removed, order kept", () => {
  const variants = parseGmailVariantsText(
    [
      "# dot-trick variants",
      "h.an.z.laho.r.r.or@gmail.com",
      "",
      "hanzlahorror+abc123@gmail.com",
      "H.AN.Z.LAHO.R.R.OR@gmail.com", // same variant, different case — deduped
      "hanzlahorror+abc123@gmail.com", // exact duplicate — deduped
      "  hanzlahorror+xyz789@gmail.com  ",
    ].join("\n")
  );
  assert.deepEqual(variants, [
    "h.an.z.laho.r.r.or@gmail.com",
    "hanzlahorror+abc123@gmail.com",
    "hanzlahorror+xyz789@gmail.com",
  ]);
});

test("parseGmailVariantsText: non-Gmail lines fail fast, naming them", () => {
  assert.throws(
    () => parseGmailVariantsText("hanzlahorror@gmail.com\nnot-an-address\nsomeone@yahoo.com\n"),
    (err) => {
      assert.match(err.message, /gmail-variants\.txt has 2 line\(s\) that are not Gmail addresses/);
      assert.match(err.message, /not-an-address/);
      assert.match(err.message, /someone@yahoo\.com/);
      return true;
    }
  );
});

test("parseGmailVariantsText: an empty list throws", () => {
  assert.throws(() => parseGmailVariantsText("\n# only comments\n"), /gmail-variants\.txt is empty/);
});

test("readGmailVariants: reads a real file; missing file is a clear error", () => {
  const file = tmpFile("h.an.z.laho.r.r.or@gmail.com\nhanzlahorror+abc123@gmail.com\n");
  assert.deepEqual(readGmailVariants(file), ["h.an.z.laho.r.r.or@gmail.com", "hanzlahorror+abc123@gmail.com"]);
  assert.throws(
    () => readGmailVariants(path.join(os.tmpdir(), "does-not-exist-" + Date.now() + ".txt")),
    /gmail-variants\.txt not found/
  );
});

test("readGmailVariants: the shipped list has 100 unique Gmail variants", () => {
  const variants = readGmailVariants(path.join(__dirname, "..", "gmail-variants.txt"));
  assert.equal(variants.length, 100, "100 variants ship with the repo");
  assert.equal(new Set(variants).size, 100, "all unique");
  assert.ok(variants.every((v) => v.endsWith("@gmail.com")), "all Gmail addresses");
  assert.ok(variants.some((v) => v.includes("+")), "plus-trick variants included");
  assert.ok(variants.some((v) => v.split("@")[0].includes(".")), "dot-trick variants included");
});
