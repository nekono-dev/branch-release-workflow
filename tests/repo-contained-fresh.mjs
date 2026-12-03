// The shared runtime must fast-forward while clean and stop before fetch/update when dirty.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBrwDistClone, git } from "./support/dist-fixture.mjs";
import { installRepo } from "../scripts/install-repo.mjs";
import { brwProfile, freshStartFor } from "../scripts/brw-fresh.mjs";

const sandbox = mkdtempSync(join(tmpdir(), "brw-repo-contained-fresh-"));
const dist = createBrwDistClone();
const gitConfig = join(sandbox, "gitconfig");
const home = join(sandbox, "home");
const source = join(sandbox, "source");
const clone = join(sandbox, "clone");
const invoke = (entry, args, cwd = clone) => spawnSync(process.execPath, [entry, ...args], {
  cwd,
  encoding: "utf8",
  env: { ...process.env, HOME: home, CODEX_HOME: join(home, ".codex"), BRW_NO_GH: "1", GIT_CONFIG_NOSYSTEM: "1" },
});

try {
  mkdirSync(home);
  writeFileSync(gitConfig, `[url "${dist.origin}"]\n\tinsteadOf = https://github.com/nekono-dev/branch-release-workflow.git\n`);
  process.env.GIT_CONFIG_GLOBAL = gitConfig;
  mkdirSync(source);
  git(source, ["init", "-q", "-b", "main"]);
  writeFileSync(join(source, ".gitignore"), "/.worktree/\n");
  writeFileSync(join(source, ".branch-release-workflow.json"), JSON.stringify({ workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "main" }));
  await installRepo({ repoDir: source });
  git(source, ["add", "--", ".gitignore", ".branch-release-workflow.json", ".agent-hooks", ".agents", ".codex/hooks.json"]);
  git(source, ["commit", "-qm", "BRW setup"]);
  git(sandbox, ["clone", "-q", source, clone]);

  const runtime = join(clone, ".worktree", ".brw", "runtime");
  const launchEntry = join(clone, ".agent-hooks", "branch-release-workflow", "launch.mjs");
  const first = invoke(launchEntry, ["brw", "check"]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(git(runtime, ["rev-parse", "HEAD"]).out, dist.firstCommit);

  const next = dist.advanceOrigin("next-release.txt");
  const runtimeBrw = join(runtime, "scripts", "brw.mjs");
  const cleanUpdate = invoke(runtimeBrw, ["create", "runtime-updated"]);
  assert.equal(cleanUpdate.status, 0, cleanUpdate.stdout + cleanUpdate.stderr);
  assert.equal(git(runtime, ["rev-parse", "HEAD"]).out, next, "clean runtime fast-forwards before create");
  assert.equal(existsSync(join(clone, ".worktree", "dev-runtime-updated")), true);

  const untracked = join(runtime, "user-untracked.txt");
  writeFileSync(untracked, "preserve this file\n");
  const beforeHead = git(runtime, ["rev-parse", "HEAD"]).out;
  const beforeStatus = git(runtime, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).out;
  const latest = dist.advanceOrigin("later-release.txt");
  let dirtyMessage = "";
  const dirtyFresh = await freshStartFor(brwProfile(runtime), ["create", "dirty-runtime"], { base: join(sandbox, "fresh-state"), notify: () => {}, stderr: (value) => { dirtyMessage += value; }, runChild: () => 0 });
  assert.equal(dirtyFresh.proceed, false, "dirty runtime stops fresh-start before update");
  assert.match(dirtyMessage, /未コミットの変更/);
  assert.match(dirtyMessage, /git -C .* status/);
  assert.match(dirtyMessage, /コピー|保管/);
  assert.equal(git(runtime, ["rev-parse", "HEAD"]).out, beforeHead, "dirty runtime HEAD remains unchanged");
  assert.notEqual(beforeHead, latest, "the test has a newer published commit");
  assert.equal(git(runtime, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).out, beforeStatus, "dirty files remain unchanged");
  assert.equal(readFileSync(untracked, "utf8"), "preserve this file\n");
  assert.equal(existsSync(join(clone, ".worktree", "dev-dirty-runtime")), false, "create stops before creating a worktree");

  process.stdout.write("repo-contained-fresh: OK\n");
} finally {
  if (process.env.GIT_CONFIG_GLOBAL === gitConfig) delete process.env.GIT_CONFIG_GLOBAL;
  dist.cleanup();
  rmSync(sandbox, { recursive: true, force: true });
}
