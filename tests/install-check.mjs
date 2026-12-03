import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkInstall } from "../scripts/install-check.mjs";

const temp = mkdtempSync(join(tmpdir(), "brw-install-check-"));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, stdio: ["ignore", "pipe", "pipe"] }).trim();
const mkdir = (root, rel) => mkdirSync(join(root, rel), { recursive: true });
const put = (root, rel, text) => { mkdir(root, rel.slice(0, rel.lastIndexOf("/"))); writeFileSync(join(root, rel), text); };
const sha = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const walk = (dir, rel = "") => readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) => {
  const name = rel ? `${rel}/${e.name}` : e.name;
  return e.isDirectory() ? walk(dir, name) : [name];
});
const snapshot = (dir) => Object.fromEntries(walk(dir).map((p) => [p, readFileSync(join(dir, p)).toString("base64")]));
const init = (name) => {
  const repo = join(temp, name);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  put(repo, ".gitignore", "/.worktree/\n");
  put(repo, "README.md", "fixture\n");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "initial");
  return repo;
};
const runtime = (repo) => {
  const dir = join(repo, ".worktree/.brw/runtime");
  mkdir(dir, ".claude-plugin"); mkdir(dir, "scripts/launcher"); mkdir(dir, "references"); mkdir(dir, ".agents/skills/branch-release-workflow");
  put(dir, ".claude-plugin/plugin.json", '{"version":"1.2.3"}\n');
  put(dir, "SKILL.md", "Run brw setup\n");
  put(dir, "scripts/launcher/launch.mjs", "export {};\n");
  put(dir, "scripts/brw.mjs", "export {};\n");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "Runtime"); git(dir, "config", "user.email", "runtime@example.invalid");
  git(dir, "add", "."); git(dir, "commit", "-q", "-m", "runtime");
  return dir;
};
const installed = (repo, runtimeDir) => {
  const files = {
    ".agent-hooks/branch-release-workflow/launch.mjs": readFileSync(join(runtimeDir, "scripts/launcher/launch.mjs"), "utf8"),
    ".agents/skills/branch-release-workflow/SKILL.md": "Run brw setup\n",
  };
  for (const [p, text] of Object.entries(files)) put(repo, p, text);
  put(repo, ".agent-hooks/branch-release-workflow/vendor.json", JSON.stringify({ sourceUrl: "https://github.com/nekono-dev/branch-release-workflow.git", version: "1.2.3", commit: git(runtimeDir, "rev-parse", "HEAD"), files: Object.fromEntries(Object.entries(files).map(([p, text]) => [p, sha(text)])) }, null, 2));
  put(repo, ".codex/hooks.json", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ command: 'node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" hook codex PreToolUse' }] }] } }, null, 2));
};
const checkOne = (repo, home = join(temp, "empty-home")) => checkInstall({ repoDir: repo, home });
const assertReadonly = (repo, fn, extraRoots = []) => {
  const beforeFiles = snapshot(repo);
  const beforeStatus = git(repo, "status", "--porcelain", "--untracked-files=all");
  const beforeExtra = extraRoots.map((path) => snapshot(path));
  const result = fn();
  assert.deepEqual(snapshot(repo), beforeFiles, "checkInstall はファイルを書き換えない");
  assert.equal(git(repo, "status", "--porcelain", "--untracked-files=all"), beforeStatus, "checkInstall は Git 状態を変えない");
  for (let i = 0; i < extraRoots.length; i++) assert.deepEqual(snapshot(extraRoots[i]), beforeExtra[i], "checkInstall は指定ホームを変更しない");
  return result;
};
const finding = (result, code) => result.findings.find((f) => f.code === code);

try {
  const clean = init("clean"); const cleanRuntime = runtime(clean); installed(clean, cleanRuntime);
  assertReadonly(clean, () => assert.deepEqual(checkOne(clean).findings, [], "正常な導入は finding なし"));

  const noRuntime = init("no-runtime");
  const copied = { ".agent-hooks/branch-release-workflow/launch.mjs": "export {};\n", ".agents/skills/branch-release-workflow/SKILL.md": "Run brw setup\n" };
  for (const [path, body] of Object.entries(copied)) put(noRuntime, path, body);
  put(noRuntime, ".agent-hooks/branch-release-workflow/vendor.json", JSON.stringify({ sourceUrl: "https://github.com/nekono-dev/branch-release-workflow.git", version: "1.2.3", commit: "a".repeat(40), files: Object.fromEntries(Object.entries(copied).map(([path, body]) => [path, sha(body)])) }));
  put(noRuntime, ".codex/hooks.json", '{"hooks":{}}\n');
  assertReadonly(noRuntime, () => assert.equal(finding(checkOne(noRuntime), "vendor-drift"), undefined, "runtime 未取得は同梱の食い違いではない"));

  const absolute = init("absolute"); const absoluteRuntime = runtime(absolute); installed(absolute, absoluteRuntime); put(absolute, ".codex/hooks.json", '{"path":"/home/alice/brw"}\n'); git(absolute, "add", ".codex/hooks.json"); git(absolute, "commit", "-q", "-m", "track hook");
  assertReadonly(absolute, () => { const f = finding(checkOne(absolute), "absolute-path"); assert.ok(f?.file?.includes(".codex/hooks.json")); assert.match(f.message, /絶対パス/); assert.ok(f.fix); });

  const ignored = init("ignored"); put(ignored, ".gitignore", ""); const ignoredRuntime = runtime(ignored); installed(ignored, ignoredRuntime);
  assertReadonly(ignored, () => { const f = finding(checkOne(ignored), "runtime-not-ignored"); assert.match(f.message, /\.worktree\//); assert.match(f.fix, /\.worktree/); });

  const drift = init("drift"); const driftRuntime = runtime(drift); installed(drift, driftRuntime); put(drift, ".agents/skills/branch-release-workflow/SKILL.md", "changed\n");
  assertReadonly(drift, () => { const f = finding(checkOne(drift), "vendor-drift"); assert.match(f.message, /食い違い/); assert.ok(f.fix.endsWith(" setup")); });

  const modified = init("modified"); const modifiedRuntime = runtime(modified); installed(modified, modifiedRuntime); put(modifiedRuntime, "scripts/brw.mjs", "dirty\n");
  assertReadonly(modified, () => { const f = finding(checkOne(modified), "runtime-modified"); assert.match(f.message, /未コミット/); assert.ok(f.fix); });

  const missingSkill = init("missing-skill"); const missingRuntime = runtime(missingSkill); installed(missingSkill, missingRuntime); rmSync(join(missingSkill, ".agents/skills/branch-release-workflow/SKILL.md"));
  assertReadonly(missingSkill, () => { const f = finding(checkOne(missingSkill), "skill-missing"); assert.match(f.message, /skill/); assert.ok(f.file); assert.ok(f.fix); });

  const linkedSkill = init("linked-skill"); const linkedRuntime = runtime(linkedSkill); installed(linkedSkill, linkedRuntime);
  const outsideSkill = join(temp, "outside-skill.md"); writeFileSync(outsideSkill, "outside\n");
  rmSync(join(linkedSkill, ".agents/skills/branch-release-workflow/SKILL.md")); symlinkSync(outsideSkill, join(linkedSkill, ".agents/skills/branch-release-workflow/SKILL.md"));
  assertReadonly(linkedSkill, () => { const f = finding(checkOne(linkedSkill), "skill-missing"); assert.match(f.message, /実ファイル/); });

  const unsafeVendor = init("unsafe-vendor"); const unsafeRuntime = runtime(unsafeVendor); installed(unsafeVendor, unsafeRuntime);
  const outsideSentinel = join(temp, "vendor-outside-sentinel"); writeFileSync(outsideSentinel, "untouched\n");
  const vendorPath = join(unsafeVendor, ".agent-hooks/branch-release-workflow/vendor.json");
  const unsafeRecord = JSON.parse(readFileSync(vendorPath, "utf8")); unsafeRecord.files[".agents/skills/branch-release-workflow/references/../../../../../../vendor-outside-sentinel"] = sha("untouched\n");
  writeFileSync(vendorPath, JSON.stringify(unsafeRecord, null, 2));
  assertReadonly(unsafeVendor, () => { const f = finding(checkOne(unsafeVendor), "vendor-drift"); assert.match(f.message, /不正な相対パス/); assert.equal(readFileSync(outsideSentinel, "utf8"), "untouched\n"); });

  const pluginMismatch = init("plugin-mismatch"); const pluginRuntime = runtime(pluginMismatch); installed(pluginMismatch, pluginRuntime);
  const home = join(temp, "plugin-home"); mkdirSync(join(home, ".claude/plugins"), { recursive: true });
  const registeredPlugin = join(home, ".claude/plugins/cache/market/branch-release-workflow/9.9.9"); mkdirSync(registeredPlugin, { recursive: true });
  put(home, ".claude/plugins/cache/market/branch-release-workflow/9.9.9/.claude-plugin/plugin.json", '{"version":"9.9.9"}\n');
  put(home, ".claude/plugins/installed_plugins.json", JSON.stringify({ version: 2, plugins: { "branch-release-workflow@market": [{ scope: "user", version: "9.9.9", installPath: registeredPlugin }] } }));
  assertReadonly(pluginMismatch, () => { const f = finding(checkOne(pluginMismatch, home), "registration-mismatch"); assert.match(f.message, /版/); assert.ok(f.file); assert.ok(f.fix); }, [home]);

  const pluginCommitMismatch = init("plugin-commit-mismatch"); const pluginCommitRuntime = runtime(pluginCommitMismatch); installed(pluginCommitMismatch, pluginCommitRuntime);
  const commitHome = join(temp, "plugin-commit-home");
  const commitPlugin = join(commitHome, ".claude/plugins/cache/market/branch-release-workflow/1.2.3"); mkdirSync(commitPlugin, { recursive: true });
  put(commitHome, ".claude/plugins/cache/market/branch-release-workflow/1.2.3/.claude-plugin/plugin.json", '{"version":"1.2.3"}\n');
  put(commitHome, ".claude/plugins/installed_plugins.json", JSON.stringify({ version: 2, plugins: { "branch-release-workflow@market": [{ scope: "user", version: "1.2.3", gitCommitSha: "0".repeat(40), installPath: commitPlugin }] } }));
  assertReadonly(pluginCommitMismatch, () => assert.ok(finding(checkOne(pluginCommitMismatch, commitHome), "registration-mismatch"), "同じ版でも registered gitCommitSha が違えば検出"), [commitHome]);

  const duplicate = init("duplicate"); const duplicateRuntime = runtime(duplicate); installed(duplicate, duplicateRuntime);
  const hookFile = join(duplicate, ".codex/hooks.json");
  const hooks = JSON.parse(readFileSync(hookFile, "utf8"));
  hooks.hooks.PreToolUse[0].hooks.push({ command: hooks.hooks.PreToolUse[0].hooks[0].command });
  writeFileSync(hookFile, JSON.stringify(hooks));
  assertReadonly(duplicate, () => { const f = finding(checkOne(duplicate), "registration-duplicate"); assert.match(f.message, /二重/); assert.ok(f.fix); });

  const legacy = init("legacy");
  const legacyHome = join(temp, "legacy-home");
  const badLauncher = join(legacyHome, ".local/bin/brw"); mkdirSync(join(legacyHome, ".local/bin"), { recursive: true });
  writeFileSync(badLauncher, `#!/bin/sh\nexec node "${legacyHome}/.local/share/branch-release-workflow/scripts/brw.mjs" "$@"\n`);
  assertReadonly(legacy, () => { const f = finding(checkOne(legacy, legacyHome), "legacy-launcher-broken"); assert.ok(f.file?.includes(".local/bin/brw")); assert.match(f.fix, /--clean-legacy/); }, [legacyHome]);

  const notRepo = join(temp, "not-repo"); mkdirSync(notRepo);
  const before = snapshot(notRepo);
  assert.deepEqual(checkInstall({ repoDir: notRepo, home: join(temp, "empty-home") }), { findings: [] }, "未導入・Git 管理外も読み取りだけ");
  assert.deepEqual(snapshot(notRepo), before);
  console.log("install-check: 全ケース成功");
} finally { rmSync(temp, { recursive: true, force: true }); }
