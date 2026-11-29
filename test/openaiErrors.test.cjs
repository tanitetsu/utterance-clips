const { test } = require("node:test");
const assert = require("node:assert/strict");
const { explainOpenAiError } = require("../src/lib/openaiErrors.cjs");

test("maps connection errors", () => {
  const msg = explainOpenAiError({ name: "APIConnectionError", message: "Connection error." });
  assert.match(msg, /接続できません/);
});

test("maps 401", () => {
  const msg = explainOpenAiError({ status: 401, message: "Incorrect API key" });
  assert.match(msg, /APIキー/);
});
