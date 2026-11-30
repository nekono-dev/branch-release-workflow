// 実機の期限切れの打ち切りと起動し直しの観察（tests/real-env/deadline-relaunch-observe.mjs）の判定ロジックを、実際の Claude Code や git を呼ばずに確かめる。
// 実機の動作は BRW_REAL_ENV=1 で deadline-relaunch-observe.mjs を実行して確かめる（EVIDENCE に出力を残す）。
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { argvEqual, containsExpected, judgeDeadlineRelaunch, parseArgvEcho, parseGroupAlive, parsePidAlive } from "./real-env/deadline-relaunch-observe.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ENTRY_BASE = "/tmp/brw-plugin-lab-x/cache/nekono-dev/branch-release-workflow";

// 設計（poc/design_03.md・design_04.md・design.md の起動し直し）どおりの観察結果。
// 引数は子（更新後の brw.mjs）に渡し、子が受け取った argv を記録して照合する（url は先頭の引数しか使わないため、末尾の引数は出力に出ない）
const matching = () => ({
  deadline: {
    unresponsive: { deadlineMs: 1500, expired: true, elapsedMs: 1620, groupAliveAfter: 0 },
    grandchild: { deadlineMs: 1000, expired: true, elapsedMs: 1080, aliveBeforeKill: true, aliveAfterKill: false, groupAliveAfter: 0 },
  },
  relaunch: {
    expectedVersion: "1.5.1",
    updateCode: 0,
    updateOutcome: "updated",
    installPathAfter: `${ENTRY_BASE}/1.5.1`,
    restartEntry: `${ENTRY_BASE}/1.5.1/scripts/brw.mjs`,
    cases: [
      { args: ["url", "dev/alpha", "dev/beta"], expectedExitCode: 0, childExitCode: 0, parentExitCode: 0, outputMatches: true, argvMatches: true },
      { args: ["url", "extra", "dev/alpha"], expectedExitCode: 1, childExitCode: 1, parentExitCode: 1, outputMatches: true, argvMatches: true },
      { args: ["url", "dev/beta", "dev/alpha"], expectedExitCode: 0, childExitCode: 0, parentExitCode: 0, outputMatches: true, argvMatches: true },
    ],
  },
});

// 1 つずつ欠かす値の場所（判定が使う値の全部）
const REQUIRED = [
  ["deadline", "unresponsive", "deadlineMs"], ["deadline", "unresponsive", "expired"], ["deadline", "unresponsive", "elapsedMs"], ["deadline", "unresponsive", "groupAliveAfter"],
  ["deadline", "grandchild", "deadlineMs"], ["deadline", "grandchild", "expired"], ["deadline", "grandchild", "elapsedMs"],
  ["deadline", "grandchild", "aliveBeforeKill"], ["deadline", "grandchild", "aliveAfterKill"], ["deadline", "grandchild", "groupAliveAfter"],
  ["relaunch", "expectedVersion"], ["relaunch", "updateCode"], ["relaunch", "updateOutcome"], ["relaunch", "installPathAfter"], ["relaunch", "restartEntry"],
  ...[0, 1, 2].flatMap((i) => [
    ["relaunch", "cases", i, "args"], ["relaunch", "cases", i, "expectedExitCode"], ["relaunch", "cases", i, "childExitCode"],
    ["relaunch", "cases", i, "parentExitCode"], ["relaunch", "cases", i, "outputMatches"], ["relaunch", "cases", i, "argvMatches"],
  ]),
];

const mutate = (path, fn) => {
  const f = matching();
  let o = f;
  for (let i = 0; i < path.length - 1; i++) o = o[path[i]];
  fn(o, path[path.length - 1]);
  return f;
};
const without = (path) => mutate(path, (o, k) => { delete o[k]; });

export const runDeadlineRelaunchObserveChecks = async (eq) => {
  // 無効時（BRW_REAL_ENV なし）は説明を出して終了コード 0 で何もしない
  const env = { ...process.env };
  delete env.BRW_REAL_ENV;
  const off = spawnSync(process.execPath, [join(here, "real-env/deadline-relaunch-observe.mjs")], { env, encoding: "utf8", timeout: 10000 });
  eq("deadline-relaunch 無効時は終了コード 0", off.status, 0);
  eq("deadline-relaunch 無効時は BRW_REAL_ENV=1 の説明を出す", off.stdout.includes("BRW_REAL_ENV=1"), true);

  // 設計どおりの結果は 3 件すべて成功
  const ok = judgeDeadlineRelaunch(matching());
  eq("deadline-relaunch 設計どおりの結果は 3 件すべて成功する", [ok.ok, ok.checks.length, ok.checks.every((c) => c.ok)], [true, 3, true]);
  eq("deadline-relaunch 各観察の対応（要件）", ok.checks.map((c) => c.req), ["3.5", "3.5", "2.3"]);

  // 値が 1 つずつ欠けた場合は、必ず失敗になる
  for (const path of REQUIRED) {
    eq(`deadline-relaunch 値の欠落で失敗する: ${path.join(".")}`, judgeDeadlineRelaunch(without(path)).ok, false);
  }
  eq("deadline-relaunch 観察の値が丸ごと無ければ成功にしない", judgeDeadlineRelaunch({}).ok, false);

  // 期限切れ（応答しない相手）: 期限で打ち切られ、期限の前後の時間に収まり、グループに生存者が残らないこと
  eq("deadline-relaunch 期限切れにならなければ失敗（応答しない相手）", judgeDeadlineRelaunch(mutate(["deadline", "unresponsive", "expired"], (o, k) => { o[k] = false; })).checks[0].ok, false);
  eq("deadline-relaunch 期限より早く戻れば失敗（打ち切りの前に終わった）", judgeDeadlineRelaunch(mutate(["deadline", "unresponsive", "elapsedMs"], (o, k) => { o[k] = 900; })).checks[0].ok, false);
  eq("deadline-relaunch 期限から大きく遅れて戻れば失敗", judgeDeadlineRelaunch(mutate(["deadline", "unresponsive", "elapsedMs"], (o, k) => { o[k] = 60000; })).checks[0].ok, false);
  eq("deadline-relaunch 打ち切り後にグループに生存者が 1 件でも残れば失敗", judgeDeadlineRelaunch(mutate(["deadline", "unresponsive", "groupAliveAfter"], (o, k) => { o[k] = 1; })).checks[0].ok, false);

  // 孫プロセス: 打ち切りの前に生きていたこと（空の確認にしない）と、打ち切り後に生きていないこと
  eq("deadline-relaunch 孫が打ち切りの前に生きていなければ失敗（空の確認）", judgeDeadlineRelaunch(mutate(["deadline", "grandchild", "aliveBeforeKill"], (o, k) => { o[k] = false; })).checks[1].ok, false);
  eq("deadline-relaunch 打ち切り後も孫が生きていれば失敗", judgeDeadlineRelaunch(mutate(["deadline", "grandchild", "aliveAfterKill"], (o, k) => { o[k] = true; })).checks[1].ok, false);
  eq("deadline-relaunch 孫の打ち切りでグループに生存者が残れば失敗", judgeDeadlineRelaunch(mutate(["deadline", "grandchild", "groupAliveAfter"], (o, k) => { o[k] = 2; })).checks[1].ok, false);

  // ps の失敗（確認不能）は、死亡・生存数 0 として扱わず、観察全体を失敗にする
  eq("deadline-relaunch ps で生存数を確認できなければ（null）応答しない相手の観察は失敗", judgeDeadlineRelaunch(mutate(["deadline", "unresponsive", "groupAliveAfter"], (o, k) => { o[k] = null; })).checks[0].ok, false);
  eq("deadline-relaunch ps で孫の生死を確認できなければ（null）孫の観察は失敗", judgeDeadlineRelaunch(mutate(["deadline", "grandchild", "aliveAfterKill"], (o, k) => { o[k] = null; })).ok, false);
  eq("deadline-relaunch ps で孫の生存を打ち切り前に確認できなければ（null）失敗", judgeDeadlineRelaunch(mutate(["deadline", "grandchild", "aliveBeforeKill"], (o, k) => { o[k] = null; })).checks[1].ok, false);

  // 起動し直し: 更新後の導入先のスクリプトを起動し、引数の転送と終了コードが親に伝わること
  eq("deadline-relaunch 更新が失敗したら起動し直しの観察は失敗", judgeDeadlineRelaunch(mutate(["relaunch", "updateCode"], (o, k) => { o[k] = 1; })).checks[2].ok, false);
  eq("deadline-relaunch 起動するスクリプトが更新後の導入先でなければ失敗", judgeDeadlineRelaunch(mutate(["relaunch", "restartEntry"], (o, k) => { o[k] = "/tmp/old/1.5.0/scripts/brw.mjs"; })).checks[2].ok, false);
  eq("deadline-relaunch 子の終了コードが期待と違えば失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 0, "childExitCode"], (o, k) => { o[k] = 9; })).checks[2].ok, false);
  eq("deadline-relaunch 親の終了コードが子と違えば失敗（終了コードが伝わらない）", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 0, "parentExitCode"], (o, k) => { o[k] = 9; })).checks[2].ok, false);
  eq("deadline-relaunch 起動し直しの場合が 3 件に満たなければ失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases"], (o, k) => { o[k] = o[k].slice(0, 2); })).checks[2].ok, false);
  eq("deadline-relaunch 起動し直しの場合が無ければ失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases"], (o, k) => { o[k] = []; })).checks[2].ok, false);

  // 引数の転送: 落とす・変える・順序を変えると、期待する出力が出ず、観察は失敗する
  eq("deadline-relaunch 引数を落とすと（url だけ）期待の出力が出ず観察 3 が失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 0, "outputMatches"], (o, k) => { o[k] = containsExpected("https://dev-probe.example.com\n", "", "https://dev-alpha.example.com"); })).checks[2].ok, false);
  eq("deadline-relaunch 引数を変えると（dev/beta）期待の出力が出ず観察 3 が失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 0, "outputMatches"], (o, k) => { o[k] = containsExpected("https://dev-beta.example.com\n", "", "https://dev-alpha.example.com"); })).checks[2].ok, false);
  eq("deadline-relaunch 順序を変えると（extra が先）期待の終了コードと出力が出ず観察 3 が失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 2, "outputMatches"], (o, k) => { o[k] = containsExpected("", "エラー: ブランチ 'dev/alpha' は…", "'extra'"); })).checks[2].ok, false);
  eq("deadline-relaunch 出力が期待と違う場合（outputMatches が偽）は全体が失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 1, "outputMatches"], (o, k) => { o[k] = false; })).ok, false);
  // 子が受け取った argv と渡した引数が一致しない（末尾を落とす・先頭を落とす／変える・順序を入れ替える）と、観察は失敗する
  eq("deadline-relaunch 末尾の引数を落とした（argv が違う）ら観察 3 が失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 0, "argvMatches"], (o, k) => { o[k] = false; })).checks[2].ok, false);
  eq("deadline-relaunch 先頭の引数を落とした／変えた（argv が違う）ら観察 3 が失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 1, "argvMatches"], (o, k) => { o[k] = false; })).checks[2].ok, false);
  eq("deadline-relaunch 引数の順序を入れ替えた（argv が違う）ら観察 3 が失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 2, "argvMatches"], (o, k) => { o[k] = false; })).checks[2].ok, false);

  // 食い違いがあれば全体は失敗
  eq("deadline-relaunch 1 件でも食い違えば全体は失敗", judgeDeadlineRelaunch(mutate(["relaunch", "cases", 0, "parentExitCode"], (o, k) => { o[k] = 9; })).ok, false);

  // 期待の出力の照合（標準出力か標準エラーに期待の文字列が含まれるか）
  eq("deadline-relaunch 期待の文字列が標準出力にあれば一致", containsExpected("https://dev-alpha.example.com\n", "", "https://dev-alpha.example.com"), true);
  eq("deadline-relaunch 期待の文字列が標準エラーにあれば一致", containsExpected("", "エラー: 'extra' …", "'extra'"), true);
  eq("deadline-relaunch 期待の文字列が無ければ不一致", containsExpected("https://dev-probe.example.com\n", "", "https://dev-alpha.example.com"), false);
  eq("deadline-relaunch 期待の文字列が空・未指定なら不一致（空の一致にしない）", containsExpected("x", "y", ""), false);

  // ps の出力の解釈（純粋関数）: ps の失敗・解析不能は null（確認不能）。対象が無いときの ps（終了コード 1・出力なし・標準エラーなし）は 0 / 死亡
  eq("deadline-relaunch ps 生存数: 起動の失敗（error）は確認不能（null）", parseGroupAlive({ error: new Error("ENOENT"), status: null, stdout: "", stderr: "" }, 10), null);
  eq("deadline-relaunch ps 生存数: 終了コード非 0 は確認不能（null）", parseGroupAlive({ error: undefined, status: 1, stdout: "", stderr: "ps: unknown option" }, 10), null);
  eq("deadline-relaunch ps 生存数: 解析できない行は確認不能（null）", parseGroupAlive({ error: undefined, status: 0, stdout: "garbage here\n", stderr: "" }, 10), null);
  eq("deadline-relaunch ps 生存数: 同じグループの生存中の件数を数える", parseGroupAlive({ error: undefined, status: 0, stdout: "  10 10 S\n  11 10 S\n  12 99 S\n", stderr: "" }, 10), 2);
  eq("deadline-relaunch ps 生存数: ゾンビは数えない", parseGroupAlive({ error: undefined, status: 0, stdout: "  10 10 Z\n", stderr: "" }, 10), 0);
  eq("deadline-relaunch ps 生存数: 出力が空なら 0（該当なし）", parseGroupAlive({ error: undefined, status: 0, stdout: "", stderr: "" }, 10), 0);
  eq("deadline-relaunch ps 生死: 起動の失敗（error）は確認不能（null）", parsePidAlive({ error: new Error("ENOENT"), status: null, stdout: "", stderr: "" }), null);
  eq("deadline-relaunch ps 生死: 対象の pid が無い（終了コード 1・出力と標準エラーが空）は死亡（false）", parsePidAlive({ error: undefined, status: 1, stdout: "", stderr: "" }), false);
  eq("deadline-relaunch ps 生死: 標準エラーのある失敗は確認不能（null）", parsePidAlive({ error: undefined, status: 1, stdout: "", stderr: "ps: bad" }), null);
  eq("deadline-relaunch ps 生死: 生存（S）は生きている（true）", parsePidAlive({ error: undefined, status: 0, stdout: "S\n", stderr: "" }), true);
  eq("deadline-relaunch ps 生死: ゾンビ（Z）は死亡（false）", parsePidAlive({ error: undefined, status: 0, stdout: "Z\n", stderr: "" }), false);
  eq("deadline-relaunch ps 生死: 解析できない状態は確認不能（null）", parsePidAlive({ error: undefined, status: 0, stdout: "???\n", stderr: "" }), null);

  // 子が受け取った argv と渡した引数の照合（純粋関数）: 末尾を落とす・先頭を落とす・変える・順序を入れ替えると一致しない
  const sent = ["url", "dev/alpha", "dev/beta"];
  eq("deadline-relaunch argv: 渡した引数と完全に一致すれば一致", argvEqual(sent, ["url", "dev/alpha", "dev/beta"]), true);
  eq("deadline-relaunch argv: 末尾を落とすと不一致", argvEqual(sent, ["url", "dev/alpha"]), false);
  eq("deadline-relaunch argv: 先頭を落とすと不一致", argvEqual(sent, ["dev/alpha", "dev/beta"]), false);
  eq("deadline-relaunch argv: 1 つを変えると不一致", argvEqual(sent, ["url", "dev/alpha", "dev/gamma"]), false);
  eq("deadline-relaunch argv: 順序を入れ替えると不一致", argvEqual(sent, ["url", "dev/beta", "dev/alpha"]), false);
  eq("deadline-relaunch argv: 余分な引数があると不一致", argvEqual(sent, ["url", "dev/alpha", "dev/beta", "x"]), false);
  eq("deadline-relaunch argv: 子の argv が読めなければ（null）不一致", argvEqual(sent, null), false);
  eq("deadline-relaunch argv: 子の記録が配列でなければ不一致", argvEqual(sent, "url dev/alpha dev/beta"), false);
  eq("deadline-relaunch argv: 記録（JSON の配列）を読む", parseArgvEcho('["url","dev/alpha","dev/beta"]'), ["url", "dev/alpha", "dev/beta"]);
  eq("deadline-relaunch argv: 記録が JSON でなければ null（確認不能）", parseArgvEcho("url dev"), null);
  eq("deadline-relaunch argv: 記録が文字列以外を含めば null", parseArgvEcho('["url", 2]'), null);
  eq("deadline-relaunch argv: 記録が無ければ null（確認不能）", parseArgvEcho(null), null);
};
