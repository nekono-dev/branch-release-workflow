// CLI の表面の試験（brw-core-slim 5.2）。selftest.mjs から呼ばれる。
// 削除した引数（create の --branch-only、finish の --merged）は使い方の誤り（終了コード 2）になることを確かめる。
// work list の出力（作業 0 件・1 件・複数件、完了の申告の有無）を、一時リポジトリで確かめる。GitHub には触れない
// （完了の申告は publish.markReady を直接呼んで記録する。remote の URL は GitHub の形だが通信はしない）。
import { brwEntry } from "./support/brw-entry.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as publish from "../scripts/publish.mjs";

const BRW = brwEntry();
// 宣言。分岐元は develop、保護ブランチは main と develop（develop 宛の準備は PR 経路になる）
const CFG = { workBranches: ["dev/*"], protectedBranches: ["main", "develop"], baseBranch: "develop" };
const REPO = { id: 4242, owner: "acme", name: "app" };
const GH_SSH = "git@github.com:acme/app.git";
const DONE = "依頼の完了条件を満たした";
const VERIFY = "npm test が成功";

const g = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "ignore" });
const run = (cwd, ...args) => spawnSync("node", [BRW, ...args], { cwd, encoding: "utf8" });
const hasBranch = (cwd, b) => spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${b}`], { cwd }).status === 0;

/** 一時リポジトリ。develop に宣言を commit し、dev/foo を作って切り替え、GitHub 形式の origin を付ける。 */
const mkRepo = () => {
  const d = mkdtempSync(join(tmpdir(), "brw-cli-surface-"));
  g(d, "init", "-q", "-b", "develop");
  mkdirSync(join(d, ".claude"));
  writeFileSync(join(d, ".branch-release-workflow.json"), JSON.stringify(CFG));
  g(d, "add", ".branch-release-workflow.json");
  g(d, "commit", "-q", "-m", "宣言");
  g(d, "remote", "add", "origin", GH_SSH);
  g(d, "checkout", "-q", "-b", "dev/foo");
  return { dir: d, cleanup: () => rmSync(d, { recursive: true, force: true }) };
};

/** 作業ブランチの中で、コミット済みの変更を 1 つ作る（準備の前提）。 */
const commitOne = (dir, name) => {
  writeFileSync(join(dir, `${name}.txt`), `${name}\n`);
  g(dir, "add", `${name}.txt`);
  g(dir, "commit", "-q", "-m", name);
};

export const runCliSurfaceChecks = async (eq) => {
  // ---- 削除した引数は使い方の誤り（終了コード 2） ----
  {
    const t = mkRepo();
    try {
      const r = run(t.dir, "create", "x", "--branch-only");
      eq("cli-surface/5.2 create の --branch-only は使い方の誤り（終了コード 2）で、ブランチを作らない", [r.status, r.stderr.includes("不明なオプション"), hasBranch(t.dir, "dev/x")], [2, true, false]);
      const bare = run(t.dir, "create", "--branch-only");
      eq("cli-surface/5.2 名前より前に --branch-only を置いても、名前として扱わず使い方の誤り（終了コード 2）", [bare.status, hasBranch(t.dir, "dev/--branch-only")], [2, false]);
      const m = run(t.dir, "finish", "--merged");
      eq("cli-surface/5.2 finish の --merged は使い方の誤り（終了コード 2）で、現在のブランチを片付けない", [m.status, m.stderr.includes("不明なオプション"), hasBranch(t.dir, "dev/foo")], [2, true, true]);
      const mb = run(t.dir, "finish", "dev/foo", "--merged");
      eq("cli-surface/5.2 finish <ブランチ> --merged も使い方の誤り（終了コード 2）で、ブランチを残す", [mb.status, hasBranch(t.dir, "dev/foo")], [2, true]);
      eq("cli-surface/5.2 finish の --base は残っている（値の検査は従来どおり）", run(t.dir, "finish", "dev/foo", "--base").status, 2);
      // --base の値の検査: 直後が無い・\"--\" で始まるときは、別のオプションを値として飲み込まず、副作用の前に終了コード 2 で止める
      const wtDir = join(t.dir, ".worktree");
      const fetchHead = join(t.dir, ".git", "FETCH_HEAD");
      g(t.dir, "branch", "dev/a");
      const sideEffectFree = (name, args, msg = "--base に値が必要です") => {
        const r = run(t.dir, ...args);
        return [name, r.status, r.stderr.includes(msg), hasBranch(t.dir, "dev/x"), existsSync(wtDir), existsSync(fetchHead)];
      };
      eq("cli-surface/5.2 create x --base --branch-only は使い方の誤り（終了コード 2）で、削除済みオプションを値にせず、副作用（ブランチ・worktree・fetch）が無い",
        sideEffectFree("a", ["create", "x", "--base", "--branch-only"]), ["a", 2, true, false, false, false]);
      eq("cli-surface/5.2 create x --base --carry は使い方の誤り（終了コード 2）で、--carry を値にせず、副作用が無い",
        sideEffectFree("b", ["create", "x", "--base", "--carry"]), ["b", 2, true, false, false, false]);
      eq("cli-surface/5.2 create x --base（値なし）は使い方の誤り（終了コード 2）で、副作用が無い",
        sideEffectFree("c", ["create", "x", "--base"]), ["c", 2, true, false, false, false]);
      const fb = run(t.dir, "finish", "dev/a", "--base", "--merged");
      eq("cli-surface/5.2 finish dev/a --base --merged は使い方の誤り（終了コード 2）で、dev/a を片付けない", [fb.status, hasBranch(t.dir, "dev/a")], [2, true]);
      const fv = run(t.dir, "finish", "dev/a", "--base");
      eq("cli-surface/5.2 finish dev/a --base（値なし）は使い方の誤り（終了コード 2）で、dev/a を片付けない", [fv.status, fv.stderr.includes("--base に値が必要です"), hasBranch(t.dir, "dev/a")], [2, true, true]);
      const fc = run(t.dir, "finish", "dev/a", "--base", "--carry");
      eq("cli-surface/5.2 finish dev/a --base --carry は使い方の誤り（終了コード 2）で、dev/a を片付けない", [fc.status, hasBranch(t.dir, "dev/a")], [2, true]);
      // 全 --base の検査: 末尾の値欠落・異なる値の重複・空文字は、副作用の前に終了コード 2 で止める
      g(t.dir, "branch", "dev/done", "develop"); // develop の先端と同じ = 取り込み済みで片付け可能
      const trail = run(t.dir, "finish", "dev/done", "--base", "develop", "--base");
      eq("cli-surface/5.2 finish dev/done --base develop --base（末尾の値欠落）は終了コード 2 で、片付け可能なブランチを削除しない", [trail.status, hasBranch(t.dir, "dev/done")], [2, true]);
      const conflict = run(t.dir, "finish", "dev/a", "--base", "a", "--base", "b");
      eq("cli-surface/5.2 finish dev/a --base a --base b（異なる値の重複）は終了コード 2 で、dev/a を片付けない", [conflict.status, hasBranch(t.dir, "dev/a")], [2, true]);
      eq("cli-surface/5.2 create x --base a --base b（異なる値の重複）は終了コード 2 で、副作用が無い",
        sideEffectFree("d", ["create", "x", "--base", "a", "--base", "b"], "--base の値が食い違います"), ["d", 2, true, false, false, false]);
      eq("cli-surface/5.2 create x --base （空文字）は終了コード 2 で、副作用が無い",
        sideEffectFree("e", ["create", "x", "--base", ""]), ["e", 2, true, false, false, false]);
      // 対照: 遠隔（ローカルの bare origin）を持つ別リポジトリで、同じ取り込み済みブランチは正しい 1 回の --base なら片付く（上の失敗が検査のせいであることを示す）
      const cbare = mkdtempSync(join(tmpdir(), "brw-ctl-bare-"));
      execFileSync("git", ["init", "-q", "--bare", cbare], { stdio: "ignore" });
      const c = mkRepo();
      try {
        g(c.dir, "remote", "set-url", "origin", cbare);
        g(c.dir, "checkout", "-q", "develop");
        g(c.dir, "branch", "dev/done", "develop");
        g(c.dir, "push", "-q", "origin", "develop", "dev/done");
        const control = run(c.dir, "finish", "dev/done", "--base", "develop");
        eq("cli-surface/5.2 対照: 正しい --base develop なら dev/done は片付く（終了コード 0）", [control.status, hasBranch(c.dir, "dev/done")], [0, false]);
      } finally {
        c.cleanup();
        rmSync(cbare, { recursive: true, force: true });
      }
    } finally {
      t.cleanup();
    }
  }

  // ---- work list: 作業 0 件 ----
  {
    const t = mkRepo();
    try {
      const r = run(t.dir, "work", "list");
      eq("cli-surface/5.2 work list は作業 0 件のとき「作業はありません」と brw resume の 1 件を出し、終了コード 0", [r.status, r.stdout.includes("作業はありません"), r.stdout.includes("brw resume")], [0, true, true]);
      const extra = run(t.dir, "work", "list", "w-x");
      eq("cli-surface/5.2 work list は引数を取らない（引数があれば使い方の誤り、終了コード 2）", extra.status, 2);
    } finally {
      t.cleanup();
    }
  }

  // ---- work list: 作業 1 件（完了の申告なし → あり） ----
  {
    const t = mkRepo();
    try {
      const start = run(t.dir, "work", "start");
      const id = start.stdout.trim();
      const before = run(t.dir, "work", "list");
      const line = before.stdout.split("\n").find((l) => l.includes(id)) ?? "";
      eq("cli-surface/5.2 work list（1 件・申告なし）は作業 ID・ブランチ・作成時刻を出し、完了の申告「なし」を示す", [
        start.status, before.status, before.stdout.includes("作業 1 件"), line.includes("dev/foo"), /\d{4}-\d{2}-\d{2}T/.test(line), line.includes("完了の申告: なし"), before.stdout.includes("作業はありません"),
      ], [0, 0, true, true, true, true, false]);
      commitOne(t.dir, "a");
      const ready = publish.markReady(t.dir, id, { completion: DONE, verification: { passed: true, summary: VERIFY }, repository: REPO });
      eq("cli-surface/5.2 （準備）完了の申告を記録できる", ready.ok, true);
      const after = run(t.dir, "work", "list");
      const aLine = after.stdout.split("\n").find((l) => l.includes(id)) ?? "";
      eq("cli-surface/5.2 work list（1 件・申告あり）は完了の申告「あり」を示す", [after.status, aLine.includes("完了の申告: あり"), aLine.includes("完了の申告: なし")], [0, true, false]);
      eq("cli-surface/5.2 work list は完了の申告の本文（完了条件の文）を出さない", after.stdout.includes(DONE), false);
    } finally {
      t.cleanup();
    }
  }

  // ---- work list: 作業 2 件以上 ----
  {
    const t = mkRepo();
    try {
      const first = run(t.dir, "work", "start").stdout.trim();
      const second = run(t.dir, "work", "start").stdout.trim();
      commitOne(t.dir, "multi-list");
      const ready = publish.markReady(t.dir, second, { completion: DONE, verification: { passed: true, summary: VERIFY }, repository: REPO });
      eq("cli-surface/12.2 複数作業の一覧で 1 件を準備済みにできる", ready.ok, true);
      const r = run(t.dir, "work", "list");
      const ids = [first, second];
      eq("cli-surface/5.2 work list（複数件）は作業ごとに 1 行を出し、作業 ID を自動で選ばない", [
        r.status,
        r.stdout.includes("作業 2 件"),
        ids.every((id) => r.stdout.includes(id)),
        r.stdout.includes("--work"),
      ], [0, true, true, true]);
      const lines = r.stdout.split("\n").filter((l) => ids.some((id) => l.includes(id)));
      eq("cli-surface/5.2 work list（複数件）は 1 作業を 1 行で示す", lines.length, 2);
      const firstLine = lines.find((line) => line.includes(first)) ?? "";
      const secondLine = lines.find((line) => line.includes(second)) ?? "";
      eq("cli-surface/12.2 複数件の一覧行に ID・ブランチ・作成時刻・準備状態が出る", [
        firstLine.includes(`作業 ${first}`), firstLine.includes("ブランチ dev/foo"), /作成 \d{4}-\d{2}-\d{2}T/.test(firstLine), firstLine.includes("完了の申告: なし"),
        secondLine.includes(`作業 ${second}`), secondLine.includes("ブランチ dev/foo"), /作成 \d{4}-\d{2}-\d{2}T/.test(secondLine), secondLine.includes("完了の申告: あり"),
      ], [true, true, true, true, true, true, true, true]);
      eq("cli-surface/5.2 work list は作業の状態を変えない（同じ出力を 2 回出す）", run(t.dir, "work", "list").stdout, r.stdout);
    } finally {
      t.cleanup();
    }
  }

  // ---- work の usage: 6 件（start・resume・restrict・ready・pause・list）を示す（5.3） ----
  {
    const t = mkRepo();
    try {
      const u = run(t.dir, "work");
      eq("cli-surface/5.3 work の usage は 6 件（start・resume・restrict・ready・pause・list）を示し、終了コード 2",
        [u.status, u.stderr.includes("start|resume|restrict|ready|pause|list")], [2, true]);
    } finally {
      t.cleanup();
    }
  }

  // ---- work pause（5.3）: 既存の pause と同じ結果・使い方の誤り・副作用なし ----
  {
    const t = mkRepo();
    try {
      const id = run(t.dir, "work", "start").stdout.trim();
      const p = run(t.dir, "work", "pause", "--work", id, "--reason", "依頼の変更");
      eq("cli-surface/5.3 work pause は作業を中断し、理由を記録し、終了コード 0 で案内を出す",
        [p.status, publish.readWork(t.dir, id).work.pausedReason, p.stdout.includes("中断しました"), p.stdout.includes(`brw work resume --work ${id}`)],
        [0, "依頼の変更", true, true]);

      // 旧入口 pause は削除した（終了コード 2 で work pause を案内し、作業の状態を変えない）
      const id2 = run(t.dir, "work", "start").stdout.trim();
      const old = run(t.dir, "pause", "--work", id2, "--reason", "依頼の変更");
      const oldRec = publish.readWork(t.dir, id2).work.pausedReason;
      const id3 = run(t.dir, "work", "start").stdout.trim();
      const neu = run(t.dir, "work", "pause", "--work", id3, "--reason", "依頼の変更");
      const neuRec = publish.readWork(t.dir, id3).work.pausedReason;
      eq("cli-surface/5.3 旧入口 pause は終了コード 2 で work pause を案内し、作業を中断しない",
        [old.status, old.stderr.includes("brw work pause"), oldRec ?? null],
        [2, true, null]);
      eq("cli-surface/5.3 work pause は中断として記録する",
        [neu.status, neu.stdout.replaceAll(id3, "ID").includes("brw work resume --work ID"), neuRec],
        [0, true, "依頼の変更"]);

      // 使い方の誤り（終了コード 2）は、どれも作業の状態を変えない
      const id4 = run(t.dir, "work", "start").stdout.trim();
      const before = JSON.stringify(publish.readWork(t.dir, id4).work);
      const noReason = run(t.dir, "work", "pause", "--work", id4);
      const noWork = run(t.dir, "work", "pause", "--reason", "理由");
      const extra = run(t.dir, "work", "pause", "w-x", "--work", id4, "--reason", "理由");
      eq("cli-surface/5.3 work pause の --work・--reason の欠落と余分な引数は使い方の誤り（終了コード 2）で、副作用が無い",
        [noReason.status, noWork.status, extra.status, JSON.stringify(publish.readWork(t.dir, id4).work) === before],
        [2, 2, 2, true]);
    } finally {
      t.cleanup();
    }
  }

  // ---- create の分岐元（brw-core-slim 7.1）: --base 省略は宣言の baseBranch から、--base <ブランチ> はその値から分岐する ----
  // 現在の HEAD（other）は baseBranch（develop）と違うコミットにして、既定の分岐元が HEAD ではないことを確かめる
  {
    const t = mkRepo();
    try {
      const rev = (ref) => execFileSync("git", ["rev-parse", ref], { cwd: t.dir, encoding: "utf8" }).trim();
      g(t.dir, "checkout", "-q", "-b", "other", "develop");
      commitOne(t.dir, "other");
      const otherOid = rev("HEAD");
      const developOid = rev("develop");
      const dflt = run(t.dir, "create", "based");
      eq("cli-surface/7.1 create <名前>（--base 省略）は宣言の baseBranch（develop）から分岐する",
        [dflt.status, rev("refs/heads/dev/based") === developOid, execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(t.dir, ".worktree", "dev-based"), encoding: "utf8" }).trim() === developOid],
        [0, true, true]);
      const explicit = run(t.dir, "create", "fromother", "--base", "other");
      eq("cli-surface/7.1 create <名前> --base other は other から分岐する（baseBranch ではない）",
        [explicit.status, rev("refs/heads/dev/fromother") === otherOid, execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(t.dir, ".worktree", "dev-fromother"), encoding: "utf8" }).trim() === otherOid],
        [0, true, true]);
    } finally {
      t.cleanup();
    }
  }
};
