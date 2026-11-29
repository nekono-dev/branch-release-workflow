// 汎用の最新化の部品（scripts/fresh-start/core.mjs）のうち、3.1 の範囲（プロファイルの検査・戦略の選択・中止の案内）の試験（brw-fresh-start 3.1）。
// selftest.mjs から呼ばれる（runFreshStartChecks）。単独でも実行できる: node tests/fresh-start.mjs
// 確認は外部コマンドを使わない（戦略の check・update を呼ばないことを、呼び出しの計数で確かめる）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ABORT_CODES, ABORT_EXIT_CODE, buildAbort, checkProfile, formatAbort, profileAbort, selectStrategy,
} from "../scripts/fresh-start/core.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const FRESH_START_DIR = resolve(here, "../scripts/fresh-start");

/** 必須項目がそろったプロファイル（製品の差は呼び出し側が与える。ここでは試験用の固有の文言）。 */
const good = (over = {}) => ({
  name: "試験製品",
  root: "/試験/導入先",
  entry: "scripts/launch.mjs",
  manualUpdate: (id) => [`手動の更新（${id}）を行ってください`],
  ...over,
});

/** 戦略の偽物。check・update の呼び出し回数を数える（確認を行わないことを確かめるため）。 */
const spyStrategy = (id, matches) => {
  const s = { id, calls: 0, matches, check: async () => { s.calls++; return { ok: false }; }, update: async () => { s.calls++; return { ok: false }; } };
  return s;
};

/** ディレクトリの全ファイルを読み、指定の文字列（小文字で比較）を含むファイルを返す。 */
function filesContaining(dir, pattern) {
  const hits = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (pattern.test(readFileSync(p, "utf8"))) hits.push(p);
    }
  };
  walk(dir);
  return hits;
}

export const runFreshStartChecks = async (eq) => {
  // 必須項目の検査: 4 項目（表示名・導入先・起動スクリプト・手動更新の手順）がそろえば通る
  eq("fresh-start 必須項目: そろったプロファイルは通る", checkProfile(good()), { ok: true });

  // 欠けた項目名を示す（1 つずつ欠かす）
  for (const field of ["name", "root", "entry", "manualUpdate"]) {
    const p = good();
    delete p[field];
    eq(`fresh-start 必須項目: ${field} が欠けたら、その項目名を示す`, checkProfile(p), { ok: false, missing: [field] });
  }
  eq("fresh-start 必須項目: 全部欠けたら、欠けた項目名を順に全部示す", checkProfile({}), { ok: false, missing: ["name", "root", "entry", "manualUpdate"] });

  // 型が違うものも欠けとして示す（文字列でない・空・関数でない）
  eq("fresh-start 必須項目: 表示名が文字列でなければ欠けとして示す", checkProfile(good({ name: 3 })), { ok: false, missing: ["name"] });
  eq("fresh-start 必須項目: 起動スクリプトが空なら欠けとして示す", checkProfile(good({ entry: "" })), { ok: false, missing: ["entry"] });
  eq("fresh-start 必須項目: 手動更新の手順が関数でなければ欠けとして示す", checkProfile(good({ manualUpdate: "text" })), { ok: false, missing: ["manualUpdate"] });

  // 確認を行わずに中止する: 必須項目が欠けたら、戦略に触れずに中止の案内を返す
  {
    const s = spyStrategy("git", () => true);
    const bad = good({ root: undefined, strategies: [s] });
    const out = profileAbort(bad);
    eq("fresh-start 確認なし: 必須項目が欠けたら invalid-profile で中止し、欠けた項目名を理由に示す", [out?.kind, out?.code, out?.reason.includes("root")], ["abort", "invalid-profile", true]);
    eq("fresh-start 確認なし: 中止のとき戦略の確認・更新を呼ばない（呼び出し 0 回）", s.calls, 0);
    eq("fresh-start 確認なし: そろったプロファイルでは中止しない（null）", profileAbort(good()), null);
  }

  // 戦略の選択: 配布の形に合う戦略を選ぶ。どれにも合わなければ null（中止は呼び出し側が unknown-form で行う）
  {
    const a = spyStrategy("a", (r) => r === "/A");
    const b = spyStrategy("b", (r) => r === "/B");
    eq("fresh-start 戦略: 合う戦略を選ぶ", selectStrategy([a, b], "/B")?.id, "b");
    eq("fresh-start 戦略: どの戦略にも合わなければ null（配布の形を判定できない）", selectStrategy([a, b], "/C"), null);
    const c = spyStrategy("c", () => true);
    const d = spyStrategy("d", () => true);
    eq("fresh-start 戦略: 2 つ以上が合うときは選ばず null（一意に決まらない）", selectStrategy([c, d], "/X"), null);
    eq("fresh-start 戦略: 選ぶ過程で戦略の確認を呼ばない（matches だけ）", [a.calls, b.calls], [0, 0]);
  }

  // 中止の案内: 7 種の語。固定の形（見出し・理由・次の手順）で出す。終了コードは 1
  eq("fresh-start 中止の語: 7 種", ABORT_CODES, ["invalid-profile", "unknown-form", "unknown-current", "unknown-latest", "update-failed", "update-not-effective", "restart-unavailable"]);
  eq("fresh-start 中止の終了コード: 1", ABORT_EXIT_CODE, 1);
  for (const code of ABORT_CODES) {
    const text = formatAbort(buildAbort(code, { profile: good(), strategyId: "a", detail: "詳細", missing: ["root"] }));
    const lines = text.split("\n");
    eq(`fresh-start 中止の形（${code}）: 見出し・理由・次の手順の順に出る`,
      [lines[0] === `[fresh-start] 中止: ${code}`, lines[1].startsWith("理由: "), lines[2] === "次の手順:", lines[3].startsWith("  - ")], [true, true, true, true]);
  }

  // 固定の文面: 欠けたプロファイルの中止は、この形のとおりに出る
  eq("fresh-start 中止の文面: invalid-profile は固定の形で出る",
    formatAbort(buildAbort("invalid-profile", { missing: ["root", "entry"] })),
    "[fresh-start] 中止: invalid-profile\n理由: プロファイルの必須項目が足りません: root, entry\n次の手順:\n  - 宣言（プロファイル）に root, entry を設定してください\n");

  // 案内の固有部分はプロファイルから来る（同じ中止の語でも、プロファイルが違えば手順の文面が違う）
  const pQ = good({ manualUpdate: () => ["Q手順で更新"] });
  const pR = good({ manualUpdate: () => ["R手順で更新"] });
  const outQ = formatAbort(buildAbort("update-failed", { profile: pQ, strategyId: "a", detail: "x" }));
  const outR = formatAbort(buildAbort("update-failed", { profile: pR, strategyId: "a", detail: "x" }));
  eq("fresh-start 固有部分: 手動の更新の手順はプロファイルの manualUpdate から来る", [outQ.includes("  - Q手順で更新"), outR.includes("  - R手順で更新"), outQ.includes("R手順")], [true, true, false]);
  eq("fresh-start 固有部分: 手動の更新の手順には戦略の語が渡される", formatAbort(buildAbort("unknown-current", { profile: good({ manualUpdate: (id) => [`id=${id}`] }), strategyId: "claude-plugin" })).includes("  - id=claude-plugin"), true);

  // 再実行の案内: 起動スクリプトが見つからないときは、プロファイルの手動の手順の後に、再実行の案内を必ず足す（手順に再実行が含まれる保証はない）
  eq("fresh-start 再実行の案内: restart-unavailable の次の手順の全行（手動の手順の後に再実行）",
    formatAbort(buildAbort("restart-unavailable", { profile: good(), strategyId: "a" })),
    "[fresh-start] 中止: restart-unavailable\n理由: 更新後の起動スクリプトが見つかりません（scripts/launch.mjs）\n次の手順:\n  - 手動の更新（a）を行ってください\n  - もう一度実行してください\n");
  eq("fresh-start 再実行の案内: 手動の手順が空でも再実行の案内は出る",
    buildAbort("restart-unavailable", { profile: good({ manualUpdate: () => [] }), strategyId: "a" }).next,
    ["もう一度実行してください"]);
  eq("fresh-start 再実行の案内: update-not-effective の次の手順は再実行の案内だけ",
    buildAbort("update-not-effective", { profile: good(), strategyId: "a" }).next,
    ["もう一度実行してください"]);

  // 一続きの確認: 合う戦略が無い・2 つ以上のとき、選択（null）から unknown-form の中止、固定の形の出力まで
  {
    const x = spyStrategy("x", (r) => r === "/A");
    const y = spyStrategy("y", (r) => r === "/A");
    const none = spyStrategy("n", () => false);
    const p = good();
    const chain = (strategies, root) => {
      const chosen = selectStrategy(strategies, root);
      return chosen ? null : formatAbort(buildAbort("unknown-form", { profile: p }));
    };
    const expected = "[fresh-start] 中止: unknown-form\n理由: この導入の形を判定できません（どの戦略にも合わないか、複数に合います）\n次の手順:\n  - 対応している導入の形（Claude プラグイン・git の clone）かを確かめ、手動で更新してください\n";
    eq("fresh-start 一続き（合う戦略が無い）: 選択から固定の形の unknown-form の出力まで", chain([none], "/Z"), expected);
    eq("fresh-start 一続き（2 つ以上が合う）: 選択から固定の形の unknown-form の出力まで", chain([x, y], "/A"), expected);
    eq("fresh-start 一続き: 選ぶ過程と案内の組み立てで戦略の確認・更新を呼ばない", [x.calls, y.calls, none.calls], [0, 0, 0]);
  }

  // 未知の中止の語は作らない（設計どおりの 7 種だけ）
  let unknownThrew = false;
  try { buildAbort("no-such-code", {}); } catch { unknownThrew = true; }
  eq("fresh-start 中止の語: 7 種にない語は例外（案内を作らない）", unknownThrew, true);

  // 製品名を持たない: scripts/fresh-start/ の全ファイルに brw を含まない
  eq("fresh-start 閉鎖: scripts/fresh-start/ の全ファイルに brw を含まない（0 件）", filesContaining(FRESH_START_DIR, /brw/i).length, 0);
  eq("fresh-start 閉鎖: scripts/fresh-start/ の import は node: と同じディレクトリに限る", filesContaining(FRESH_START_DIR, /from "\.\.\//).length, 0);
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runFreshStartChecks(eq);
  console.log(failed ? `${failed} 件失敗` : "すべて成功");
  process.exitCode = failed ? 1 : 0;
}

