// 試験用の配布 clone（一時の bare 配布元と、そこから作った clone）を作る支援（試験の支援。scripts/ には置かない）。
// 通信なし（ローカルのパス）で作る。作った一時ディレクトリは cleanup() で消す。
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 利用者の git 設定に左右されない環境（グローバル設定・対話の入力・署名を使わない）
const ENV = {
  PATH: process.env.PATH,
  HOME: "/nonexistent-brw-fixture-home",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@invalid.example",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@invalid.example",
};

/** git を同期で実行する（試験の準備・確認用）。失敗は例外（ok: false のときは例外にしない）。 */
export function git(cwd, args, { ok = true } = {}) {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env: ENV, encoding: "utf8" });
  if (ok && r.status !== 0) throw new Error(`git ${args.join(" ")} が失敗（${r.status}）: ${r.stderr}`);
  return { status: r.status, out: (r.stdout ?? "").trim(), err: r.stderr ?? "" };
}

/** dir に 1 つの commit を作る（ファイル name に text を書く）。作った commit の SHA を返す。 */
export function commitFile(dir, name, text) {
  writeFileSync(join(dir, name), text);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", `commit ${name}`]);
  return git(dir, ["rev-parse", "HEAD"]).out;
}

/**
 * 一時の配布元（bare）と、その clone を作る。
 * 配布元の既定ブランチは branch。最初の commit（A）は配布元と clone の両方にある。
 * seed は配布元に push するための作業用の clone（配布元を進めるときに使う）。
 */
export function createFixture({ branch = "main" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "brw-fs-dist-"));
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const clone = join(root, "clone");
  git(root, ["init", "-q", "--bare", "-b", branch, origin]);
  git(root, ["init", "-q", "-b", branch, seed]);
  const a = commitFile(seed, "a.txt", "A\n");
  git(seed, ["remote", "add", "origin", origin]);
  git(seed, ["push", "-q", "origin", branch]);
  git(root, ["clone", "-q", origin, clone]);
  return {
    root, origin, seed, clone, branch, firstCommit: a,
    /** 配布元の既定ブランチを、seed で commit を 1 つ進めて push する。進んだ commit の SHA を返す。 */
    advanceOrigin(name = `b-${Date.now()}.txt`) {
      const sha = commitFile(seed, name, `${name}\n`);
      git(seed, ["push", "-q", "origin", branch]);
      return sha;
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
