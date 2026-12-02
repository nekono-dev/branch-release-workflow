import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, lstatSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanLegacy, detectLegacy } from "../scripts/legacy-clean.mjs";

const official = "https://github.com/nekono-dev/branch-release-workflow.git";
const temp = mkdtempSync(join(tmpdir(), "brw-legacy-clean-"));
const home = join(temp, "home");
mkdirSync(home);
const clone = join(home, ".local/share/branch-release-workflow");
const skill = join(home, ".agents/skills/branch-release-workflow");
const launcher = join(home, ".local/bin/brw");
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
const makeSeededClone = (target, container) => {
  const seed = join(container, "seed");
  const bare = join(container, "origin.git");
  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "-b", "main");
  git(seed, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "config", "user.name", "Test");
  git(seed, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "config", "user.email", "test@example.invalid");
  mkdirSync(join(seed, "scripts"), { recursive: true });
  writeFileSync(join(seed, "scripts/brw.mjs"), "// brw\n");
  git(seed, "add", "scripts/brw.mjs");
  git(seed, "commit", "-qm", "seed");
  execFileSync("git", ["clone", "-q", "--bare", seed, bare], { stdio: "ignore" });
  execFileSync("git", ["clone", "-q", bare, target], { stdio: "ignore" });
  git(target, "remote", "set-url", "origin", official);
};
const makeLauncher = (target = join(clone, "scripts/brw.mjs")) => {
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(launcher, `#!/bin/sh\nexec node "${target}" "$@"\n`, { mode: 0o755 });
};
const cleanup = () => rmSync(temp, { recursive: true, force: true });

try {
  makeSeededClone(clone, temp);
  mkdirSync(join(home, ".agents/skills"), { recursive: true });
  symlinkSync(clone, skill, "dir");
  makeLauncher();
  const unrelated = join(home, ".local/share/notes.txt");
  mkdirSync(join(home, ".local/share"), { recursive: true });
  writeFileSync(unrelated, "keep");

  const discovered = detectLegacy({ home });
  assert.deepEqual(discovered.map(({ kind, brwOwned }) => [kind, brwOwned]), [
    ["clone", true], ["skill-link", true], ["launcher", true],
  ]);
  assert.deepEqual(cleanLegacy({ home, approved: false }), { removed: [], kept: discovered });
  assert.equal(existsSync(clone), true, "unapproved scan must not remove the clone");
  assert.equal(lstatSync(skill).isSymbolicLink(), true);
  assert.equal(existsSync(launcher), true);

  const cleaned = cleanLegacy({ home, approved: true });
  assert.deepEqual(cleaned.removed, [clone, skill, launcher]);
  assert.deepEqual(cleaned.kept, []);
  assert.equal(existsSync(clone), false);
  assert.equal(existsSync(skill), false);
  assert.equal(existsSync(launcher), false);
  assert.equal(readFileSync(unrelated, "utf8"), "keep");
} finally {
  cleanup();
}

const temp2 = mkdtempSync(join(tmpdir(), "brw-legacy-keep-"));
const home2 = join(temp2, "home");
mkdirSync(home2);
try {
  const otherClone = join(home2, ".local/share/branch-release-workflow");
  mkdirSync(otherClone, { recursive: true });
  git(otherClone, "init", "-q");
  git(otherClone, "remote", "add", "origin", "https://example.com/not-brw.git");
  writeFileSync(join(otherClone, "user.txt"), "valuable");
  const d = join(home2, ".local/share/branch-release-workflow-different");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "keep"), "yes");
  mkdirSync(join(home2, ".agents/skills"), { recursive: true });
  symlinkSync(d, join(home2, ".agents/skills/branch-release-workflow"), "dir");

  const foreign = detectLegacy({ home: home2 });
  assert.equal(foreign.length, 2);
  assert.ok(foreign.every((item) => !item.brwOwned && item.reason));
  const result = cleanLegacy({ home: home2, approved: true });
  assert.deepEqual(result.removed, []);
  assert.equal(result.kept.length, 2);
  assert.equal(readFileSync(join(otherClone, "user.txt"), "utf8"), "valuable");
  assert.equal(readFileSync(join(d, "keep"), "utf8"), "yes");
} finally {
  rmSync(temp2, { recursive: true, force: true });
}

const temp3 = mkdtempSync(join(tmpdir(), "brw-legacy-dirty-"));
const home3 = join(temp3, "home");
mkdirSync(home3);
try {
  const dirty = join(home3, ".local/share/branch-release-workflow");
  makeSeededClone(dirty, temp3);
  writeFileSync(join(dirty, "scripts/brw.mjs"), "user change");
  writeFileSync(join(dirty, "my-change.txt"), "keep");
  writeFileSync(join(dirty, ".gitignore"), "ignored-output/\n");
  mkdirSync(join(dirty, "ignored-output"), { recursive: true });
  writeFileSync(join(dirty, "ignored-output/result"), "keep ignored");
  const result = cleanLegacy({ home: home3, approved: true });
  assert.deepEqual(result.removed, []);
  assert.equal(result.kept.length, 1);
  assert.match(result.kept[0].reason, /未コミット|変更/);
  assert.equal(readFileSync(join(dirty, "scripts/brw.mjs"), "utf8"), "user change");
  assert.equal(readFileSync(join(dirty, "my-change.txt"), "utf8"), "keep");
} finally {
  rmSync(temp3, { recursive: true, force: true });
}

const temp4 = mkdtempSync(join(tmpdir(), "brw-legacy-stash-"));
const home4 = join(temp4, "home");
mkdirSync(home4);
try {
  const stashed = join(home4, ".local/share/branch-release-workflow");
  makeSeededClone(stashed, temp4);
  writeFileSync(join(stashed, "scripts/brw.mjs"), "stashed user change");
  git(stashed, "stash", "push", "-qm", "preserve user work");
  const result = cleanLegacy({ home: home4, approved: true });
  assert.deepEqual(result.removed, []);
  assert.equal(result.kept.length, 1);
  assert.match(result.kept[0].reason, /commit または stash/);
  assert.equal(existsSync(stashed), true);
} finally {
  rmSync(temp4, { recursive: true, force: true });
}

const temp5 = mkdtempSync(join(tmpdir(), "brw-legacy-worktree-"));
const home5 = join(temp5, "home");
mkdirSync(home5);
try {
  const withWorktree = join(home5, ".local/share/branch-release-workflow");
  makeSeededClone(withWorktree, temp5);
  const linked = join(temp5, "linked-worktree");
  git(withWorktree, "worktree", "add", "-qb", "user-work", linked);
  const result = cleanLegacy({ home: home5, approved: true });
  assert.deepEqual(result.removed, []);
  assert.equal(result.kept.length, 1);
  assert.match(result.kept[0].reason, /linked worktree/);
  assert.equal(existsSync(linked), true);
  assert.equal(existsSync(withWorktree), true);
} finally {
  rmSync(temp5, { recursive: true, force: true });
}

console.log("legacy-clean: all checks passed");
