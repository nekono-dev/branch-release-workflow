// 実機の検証（tests/real-env/brw-fresh-start-observe.mjs）の判定ロジックを、実際の Claude を呼ばずに確かめる。
// 実機の動作は BRW_REAL_ENV=1 で tests/real-env/brw-fresh-start-observe.mjs を実行して確かめる。selftest.mjs から呼ばれる。
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanupLab, exitCodeFor, judgeBrwFreshStart } from "./real-env/brw-fresh-start-observe.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// 実機の結果が全部そろった場合の観察（すべて成功する形）
const FULL = () => ({
  plugin: {
    createCode: 0, noticeShown: true, markerSeen: true, branchCreated: true, worktrees: 2,
    installedVersionAfter: "1.5.1", expectedVersion: "1.5.1",
    worktreesBeforeStop: 2, stoppedCode: 1, stoppedAbort: "unknown-latest", stoppedBranch: false, stoppedWorktrees: 2,
  },
  git: {
    createCode: 0, noticeShown: true, markerSeen: true, branchCreated: true, worktreesBefore: 1, worktrees: 2,
    headAfter: "a".repeat(40), originHead: "a".repeat(40),
    worktreesBeforeStop: 2, stoppedCode: 1, stoppedAbort: "unknown-latest", stoppedBranch: false, stoppedWorktrees: 2,
  },
  cleanupOk: true,
});

export const runRealEnvBrwFreshStartChecks = async (eq) => {
  // 判定: 全部そろえば 6 件すべて成功する
  const ok = judgeBrwFreshStart(FULL());
  eq("real-env brw-fresh-start: 全項目がそろえば 6 件すべて成功する", [ok.ok, ok.checks.length, ok.checks.every((c) => c.ok)], [true, 6, true]);

  // 1 項目ずつ食い違えば、失敗するのはその観察だけ（終了コードは非ゼロ）
  const cases = [
    ["plugin.createCode（作成の失敗）", (f) => { f.plugin.createCode = 1; }, ["plugin-stale-update"]],
    ["plugin.noticeShown（更新の知らせが無い）", (f) => { f.plugin.noticeShown = false; }, ["plugin-stale-update"]],
    ["plugin.installedVersionAfter（更新されていない）", (f) => { f.plugin.installedVersionAfter = "1.5.0"; }, ["plugin-stale-update"]],
    ["plugin.markerSeen（更新後の版で起動し直した証拠が無い）", (f) => { f.plugin.markerSeen = false; }, ["plugin-stale-update"]],
    ["plugin.worktrees（作業場所が増えていない）", (f) => { f.plugin.worktrees = 1; }, ["plugin-stale-update"]],
    ["plugin.stoppedAbort（中止の語の違い）", (f) => { f.plugin.stoppedAbort = "update-failed"; }, ["plugin-stopped-abort"]],
    ["plugin.stoppedWorktrees（中止したのに worktree が増えた）", (f) => { f.plugin.stoppedWorktrees = 3; }, ["plugin-stopped-abort"]],
    ["git.headAfter（配布元へ更新されていない）", (f) => { f.git.headAfter = "b".repeat(40); }, ["git-stale-update"]],
    ["git.markerSeen（更新後の版で起動し直した証拠が無い）", (f) => { f.git.markerSeen = false; }, ["git-stale-update"]],
    ["git.worktrees（作業場所が増えていない）", (f) => { f.git.worktrees = 1; }, ["git-stale-update"]],
    ["git.stoppedBranch（中止したのにブランチができた）", (f) => { f.git.stoppedBranch = true; }, ["git-stopped-abort"]],
    ["git.stoppedWorktrees（中止したのに worktree が増えた）", (f) => { f.git.stoppedWorktrees = 3; }, ["git-stopped-abort"]],
    ["cleanupOk（後片付けの失敗）", (f) => { f.cleanupOk = false; }, ["cleanup"]],
    ["error（途中で例外）", (f) => { f.error = "配備が失敗"; }, ["run"]],
    ["blocked（claude が使えない）", (f) => { f.blocked = "claude CLI が使えない"; }, ["run"]],
  ];
  for (const [name, mutate, failing] of cases) {
    const f = FULL();
    mutate(f);
    const r = judgeBrwFreshStart(f);
    const bad = r.checks.filter((c) => !c.ok).map((c) => c.id);
    eq(`real-env brw-fresh-start: ${name} は ${failing.join(",")} だけを失敗させる`, [r.ok, bad], [false, failing]);
    eq(`real-env brw-fresh-start: ${name} の食い違いでは終了コードは非ゼロ`, exitCodeFor(r), 1);
  }

  // 後片付けの例外: teardown が例外を投げても、記録は失敗せず cleanupOk:false と失敗内容が残る（判定は片付けの失敗を見る）
  {
    const facts = {};
    let threw = false;
    try {
      await cleanupLab({ base: "/x" }, facts, async () => { throw new Error("片付けが失敗"); });
    } catch {
      threw = true;
    }
    eq("real-env brw-fresh-start: 後片付けの例外は呼び出し側へ投げず、cleanupOk:false と失敗内容を記録する", [threw, facts.cleanupOk, facts.cleanupError], [false, false, "片付けが失敗"]);
    const r = judgeBrwFreshStart({ ...FULL(), cleanupOk: facts.cleanupOk });
    eq("real-env brw-fresh-start: 後片付けの例外は cleanup の判定を失敗させる", r.checks.filter((c) => !c.ok).map((c) => c.id), ["cleanup"]);
    const good = {};
    await cleanupLab({ base: "/x" }, good, async () => ({ serverClosed: true, dirsRemoved: true, stateRemoved: true }));
    eq("real-env brw-fresh-start: 片付けが成功すれば cleanupOk:true", good.cleanupOk, true);
  }

  // BRW_REAL_ENV が無いときは何もせず終了コード 0 で説明を出す（通常の selftest では動かない・通信しない・claude を起動しない）。
  // 子は最小限の環境（BRW_REAL_ENV を含めない）で起動し、標準出力と標準エラーの両方を確かめる。パイプでも説明が欠けない。
  const off = spawnSync(process.execPath, [join(here, "real-env", "brw-fresh-start-observe.mjs")], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME ?? "/tmp" }, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"],
  });
  const both = `${off.stdout ?? ""}${off.stderr ?? ""}`;
  eq("real-env brw-fresh-start: BRW_REAL_ENV 無しでは終了コード 0 で、説明（BRW_REAL_ENV=1）を標準出力に出す", [off.status, (off.stdout ?? "").includes("BRW_REAL_ENV=1"), both.includes("BRW_REAL_ENV=1")], [0, true, true]);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runRealEnvBrwFreshStartChecks(eq);
  console.log(failed ? `${failed} 件失敗` : "すべて成功");
  process.exitCode = failed ? 1 : 0;
}
