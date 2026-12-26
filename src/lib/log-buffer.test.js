// Tests for the "Launch with log…" buffer. Run with: npm test  (node --test src/lib/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogBuffer, appendLines, tailText, fullText, logFileName } from "./log-buffer.js";

test("lines are kept in order and shown from the end", () => {
  const b = createLogBuffer();
  appendLines(b, ["a", "b"]);
  appendLines(b, ["c"]);
  assert.equal(tailText(b, 2), "b\nc");
  assert.equal(fullText(b), "a\nb\nc\n");
  assert.equal(b.dropped, 0);
});

test("past the ceiling the oldest lines go and are counted", () => {
  const b = createLogBuffer(10);           // "xxxx\n" = 5 chars a line
  appendLines(b, ["1111", "2222", "3333", "4444"]);
  assert.deepEqual(b.lines, ["3333", "4444"]);
  assert.equal(b.dropped, 2);
  assert.equal(b.chars, 10);
  assert.equal(fullText(b, "[2 lines dropped]"), "[2 lines dropped]\n3333\n4444\n");
});

test("one line longer than the ceiling is still kept", () => {
  const b = createLogBuffer(4);
  appendLines(b, ["short", "a much longer line"]);
  assert.deepEqual(b.lines, ["a much longer line"]);
  assert.equal(b.dropped, 1);
});

test("an empty buffer is empty text", () => {
  assert.equal(fullText(createLogBuffer()), "");
  assert.equal(tailText(createLogBuffer()), "");
});

test("the offered file name", () => {
  const d = new Date(2026, 11, 15, 9, 5, 7);
  assert.equal(logFileName("program-native-access", d), "program-native-access-20261215-090507.log");
  assert.equal(logFileName("a/b c", d), "a-b-c-20261215-090507.log");
});
