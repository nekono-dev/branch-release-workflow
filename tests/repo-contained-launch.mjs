// 導入先の入口が、本体と linked worktree から同じ runtime 置き場を解決することを確認する。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = realpathSync(mkdtempSync(join(tmpdir(), "brw-repo-contained-launch-")));
const source = fileURLToPath(new URL("../scripts/launcher/launch.mjs", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const installEntry = (repo) => {
  const entry = join(repo, ".agent-hooks", "branch-release-workflow", "launch.mjs");
  mkdirSync(dirname(entry), { recursive: true });
  copyFileSync(source, entry);
  return entry;
};

try {
  const main = join(root, "main");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "user.name", "Test");
  git(main, "config", "user.email", "test@example.invalid");
  writeFileSync(join(main, "README.md"), "test\n");
  git(main, "add", "README.md");
  git(main, "commit", "-q", "-m", "initial");

  const linked = join(root, "linked");
  git(main, "worktree", "add", "-q", "-b", "feature/test", linked);

  const mainEntry = installEntry(main);
  const linkedEntry = installEntry(linked);
  const expected = join(main, ".worktree", ".brw", "runtime");
  const mainLaunch = await import(pathToFileURL(mainEntry));
  const linkedLaunch = await import(pathToFileURL(linkedEntry));
  assert.equal(mainLaunch.resolveRuntimeDir(), expected, "導入先の頂点から本体の runtime を解決する");
  assert.equal(linkedLaunch.resolveRuntimeDir(), expected, "linked worktree からも本体と同じ runtime を解決する");

  const outside = join(root, "not-a-repository");
  mkdirSync(outside);
  const outsideEntry = installEntry(outside);
  const outsideLaunch = await import(pathToFileURL(outsideEntry));
  assert.throws(() => outsideLaunch.resolveRuntimeDir(), /Git リポジトリ|git repository/i, "Git 管理外を実行場所へ曖昧に解決しない");

  const bare = join(root, "bare.git");
  mkdirSync(bare);
  git(bare, "init", "--bare", "-q");
  const bareEntry = installEntry(bare);
  const bareLaunch = await import(pathToFileURL(bareEntry));
  assert.throws(() => bareLaunch.resolveRuntimeDir(), /Git リポジトリ|git repository/i, "bare repository を導入先として扱わない");

  const adminEntry = installEntry(join(main, ".git"));
  const adminLaunch = await import(pathToFileURL(adminEntry));
  assert.throws(() => adminLaunch.resolveRuntimeDir(), /Git リポジトリ|git repository/i, "Git 管理領域を導入先として扱わない");
} finally {
  rmSync(root, { recursive: true, force: true });
}
