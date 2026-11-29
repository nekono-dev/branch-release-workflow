// 最新化の流れの中核（汎用部品）。Node 標準モジュールのみ。製品名・固有のパス・固有の文言を持たない。
// 流れ（ensureFresh: 判定→更新→起動し直し、runFreshStart: 結果を標準エラーに出して終了コードを返す）を持つ。
// 戦略の確認・更新は注入された戦略（check・update）に任せ、外部コマンドの実行は戦略の中で proc.mjs を使う。
// 排他と要確認の印は lock.mjs を使う。子プロセス（更新後の起動スクリプト）の起動は、注入された runChild で行う。
//
// 中止の出力（標準エラー・終了コード 1）は次の固定の形:
//   [fresh-start] 中止: <AbortCode>
//   理由: <reason>
//   次の手順:
//     - <next の各行>
// 案内の固有部分（手動の更新の手順・起動スクリプトの場所・製品の名前）はプロファイルから受け取る。
// 戦略の update の引数: { root, latest, plan, deadline, entry }。entry は起動スクリプトの相対パス（profile.entry）。戦略はこれで更新後の起動スクリプトの有無を確かめる（changed-usable の判定）。
// 更新（UpdateResult の失敗）の契約: interrupted: true は、期限切れ・強制終了（signal による終了を含む）・子の終了未確認（proc.mjs の timedOut・exited: false）を表す。
// core は、このとき時刻に関係なく state を unknown とし、要確認の印を残し、排他を解放しない（子孫が更新を続けている可能性があるため）。
// 確認（戦略の check・update）を行う前に、プロファイルの必須項目を検査し、欠けていれば中止する。

/** 中止の理由の語（7 種）。 */
export const ABORT_CODES = [
  "invalid-profile", "unknown-form", "unknown-current", "unknown-latest",
  "update-failed", "update-not-effective", "restart-unavailable",
];

/** 中止のときの終了コード（すべて 1）。 */
export const ABORT_EXIT_CODE = 1;

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, clearMarkUnderLock, decideMark, decideReread, leaveMark, markPath, readMark, removeMark } from "./lock.mjs";

const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;
const isFunction = (v) => typeof v === "function";

// 必須項目: 表示名・導入先・起動スクリプト・手動更新の手順。欠けた項目名は、この名前で示す
const REQUIRED = [
  ["name", isNonEmptyString],
  ["root", isNonEmptyString],
  ["entry", isNonEmptyString],
  ["manualUpdate", isFunction],
  // 戦略は必須（設計上、省略時の既定の戦略は無い）。省略・空の配列は invalid-profile で示す（unknown-form にはしない）
  ["strategies", (v) => Array.isArray(v) && v.length > 0],
];

/**
 * プロファイルの必須項目を検査する（確認は行わない）。
 * @returns {{ok: true} | {ok: false, missing: string[]}} 欠けた項目名（型が違うものも欠けとして示す）
 */
export function checkProfile(profile) {
  const missing = REQUIRED.filter(([key, valid]) => !valid(profile?.[key])).map(([key]) => key);
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

/**
 * 戦略を、配布の形（root）で選ぶ。合うものが 1 つだけのときだけ選ぶ。
 * 合うものが無い・2 つ以上あるときは null（呼び出し側が unknown-form で中止する）。戦略の確認は呼ばない（matches だけ）。
 */
export function selectStrategy(strategies, root) {
  const hits = (strategies ?? []).filter((s) => s.matches(root));
  return hits.length === 1 ? hits[0] : null;
}

/** 手動の更新の手順をプロファイルから受け取る（プロファイルが無い・関数でないときは無し）。 */
function manualSteps(profile, strategyId) {
  if (!profile || !isFunction(profile.manualUpdate)) return [];
  const steps = profile.manualUpdate(strategyId ?? "");
  return Array.isArray(steps) ? steps.filter(isNonEmptyString) : [];
}

// 対応している導入の形の案内。注入された戦略（profile.strategies）の id だけを示す（製品・導入形態の固定の列挙は持たない）
const formsText = (profile) => {
  const ids = (Array.isArray(profile?.strategies) ? profile.strategies : []).map((s) => s?.id).filter((id) => typeof id === "string" && id !== "");
  return ids.length > 0
    ? `対応している導入の形（${ids.join("・")}）かを確かめ、手動で更新してください`
    : "対応している導入の形かを確かめ、手動で更新してください";
};

// 中止の語ごとの理由と次の手順（製品名は持たない。固有の部分は ctx（プロファイルなど）から組み立てる）
const ABORT_TEXT = {
  "invalid-profile": (c) => ({
    reason: `プロファイルの必須項目が足りません: ${c.missing.join(", ")}`,
    next: [`宣言（プロファイル）に ${c.missing.join(", ")} を設定してください`],
  }),
  // 導入の形を判定できないので、戦略の id を渡さず（空の id）、プロファイルの手順は両方の形の内容になる。戦略の id が分かっていても同じ
  "unknown-form": (c) => ({
    reason: "この導入の形を判定できません（どの戦略にも合わないか、複数に合います）",
    next: [...manualSteps(c.profile, ""), formsText(c.profile)],
  }),
  "unknown-current": (c) => ({
    reason: "現在の版を判定できません（導入の記録が読めない・形式が違う・コミットが無い）",
    next: manualSteps(c.profile, c.strategyId),
  }),
  "unknown-latest": () => ({
    reason: "最新の版を取得できません（オフラインなど）。",
    next: ["通信を確かめてから、もう一度実行してください"],
  }),
  "update-failed": (c) => ({
    reason: `更新に失敗しました: ${c.detail ?? "詳細なし"}`,
    next: manualSteps(c.profile, c.strategyId),
  }),
  "update-not-effective": (c) => ({
    reason: `更新しましたが、今回の実行にはまだ反映されていません${c.detail ? `: ${c.detail}` : ""}`,
    next: ["もう一度実行してください"],
  }),
  "restart-unavailable": (c) => ({
    reason: `更新後の起動スクリプトが見つかりません（${c.profile?.entry ?? "未設定"}）`,
    // 手動の手順の後に、再実行の案内を core が必ず足す（プロファイルの手順に再実行が含まれる保証はないため）
    next: [...manualSteps(c.profile, c.strategyId), "もう一度実行してください"],
  }),
};

/**
 * 中止の結果（Outcome の abort）を組み立てる。ctx は { missing, profile, strategyId, detail } のうち必要なもの。
 * 未知の語は例外（7 種にない案内は作らない）。
 */
export function buildAbort(code, ctx = {}) {
  const text = ABORT_TEXT[code];
  if (!text) throw new Error(`未知の中止の語です: ${String(code)}`);
  const { reason, next } = text(ctx);
  return { kind: "abort", code, reason, next };
}

/** 必須項目を検査し、欠けていれば invalid-profile の中止を返す。そろっていれば null。 */
export function profileAbort(profile) {
  const c = checkProfile(profile);
  return c.ok ? null : buildAbort("invalid-profile", { missing: c.missing });
}

/** 中止の結果を、固定の形の標準エラーの文字列にする（末尾は改行）。 */
export function formatAbort(outcome) {
  const steps = outcome.next.map((n) => `  - ${n}`).join("\n");
  return `[fresh-start] 中止: ${outcome.code}\n理由: ${outcome.reason}\n次の手順:\n${steps}\n`;
}

// ---- 流れ（3.2）----

const DEFAULTS = { checkMs: 10000, updateMs: 180000, lockWaitMs: 30000 };
// 起動し直した子に付ける印（確認を省く効果はない。古ければ更新せず中止する制限にだけ使う）
const RESTART_ENV = "FRESH_START_RESTARTED";

/** 既定の子の起動: 更新後の起動スクリプトを、同じ引数で子として起動し、終了コードを返す（入出力は親と同じ）。 */
function defaultRunChild({ entry, args, env }) {
  const r = spawnSync(process.execPath, [entry, ...args], { stdio: "inherit", env });
  return r.status ?? 1;
}

const STATE_TEXT = {
  unchanged: "確認した範囲では、更新前のまま変わっていません",
  "changed-usable": "更新前から変わっています。導入は残っていますが、起動できることは確認していません",
  unusable: "導入が失われています",
  unknown: "状態を確認できません",
};

/** 確認（check）の失敗を、その種類の中止にする。 */
function probeAbort(p, ctx) {
  const code = { timeout: "unknown-latest", unreachable: "unknown-latest", invalid: "unknown-current", unsupported: "unknown-form" }[p.code] ?? "unknown-form";
  const a = buildAbort(code, { ...ctx, detail: p.detail });
  // 戦略が返した理由（候補の scope・projectPath など）を、中止の理由に含める
  return p.detail ? { ...a, reason: `${a.reason}（${p.detail}）` } : a;
}

/** 理由と次の手順を直接指定した中止（固定の語 7 種のうちのひとつ）。 */
function abortWith(code, reason, next) {
  return { kind: "abort", code, reason, next };
}

/** 更新の失敗を中止にする。状態（戦略が返した state。期限切れなら unknown）と、復旧のコマンドを案内に含める。 */
function updateFailure(r, ctx, interrupted) {
  const state = interrupted ? "unknown" : r.state;
  const code = r.code === "not-effective" ? "update-not-effective" : "update-failed";
  const head = code === "update-not-effective" ? "更新しましたが、今回の実行にはまだ反映されていません" : "更新に失敗しました";
  const reason = `${head}: ${r.detail}。${STATE_TEXT[state] ?? STATE_TEXT.unknown}`;
  // 戦略が返した復旧の手順（分岐の解消・共有キャッシュの一覧など）を保持し、手動の手順と重複させずに並べる
  const manual = manualSteps(ctx.profile, ctx.strategyId);
  const fileLine = ctx.markFile ? [`要確認の印の場所: ${ctx.markFile}`] : [];
  const next = [...new Set([...(r.next ?? []), ...manual, ...fileLine])];
  return abortWith(code, reason, next);
}

/** 上限時間を過ぎた印が残っていて、確認が古いときの中止（自動の更新はしない。手動の手順と印の場所を示す）。 */
function staleMarkAbort(profile, strategyId, file, reason = "直前の更新が期限切れで終わり、要確認の印が残っています。自動の更新はしません") {
  return abortWith("update-failed", reason, [...manualSteps(profile, strategyId), `要確認の印の場所: ${file}`]);
}

/**
 * 判定・更新・起動し直しの流れ。結果（Outcome）を返す。標準エラーへの出力と終了は runFreshStart が行う。
 * @param profile 3.1 の Profile（checkMs・updateMs・lockWaitMs は省略可）
 * @param argv 元の引数（起動し直すときに、そのまま渡す）
 * @param deps 試験・注入用: base（排他と印の場所）・now・env・runChild・notify（更新の知らせ 1 行）
 * @returns {Promise<{kind: "fresh"} | {kind: "restarted", exitCode: number} | {kind: "abort", code, reason, next}>}
 */
export async function ensureFresh(profile, argv, deps = {}) {
  const pa = profileAbort(profile);
  if (pa) return pa;
  const d = { now: Date.now, env: process.env, base: join(tmpdir(), "fresh-start-state"), runChild: defaultRunChild, notify: () => {}, ...deps };
  const checkMs = profile.checkMs ?? DEFAULTS.checkMs;
  const updateMs = profile.updateMs ?? DEFAULTS.updateMs;
  const lockWaitMs = profile.lockWaitMs ?? DEFAULTS.lockWaitMs;
  const strategy = selectStrategy(profile.strategies, profile.root);
  if (!strategy) return buildAbort("unknown-form", { profile });
  const ctx = { profile, strategyId: strategy.id };
  const target = profile.root;
  mkdirSync(d.base, { recursive: true });
  // 確認（check）は、その都度の期限（checkMs）の中で行う
  // 確認。識別情報（導入の同一性。installPath ではない）を渡せば、戦略はそれで現在の導入を見つける（排他を待つ間に導入先のパスが変わっても）
  const check = (identity) => strategy.check({ root: target, deadline: d.now() + checkMs, identity });

  // 要確認の印は、確認より前に調べる（上限時間内なら中止。上限時間を過ぎていれば再チェックに進む）
  const mark = readMark({ base: d.base, target });
  const markState = decideMark(mark, d.now(), updateMs);
  if (markState === "abort") {
    return mark.state === "unreadable"
      ? abortWith("update-failed", "要確認の印が読めません。自動の更新はしません", manualSteps(profile, strategy.id))
      : abortWith("update-failed", "直前の更新が期限切れで終わりました。上限時間が過ぎてから再実行してください", ["上限時間が過ぎてから、もう一度実行してください"]);
  }

  const first = await check();
  const firstIdentity = first.ok ? first.value.identity : undefined;
  if (!first.ok) return probeAbort(first, ctx);
  if (first.value.fresh) {
    if (markState === "none") return { kind: "fresh" };
    // 上限時間を過ぎた印: 排他の中で読み直し、再チェックが最新のときだけ印を消して続行する
    const cleared = await clearMarkUnderLock({
      base: d.base, target, firstRead: mark, now: d.now(), updateMs, waitMs: lockWaitMs, staleMs: updateMs,
      recheck: async () => { const c = await check(firstIdentity); return { latest: c.ok && c.value.fresh === true }; },
    });
    if (cleared.result === "none" || cleared.result === "continue") return { kind: "fresh" };
    if (cleared.result === "lock-failed") return abortWith("update-failed", "別の更新が実行中のため、排他を取れませんでした", manualSteps(profile, strategy.id));
    if (cleared.result === "abort") return abortWith("update-failed", "直前の更新の印が別の実行で書き直されました。上限時間が過ぎてから再実行してください", ["上限時間が過ぎてから、もう一度実行してください"]);
    return abortWith("update-failed", "要確認の印が残っています。自動の更新はしません", manualSteps(profile, strategy.id));
  }

  // 古い: 上限時間を過ぎた印が残っていれば、自動の更新はせず手動の復旧を案内する
  if (markState !== "none") {
    return staleMarkAbort(profile, strategy.id, markPath(d.base, target));
  }
  // 起動し直した子がまだ古い: 更新を繰り返さず中止（確認は省いていない）
  if (d.env[RESTART_ENV] === "1") {
    return buildAbort("update-not-effective", { ...ctx, detail: "起動し直した後も、まだ古い版です" });
  }

  // 排他を取り、排他の中で確認をやり直す（他の実行がすでに更新していれば、更新せずに続ける）
  const lock = await acquireLock({ base: d.base, target, waitMs: lockWaitMs, staleMs: updateMs });
  if (!lock.ok) return abortWith("update-failed", "別の更新が実行中のため、排他を取れませんでした", manualSteps(profile, strategy.id));
  let keepLock = false;
  let updated;
  try {
    // 排他を取った直後に印を読み直す（取る間に、別の実行が期限切れで印を残したかもしれない）。
    // 印があれば判定規則を適用する: 上限時間内は中止、過ぎていれば再チェックし、最新なら印を消して続行、古ければ更新しない
    const underLock = readMark({ base: d.base, target });
    const rd = decideReread(mark, underLock, d.now(), updateMs);
    if (rd === "abort") {
      return underLock.state === "unreadable"
        ? staleMarkAbort(profile, strategy.id, markPath(d.base, target), "要確認の印が読めません。自動の更新はしません")
        : abortWith("update-failed", "直前の更新の印が別の実行で残されています。上限時間が過ぎてから再実行してください", ["上限時間が過ぎてから、もう一度実行してください"]);
    }
    if (rd === "recheck") {
      const c = await check(firstIdentity);
      if (!c.ok) return probeAbort(c, ctx);
      if (!c.value.fresh) return staleMarkAbort(profile, strategy.id, markPath(d.base, target));
      removeMark({ base: d.base, target });
      // 印を消した。最初の確認が古かったなら、古い版のまま続けず、更新後の導入先で起動し直す（通常経路と同じ処理）
      if (first.value.fresh) return { kind: "fresh" };
      updated = { restartRoot: c.value.installRoot ?? target, from: first.value.current, to: c.value.latest };
    } else {
      const again = await check(firstIdentity);
      if (!again.ok) return probeAbort(again, ctx);
      if (again.value.fresh) {
        // 最初の確認は古かったが、排他を待つ間に別の実行が更新を終えていた。読み込み済みの古い版のまま続けず、更新後の導入先で起動し直す（更新はしない）
        if (first.value.fresh) return { kind: "fresh" };
        updated = { restartRoot: again.value.installRoot ?? target, from: first.value.current, to: again.value.latest };
      } else {
        const updateDeadline = d.now() + updateMs;
        const r = await strategy.update({ root: target, latest: again.value.latest, plan: again.value.plan, deadline: updateDeadline, entry: profile.entry });
        if (!r.ok) {
          // 期限切れ・強制終了（interrupted）で終わった更新は、状態を確定せず、排他を解放せず要確認の印に変える
          const interrupted = r.interrupted === true || d.now() >= updateDeadline;
          if (interrupted) {
            leaveMark({ base: d.base, target, timedOutAt: d.now() });
            keepLock = true;
          }
          return updateFailure(r, { ...ctx, markFile: interrupted ? markPath(d.base, target) : null }, interrupted);
        }
        updated = { restartRoot: r.restartRoot, from: again.value.current, to: again.value.latest };
      }
    }
  } finally {
    if (!keepLock) lock.release();
  }

  // 更新後の起動スクリプトがあるか
  const entry = join(updated.restartRoot, profile.entry);
  if (!existsSync(entry)) return buildAbort("restart-unavailable", ctx);
  d.notify(`${profile.name} を更新しました（${updated.from} → ${updated.to}）。更新後の版で続けます。`);
  // 戦略が持つ案内（導入の形に固有の注意）は、戦略の側で書く。ここでは出すだけ
  if (typeof strategy.afterUpdateNotice === "string" && strategy.afterUpdateNotice !== "") d.notify(strategy.afterUpdateNotice);
  // 更新後の起動スクリプトを、元の引数のまま子として起動する（起動し直しの印つき）
  const exitCode = await d.runChild({ entry, args: argv, env: { ...d.env, [RESTART_ENV]: "1" } });
  return { kind: "restarted", exitCode };
}

/**
 * 流れを実行し、結果を標準エラーに出す。中止のときは固定の形の案内を出し、終了コード 1 を返す。
 * 子を起動した場合は子の終了コードを返し、それ以外（最新・続行）は 0 を返す。process.exit は呼ばない。
 * @param deps ensureFresh の deps に加え、stderr（書き出し先。既定は標準エラー）
 */
export async function runFreshStart(profile, argv, deps = {}) {
  const stderr = deps.stderr ?? ((s) => process.stderr.write(s));
  const notify = deps.notify ?? ((line) => stderr(`${line}\n`));
  const out = await ensureFresh(profile, argv, { ...deps, notify });
  if (out.kind === "abort") {
    stderr(formatAbort(out));
    return ABORT_EXIT_CODE;
  }
  if (out.kind === "restarted") return out.exitCode;
  return 0;
}
