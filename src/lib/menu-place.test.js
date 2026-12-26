// Tests for lib/menu-place.js (where a card's menu opens). Run: node --test src/lib/
// Geometry is a 1100x720 window with a card whose title row is 24..262 x 120..158 and whose ▾ button is 226..262 x 238..268.

import { test } from "node:test";
import assert from "node:assert/strict";
import { placeMenu } from "./menu-place.js";

const view = { width: 1100, height: 720 };
const menu = { width: 180, height: 76 };
const title = { left: 24, top: 120, right: 262, bottom: 158 };
const more = { left: 226, top: 238, right: 262, bottom: 268 };
const box = (p, m = menu) => ({ left: p.left, top: p.top, right: p.left + m.width, bottom: p.top + m.height });
const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const inside = (b, v = view, m = 8) => b.left >= m && b.top >= m && b.right <= v.width - m && b.bottom <= v.height - m;

test("from the ▾ button it opens below the button, starting at its left edge", () => {
  const p = placeMenu({ anchor: { kind: "button", rect: more }, menu, view, avoid: title });
  assert.deepEqual(p, { left: 226, top: 274 });
  assert.ok(!overlaps(box(p), title));
});

test("from a button near the right edge it flips left: it ends at the button's right edge", () => {
  const rect = { left: 1040, top: 238, right: 1076, bottom: 268 };
  const p = placeMenu({ anchor: { kind: "button", rect }, menu, view, avoid: null });
  assert.equal(p.left, 1076 - 180);
  assert.equal(p.top, 274);
});

test("from a button near the bottom it flips up, above the button, when that keeps the title row clear", () => {
  const rect = { left: 226, top: 660, right: 262, bottom: 690 };
  const avoid = { left: 24, top: 540, right: 262, bottom: 578 };
  const p = placeMenu({ anchor: { kind: "button", rect }, menu, view, avoid });
  assert.equal(p.top, 660 - 6 - 76);
  assert.ok(inside(box(p)) && !overlaps(box(p), avoid));
});

test("from a button near the bottom of a short card it never covers the title row: pinned to the window's bottom", () => {
  const rect = { left: 226, top: 650, right: 262, bottom: 680 };
  const avoid = { left: 24, top: 580, right: 262, bottom: 618 };   // above the button would cover the title
  const p = placeMenu({ anchor: { kind: "button", rect }, menu, view, avoid });
  assert.ok(inside(box(p)), JSON.stringify(p));
  assert.ok(!overlaps(box(p), avoid), JSON.stringify(p));
});

test("a right-click opens it at the pointer", () => {
  assert.deepEqual(placeMenu({ anchor: { kind: "point", x: 140, y: 200 }, menu, view, avoid: title }), { left: 140, top: 200 });
});

test("a right-click near the right or bottom edge flips it left or up, inside the window", () => {
  const p = placeMenu({ anchor: { kind: "point", x: 1050, y: 700 }, menu, view, avoid: null });
  assert.deepEqual(p, { left: 1050 - 180, top: 700 - 76 });
  assert.ok(inside(box(p)));
});

test("a right-click on the title row itself does not cover it: the menu opens just below the title row", () => {
  // At the pointer, and above it, would both cover part of the name.
  const p = placeMenu({ anchor: { kind: "point", x: 100, y: 140 }, menu, view, avoid: title });
  assert.deepEqual(p, { left: 100, top: 158 + 6 });
  assert.ok(!overlaps(box(p), title));
});

test("a right-click on a title row at the top of the window: below the title row (no room above)", () => {
  const top = { left: 24, top: 20, right: 262, bottom: 58 };
  const p = placeMenu({ anchor: { kind: "point", x: 100, y: 40 }, menu, view, avoid: top });
  assert.deepEqual(p, { left: 100, top: 58 + 6 });
});

test("a window too small for any clear spot still keeps the menu inside it", () => {
  const small = { width: 300, height: 120 };
  const p = placeMenu({ anchor: { kind: "point", x: 150, y: 60 }, menu, view: small,
                        avoid: { left: 0, top: 0, right: 300, bottom: 120 } });
  assert.ok(inside(box(p), small), JSON.stringify(p));
});
