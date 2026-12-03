// 導入先へ必要な BRW ファイルだけを置き、再実行・衝突・隔離を保つことを確認する。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installRepo } from "../scripts/install-repo.mjs";
import { createBrwDistClone } from "./support/dist-fixture.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "brw-install-repo-")));
const fixture = createBrwDistClone();
const official = "https://github.com/nekono-dev/branch-release-workflow.git";
const previousGitConfig = process.env.GIT_CONFIG_GLOBAL;
const previousHome = process.env.HOME;
const previousCodexHome = process.env.CODEX_HOME;
const gitConfig = join(root, "gitconfig");
writeFileSync(gitConfig, `[url "${fixture.origin}"]\n\tinsteadOf = ${official}\n`);
process.env.GIT_CONFIG_GLOBAL = gitConfig;
const git = (cwd, ...args) => {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
};
const initRepo = (name) => {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Fixture");
  git(dir, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(dir, "README.md"), "fixture\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "-q", "-m", "initial");
  return dir;
};
const filesUnder = (rootDir, prefix = "") => readdirSync(join(rootDir, prefix), { withFileTypes: true }).flatMap((entry) => {
  const child = join(prefix, entry.name);
  return entry.isDirectory() ? filesUnder(rootDir, child) : [child.split("\\").join("/")];
});

try {
  const repo = initRepo("repo");
  const home = join(root, "home");
  mkdirSync(home);
  process.env.HOME = home;
  process.env.CODEX_HOME = join(home, ".codex");
  const install = (options) => installRepo({ ...options, sourceUrl: official });
  const result = await install({ repoDir: repo });
  const entry = join(repo, ".agent-hooks/branch-release-workflow/launch.mjs");
  const skill = join(repo, ".agents/skills/branch-release-workflow");
  const vendorFile = join(repo, ".agent-hooks/branch-release-workflow/vendor.json");
  const hookFile = join(repo, ".codex/hooks.json");
  assert.equal(result.hooks, "untrusted");
  assert.equal(existsSync(entry), true);
  assert.equal(existsSync(join(skill, "SKILL.md")), true);
  assert.equal(existsSync(join(skill, "references")), true);
  assert.equal(existsSync(hookFile), true);
  const vendor = JSON.parse(readFileSync(vendorFile, "utf8"));
  assert.deepEqual(result.written.sort(), [...Object.keys(vendor.files), ".agent-hooks/branch-release-workflow/vendor.json", ".codex/hooks.json"].sort());
  assert.deepEqual(Object.keys(vendor).sort(), ["commit", "files", "sourceUrl", "version"]);
  assert.equal(vendor.sourceUrl, official);
  assert.equal(vendor.commit, fixture.firstCommit);
  assert.ok(vendor.version);
  assert.deepEqual(Object.keys(vendor.files).sort(), [
    ".agent-hooks/branch-release-workflow/launch.mjs",
    ".agents/skills/branch-release-workflow/SKILL.md",
    ...filesUnder(fixture.clone, "references").map((path) => `.agents/skills/branch-release-workflow/${path}`),
  ].sort());
  for (const [path, digest] of Object.entries(vendor.files)) {
    assert.equal(digest, `sha256:${createHash("sha256").update(readFileSync(join(repo, path))).digest("hex")}`, `${path} の記録ハッシュ`);
  }
  const runtimeSkill = join(repo, ".worktree/.brw/runtime/SKILL.md");
  const savedRuntimeSkill = readFileSync(runtimeSkill);
  const copiedSkill = readFileSync(join(skill, "SKILL.md"));
  writeFileSync(runtimeSkill, Buffer.concat([savedRuntimeSkill, Buffer.from("\nlocal runtime edit\n")]));
  await assert.rejects(install({ repoDir: repo }), /未コミットの変更.*同梱しません/);
  assert.deepEqual(readFileSync(join(skill, "SKILL.md")), copiedSkill, "runtime の変更を記録済み commit の内容として同梱しない");
  writeFileSync(runtimeSkill, savedRuntimeSkill);
  assert.match(result.notes.join("\n"), /同梱/);
  assert.match(result.notes.join("\n"), /信頼/);
  assert.match(result.notes.join("\n"), /ネットワーク/);
  assert.deepEqual(readdirSync(home), [], "既定ではホーム配下に書かない");
  assert.deepEqual(readdirSync(repo).sort(), [".agent-hooks", ".agents", ".codex", ".git", ".worktree", "README.md"], "入口・skill・hook と取得物以外の余計なファイルを作らない");

  const files = [...Object.keys(vendor.files), ".agent-hooks/branch-release-workflow/vendor.json", ".codex/hooks.json"];
  const before = new Map(files.map((path) => [path, statSync(join(repo, path)).mtimeMs]));
  const second = await install({ repoDir: repo });
  assert.deepEqual(second.written, []);
  assert.equal(second.hooks, "registered");
  for (const path of files) assert.equal(statSync(join(repo, path)).mtimeMs, before.get(path), `${path} の mtime を維持する`);

  const external = join(root, "explicit-skills");
  const linked = await install({ repoDir: repo, skillsDir: external });
  assert.equal(lstatSync(join(external, "branch-release-workflow")).isSymbolicLink(), true);
  assert.equal(realpathSync(join(external, "branch-release-workflow")), realpathSync(skill));
  assert.match(linked.notes.join("\n"), /探索先|link|リンク/);

  // 前回 vendor が記録した廃止済み資料だけを消し、不正な相対パスは解決・削除しない。
  const retiredRelative = ".agents/skills/branch-release-workflow/references/retired.md";
  const retiredFile = join(repo, retiredRelative);
  const outsideSentinel = join(root, "outside-sentinel");
  writeFileSync(retiredFile, "retired BRW reference\n");
  writeFileSync(outsideSentinel, "keep\n");
  const updatedVendor = JSON.parse(readFileSync(vendorFile, "utf8"));
  updatedVendor.files[retiredRelative] = `sha256:${createHash("sha256").update(readFileSync(retiredFile)).digest("hex")}`;
  updatedVendor.files[".agents/skills/branch-release-workflow/references/../../../../../outside-sentinel"] = `sha256:${createHash("sha256").update(readFileSync(outsideSentinel)).digest("hex")}`;
  writeFileSync(vendorFile, `${JSON.stringify(updatedVendor, null, 2)}\n`);
  const updated = await install({ repoDir: repo });
  assert.equal(existsSync(retiredFile), false);
  assert.equal(readFileSync(outsideSentinel, "utf8"), "keep\n");
  assert.match(updated.notes.join("\n"), /廃止済み references/);

  const collisionRepo = initRepo("collision");
  const conflictPath = join(collisionRepo, ".agents/skills/branch-release-workflow/SKILL.md");
  mkdirSync(join(collisionRepo, ".agents/skills/branch-release-workflow"), { recursive: true });
  writeFileSync(conflictPath, "user file\n");
  await assert.rejects(install({ repoDir: collisionRepo }), (error) => {
    assert.equal(error.failedFile, ".agents/skills/branch-release-workflow/SKILL.md");
    assert.ok(error.written.includes(".agent-hooks/branch-release-workflow/launch.mjs"));
    return true;
  });
  assert.equal(readFileSync(conflictPath, "utf8"), "user file\n");
  assert.equal((await install({ repoDir: collisionRepo }).catch(() => null)), null, "再実行でも衝突ファイルは上書きしない");

  const symlinkRepo = initRepo("symlink");
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(symlinkRepo, ".agents"));
  await assert.rejects(install({ repoDir: symlinkRepo }));
  assert.deepEqual(readdirSync(outside), [], "祖先 symlink を通って外へ書かない");

  const linkedRepo = initRepo("linked-main");
  const linkedWorktree = join(root, "linked-worktree");
  git(linkedRepo, "worktree", "add", "-q", "-b", "feature/install", linkedWorktree);
  const linkedInstall = await install({ repoDir: linkedWorktree });
  assert.equal(existsSync(join(linkedRepo, ".agent-hooks/branch-release-workflow/launch.mjs")), true);
  assert.equal(existsSync(join(linkedWorktree, ".agent-hooks/branch-release-workflow/launch.mjs")), false, "導入物と登録は親 checkout にそろえる");
  assert.equal(existsSync(join(linkedRepo, ".worktree/.brw/runtime/.git")), true);
  assert.equal(existsSync(join(linkedWorktree, ".worktree")), false, "別の runtime を作らない");
  assert.equal(existsSync(join(linkedWorktree, ".codex")), true, "Codex に親の登録を継承させるため worktree を有効化する");
  assert.match(linkedInstall.notes.join("\n"), /commit.*worktree.*反映/);

  const plainRepo = join(root, "not-a-repository");
  mkdirSync(plainRepo);
  await assert.rejects(install({ repoDir: plainRepo }), (error) => error.written.length === 0);
  assert.deepEqual(readdirSync(plainRepo), [], "Git 管理外には導入しない");

  const disabledRepo = initRepo("hooks-disabled");
  const disabled = await install({ repoDir: disabledRepo, featuresText: "[features]\nhooks = false\n" });
  assert.equal(disabled.hooks, "unsupported");
  assert.equal(existsSync(join(disabledRepo, ".codex/hooks.json")), false);
  assert.ok(disabled.written.some((path) => path.endsWith("launch.mjs")), "部分的な導入結果を written で返す");

  process.stdout.write("install-repo: OK\n");
} finally {
  if (previousGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = previousGitConfig;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previousCodexHome;
  fixture.cleanup();
  rmSync(root, { recursive: true, force: true });
}
