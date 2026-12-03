// BRW 固有の差を与える接着（scripts/fresh-start/ の汎用部品を BRW で使う）。
// 与える差: 表示名・導入先（この実行中のスクリプトの実体から求める）・起動スクリプト・手動更新の手順・戦略（git の clone・Claude プラグイン）。
// 判定・更新・起動し直しの流れは汎用部品（ensureFresh）に任せる。BRW の名前は、このファイル（scripts/fresh-start/ の外）にだけ置く。
import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ABORT_EXIT_CODE, ensureFresh, formatAbort } from "./fresh-start/core.mjs";
import { gitStrategy } from "./fresh-start/strategy-git.mjs";
import { claudePluginStrategy } from "./fresh-start/strategy-claude-plugin.mjs";
import { runtimeStatus } from "./runtime-state.mjs";

/** Claude プラグインの導入の識別子（<プラグイン>@<マーケットプレイス>）。手動更新の手順に使う。 */
export const BRW_PLUGIN = "branch-release-workflow@nekono-dev";
/** 起動スクリプト（導入先からの相対パス）。更新後にこれを起動し直す。 */
export const BRW_ENTRY = "scripts/brw.mjs";

/**
 * BRW の導入先: この実行中のスクリプト（scripts/brw-fresh.mjs）の実体（realpath）の親の親（リポジトリの最上位）。
 * 導入先が Claude プラグインのキャッシュのときも、git の clone のときも、同じ式で求まる。
 */
export function brwRoot() {
  return dirname(dirname(realpathSync(fileURLToPath(import.meta.url))));
}

// シェルの引数として安全な文字だけなら引用しない。それ以外は単一引用符で囲み、内部の単一引用符は '\'' に置換する（strategy-claude-plugin.mjs の規則と同じ）
const SHELL_SAFE = /^[A-Za-z0-9_/.@:=+,-]+$/;
export function shellQuote(v) {
  return SHELL_SAFE.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`;
}

/**
 * 手動更新の手順（中止の案内に出す）。導入の形（戦略の id）ごとに BRW の手順を示す。
 * 形が分からないとき（unknown-form など。空の id）は、両方の手順を示す。導入先のパスはシェル用に引用する。
 */
export function brwManualUpdate(root) {
  const plugin = `claude plugin update ${BRW_PLUGIN}`;
  const clone = `git -C ${shellQuote(root)} pull --ff-only`;
  return (strategyId) => {
    if (strategyId === "claude-plugin") return [`手動で更新する場合: ${plugin}`];
    if (strategyId === "git") return [`手動で更新する場合: ${clone}`];
    return [`手動で更新する場合（Claude プラグイン）: ${plugin}`, `手動で更新する場合（git の clone）: ${clone}`];
  };
}

/** BRW のプロファイル（汎用部品に渡す差）。戦略は git の clone・Claude プラグインの順。 */
export function brwProfile(root = brwRoot()) {
  const target = resolve(root);
  const managedRuntime = basename(target) === "runtime"
    && basename(dirname(target)) === ".brw"
    && basename(dirname(dirname(target))) === ".worktree";
  const inspectRuntime = `git -C ${shellQuote(target)} status --short`;
  // 取得物では、既存の更新手順に入る前と、排他中の再検査で未コミットの変更を検出する。
  const strategy = managedRuntime ? {
    ...gitStrategy,
    async check(ctx) {
      const state = runtimeStatus(ctx.root, Math.max(1, ctx.deadline - Date.now()));
      if (!state.ok) return { ok: false, code: "invalid", detail: `BRW の取得物の状態を確認できません: ${state.reason}` };
      if (state.dirty) return {
        ok: false,
        code: "invalid",
        detail: "BRW の取得物に未コミットの変更があります。変更を保管するには取得物ディレクトリごと別の場所へ退避し、導入先の入口から再実行してください",
      };
      return gitStrategy.check(ctx);
    },
  } : gitStrategy;
  const manualUpdate = brwManualUpdate(root);
  return {
    name: "BRW",
    root,
    entry: BRW_ENTRY,
    manualUpdate: (id) => (managedRuntime && id === "git" ? [`取得物の状態を確認: ${inspectRuntime}`] : manualUpdate(id)),
    strategies: [strategy, claudePluginStrategy],
  };
}

/**
 * 最新化の流れを、与えたプロファイルで実行する。
 * 戻り値: proceed（続けてよいか）と exitCode（続けないときの終了コード）。
 * 中止は案内を stderr に出して 1 を返す。起動し直した後は、その子の終了コードを返す（続けない）。
 */
export async function freshStartFor(profile, argv, deps = {}) {
  const stderr = deps.stderr ?? ((s) => process.stderr.write(s));
  const notify = deps.notify ?? ((line) => stderr(`${line}\n`));
  const out = await ensureFresh(profile, argv, { ...deps, notify });
  if (out.kind === "abort") {
    stderr(formatAbort(out));
    return { proceed: false, exitCode: ABORT_EXIT_CODE };
  }
  if (out.kind === "restarted") return { proceed: false, exitCode: out.exitCode };
  return { proceed: true, exitCode: 0 };
}

/** BRW の既定の導入先で最新化の流れを実行する（brw.mjs の呼び出し位置から使う。6.3）。 */
export function freshStart(argv, deps = {}) {
  return freshStartFor(brwProfile(), argv, deps);
}
