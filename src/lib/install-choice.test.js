import { test } from "node:test";
import assert from "node:assert/strict";
import { versionChoice, mudHutTarget, newPrefixPath } from "./install-choice.js";

// `mudhut --json install photoshop --method download --dry-run` (Mud Hut 9b7f7c3, Adobe's list of 2026-12-29).
const PLAN = { event: "result", ok: true, dry_run: true, app: "photoshop", product_version: "28.1.0.12", label: "28.1",
               verified: true, newest: null, newest_label: null, versions: [
  { major: 28, build: "28.1.0.12", label: "28.1", blocked_reason: null },
  { major: 27, build: "27.11.2.48", label: "27.11.2", blocked_reason: null }] };

test("the newest version is preselected, and the earlier year can be chosen", () => {
  assert.deepEqual(versionChoice(PLAN), { value: "", rows: [
    { value: "", label: "28.1", reason: null }, { value: "27", label: "27.11.2", reason: null }] });
});

test("a version with a known problem is shown with its reason and cannot be chosen", () => {
  const blocked = { ...PLAN, product_version: "28.0.1.8", label: "28.0.1", versions: [
    { major: 28, build: "28.1.0.12", label: "28.1", blocked_reason: "It crashes at start." },
    { major: 28, build: "28.0.1.8", label: "28.0.1", blocked_reason: null }, PLAN.versions[1]] };
  assert.deepEqual(versionChoice(blocked).rows, [
    { value: null, label: "28.1", reason: "It crashes at start." },
    { value: "", label: "28.0.1", reason: null }, { value: "27", label: "27.11.2", reason: null }]);
});

test("nothing to choose: one version, no plan, or a Mud Hut up to 0.3.16, whose plan lists none", () => {
  assert.equal(versionChoice({ ...PLAN, versions: PLAN.versions.slice(0, 1) }), null);
  assert.equal(versionChoice(null), null);
  // 0.3.16 with --allow-unverified: Adobe's newest build, "verified" or not.
  assert.equal(versionChoice({ ok: true, dry_run: true, product_version: "28.1.0.12", label: "28.1", verified: false, newest: null }), null);
});

test("an install goes into the prefix in use; the default folder only when there is none", () => {
  const D = "/home/u/Neutron-Prefixes/Adobe";
  assert.equal(mudHutTarget("/mnt/big/Adobe 2026", true, D), "/mnt/big/Adobe 2026");
  assert.equal(mudHutTarget("/mnt/big/Adobe 2026", false, D), D, "a prefix that is gone or not mounted is not used");
  assert.equal(mudHutTarget(null, false, D), D);
  assert.equal(mudHutTarget(undefined, true, ""), "");
});

test("a new prefix gets a folder no known prefix has", () => {
  const D = "/home/u/Neutron-Prefixes/Adobe";
  assert.equal(newPrefixPath(D, []), D);
  assert.equal(newPrefixPath(D, [D]), `${D}-2`);
  assert.equal(newPrefixPath(D, [D, `${D}-2`, "/x"]), `${D}-3`);
  assert.equal(newPrefixPath("", [""]), "", "no suggestion without a home folder");
});
