// 汎用の最新化の部品（scripts/fresh-start/core.mjs）のうち、3.1 の範囲（プロファイルの検査・戦略の選択・中止の案内）の試験（brw-fresh-start 3.1）。
// selftest.mjs から呼ばれる（runFreshStartChecks）。単独でも実行できる: node tests/fresh-start.mjs
// 確認は外部コマンドを使わない（戦略の check・update を呼ばないことを、呼び出しの計数で確かめる）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { findImportViolations } from "./support/import-scan.mjs";
import { tmpdir } from "node:os";
import {
  ABORT_CODES, ABORT_EXIT_CODE, buildAbort, checkProfile, ensureFresh, formatAbort, profileAbort, runFreshStart, selectStrategy,
} from "../scripts/fresh-start/core.mjs";
import { acquireLock, leaveMark, lockPath, markPath, readMark } from "../scripts/fresh-start/lock.mjs";
import { makeClaudePluginStrategy } from "../scripts/fresh-start/strategy-claude-plugin.mjs";
import { runBounded } from "../scripts/fresh-start/proc.mjs";
import { createFixture, git } from "./support/dist-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const FRESH_START_DIR = resolve(here, "../scripts/fresh-start");

/** 必須項目がそろったプロファイル（製品の差は呼び出し側が与える。ここでは試験用の固有の文言）。 */
const good = (over = {}) => ({
  name: "試験製品",
  root: "/試験/導入先",
  entry: "scripts/launch.mjs",
  manualUpdate: (id) => [id ? `手動の更新（${id}）を行ってください` : "手動の更新を行ってください"],
  // 戦略は必須（既定の戦略は無い）。既定では、どの導入の形にも合わない戦略を 1 つ置く
  strategies: [{ id: "試験", matches: () => false, check: async () => ({ ok: false, code: "invalid", detail: "" }), update: async () => ({ ok: false, code: "failed", detail: "", next: [], state: "unknown" }) }],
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
  eq("fresh-start 必須項目: 戦略が省略・空なら、項目名 strategies を欠けとして示す（既定の戦略は無い）", [checkProfile({ ...good(), strategies: undefined }).missing, checkProfile({ ...good(), strategies: [] }).missing], [["strategies"], ["strategies"]]);
  eq("fresh-start 必須項目: 全部欠けたら、欠けた項目名を順に全部示す", checkProfile({}), { ok: false, missing: ["name", "root", "entry", "manualUpdate", "strategies"] });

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
    const expected = "[fresh-start] 中止: unknown-form\n理由: この導入の形を判定できません（どの戦略にも合わないか、複数に合います）\n次の手順:\n  - 手動の更新を行ってください\n  - 対応している導入の形（試験）かを確かめ、手動で更新してください\n";
    eq("fresh-start 一続き（合う戦略が無い）: 選択から固定の形の unknown-form の出力まで", chain([none], "/Z"), expected);
    eq("fresh-start 一続き（2 つ以上が合う）: 選択から固定の形の unknown-form の出力まで", chain([x, y], "/A"), expected);
    eq("fresh-start 一続き: 選ぶ過程と案内の組み立てで戦略の確認・更新を呼ばない", [x.calls, y.calls, none.calls], [0, 0, 0]);
    // unknown-form は、戦略の id が分かっていても、手順は形不明（空の id）で求める（両方の形の手順を出すため）
    const seen = [];
    const pid = good({ manualUpdate: (id) => { seen.push(id); return [`手順 ${id || "両方"}`]; } });
    buildAbort("unknown-form", { profile: pid, strategyId: "git" });
    buildAbort("unknown-form", { profile: pid });
    eq("fresh-start unknown-form: 戦略の id が分かっていても、手順は空の id（形不明）で求める", seen, ["", ""]);
  }

  // 未知の中止の語は作らない（設計どおりの 7 種だけ）
  let unknownThrew = false;
  try { buildAbort("no-such-code", {}); } catch { unknownThrew = true; }
  eq("fresh-start 中止の語: 7 種にない語は例外（案内を作らない）", unknownThrew, true);

  // ---- 3.2 の流れ（判定・更新・起動し直し・要確認の印）----
  // 場面ごとに、導入先・起動スクリプトの場所・排他と印の場所を一意にする（場面どうしで状態を共有しないため）
  let flowSeq = 0;
  const flowSetup = (base, opts = {}) => {
    const id = ++flowSeq;
    const st = { version: opts.current ?? "v1", latest: opts.latest ?? "v2", checks: 0, updates: 0, children: [], notes: [], events: [], clock: 1_000_000, checkDeadlines: [], updateDeadlines: [] };
    const restartRoot = join(base, `restart-${id}`);
    mkdirSync(join(restartRoot, "scripts"), { recursive: true });
    if (opts.withEntry !== false) writeFileSync(join(restartRoot, "scripts", "launch.mjs"), "");
    const strategy = {
      id: opts.id ?? "git",
      ...(opts.afterUpdateNotice ? { afterUpdateNotice: opts.afterUpdateNotice } : {}),
      matches: () => true,
      check: async (ctx) => {
        st.checks++;
        st.checkDeadlines.push(ctx.deadline - st.clock);
        if (opts.onCheck) opts.onCheck(st);
        if (opts.checkProbe) return opts.checkProbe;
        return { ok: true, value: { fresh: st.version === st.latest, current: st.version, latest: st.latest, plan: {} } };
      },
      update: async (ctx) => {
        st.updates++;
        st.updateDeadlines.push(ctx.deadline - st.clock);
        st.events.push("update");
        if (opts.update) return opts.update(st, ctx);
        st.version = st.latest;
        return { ok: true, restartRoot };
      },
    };
    const profile = { name: "試験製品", root: join(base, `root-${id}`), entry: "scripts/launch.mjs", manualUpdate: (id) => [`手動（${id}）`], strategies: [strategy], checkMs: 2000, updateMs: 5000, lockWaitMs: 300 };
    const deps = {
      base: join(base, `state-${id}`),
      now: () => st.clock,
      env: opts.env ?? {},
      runChild: async (x) => { st.events.push("child"); st.children.push(x); return opts.childExit ?? 0; },
      notify: (line) => { st.events.push("notify"); st.notes.push(line); },
      stderr: (s) => { st.stderr = (st.stderr ?? "") + s; },
    };
    return { st, profile, deps, restartRoot };
  };

  {
    const base = mkdtempSync(join(tmpdir(), "brw-fs-flow-"));
    try {
      // 最新: 何も出さず続行。確認は 1 回、更新と起動はしない
      {
        const { st, profile, deps } = flowSetup(base, { current: "v2" });
        const out = await ensureFresh(profile, ["x"], deps);
        eq("fresh-start 流れ 最新: 続行（fresh）、何も出さず、確認は 1 回・更新と起動は 0 回", [out.kind, st.checks, st.updates, st.children.length, st.notes.length], ["fresh", 1, 0, 0, 0]);
        const r = await runFreshStart(profile, ["x"], deps);
        eq("fresh-start 流れ 最新: runFreshStart は終了コード 0 で、標準エラーに何も出さない", [r, st.stderr ?? ""], [0, ""]);
      }

      // 古い→更新成功→起動し直し: 知らせ（旧→新）を子の起動の前に出し、子の終了コードを返す。引数はそのまま
      {
        const { st, profile, deps, restartRoot } = flowSetup(base, {});
        const argv = ["--a", "b c", "x"];
        const r = await runFreshStart(profile, argv, deps);
        eq("fresh-start 流れ 更新後の起動し直し: 子の終了コードを返す", r, 0);
        eq("fresh-start 流れ 更新後の起動し直し: 知らせは子の起動より前に 1 行（旧→新）", [st.events, st.notes], [["check", "update", "notify", "child"].filter((e) => e !== "check"), ["試験製品 を更新しました（v1 → v2）。更新後の版で続けます。"]]);
        eq("fresh-start 流れ 更新後の起動し直し: 更新後の起動スクリプトを元の引数・起動し直しの印つきで起動する",
          st.children.map((c) => [c.entry === join(restartRoot, "scripts", "launch.mjs"), c.args, c.env.FRESH_START_RESTARTED]),
          [[true, argv, "1"]]);
        eq("fresh-start 流れ 期限: 確認は checkMs、更新は updateMs の期限で呼ぶ（別々に守る）", [st.checkDeadlines[0], st.updateDeadlines[0]], [2000, 5000]);
      }

      // 戦略が持つ案内（導入の形に固有の注意）は、戦略が持つときだけ 1 行出す。core は導入の形の id で判定しない
      {
        const { st, profile, deps } = flowSetup(base, { id: "形", afterUpdateNotice: "フック・スキルの反映には再起動が要ります。" });
        await runFreshStart(profile, [], deps);
        eq("fresh-start 流れ 戦略の案内: 戦略が持つ案内の 1 行を、更新の知らせの後に出す", st.notes, [
          "試験製品 を更新しました（v1 → v2）。更新後の版で続けます。",
          "フック・スキルの反映には再起動が要ります。",
        ]);
      }
      {
        const { st, profile, deps } = flowSetup(base, { id: "claude-plugin" });
        await runFreshStart(profile, [], deps);
        eq("fresh-start 流れ 戦略の案内なし: 戦略の id が何でも、案内は出さない（core は id で判定しない）", st.notes, ["試験製品 を更新しました（v1 → v2）。更新後の版で続けます。"]);
      }

      // 起動し直した子がまだ古い: 再更新せず update-not-effective で中止（確認は省かない）
      {
        const { st, profile, deps } = flowSetup(base, { env: { FRESH_START_RESTARTED: "1" } });
        const r = await runFreshStart(profile, [], deps);
        eq("fresh-start 起動し直し後も古い: 更新せず update-not-effective で中止（確認は 1 回行われる）", [r, st.checks, st.updates, st.children.length], [1, 1, 0, 0]);
        eq("fresh-start 起動し直し後も古い: 固定の形の出力", st.stderr, "[fresh-start] 中止: update-not-effective\n理由: 更新しましたが、今回の実行にはまだ反映されていません: 起動し直した後も、まだ古い版です\n次の手順:\n  - もう一度実行してください\n");
      }

      // 起動し直しの印を外から付けても確認は省かれない（最新なら続行、古ければ中止のまま）
      {
        const { st, profile, deps } = flowSetup(base, { current: "v2", env: { FRESH_START_RESTARTED: "1" } });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 印の付与: 起動し直しの印があっても、最新なら確認した上で続行", [out.kind, st.checks], ["fresh", 1]);
      }

      // 起動スクリプトが無い: 中止（restart-unavailable）。子は起動しない。再実行の案内つき
      {
        const { st, profile, deps } = flowSetup(base, { withEntry: false });
        const r = await runFreshStart(profile, [], deps);
        eq("fresh-start 起動スクリプトなし: restart-unavailable で中止、子は起動しない、終了コード 1", [r, st.children.length], [1, 0]);
        eq("fresh-start 起動スクリプトなし: 固定の形の出力", st.stderr, "[fresh-start] 中止: restart-unavailable\n理由: 更新後の起動スクリプトが見つかりません（scripts/launch.mjs）\n次の手順:\n  - 手動（git）\n  - もう一度実行してください\n");
      }

      // 更新失敗: 戦略が返した状態（更新前のまま）を案内に含める
      {
        const { profile, deps, st } = flowSetup(base, { update: () => ({ ok: false, code: "failed", detail: "ネットワーク", next: [], state: "unchanged" }) });
        const r = await runFreshStart(profile, [], deps);
        eq("fresh-start 更新失敗（更新前のまま）: 固定の形の出力・終了コード 1・子は起動しない",
          [r, st.children.length, st.stderr], [1, 0, "[fresh-start] 中止: update-failed\n理由: 更新に失敗しました: ネットワーク。確認した範囲では、更新前のまま変わっていません\n次の手順:\n  - 手動（git）\n"]);
      }
      {
        const { profile, deps, st } = flowSetup(base, { update: () => ({ ok: false, code: "failed", detail: "失敗", next: ["復旧: 再インストール"], state: "unusable" }) });
        await runFreshStart(profile, [], deps);
        eq("fresh-start 更新失敗（失われた）: 復旧のコマンドを案内に含める",
          st.stderr, "[fresh-start] 中止: update-failed\n理由: 更新に失敗しました: 失敗。導入が失われています\n次の手順:\n  - 復旧: 再インストール\n  - 手動（git）\n");
      }
      {
        const { profile, deps, st } = flowSetup(base, { update: () => ({ ok: false, code: "not-effective", detail: "反映されない", next: [], state: "unchanged" }) });
        await runFreshStart(profile, [], deps);
        eq("fresh-start 更新が反映されない: update-not-effective で中止", st.stderr.split("\n")[0], "[fresh-start] 中止: update-not-effective");
      }

      // 期限切れの更新: 状態は確定せず（unknown）、要確認の印を残し、排他は解放しない
      {
        const { st, profile, deps } = flowSetup(base, { update: (s) => { s.clock += 5001; return { ok: false, code: "failed", detail: "期限切れ", next: [], state: "unchanged" }; } });
        const r = await runFreshStart(profile, [], deps);
        const mark = readMark({ base: deps.base, target: profile.root });
        eq("fresh-start 期限切れの更新: 状態は確定せず（状態を確認できません）、終了コード 1", [r, st.stderr.includes("状態を確認できません")], [1, true]);
        eq("fresh-start 期限切れの更新: 要確認の印を残す（失敗が返った時刻つき）", mark, { state: "ok", timedOutAt: st.clock });
        eq("fresh-start 期限切れの更新: 排他は解放せず残す", existsSync(lockPath(deps.base, profile.root)), true);
        rmSync(lockPath(deps.base, profile.root), { recursive: true, force: true });
        rmSync(markPath(deps.base, profile.root), { force: true });
      }

      // 確認の失敗は、その種類に応じた中止（timeout→unknown-latest・invalid→unknown-current・unsupported→unknown-form）
      {
        const { profile, deps, st } = flowSetup(base, { checkProbe: { ok: false, code: "timeout", detail: "応答なし" } });
        const r = await runFreshStart(profile, [], deps);
        eq("fresh-start 確認の期限切れ: unknown-latest の固定の形で中止（更新しない）", [r, st.updates, st.stderr], [1, 0, "[fresh-start] 中止: unknown-latest\n理由: 最新の版を取得できません（オフラインなど）。（応答なし）\n次の手順:\n  - 通信を確かめてから、もう一度実行してください\n"]);
      }
      {
        const { profile, deps } = flowSetup(base, { checkProbe: { ok: false, code: "invalid", detail: "記録が読めない" } });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 確認の失敗（invalid）: unknown-current で中止", out.code, "unknown-current");
      }
      {
        const { profile, deps } = flowSetup(base, { checkProbe: { ok: false, code: "unsupported", detail: "未対応" } });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 確認の失敗（unsupported）: unknown-form で中止", out.code, "unknown-form");
      }

      // 要確認の印: 上限時間内は、確認より前に中止（確認を呼ばない）
      {
        const { st, profile, deps } = flowSetup(base, { current: "v2" });
        leaveMark({ base: deps.base, target: profile.root, timedOutAt: st.clock });
        st.clock += 1000;
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 印（上限時間内）: 確認より前に中止する（確認 0 回）", [out.kind, out.code, st.checks], ["abort", "update-failed", 0]);
        eq("fresh-start 印（上限時間内）: 上限時間を過ぎてから再実行する旨を案内する", out.reason.includes("上限時間が過ぎてから再実行してください"), true);
      }

      // 要確認の印（上限時間を過ぎた・古いまま）: 自動の更新はせず手動の復旧を案内、印は残す
      {
        const { st, profile, deps } = flowSetup(base, {});
        leaveMark({ base: deps.base, target: profile.root, timedOutAt: st.clock });
        st.clock += 5000;
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 印（上限後・古い）: 自動の更新はせず update-failed で中止、印は残す", [out.code, st.updates, readMark({ base: deps.base, target: profile.root }).state], ["update-failed", 0, "ok"]);
      }

      // 要確認の印（上限時間を過ぎた・最新）: 排他の中で再チェックし、印を消して続行
      {
        const { st, profile, deps } = flowSetup(base, { current: "v2" });
        leaveMark({ base: deps.base, target: profile.root, timedOutAt: st.clock });
        st.clock += 5000;
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 印（上限後・最新）: 印を消して続行（fresh）、確認は 2 回（最初と再チェック）", [out.kind, st.checks, readMark({ base: deps.base, target: profile.root }).state], ["fresh", 2, "none"]);
      }

      // 要確認の印の競合: 印を消す前に別の実行が新しい印を残した → 上限時間内なら中止（再チェックを呼ばない）
      {
        let wrote = false;
        const { st, profile, deps } = flowSetup(base, {
          current: "v2",
          onCheck: (s) => { if (!wrote) { wrote = true; leaveMark({ base: deps.base, target: profile.root, timedOutAt: s.clock }); } },
        });
        leaveMark({ base: deps.base, target: profile.root, timedOutAt: st.clock - 6000 });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 印の競合: 読み直しで新しい印が上限時間内なら中止（再チェックを呼ばない）", [out.kind, out.code, st.checks], ["abort", "update-failed", 1]);
      }

      // 排他が取れない（別の更新が実行中）: 待ち時間の上限で中止し、更新しない
      {
        const { st, profile, deps } = flowSetup(base, {});
        mkdirSync(join(deps.base), { recursive: true });
        mkdirSync(lockPath(deps.base, profile.root));
        writeFileSync(join(lockPath(deps.base, profile.root), "owner.json"), JSON.stringify({ pid: process.pid, startedAt: Date.now(), token: "held" }));
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 排他が取れない: 待ち時間の上限で update-failed（更新しない）", [out.code, out.reason.includes("排他を取れませんでした"), st.updates], ["update-failed", true, 0]);
        rmSync(lockPath(deps.base, profile.root), { recursive: true, force: true });
      }

      // (レビュー 1) 排他を取る間に印が現れた（最初の確認の後、排他の前に別の実行が期限切れで印を残した）: 上限時間内なら更新せず中止
      {
        const { st, profile, deps } = flowSetup(base, {
          onCheck: (s) => { if (s.checks === 1) leaveMark({ base: deps.base, target: profile.root, timedOutAt: s.clock }); },
        });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 印の読み直し（排他の後）: 上限時間内の印が現れたら更新せず中止（確認 1 回・更新 0 回）", [out.kind, out.code, st.checks, st.updates], ["abort", "update-failed", 1, 0]);
        eq("fresh-start 印の読み直し（排他の後）: 印は残り、上限時間が過ぎてから再実行する旨を案内する", [readMark({ base: deps.base, target: profile.root }).state, (out.reason ?? "").includes("上限時間が過ぎてから再実行してください")], ["ok", true]);
      }

      // (レビュー 1) 排他の後に現れた印が上限時間を過ぎていて、再チェックが古い: 自動の更新はせず、印の場所を案内する
      {
        const { st, profile, deps } = flowSetup(base, {
          onCheck: (s) => { if (s.checks === 1) leaveMark({ base: deps.base, target: profile.root, timedOutAt: s.clock - 6000 }); },
        });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 印の読み直し（排他の後・期限後）: 再チェックが古ければ更新せず update-failed（確認 2 回・更新 0 回）", [out.code, st.checks, st.updates], ["update-failed", 2, 0]);
        eq("fresh-start 印の読み直し（排他の後・期限後）: 印は残る", readMark({ base: deps.base, target: profile.root }).state, "ok");
      }

      // (レビュー 2) 戦略が返した復旧の手順（unchanged でも）を保持し、手動の手順と重複させずに並べる
      {
        const { profile, deps } = flowSetup(base, {
          update: () => ({ ok: false, code: "failed", detail: "分岐", next: ["git merge origin/dev/x", "手動（git）"], state: "unchanged" }),
        });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 復旧の手順（unchanged）: 戦略の手順を保持し、手動の手順と重複させない", out.next, ["git merge origin/dev/x", "手動（git）"]);
      }

      // (レビュー 3) 期限より前の強制終了（interrupted）は、時刻に関係なく unknown とし、印を残して排他を解放しない
      {
        const { st, profile, deps } = flowSetup(base, {
          update: () => ({ ok: false, code: "failed", detail: "強制終了", next: [], state: "changed-usable", interrupted: true }),
        });
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 強制終了（期限前）: 状態を確認できません（unknown）として中止する", [out.code, (out.reason ?? "").includes("状態を確認できません")], ["update-failed", true]);
        eq("fresh-start 強制終了（期限前）: 要確認の印を残し、排他は解放しない", [readMark({ base: deps.base, target: profile.root }), existsSync(lockPath(deps.base, profile.root))], [{ state: "ok", timedOutAt: st.clock }, true]);
        rmSync(lockPath(deps.base, profile.root), { recursive: true, force: true });
        rmSync(markPath(deps.base, profile.root), { force: true });
      }

      // (レビュー 4) 上限時間後に印が残っていて古い: next に印の場所（ファイルのパス）を示す
      {
        const { st, profile, deps } = flowSetup(base, {});
        leaveMark({ base: deps.base, target: profile.root, timedOutAt: st.clock });
        st.clock += 5000;
        const out = await ensureFresh(profile, [], deps);
        const file = markPath(deps.base, profile.root);
        eq("fresh-start 印の場所: 古い印の案内の next に印のファイルの場所を含める", [out.code, out.next.some((n) => n.includes(file))], ["update-failed", true]);
      }

      // 戦略が空（必須項目の欠け）: invalid-profile で、項目名 strategies を示す。確認は 0 回
      {
        const { profile, deps, st } = flowSetup(base, {});
        profile.strategies = [];
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 戦略が空: invalid-profile で中止し、項目名 strategies を示す（確認 0 回）", [out.code, out.reason.includes("strategies"), st.checks], ["invalid-profile", true, 0]);
      }
      // 配布の形に合う戦略が無い: 確認なしで unknown-form
      {
        const { profile, deps, st } = flowSetup(base, {});
        profile.strategies = [{ id: "合わない", matches: () => false, check: async () => ({ ok: false, code: "invalid", detail: "" }), update: async () => ({ ok: false, code: "failed", detail: "", next: [], state: "unknown" }) }];
        const out = await ensureFresh(profile, [], deps);
        eq("fresh-start 戦略に合わない: unknown-form で中止（確認 0 回）", [out.code, st.checks], ["unknown-form", 0]);
        const manual = profile.manualUpdate("");
        eq("fresh-start 戦略なし: unknown-form の次の手順に手動更新の手順（manualUpdate が返す内容）を含む", manual.length > 0 && manual.every((m) => out.next.includes(m)), true);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  // ---- 3.3 で補う不足分（既存の試験が覆わない項目）----
  {
    // 3 つの結果の形が戦略によらず同じ（git 風・claude-plugin 風の偽戦略）
    const bb = mkdtempSync(join(tmpdir(), "brw-fs-shape-"));
    try {
      const shapes = {};
      for (const id of ["git", "claude-plugin"]) {
        const f = flowSetup(bb, { current: "v2", id });
        const u = flowSetup(bb, { id });
        const n = flowSetup(bb, { id, withEntry: false });
        const a = await ensureFresh(f.profile, [], f.deps);
        const b = await ensureFresh(u.profile, ["x"], u.deps);
        const c = await ensureFresh(n.profile, [], n.deps);
        shapes[id] = { fresh: Object.keys(a).sort(), restarted: Object.keys(b).sort(), abort: Object.keys(c).sort(), kinds: [a.kind, b.kind, c.kind] };
      }
      eq("fresh-start 3 つの結果の形: git 風と claude-plugin 風で、fresh・restarted・abort の形と種類が同じ", shapes["git"], shapes["claude-plugin"]);
      eq("fresh-start 3 つの結果の形: fresh は kind だけ、restarted は kind と exitCode、abort は kind・code・reason・next", shapes["git"], { fresh: ["kind"], restarted: ["exitCode", "kind"], abort: ["code", "kind", "next", "reason"], kinds: ["fresh", "restarted", "abort"] });
    } finally {
      rmSync(bb, { recursive: true, force: true });
    }
  }
  {
    // 4 状態のうち changed-usable の案内（更新前から変わり、導入は残るが起動は未確認）
    const base2 = mkdtempSync(join(tmpdir(), "brw-fs-cu-"));
    try {
      const { profile, deps, st } = flowSetup(base2, { update: () => ({ ok: false, code: "failed", detail: "途中で失敗", next: ["確認: git status"], state: "changed-usable" }) });
      const r = await runFreshStart(profile, [], deps);
      eq("fresh-start 4 状態（changed-usable）: 変わったが残る・起動は未確認の案内と、戦略の確認手順・手動の手順",
        [r, st.stderr], [1, "[fresh-start] 中止: update-failed\n理由: 更新に失敗しました: 途中で失敗。更新前から変わっています。導入は残っていますが、起動できることは確認していません\n次の手順:\n  - 確認: git status\n  - 手動（git）\n"]);
    } finally {
      rmSync(base2, { recursive: true, force: true });
    }
  }
  {
    // 期限切れは、戦略が changed-usable と言っても常に unknown（時刻で期限切れを判定する）
    const base3 = mkdtempSync(join(tmpdir(), "brw-fs-exp-"));
    try {
      const { profile, deps, st } = flowSetup(base3, { update: (s) => { s.clock += 5001; return { ok: false, code: "failed", detail: "遅い", next: [], state: "changed-usable" }; } });
      await runFreshStart(profile, [], deps);
      eq("fresh-start 期限切れは常に不明: 戦略が changed-usable と返しても、期限切れなら状態を確認できません（不明）",
        [st.stderr.includes("状態を確認できません"), st.stderr.includes("更新前から変わっています")], [true, false]);
    } finally {
      rmSync(base3, { recursive: true, force: true });
    }
  }
  {
    // 3 つの期限は別々に効く: lockWaitMs だけが排他の待ちを決め、checkMs・updateMs は待ちを変えない
    const base4 = mkdtempSync(join(tmpdir(), "brw-fs-dl-"));
    try {
      const measure = async (lockWaitMs, checkMs, updateMs) => {
        const { profile, deps } = flowSetup(base4, {});
        profile.lockWaitMs = lockWaitMs;
        profile.checkMs = checkMs;
        profile.updateMs = updateMs;
        mkdirSync(lockPath(deps.base, profile.root), { recursive: true });
        writeFileSync(join(lockPath(deps.base, profile.root), "owner.json"), JSON.stringify({ pid: process.pid, startedAt: Date.now(), token: "held" }));
        const t0 = Date.now();
        const out = await ensureFresh(profile, [], deps);
        const el = Date.now() - t0;
        rmSync(lockPath(deps.base, profile.root), { recursive: true, force: true });
        return [out.code, el];
      };
      const [c1, e1] = await measure(250, 60000, 60000);
      const [c2, e2] = await measure(700, 1, 1);
      eq("fresh-start 期限（排他待ち）: lockWaitMs だけが排他の待ちを決める（checkMs・updateMs が大きくても、250 ms で中止）", [c1, e1 >= 230 && e1 < 2000], ["update-failed", true]);
      eq("fresh-start 期限（排他待ち）: lockWaitMs を大きくすると待ちも長くなる（checkMs・updateMs を小さくしても）", [c2, e2 >= 680 && e2 > e1], ["update-failed", true]);
    } finally {
      rmSync(base4, { recursive: true, force: true });
    }
  }
  {
    // 印（上限時間後・最新）: 印を消す前の再チェックは排他の中で行われる（排他が保持されている）
    const base5 = mkdtempSync(join(tmpdir(), "brw-fs-mk-"));
    try {
      const { st, profile, deps } = flowSetup(base5, {
        current: "v2",
        onCheck: (s) => { if (s.checks === 2) s.lockHeldAtRecheck = existsSync(lockPath(deps.base, profile.root)); },
      });
      leaveMark({ base: deps.base, target: profile.root, timedOutAt: st.clock });
      st.clock += 5000;
      const out = await ensureFresh(profile, [], deps);
      eq("fresh-start 印の再チェック: 印を消す前の再チェックは排他の中で行われる", [out.kind, st.lockHeldAtRecheck, readMark({ base: deps.base, target: profile.root }).state], ["fresh", true, "none"]);
    } finally {
      rmSync(base5, { recursive: true, force: true });
    }
  }
  {
    // 印（上限後・古い）: 更新は一切起きず、手動の手順と印の場所を案内する
    const base6 = mkdtempSync(join(tmpdir(), "brw-fs-mo-"));
    try {
      const { st, profile, deps } = flowSetup(base6, {});
      leaveMark({ base: deps.base, target: profile.root, timedOutAt: st.clock });
      st.clock += 5000;
      const out = await ensureFresh(profile, [], deps);
      eq("fresh-start 印（上限後・古い）: 更新は起きず、手動の手順を案内する", [st.updates, out.next.includes("手動（git）")], [0, true]);
    } finally {
      rmSync(base6, { recursive: true, force: true });
    }
  }
  // 並行更新（要件 2.4）: 最初の確認は古かったが、排他を待つ間に別プロセスが更新を終えた。読み込み済みの古い版のまま続けず、
  // 更新後の導入先で起動し直す（更新はしない）。別プロセスは排他を取って配布の版を新しくし、解放する。
  {
    const { spawn } = await import("node:child_process");
    const base7 = mkdtempSync(join(tmpdir(), "fresh-start-conc-"));
    const stateFile = join(base7, "state");
    const signal = join(base7, "locked");
    const installed = join(base7, "installed-new");
    mkdirSync(join(installed, "scripts"), { recursive: true });
    writeFileSync(join(installed, "scripts", "launch.mjs"), "");
    writeFileSync(stateFile, "old");
    const target = "/conc/target";
    // 別プロセス: 排他を取り、配布の版を新しくしてから解放する（解放の前に、待っている側へ取ったことを知らせる）
    const code = `const { acquireLock } = await import(${JSON.stringify(pathToFileURL(join(FRESH_START_DIR, "lock.mjs")).href)});
const { writeFileSync } = await import("node:fs");
const l = await acquireLock({ base: ${JSON.stringify(base7)}, target: ${JSON.stringify(target)}, waitMs: 5000, staleMs: 60000 });
if (!l.ok) process.exit(3);
writeFileSync(${JSON.stringify(signal)}, "1");
await new Promise((r) => setTimeout(r, 400));
writeFileSync(${JSON.stringify(stateFile)}, "new");
l.release();`;
    const holder = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" });
    const holderExited = new Promise((r) => holder.on("exit", (c) => r(c)));
    // 別プロセスが排他を取ったことを確かめてから、こちらの確認を始める
    for (let i = 0; i < 200 && !existsSync(signal); i++) await new Promise((r) => setTimeout(r, 25));
    const conc = { checks: 0, updates: 0, children: [] };
    const strategy = {
      id: "並行",
      matches: () => true,
      check: async () => {
        conc.checks++;
        const v = readFileSync(stateFile, "utf8");
        return { ok: true, value: { fresh: v === "new", current: v, latest: "new", plan: {}, installRoot: installed } };
      },
      update: async () => { conc.updates++; return { ok: false, code: "failed", detail: "", next: [], state: "unknown" }; },
    };
    const profile = { name: "試験製品", root: target, entry: "scripts/launch.mjs", manualUpdate: () => ["手動"], strategies: [strategy], checkMs: 2000, updateMs: 5000, lockWaitMs: 5000 };
    const out = await ensureFresh(profile, ["create", "x"], {
      base: base7, now: Date.now, env: {}, notify: () => {},
      runChild: async (o) => { conc.children.push(o); return 0; },
    });
    await holderExited;
    eq("fresh-start 並行更新: 排他を待つ間に別の実行が更新を終えたら、古い版のまま続けず、更新後の導入先で起動し直す（更新はしない）",
      [out.kind, conc.updates, conc.children.length, conc.children[0]?.entry === join(installed, "scripts", "launch.mjs"), conc.children[0]?.args, conc.children[0]?.env?.FRESH_START_RESTARTED],
      ["restarted", 0, 1, true, ["create", "x"], "1"]);
    rmSync(base7, { recursive: true, force: true });
  }

  // 並行更新（印の期限切れの経路）: 最初の確認は古い。排他を待つ間に別の実行が更新途中で期限切れの印を残して解放した。
  // 排他の中で印を読み直し、再確認が最新なら、印を消し、排他を解放して、更新後の導入先で起動し直す（古い版で続けない）
  {
    const { spawn } = await import("node:child_process");
    const base8 = mkdtempSync(join(tmpdir(), "fresh-start-conc-mark-"));
    const stateFile = join(base8, "state");
    const signal = join(base8, "locked");
    const installed = join(base8, "installed-new");
    mkdirSync(join(installed, "scripts"), { recursive: true });
    writeFileSync(join(installed, "scripts", "launch.mjs"), "");
    writeFileSync(stateFile, "old");
    const target = "/conc/mark-target";
    // 別プロセス: 排他を取り、配布の版を新しくし、期限切れの印（上限時間を過ぎたもの）を残して解放する
    const code = `const { acquireLock, leaveMark } = await import(${JSON.stringify(pathToFileURL(join(FRESH_START_DIR, "lock.mjs")).href)});
const { writeFileSync } = await import("node:fs");
const l = await acquireLock({ base: ${JSON.stringify(base8)}, target: ${JSON.stringify(target)}, waitMs: 5000, staleMs: 60000 });
if (!l.ok) process.exit(3);
writeFileSync(${JSON.stringify(signal)}, "1");
await new Promise((r) => setTimeout(r, 400));
writeFileSync(${JSON.stringify(stateFile)}, "new");
leaveMark({ base: ${JSON.stringify(base8)}, target: ${JSON.stringify(target)}, timedOutAt: Date.now() - 600000 });
l.release();`;
    const holder = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" });
    const holderExited = new Promise((r) => holder.on("exit", (c) => r(c)));
    for (let i = 0; i < 200 && !existsSync(signal); i++) await new Promise((r) => setTimeout(r, 25));
    const conc = { checks: 0, updates: 0, children: [] };
    const strategy = {
      id: "並行印",
      matches: () => true,
      check: async () => {
        conc.checks++;
        const v = readFileSync(stateFile, "utf8");
        return { ok: true, value: { fresh: v === "new", current: v, latest: "new", plan: {}, installRoot: installed } };
      },
      update: async () => { conc.updates++; return { ok: false, code: "failed", detail: "", next: [], state: "unknown" }; },
    };
    const profile = { name: "試験製品", root: target, entry: "scripts/launch.mjs", manualUpdate: () => ["手動"], strategies: [strategy], checkMs: 2000, updateMs: 5000, lockWaitMs: 5000 };
    const out = await ensureFresh(profile, ["create", "y"], {
      base: base8, now: Date.now, env: {}, notify: () => {},
      runChild: async (o) => { conc.children.push(o); return 0; },
    });
    await holderExited;
    eq("fresh-start 並行更新（印の期限切れ）: 再確認が最新なら、古い版のまま続けず、更新後の導入先で起動し直す（更新はしない）",
      [out.kind, conc.updates, conc.children.length, conc.children[0]?.entry === join(installed, "scripts", "launch.mjs"), conc.children[0]?.env?.FRESH_START_RESTARTED],
      ["restarted", 0, 1, true, "1"]);
    eq("fresh-start 並行更新（印の期限切れ）: 再確認で印を消し、排他は解放されている（起動し直しの前に）",
      [existsSync(markPath(base8, target)), existsSync(lockPath(base8, target))], [false, false]);
    rmSync(base8, { recursive: true, force: true });
  }

  // 結合（修正 1）: 実際のプラグイン戦略で、排他を待つ間に別の実行が新しい版へ更新し（導入の installPath が変わる）、解放する。
  // 識別情報で現在の導入を見つけ、新しい導入先で起動し直す（古い導入先では見つからず中止しない）。更新（claude）は呼ばない。
  {
    const { spawn } = await import("node:child_process");
    const f = createFixture();
    const base9 = mkdtempSync(join(tmpdir(), "fresh-start-plugin-conc-"));
    const pdir = join(base9, "claude", "plugins");
    const oldPath = join(pdir, "cache", "nekono-dev", "brw-test", "1.0.0");
    const newPath = join(pdir, "cache", "nekono-dev", "brw-test", "1.0.1");
    mkdirSync(oldPath, { recursive: true });
    mkdirSync(join(newPath, "scripts"), { recursive: true });
    writeFileSync(join(newPath, "scripts", "launch.mjs"), "");
    writeFileSync(join(pdir, "known_marketplaces.json"), JSON.stringify({ "nekono-dev": { source: { source: "git", url: f.origin } } }));
    const recordFile = join(pdir, "installed_plugins.json");
    const record = (installPath, version, sha) => JSON.stringify({ version: 2, plugins: { "brw-test@nekono-dev": [{ scope: "user", installPath, version, gitCommitSha: sha }] } });
    writeFileSync(recordFile, record(oldPath, "1.0.0", f.firstCommit));
    const latest = f.advanceOrigin("plugin-next.txt"); // 配布元は新しい（導入は古いまま）
    const signal = join(base9, "locked");
    const holderCode = `const { acquireLock } = await import(${JSON.stringify(pathToFileURL(join(FRESH_START_DIR, "lock.mjs")).href)});
const { writeFileSync } = await import("node:fs");
const l = await acquireLock({ base: ${JSON.stringify(base9)}, target: ${JSON.stringify(oldPath)}, waitMs: 5000, staleMs: 60000 });
if (!l.ok) process.exit(3);
writeFileSync(${JSON.stringify(signal)}, "1");
await new Promise((r) => setTimeout(r, 400));
writeFileSync(${JSON.stringify(recordFile)}, ${JSON.stringify(record(newPath, "1.0.1", latest))});
l.release();`;
    const holder = spawn(process.execPath, ["--input-type=module", "-e", holderCode], { stdio: "ignore" });
    const holderExited = new Promise((r) => holder.on("exit", (c) => r(c)));
    for (let i = 0; i < 200 && !existsSync(signal); i++) await new Promise((r) => setTimeout(r, 25));
    const real = makeClaudePluginStrategy(runBounded, { cwd: base9 });
    const conc = { updates: 0, children: [] };
    const strategy = {
      id: real.id,
      matches: real.matches,
      check: (o) => real.check(o),
      update: async () => { conc.updates++; return { ok: false, code: "failed", detail: "", next: [], state: "unknown" }; },
    };
    const profile = { name: "試験製品", root: oldPath, entry: "scripts/launch.mjs", manualUpdate: () => ["手動"], strategies: [strategy], checkMs: 8000, updateMs: 8000, lockWaitMs: 8000 };
    const out = await ensureFresh(profile, ["create", "z"], {
      base: base9, now: Date.now, env: {}, notify: () => {},
      runChild: async (o) => { conc.children.push(o); return 0; },
    });
    await holderExited;
    eq("fresh-start 結合（プラグイン・版の変更でパスが変わる並行更新）: 古い導入先で中止せず、識別情報で見つけた新しい導入先で起動し直す（更新は呼ばない）",
      [out.kind, conc.updates, conc.children.length, conc.children[0]?.entry === join(newPath, "scripts", "launch.mjs"), conc.children[0]?.env?.FRESH_START_RESTARTED],
      ["restarted", 0, 1, true, "1"]);
    rmSync(base9, { recursive: true, force: true });
    f.cleanup();
  }

  // 導入の形の案内（汎用部品）: 注入された戦略の id だけを示し、固定の導入形態の列挙（Claude プラグイン・git の clone）は出さない
  {
    const base11 = mkdtempSync(join(tmpdir(), "fresh-start-form-"));
    try {
      const fake = { id: "偽の形", matches: () => false, check: async () => ({ ok: false, code: "invalid", detail: "" }), update: async () => ({ ok: false, code: "failed", detail: "", next: [], state: "unknown" }) };
      const out = await ensureFresh(good({ strategies: [fake] }), [], { base: base11, now: Date.now, env: {}, notify: () => {}, runChild: async () => 0 });
      const all = out.next.join("\n");
      eq("fresh-start 導入の形: 注入された戦略の id（偽の形）だけを案内に示し、固定の導入形態の語（Claude・git の clone）を出さない",
        [out.code, all.includes("（偽の形）"), /Claude|git の clone/.test(all)], ["unknown-form", true, false]);
    } finally {
      rmSync(base11, { recursive: true, force: true });
    }
  }
  // 汎用部品（戦略の定義ファイルを除く）に、固定の導入形態の語が無い
  {
    const names = readdirSync(FRESH_START_DIR).filter((n) => n.endsWith(".mjs") && !n.startsWith("strategy-"));
    const hits = names.flatMap((n) => readFileSync(join(FRESH_START_DIR, n), "utf8").split("\n").map((l, i) => [n, i + 1, l])
      .filter(([, , l]) => /Claude|claude-plugin|プラグイン|git の clone/.test(l)).map(([n, i, l]) => `${n}:${i}: ${l.trim().slice(0, 80)}`));
    eq("fresh-start 導入形態: 汎用部品（戦略の定義を除く .mjs）に、固定の導入形態の語（Claude・claude-plugin・プラグイン・git の clone）が無い", hits, []);
  }

  // 製品名を持たない: scripts/fresh-start/ の全ファイルに brw を含まない
  eq("fresh-start 閉鎖: scripts/fresh-start/ の全ファイルに brw を含まない（0 件）", filesContaining(FRESH_START_DIR, /brw/i).length, 0);
  // 7.2 手引き（scripts/fresh-start/README.md）: 実装のプロファイル項目名・中止の語 7 種・結果の 3 つ・戦略と起動し直しの契約を書き、製品名を含まない
  {
    const readme = readFileSync(join(FRESH_START_DIR, "README.md"), "utf8");
    const profileItems = ["name", "root", "entry", "manualUpdate", "strategies", "checkMs", "updateMs", "lockWaitMs"];
    eq("fresh-start 手引き: プロファイルの項目名（必須と任意）を書く", profileItems.filter((k) => !readme.includes(`\`${k}\``)), []);
    eq("fresh-start 手引き: 中止の理由の語 7 種を書く（実装の ABORT_CODES と同じ）", ABORT_CODES.filter((c) => !readme.includes(`\`${c}\``)), []);
    eq("fresh-start 手引き: 結果の 3 つ（最新で続行・更新して起動し直す・中止）を書く", ["最新で続行", "更新して起動し直す", "中止"].filter((w) => !readme.includes(w)), []);
    eq("fresh-start 手引き: 戦略の契約（matches・check・update）と、起動し直しの印（FRESH_START_RESTARTED）を書く", ["matches", "check", "update", "FRESH_START_RESTARTED"].filter((w) => !readme.includes(w)), []);
    eq("fresh-start 手引き: 複製の方法（node: と同じディレクトリの import のみ）を書く", ["node:", "./"].filter((w) => !readme.includes(w)), []);
    eq("fresh-start 手引き: 続行の判断は ensureFresh の kind で行い、3 つの kind（fresh・restarted・abort）を書く", ["`ensureFresh`", 'kind: "fresh"', 'kind: "restarted"', 'kind: "abort"'].filter((w) => !readme.includes(w)), []);
    eq("fresh-start 手引き: 起動し直した後に親が元の処理を重複して実行しないことを書く", ["重複して実行しない"].filter((w) => !readme.includes(w)), []);
    eq("fresh-start 手引き: runFreshStart は続行の可否を表さないことを書く", readme.includes("続けてよいか") && readme.includes("kind"), true);
    eq("fresh-start 手引き: matches だけは spawnSync（同期）を使う例外を書く", readme.includes("spawnSync"), true);
    eq("fresh-start 手引き: 製品名（brw・branch-release-workflow・cc-sdd）を含まない", /brw|branch-release-workflow|cc-sdd/i.test(readme), false);
  }
  // 閉鎖（import）: 走査（コメント・文字列を読み分け、静的・副作用・動的 import・require を抽出）で検査する
  {
    const file = join(FRESH_START_DIR, "core.mjs");
    const viol = (src) => findImportViolations(src, file, FRESH_START_DIR).length;
    const okCases = {
      "./lock.mjs の静的 import": 'import { x } from "./lock.mjs";',
      "node: の import": 'import { readFileSync } from "node:fs";',
      "副作用の import（同じディレクトリ）": 'import "./proc.mjs";',
      "export from（同じディレクトリ）": 'export { x } from "./lock.mjs";',
      "動的 import（文字列リテラル・同じディレクトリ）": 'const m = await import("./lock.mjs");',
      "コメントの中の import は指定ではない": '// import x from "../evil.mjs"\nconst a = 1;',
      "ブロックコメントの中も指定ではない": '/* import("../evil.mjs") */ const a = 1;',
      "文字列の中の import 文は指定ではない": "const s = \"import x from '../evil.mjs'\";",
      "正規表現の中の引用符に惑わされない": 'const r = /"x"/; import y from "./lock.mjs";',
      "テンプレートの式の中の同じディレクトリの import は違反にならない": 'const x = `v ${await import("./lock.mjs")}`;',
      "テンプレートの式の中の波括弧（オブジェクト）に惑わされない": 'const x = `v ${ {a:1}.a }`;',
      "テンプレートの式の中の文字列の } に惑わされない": 'const x = `v ${"}"}`;',
    };
    const badCases = {
      "./ で始まるが .. で外へ出る（既存のファイルを指す）": 'import x from "./../../tests/fresh-start.mjs";',
      "./ なしで外へ出る": 'import x from "../evil.mjs";',
      "絶対パス": 'import x from "/etc/passwd";',
      "node: 以外の裸の指定": 'import x from "fs";',
      "import と指定の間にコメント（外へ出る）": 'import /* 注釈 */ "../evil.mjs";',
      "from の前にコメント（外へ出る）": 'import x /* 注釈 */ from "../evil.mjs";',
      "動的 import（テンプレートの式）": "const m = await import(`../${name}.mjs`);",
      "動的 import（変数）": "const m = await import(spec);",
      "動的 import（文字列の連結）": 'const m = await import("../" + name);',
      "require（テンプレートの式）": "const m = require(`../${name}`);",
      "require（外のファイル）": 'const m = require("../evil.cjs");',
      "export * from（外へ出る）": 'export * from "../evil.mjs";',
      "同じディレクトリにない指定": 'import x from "./nope.mjs";',
      "テンプレートの式の中の裸の import（fs）": 'const x = `v ${await import("fs")}`;',
      "テンプレートの式の中の require（外のファイル）": 'const x = `v ${require("../x.js")}`;',
      "テンプレートの式の中の動的 import（変数）": 'const x = `v ${await import(spec)}`;',
      "二重のテンプレートの内側の外への import": 'const x = `a ${`b ${await import("../evil.mjs")}`}`;',
    };
    for (const [label, src] of Object.entries(okCases)) eq(`閉鎖（import・正常）: ${label}は違反にならない`, viol(src), 0);
    for (const [label, src] of Object.entries(badCases)) eq(`閉鎖（import・回避の検出）: ${label}は違反として検出される`, viol(src) >= 1, true);
    const all = [];
    const walkAll = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walkAll(p); else all.push(p); } };
    walkAll(FRESH_START_DIR);
    eq("閉鎖（import）: scripts/fresh-start/ の全ての .mjs に違反が無い（0 件）", all.filter((p) => p.endsWith(".mjs")).flatMap((p) => findImportViolations(readFileSync(p, "utf8"), p, FRESH_START_DIR)), []);
  }
  // 閉鎖（製品名）: 全ファイル（README を含む）に製品名（brw・BRW・branch-release-workflow・cc-sdd）を含まない
  eq("fresh-start 閉鎖（製品名）: scripts/fresh-start/ の全ファイルに brw・branch-release-workflow・cc-sdd を含まない（0 件）", filesContaining(FRESH_START_DIR, /brw|branch-release-workflow|cc-sdd/i).length, 0);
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

