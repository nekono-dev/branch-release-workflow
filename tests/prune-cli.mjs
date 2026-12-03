// CLI の使い方の誤りと注意の表示（brw-prune 5.2）の試験。selftest.mjs から呼ばれる。
// 削除したサブコマンド・オプションが終了コード 2 になること、作成と再開の出力にプレビューの語が無いこと、
// check が配備・provider の検査を出さず、読み捨ての注意を 1 行だけ出すこと、setup が GitHub API を呼ばないことを確かめる。
// 実際の scripts/brw.mjs を子プロセスで起動し、一時リポジトリとローカル BRW bare で行う。GitHub API は呼ばない（偽 gh で観測する）。
import { brwEntry } from "./support/brw-entry.mjs";
import { brwDist } from "./support/brw-entry.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BRW = brwEntry();
const SHIM = join(here, "support/gh-shim.mjs");
const BASE = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
// 削除済みの項目を含む宣言。値の型は不正でもよい（読み捨てるため検証されない）
const WITH = { ...BASE, preview: "x", deploy: 1 };
const GH_SSH = "git@github.com:acme/app.git";
// 偽 gh の既定の経路（直接呼んだときの対照に使う）。要求のログには method・path が残る
const CONTROL_PATH = "/repos/acme/app";

/** 子プロセスの環境。利用者の HOME と Git の設定には触れない。PATH の先頭に偽 gh を置く。 */
const envOf = (home, bin, ghLog) => ({
  ...process.env,
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  BRW_NO_GH: "1",
  PATH: `${bin}:${process.env.PATH}`,
  GH_TOKEN: "test-token-cli",
  GHSHIM_CONFIG: join(bin, "..", "gh-cfg.json"),
  GHSHIM_LOG: ghLog,
});

/** 偽 gh のログの要求の件数（ログが無い・空なら 0）。 */
const ghCallsOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0);

/** 宣言つきの一時リポジトリ（develop を push 済み）で fn を呼び、後始末をする。 */
const withDevelop = (decl, fn) => {
  const r = mkRepoWithRemote({ branch: "develop", config: decl });
  try {
    gitOut(r.dir, "push", "-q", "origin", "develop");
    return fn(r);
  } finally {
    r.cleanup();
  }
};

export const runPruneCliChecks = async (eq) => {
  const sandbox = mkdtempSync(join(tmpdir(), "brw-prune-cli-"));
  const home = join(sandbox, "home");
  const bin = join(sandbox, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const dist = brwDist();
  const globalGit = join(sandbox, "gitconfig");
  writeFileSync(globalGit, `[url "${dist.origin}"]\n\tinsteadOf = https://github.com/nekono-dev/branch-release-workflow.git\n`);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec node "${SHIM}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(sandbox, "gh-cfg.json"), JSON.stringify({ scenario: "success", routes: {} }));
  const brw = (cwd, args, ghLog = join(sandbox, "unused.log")) =>
    spawnSync("node", [BRW, ...args], { cwd, encoding: "utf8", env: { ...envOf(home, bin, ghLog), GIT_CONFIG_GLOBAL: globalGit } });

  try {
    // ---- 1. 削除したサブコマンドと --ruleset は終了コード 2 ----
    withDevelop(WITH, (r) => {
      const cases = [
        [["url"], "brw url"],
        [["cleanup", "dev/x"], "brw cleanup dev/x"],
        [["gen-workflow"], "brw gen-workflow"],
        [["render-wrangler", "--target", "x"], "brw render-wrangler --target x"],
        [["wrangler-config"], "brw wrangler-config"],
        [["setup", "--ruleset", "on"], "brw setup --ruleset on"],
        [["check", "--ruleset"], "brw check --ruleset"],
      ];
      for (const [args, label] of cases) {
        eq(`prune/5.2 ${label} は終了コード 2`, brw(r.dir, args).status, 2);
      }
    });

    // ---- 2. create と resume の出力にプレビューの語が無い ----
    const PREVIEW_WORDS = ["プレビュー", "preview"];
    withDevelop(WITH, (r) => {
      const c = brw(r.dir, ["create", "prune-one"]);
      eq("prune/5.2 brw create は成功し、出力にプレビューの語が無い", [c.status, PREVIEW_WORDS.filter((w) => c.stdout.includes(w) || c.stderr.includes(w))], [0, []]);
    });
    // resume: 作業場所の無い開発ブランチ（push 済み・ローカルの worktree と branch が無い）を用意する
    withDevelop(WITH, (r) => {
      gitOut(r.dir, "checkout", "-q", "-b", "dev/x");
      gitOut(r.dir, "commit", "-q", "--allow-empty", "-m", "x の作業");
      gitOut(r.dir, "push", "-q", "origin", "dev/x");
      gitOut(r.dir, "checkout", "-q", "develop");
      gitOut(r.dir, "branch", "-D", "dev/x");
      const rs = brw(r.dir, ["resume", "dev/x"]);
      eq("prune/5.2 brw resume は成功し、出力にプレビューの語が無い", [rs.status, PREVIEW_WORDS.filter((w) => rs.stdout.includes(w) || rs.stderr.includes(w))], [0, []]);
    });

    // ---- 3. check は配備・provider の検査を出さず、旧い項目の通知も出さない（終了コードは 0 のまま）（6.1） ----
    withDevelop(WITH, (r) => {
      const ck = brw(r.dir, ["check"]);
      const out = ck.stdout + ck.stderr;
      const DEPLOY_WORDS = ["配備", "provider", "wrangler"];
      eq("prune/5.2 brw check の出力に配備・provider・wrangler の語が無い", DEPLOY_WORDS.filter((w) => out.includes(w)), []);
      const warns = ck.stdout.split("\n").filter((l) => l.startsWith("WARN "));
      eq("prune/6.1 preview・deploy を含む宣言でも check に旧い項目の注意（WARN）が出ない", [warns.length, out.includes("preview"), out.includes("読み捨")], [0, false, false]);
      eq("prune/6.1 旧い項目を含む宣言でも brw check の終了コードは 0", ck.status, 0);
    });

    // ---- 4. setup は GitHub API を呼ばない（取得物は local bare へ remap、偽 gh の要求が 0 回） ----
    withDevelop(WITH, (r) => {
      const setupLog = join(sandbox, "setup-gh.log");
      const s = brw(r.dir, ["setup"], setupLog);
      eq("prune/5.2 brw setup は local 配布物で成功し、GitHub API の要求が 0 回", [s.status, ghCallsOf(setupLog)], [0, 0]);

      // 対照: 同じ置き方で偽 gh を直接呼ぶと要求が残る（観測が有効であることを示す）
      const controlLog = join(sandbox, "control-gh.log");
      spawnSync("gh", ["api", CONTROL_PATH], { cwd: r.dir, encoding: "utf8", env: envOf(home, bin, controlLog) });
      eq("prune/5.2 対照: 偽 gh を直接呼ぶと要求が 1 回残る（観測が有効）", ghCallsOf(controlLog), 1);
    });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
};
