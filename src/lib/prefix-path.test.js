import { test } from "node:test";
import assert from "node:assert/strict";
import { shortPath } from "./prefix-path.js";

test("shortPath: the home folder becomes ~, everything else stays whole", () => {
  assert.equal(shortPath("/home/ana/Neutron-Prefixes/Adobe"), "~/Neutron-Prefixes/Adobe");
  assert.equal(shortPath("/var/home/ana/Neutron-Prefixes/Adobe"), "~/Neutron-Prefixes/Adobe");   // Fedora Atomic
  assert.equal(shortPath("/home/ana"), "~");
  assert.equal(shortPath("/mnt/apps/home/ana/x"), "/mnt/apps/home/ana/x");
  assert.equal(shortPath("/homes/ana/x"), "/homes/ana/x");
  assert.equal(shortPath(null), "");
});
