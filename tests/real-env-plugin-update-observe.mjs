// 実機の更新の観察（tests/real-env/plugin-update-observe.mjs）の判定ロジックを、実際の Claude Code を呼ばずに確かめる。
// 実機の動作は BRW_REAL_ENV=1 で plugin-update-observe.mjs を実行して確かめる（EVIDENCE に出力を残す）。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { bumpPatch, exitCodeFor, judgeUpdateObservations, parseUpdateJson } from "./real-env/plugin-update-observe.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const H1 = "1".repeat(40);
const H2 = "2".repeat(40);
const H3 = "3".repeat(40);
const H4 = "4".repeat(40);
const X0 = "0".repeat(40);
const P2 = "/tmp/brw-plugin-lab-x/project2";

// 設計（poc/design_01.md）どおりの観察結果。期待する版は配布元の元の版から導出した値（ここでは 1.5.0 の次）
const matching = () => ({
  expectedVersion: "1.5.1",
  commitOnly: { outcome: "up_to_date", updateCode: 0, commitBefore: X0, commitAfter: X0, originHead: H1 },
  versionBump: {
    outcome: "updated", updateCode: 0, versionAfter: "1.5.1", commitAfter: H2, originHead: H2,
    installPathBefore: "/c/cache/1.5.0", installPathAfter: "/c/cache/1.5.1", oldCacheKept: true,
  },
  reinstall: { commitBefore: H2, commitAfter: H3, originHead: H3, versionAfter: "1.5.1" },
  project: {
    p1CommitBefore: X0, p1CommitAfter: H3, originHead: H3, updateCode: 0, updateOutcome: "updated",
    p2Path: P2, p2RecordedPath: P2, p1Unchanged: true, installCode: 0,
    uninstallCode: 0, p1RecordedBefore: true, p1RecordedAfter: false, p2RecordedBefore: true, p2RecordedAfter: true,
  },
  unreachable: {
    marketplaceUpdateCode: 1, lsRemoteCode: 128, pluginUpdateCode: 0, pluginUpdateOutcome: "up_to_date",
    installedCommitBefore: H3, installedCommitAfter: H3, originHead: H4,
  },
});

// 1 つずつ欠かす値の場所（判定が使う値の全部）
const REQUIRED = [
  ["expectedVersion"],
  ["commitOnly", "outcome"], ["commitOnly", "updateCode"], ["commitOnly", "commitBefore"], ["commitOnly", "commitAfter"], ["commitOnly", "originHead"],
  ["versionBump", "outcome"], ["versionBump", "updateCode"], ["versionBump", "versionAfter"], ["versionBump", "commitAfter"], ["versionBump", "originHead"],
  ["versionBump", "installPathBefore"], ["versionBump", "installPathAfter"], ["versionBump", "oldCacheKept"],
  ["reinstall", "commitBefore"], ["reinstall", "commitAfter"], ["reinstall", "originHead"], ["reinstall", "versionAfter"],
  ["unreachable", "marketplaceUpdateCode"], ["unreachable", "lsRemoteCode"], ["unreachable", "pluginUpdateCode"], ["unreachable", "pluginUpdateOutcome"],
  ["unreachable", "installedCommitBefore"], ["unreachable", "installedCommitAfter"], ["unreachable", "originHead"],
  ["project", "p1CommitBefore"], ["project", "p1CommitAfter"], ["project", "originHead"], ["project", "updateCode"], ["project", "updateOutcome"],
  ["project", "p2Path"], ["project", "p2RecordedPath"], ["project", "p1Unchanged"], ["project", "installCode"],
  ["project", "uninstallCode"], ["project", "p1RecordedBefore"], ["project", "p1RecordedAfter"], ["project", "p2RecordedBefore"], ["project", "p2RecordedAfter"],
];

const without = (path) => {
  const f = matching();
  if (path.length === 1) delete f[path[0]];
  else delete f[path[0]][path[1]];
  return f;
};

export const runPluginUpdateObserveChecks = async (eq) => {
  // 無効時（BRW_REAL_ENV なし）は説明を出して終了コード 0 で何もしない
  const env = { ...process.env };
  delete env.BRW_REAL_ENV;
  const off = spawnSync(process.execPath, [join(here, "real-env/plugin-update-observe.mjs")], { env, encoding: "utf8", timeout: 10000 });
  eq("update-observe 無効時は終了コード 0", off.status, 0);
  eq("update-observe 無効時は BRW_REAL_ENV=1 の説明を出す", off.stdout.includes("BRW_REAL_ENV=1"), true);

  // 設計どおりの結果は 5 件すべて成功
  const ok = judgeUpdateObservations(matching());
  eq("update-observe 設計どおりの結果は 5 件すべて成功する", [ok.ok, ok.checks.length, ok.checks.every((c) => c.ok)], [true, 5, true]);
  eq("update-observe 各観察は設計（poc/design_01.md）の項目と対応づく", ok.checks.map((c) => c.poc), ["3", "4", "6", "5", "7"]);

  // 食い違いは、その観察だけが失敗する（終了コードは非ゼロ）
  const f1 = matching();
  f1.commitOnly.outcome = "updated";
  const r1 = judgeUpdateObservations(f1);
  eq("update-observe 版を変えず更新が「すでに最新」でなければ観察 1 が失敗", [r1.ok, r1.checks[0].ok, r1.checks.slice(1).every((c) => c.ok)], [false, false, true]);
  eq("update-observe 食い違いがあれば終了コードは非ゼロ", exitCodeFor(r1), 1);

  const f2 = matching();
  f2.versionBump.oldCacheKept = false;
  eq("update-observe 版を上げて古い版のキャッシュが無ければ観察 2 が失敗", judgeUpdateObservations(f2).checks[1].ok, false);

  const f3 = matching();
  f3.reinstall.commitAfter = H2;
  eq("update-observe 入れ直しで最新のコミットが入らなければ観察 3 が失敗", judgeUpdateObservations(f3).checks[2].ok, false);

  const f4 = matching();
  f4.unreachable.pluginUpdateCode = 1;
  eq("update-observe 配布元に届かないとき更新が失敗を返せば観察 4 が失敗", judgeUpdateObservations(f4).checks[3].ok, false);

  const f5 = matching();
  f5.project.p1Unchanged = false;
  eq("update-observe プロジェクトの操作が別のプロジェクトに作用すれば観察 5 が失敗", judgeUpdateObservations(f5).checks[4].ok, false);

  // 観察が取れなかった（未定義）ものは成功にしない
  eq("update-observe 観察の値が欠けていれば成功にしない", judgeUpdateObservations({}).ok, false);
  eq("update-observe 全件成功のときだけ終了コード 0", exitCodeFor(ok), 0);

  // 値が 1 つずつ欠けた場合は、必ず失敗になる（undefined 同士の等値で成功しない）
  for (const path of REQUIRED) {
    eq(`update-observe 値の欠落で失敗する: ${path.join(".")}`, judgeUpdateObservations(without(path)).ok, false);
  }
  const both = matching();
  delete both.commitOnly.commitBefore;
  delete both.commitOnly.commitAfter;
  eq("update-observe 両方欠けた同じ値（undefined === undefined）を成功にしない", judgeUpdateObservations(both).ok, false);

  // 形式違反（SHA の形・整数の終了コード）は失敗
  const badSha = matching();
  badSha.commitOnly.commitBefore = "abc";
  badSha.commitOnly.commitAfter = "abc";
  eq("update-observe SHA の形でない同じ値は成功にしない", judgeUpdateObservations(badSha).checks[0].ok, false);
  const badCode = matching();
  badCode.unreachable.lsRemoteCode = "128";
  eq("update-observe 終了コードが整数でなければ失敗", judgeUpdateObservations(badCode).checks[3].ok, false);

  // updateCode の失敗（更新コマンドが失敗した）は、結果が「すでに最新」でも成功にしない
  const uc1 = matching();
  uc1.commitOnly.updateCode = 1;
  eq("update-observe 更新コマンドの終了コードが非ゼロなら観察 1 が失敗", judgeUpdateObservations(uc1).checks[0].ok, false);
  const uc2 = matching();
  uc2.project.updateCode = 1;
  eq("update-observe プロジェクトの更新の終了コードが非ゼロなら観察 5 が失敗", judgeUpdateObservations(uc2).checks[4].ok, false);
  const uo = matching();
  uo.project.updateOutcome = "up_to_date";
  eq("update-observe プロジェクトの更新の結果が updated でなければ観察 5 が失敗", judgeUpdateObservations(uo).checks[4].ok, false);

  // プロジェクト単位の uninstall は、実行したディレクトリのプロジェクトだけに作用する（別のプロジェクトが残る）
  const un1 = matching();
  un1.project.uninstallCode = 1;
  eq("update-observe uninstall の終了コードが非ゼロなら観察 5 が失敗", judgeUpdateObservations(un1).checks[4].ok, false);
  const un2 = matching();
  un2.project.p2RecordedAfter = false;
  eq("update-observe uninstall で別のプロジェクト（P2）も消えたら観察 5 が失敗", judgeUpdateObservations(un2).checks[4].ok, false);
  const un3 = matching();
  un3.project.p1RecordedAfter = true;
  eq("update-observe uninstall で実行元のプロジェクトが残れば観察 5 が失敗", judgeUpdateObservations(un3).checks[4].ok, false);

  // 期待する版は配布元の元の版から導出した値と一致すること（1.5.1 に固定しない）
  const ev = matching();
  ev.expectedVersion = "1.5.2";
  eq("update-observe 期待する版と更新後の版が違えば観察 2 と 3 が失敗", [judgeUpdateObservations(ev).checks[1].ok, judgeUpdateObservations(ev).checks[2].ok], [false, false]);

  // 更新コマンドの --json の出力から、結果（updateOutcome）を読む
  const sample = JSON.stringify({ command: "update", outcome: "ok", updateOutcome: "up_to_date", oldVersion: "1.5.0", newVersion: "1.5.0" });
  eq("update-observe --json の出力から updateOutcome を読む", parseUpdateJson(sample)?.outcome, "up_to_date");
  eq("update-observe JSON でない出力は null（判定しない）", parseUpdateJson("✔ done"), null);
  // 更新後の版は配布元の元の版（x.y.z）から patch を 1 上げて導出する
  eq("update-observe 更新後の版は元の版の patch + 1", [bumpPatch("1.5.0"), bumpPatch("2.10.9")], ["1.5.1", "2.10.10"]);
  let badVersion = "accepted";
  try { bumpPatch("1.5"); } catch { badVersion = "rejected"; }
  eq("update-observe x.y.z の形でない版は導出しない", badVersion, "rejected");
};
