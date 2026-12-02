// 試験用の配布 clone（一時の bare 配布元と、そこから作った clone）を作る支援（試験の支援。scripts/ には置かない）。
// 通信なし（ローカルのパス）で作る。作った一時ディレクトリは cleanup() で消す。
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { constants as fsConstants } from "node:fs";
import { fileURLToPath } from "node:url";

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

// ---- 試験用の配布 clone（brw の実行物一式を置いた一時の配布元と clone）----

// 配布 clone に置く実行物一式（このリポジトリの作業ツリーから、未コミットの変更も含めてコピーする）。
// scripts/ が読むもの: assets/（PR の雛形・設定の雛形。pr-template.mjs）、hooks/（同梱の hooks/hooks.json。hook-install.mjs）。
// 他は、Claude プラグインの導入に必要なもの（SKILL.md・references/・.claude-plugin/）。
export const BRW_PAYLOAD = ["scripts", "SKILL.md", "references", "assets", "hooks", ".claude-plugin"];
// コピーしないもの（.git・node_modules・.worktree）
const PAYLOAD_EXCLUDE = /(^|\/)(node_modules|\.git|\.worktree)(\/|$)/;
const DEFAULT_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
function findRealGit() {
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    // PATH の相対要素は、shim の起動時点（現在の cwd）で絶対化して固定する。
    const candidate = resolve(entry || process.cwd(), "git");
    try {
      accessSync(candidate, fsConstants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  throw new Error("遅延用 Git shim の作成に必要な、実行可能な Git が PATH に見つかりません");
}

function createDelayedGit(root, delayMs, realGit) {
  const bin = join(root, "bin");
  const gitPath = join(bin, "git");
  const seconds = (delayMs / 1000).toFixed(3);
  mkdirSync(bin, { recursive: true });
  writeFileSync(gitPath, `#!/bin/sh\nfor arg in "$@"; do\n  case "$arg" in clone|fetch) sleep ${seconds}; break;; esac\ndone\nexec '${realGit.replaceAll("'", "'\\''")}' "$@"\n`);
  chmodSync(gitPath, 0o755);
  return gitPath;
}

/** 実行物一式を sourceRoot の作業ツリーから dest にコピーする（存在するものだけ）。 */
function copyPayload(sourceRoot, dest) {
  for (const name of BRW_PAYLOAD) {
    const src = join(sourceRoot, name);
    if (!existsSync(src)) continue;
    cpSync(src, join(dest, name), { recursive: true, filter: (p) => !PAYLOAD_EXCLUDE.test(p.slice(sourceRoot.length)) });
  }
}

/**
 * 試験用の配布 clone を作る: 一時の bare の配布元に、実行物一式を 1 つの commit として push し、そこから clone する。
 * sourceRoot（省略時はこのリポジトリの作業ツリー）の現在の内容（未コミットの変更を含む）を使う。通信なし（ローカルのパス）。
 * 返すもの: root（一時ディレクトリ）・origin（bare）・clone・branch・firstCommit（配布元の最初の commit）と、
 * advanceOrigin（配布元を進める）・stopOrigin（配布元を止める＝取得できなくする）・resumeOrigin（止めたものを戻す）・originHead・cleanup。
 */
export function createBrwDistClone({ sourceRoot = DEFAULT_SOURCE, branch = "main", delayMs = 0 } = {}) {
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new RangeError("delayMs は 0 以上の有限値にしてください");
  const realGit = findRealGit();
  const root = mkdtempSync(join(tmpdir(), "brw-fs-dist-"));
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const clone = join(root, "clone");
  let gitPath;
  let firstCommit;
  try {
    gitPath = createDelayedGit(root, delayMs, realGit);
    git(root, ["init", "-q", "--bare", "-b", branch, origin]);
    git(root, ["init", "-q", "-b", branch, seed]);
    copyPayload(sourceRoot, seed);
    git(seed, ["add", "-A"]);
    git(seed, ["commit", "-q", "-m", "brw 実行物一式"]);
    firstCommit = git(seed, ["rev-parse", "HEAD"]).out;
    git(seed, ["remote", "add", "origin", origin]);
    git(seed, ["push", "-q", "origin", branch]);
    git(root, ["clone", "-q", origin, clone]);
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  const stashed = `${origin}.stopped`;
  return {
    root, origin, seed, clone, branch, firstCommit, gitPath, delayMs,
    /** 遅延用 Git shim を優先し、既存の隔離済み Git 環境を使う。 */
    gitEnv: { ...ENV, PATH: `${dirname(gitPath)}${delimiter}${ENV.PATH}` },
    /** 配布元の既定ブランチに commit を 1 つ足して push する。足した commit の SHA を返す。 */
    advanceOrigin(name = `b-${Date.now()}.txt`) {
      const sha = commitFile(seed, name, `${name}\n`);
      git(seed, ["push", "-q", "origin", branch]);
      return sha;
    },
    /** 配布元を止める（bare の場所を移し、取得できなくする）。 */
    stopOrigin() {
      if (existsSync(origin)) renameSync(origin, stashed);
    },
    /** stopOrigin で止めた配布元を元の場所に戻す。 */
    resumeOrigin() {
      if (!existsSync(origin) && existsSync(stashed)) renameSync(stashed, origin);
    },
    /** 配布元の既定ブランチの先端（止まっているときは null）。 */
    originHead() {
      if (!existsSync(origin)) return null;
      return git(origin, ["rev-parse", `refs/heads/${branch}`]).out;
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
