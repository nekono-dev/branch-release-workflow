// 最新化の流れの中核（汎用部品）。Node 標準モジュールのみ。製品名・固有のパス・固有の文言を持たない。
// このファイルは 3.1 の範囲（プロファイルの検査・戦略の選択・中止の案内の組み立て）を持つ。
// 流れ本体（ensureFresh・runFreshStart: 判定→更新→起動し直し）は 3.2 で、同じファイルに足す。
//
// 中止の出力（標準エラー・終了コード 1）は次の固定の形:
//   [fresh-start] 中止: <AbortCode>
//   理由: <reason>
//   次の手順:
//     - <next の各行>
// 案内の固有部分（手動の更新の手順・起動スクリプトの場所・製品の名前）はプロファイルから受け取る。
// 確認（戦略の check・update）を行う前に、プロファイルの必須項目を検査し、欠けていれば中止する。

/** 中止の理由の語（7 種）。 */
export const ABORT_CODES = [
  "invalid-profile", "unknown-form", "unknown-current", "unknown-latest",
  "update-failed", "update-not-effective", "restart-unavailable",
];

/** 中止のときの終了コード（すべて 1）。 */
export const ABORT_EXIT_CODE = 1;

const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;
const isFunction = (v) => typeof v === "function";

// 必須項目: 表示名・導入先・起動スクリプト・手動更新の手順。欠けた項目名は、この名前で示す
const REQUIRED = [
  ["name", isNonEmptyString],
  ["root", isNonEmptyString],
  ["entry", isNonEmptyString],
  ["manualUpdate", isFunction],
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

// 中止の語ごとの理由と次の手順（製品名は持たない。固有の部分は ctx（プロファイルなど）から組み立てる）
const ABORT_TEXT = {
  "invalid-profile": (c) => ({
    reason: `プロファイルの必須項目が足りません: ${c.missing.join(", ")}`,
    next: [`宣言（プロファイル）に ${c.missing.join(", ")} を設定してください`],
  }),
  "unknown-form": () => ({
    reason: "この導入の形を判定できません（どの戦略にも合わないか、複数に合います）",
    next: ["対応している導入の形（Claude プラグイン・git の clone）かを確かめ、手動で更新してください"],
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
