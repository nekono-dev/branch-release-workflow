// 読み捨ての同等性（brw-prune 5.1・5.2・5.3）の試験。selftest.mjs から呼ばれる。
// 削除済みの項目（preview・deploy）を含む宣言と含まない宣言（それ以外は同一）を用意し、結果が 2 通りで一致することを確かめる。
// CLI の実行は実際の scripts/brw.mjs を子プロセスで起動し、一時リポジトリ（ローカルの bare origin）で行う。GitHub へは通信しない。
// 公開の計画は scripts/publish.mjs の issuePlan を直接呼ぶ（publish-plan.mjs と同じ方法）。
import { brwEntry } from "./support/brw-entry.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide } from "../scripts/decide.mjs";
import { checkName, classifyBranch, judgeBranch, loadConfig, normalizeConfig, validateConfig, worktrees } from "../scripts/lib.mjs";
import * as publish from "../scripts/publish.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";

const BRW = brwEntry();
const BASE = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
// 削除済みの項目を含む宣言。値の型は不正でもよい（読み捨てるため検証されない）
const WITH = { ...BASE, preview: "x", deploy: 1 };
const WITHOUT = { ...BASE };
const GH = "https://github.com/acme/app.git";
const REPO = { id: 4242, owner: "acme", name: "app" };
const DONE = "依頼の完了条件を満たした";
const VERIFIED = { passed: true, summary: "npm test が成功" };
const BRANCHES = ["main", "develop", "dev/foo", "dev/a/b", "other"];

/** 子プロセスの環境。利用者の HOME と Git の設定には触れない。 */
const envOf = (home) => ({ ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", BRW_NO_GH: "1" });

/** brw.mjs を cwd で起動する。 */
const brw = (cwd, home, args) => spawnSync("node", [BRW, ...args], { cwd, encoding: "utf8", env: envOf(home) });

/** 宣言つきの一時リポジトリで fn を呼び、後始末をする。 */
const withRepo = (opts, fn) => {
  const r = mkRepoWithRemote(opts);
  try {
    return fn(r);
  } finally {
    r.cleanup();
  }
};

/** decide の verdict を 3 値にする（pass は allow と見なす）。 */
const verdictOf = (cmd, cwd) => {
  const v = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: cmd }, cwd }).verdict;
  return v === "pass" ? "allow" : v;
};

/** 保護ブランチ（main）上で、直接の commit・main への push・作業ブランチへの push の判定を返す（decide）。 */
const judgeOf = (decl) =>
  withRepo({ branch: "main", config: decl }, (r) => {
    // 作業ブランチを実在させる（存在しないブランチへの push は、送り先を確定できないため decide は deny にする）
    gitOut(r.dir, "branch", "dev/foo");
    return {
      commit: verdictOf("git commit -m x", r.dir),
      pushMain: verdictOf("git push origin main", r.dir),
      pushWork: verdictOf("git push origin dev/foo", r.dir),
    };
  });

/**
 * 作業の流れ（create・check --branches-only・finish）の結果を返す。
 * create: 終了コード・作業ブランチ名・worktree の位置（本体の .worktree/ 配下）
 * check: --branches-only の終了コード
 * finish: 終了コード・worktree が消えたか・ブランチが消えたか
 */
const flowOf = (decl) => {
  const home = mkdtempSync(join(tmpdir(), "brw-prune-home-"));
  try {
    return withRepo({ branch: "develop", config: decl }, (dev) => {
      gitOut(dev.dir, "push", "-q", "origin", "develop");
      const c = brw(dev.dir, home, ["create", "prune-one"]);
      const wt = worktrees(dev.dir).find((w) => w.branch === "dev/prune-one");
      const create = { status: c.status, branch: wt?.branch ?? null, placed: wt ? wt.path.endsWith(join(".worktree", "dev-prune-one")) : false };
      const check = brw(dev.dir, home, ["check", "--branches-only"]).status;

      // 作業を commit して push し、切り出し元（develop）へ取り込んでから片付ける
      const f = brw(dev.dir, home, ["create", "prune-fin"]);
      const wt2 = join(dev.dir, ".worktree", "dev-prune-fin");
      writeFileSync(join(wt2, "f.txt"), "f\n");
      gitOut(wt2, "add", "f.txt");
      gitOut(wt2, "commit", "-q", "-m", "work");
      gitOut(wt2, "push", "-q", "origin", "dev/prune-fin");
      gitOut(dev.dir, "merge", "--no-ff", "-q", "-m", "取り込み", "dev/prune-fin");
      gitOut(dev.dir, "push", "-q", "origin", "develop");
      const fin = brw(dev.dir, home, ["finish", "dev/prune-fin"]);
      const finish = {
        status: fin.status,
        worktreeGone: !existsSync(wt2),
        branchGone: gitOut(dev.dir, "branch", "--list", "dev/prune-fin") === "",
      };
      return { createStatus: f.status, create, check, finish };
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

/**
 * 公開の計画（issuePlan）の結果を返す。作業の準備まで行い、計画の書き込みの操作・遠隔名・ref・OID が HEAD と一致するかを記録する。
 * recorded: 取り込み先（branch.dev/foo.brwBase）。dev/parent なら開発間の取り込みで push だけを計画する。
 */
const planOf = (decl, recorded) =>
  withRepo({ branch: "dev/foo", config: decl }, (r) => {
    gitOut(r.dir, "remote", "set-url", "origin", GH);
    if (recorded) gitOut(r.dir, "config", "branch.dev/foo.brwBase", recorded);
    const started = publish.startWork(r.dir, { sessionId: "s1" });
    const id = started.work.workId;
    const ready = publish.markReady(r.dir, id, { completion: DONE, verification: VERIFIED, repository: REPO });
    if (!ready.ok) return { ready: ready.error?.code ?? "unknown" };
    const x = publish.issuePlan(r.dir, id, { repository: REPO });
    const head = gitOut(r.dir, "rev-parse", "HEAD");
    return { ok: x.ok, code: x.error?.code ?? null, writes: (x.plan?.writes ?? []).map((w) => [w.operation, w.remote, w.ref, w.oid === head]) };
  });

/** check --branches-only の終了コードと、WARN で始まる行の一覧を返す。 */
const checkWarnOf = (decl) => {
  const home = mkdtempSync(join(tmpdir(), "brw-prune-home-"));
  try {
    return withRepo({ config: decl }, (r) => {
      const c = brw(r.dir, home, ["check", "--branches-only"]);
      return { status: c.status, warns: c.stdout.split("\n").filter((l) => l.startsWith("WARN ")) };
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

export const runPruneEquivalenceChecks = async (eq) => {
  // ---- 5.1: 読み捨てる項目は検証されず、結果に残らない ----
  eq("prune/5.1 validateConfig は preview・deploy を検証せず、空の配列を返す", validateConfig({ ...BASE, preview: "x", deploy: 1 }), []);
  const nWith = normalizeConfig(WITH);
  const nWithout = normalizeConfig(WITHOUT);
  eq("prune/5.1 normalizeConfig の結果は preview・deploy を持たない", ["preview" in nWith, "deploy" in nWith], [false, false]);
  eq("prune/5.1 normalizeConfig の結果は、含まない宣言と同じになる", nWith, nWithout);

  // loadConfig: 宣言ファイルを読む。preview・deploy を含むときだけ ignored に出る
  const lw = withRepo({ config: WITH }, (r) => loadConfig(r.dir));
  const lo = withRepo({ config: WITHOUT }, (r) => loadConfig(r.dir));
  eq("prune/5.1 loadConfig は preview を含む宣言で ignored に preview を返す", lw.ignored.includes("preview"), true);
  eq("prune/5.1 loadConfig は preview・deploy を含む宣言で ignored を宣言の順に返す", lw.ignored, ["preview", "deploy"]);
  eq("prune/5.3 loadConfig は preview・deploy を含まない宣言で ignored が空の配列", lo.ignored, []);
  eq("prune/5.1 loadConfig の読み込み結果（エラーと config）は 2 通りで一致する", [lw.error ?? null, lw.config], [lo.error ?? null, lo.config]);

  // ---- 5.2: 判定の関数は preview の有無で変わらない ----
  const judgeList = (c) => BRANCHES.map((b) => [judgeBranch(c, b).decision, classifyBranch(c, b), checkName(c, b)]);
  eq("prune/5.2 judgeBranch・classifyBranch・checkName の結果は preview の有無で変わらない", judgeList(nWith), judgeList(nWithout));
  // BRANCHES の順: main（保護）・develop（分岐元）・dev/foo（開発）・dev/a/b（dev/* は / を跨がないため宣言外）・other（宣言外）
  eq("prune/5.2 judgeBranch の判定は宣言どおり（保護と宣言外は拒否、開発ブランチだけ許可）", judgeList(nWithout).map((x) => x[0]), ["deny", "deny", "allow", "deny", "deny"]);

  // ---- 5.1: 同等性（2 通りの宣言で、結果が一致する） ----
  const jW = judgeOf(WITH);
  const jO = judgeOf(WITHOUT);
  eq("prune/5.1 保護ブランチへの直接の commit・push の判定（decide）は 2 通りで一致する", jW, jO);
  eq("prune/5.1 保護ブランチへの直接の commit・push の判定は宣言どおり（commit と main への push は拒否、作業ブランチへの push は許可）", jO, { commit: "deny", pushMain: "deny", pushWork: "allow" });

  const fW = flowOf(WITH);
  const fO = flowOf(WITHOUT);
  eq("prune/5.1 brw create・check --branches-only・finish の結果は 2 通りで一致する", fW, fO);
  eq("prune/5.1 brw create・finish の結果は宣言どおり（作業ブランチと worktree が作られ、取り込み後に片付く）", fO, {
    createStatus: 0,
    create: { status: 0, branch: "dev/prune-one", placed: true },
    check: 0,
    finish: { status: 0, worktreeGone: true, branchGone: true },
  });

  const pW = [planOf(WITH, "dev/parent"), planOf(WITH, null)];
  const pO = [planOf(WITHOUT, "dev/parent"), planOf(WITHOUT, null)];
  eq("prune/5.1 brw publish の計画（issuePlan）の結果は 2 通りで一致する", pW, pO);
  eq("prune/5.1 brw publish の計画は宣言どおり（開発間は push だけ、既存 PR が無い保護対象は pr-unconfirmed）", pO, [
    { ok: true, code: null, writes: [["push", "origin", "refs/heads/dev/foo", true]] },
    { ok: false, code: "pr-unconfirmed", writes: [] },
  ]);

  // ---- 5.3: preview を含む宣言だけ WARN を 1 行出し、終了コードは変えない ----
  const cW = checkWarnOf(WITH);
  const cO = checkWarnOf(WITHOUT);
  eq("prune/5.3 preview・deploy を含む宣言で WARN が 1 行出て、終了コードは 0", [cW.status, cW.warns.length, cW.warns[0]?.includes("preview"), cW.warns[0]?.includes("deploy")], [0, 1, true, true]);
  eq("prune/5.3 preview・deploy を含まない宣言では WARN を出さず、終了コードは 0", [cO.status, cO.warns.length], [0, 0]);
};
