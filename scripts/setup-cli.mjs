// 導入・検査・旧配置の片付けをつなぐ `brw setup` / `brw check` の CLI。
// 初回 setup は BRW 取得物を準備するため Git clone を行う（GitHub API は呼ばない）。
// 終了コード: 0 完了・問題なし、1 誤り・設定のずれ・衝突（直す必要がある）、2 使い方の誤り。
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_REL, LEGACY_CONFIG_REL, LEGACY_REASON, legacyOnlyDeclaration, loadConfig, repoRoot } from "./lib.mjs";
import { checkClaudeHooks } from "./hook-install.mjs";
import { diagnoseHooks } from "./hook-diagnose.mjs";
import { renderMessage } from "./guidance.mjs";
import { BRW_RUN } from "./brw-cmd.mjs";
import { installRepo, InstallRepoError } from "./install-repo.mjs";
import { checkInstall } from "./install-check.mjs";
import { cleanLegacy, isBrokenOwnedLauncher } from "./legacy-clean.mjs";

const BRW_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 導入・片付けの引数は parseSetupArgs で検証する。宣言移行（--migrate・--keep-confirm）は削除済み。
const USAGE = "使い方: brw setup [--skills-dir <dir> | --clean-legacy [--yes]]";

const consoleIo = { out: (s) => console.log(s), err: (s) => console.error(s) };

const norm = (deps = {}) => ({
  cwd: deps.cwd ?? process.cwd(),
  io: deps.io ?? consoleIo,
  pluginRoot: deps.pluginRoot ?? BRW_ROOT,
  codexHome: deps.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"),
  home: deps.home ?? homedir(),
  diagnose: deps.diagnose ?? diagnoseHooks,
  install: deps.install ?? installRepo,
  check: deps.check ?? checkInstall,
  clean: deps.clean ?? cleanLegacy,
});

const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const usage = (io, msg) => {
  io.err(msg);
  return 2;
};

/** setup の引数を読む。 */
export function parseSetupArgs(args) {
  if (args.length === 0) return { mode: "install" };
  if (args[0] === "--skills-dir" && args.length === 2 && args[1] && !args[1].startsWith("--")) return { mode: "install", skillsDir: args[1] };
  if (args[0] === "--clean-legacy" && (args.length === 1 || (args.length === 2 && args[1] === "--yes"))) return { mode: "clean", approved: args.includes("--yes") };
  return { error: true };
}

// ---- 入口 ----

/** `brw setup` を実行する。終了コードを返す。 */
export async function runSetup(args = [], deps = {}) {
  const d = norm(deps);
  const o = parseSetupArgs(args);
  if (o.error) return usage(d.io, USAGE);
  const root = repoRoot(d.cwd);
  if (!root) return usage(d.io, "git リポジトリ内で実行してください。");

  if (o.mode === "clean") {
    const result = d.clean({ home: d.home, approved: o.approved });
    if (result.kept.length === 0 && result.removed.length === 0) d.io.out("旧配置は見つかりませんでした。");
    for (const item of [...result.removed.map((path) => ({ path, removed: true })), ...result.kept.map((item) => ({ ...item, removed: false }))]) {
      const reasonLabel = o.approved ? "残件理由" : "検出理由";
      d.io.out(`${item.removed ? "撤去しました" : "検出しました"}: ${item.path}${item.reason ? `（${reasonLabel}: ${item.reason}）` : ""}`);
      if (!item.removed && isBrokenOwnedLauncher(item)) d.io.out(`撤去する場合は承認後に ${BRW_RUN} setup --clean-legacy --yes を実行してください。`);
    }
    if (!o.approved && result.kept.some((item) => item.brwOwned && !item.reason)) {
      d.io.out("削除には利用者の明示承認が必要です。確認後に brw setup --clean-legacy --yes を実行してください。");
    } else if (!o.approved && result.kept.length > 0) {
      d.io.out("承認なしでは削除しません。BRW の所有物と確認できない項目は保全してください。");
    }
    return o.approved && result.kept.length > 0 ? 1 : 0;
  }

  // 旧パスだけの宣言は認識しない。移し方は brw check が示す（brw-core-slim 6.2）。導入は行わない
  if (legacyOnlyDeclaration(root)) {
    d.io.out(renderMessage(`注意: 旧パス ${LEGACY_CONFIG_REL} の宣言だけがあります。旧パスは認識しないため、導入は行いません。\n${LEGACY_REASON}`, `${BRW_RUN} check`));
    return 1;
  }
  const loaded = loadConfig(root);
  if (loaded.error) {
    d.io.err(renderMessage(loaded.error));
    return 1;
  }
  if (!loaded.config) {
    d.io.err(renderMessage(`宣言ファイル ${CONFIG_REL} がありません。\n先に宣言を作って commit してください。`, `git add ${CONFIG_REL}`));
    return 1;
  }

  let installed;
  try {
    installed = await d.install({ repoDir: root, ...(o.skillsDir ? { skillsDir: o.skillsDir } : {}), featuresText: readText(join(d.codexHome, "config.toml")) ?? "" });
  } catch (error) {
    if (error instanceof InstallRepoError || Array.isArray(error?.written)) {
      d.io.err(`導入に失敗しました。既に書き込んだファイル: ${error.written.length ? error.written.join(", ") : "なし"}`);
      d.io.err(renderMessage(error.message));
    } else d.io.err(renderMessage(error?.message ?? String(error)));
    return 1;
  }
  for (const path of installed.written) d.io.out(`書き込みました: ${path}`);
  const trustNote = installed.hooks === "untrusted"
    ? "Codex で /hooks を開き、BRW のフックを確認して信頼してください。信頼状態は setup から変更しません"
    : "信頼状態は setup から変更しません。未承認なら Codex で /hooks を開き、BRW のフックを確認して信頼してください";
  d.io.out(`Codex hooks: ${installed.hooks}（${trustNote}）`);
  for (const note of installed.notes) d.io.out(note);

  const claude = checkClaudeHooks(d.pluginRoot);
  if (claude.status === "registered") d.io.out("Claude hooks: registered（プラグインの登録を確認）");
  else {
    d.io.err(renderMessage(`Claude hooks: ${claude.status} [${claude.reasonCode}]${claude.missing?.length ? `（不足: ${claude.missing.join(", ")}）` : ""}。`, "claude plugin update branch-release-workflow@nekono-dev"));
    return 1;
  }
  const failed = installed.hooks === "conflict" || installed.hooks === "unsupported";
  d.io.out(failed ? "導入物を配置しましたが、Codex hook は登録されていません。上の案内を確認してください。" : "導入を完了しました。");
  return failed ? 1 : 0;
}

/**
 * brw check の追加節（フックの稼働の表示）。リポジトリ内では 0、リポジトリ外では使い方の誤りとして 2 を返す。
 * フックは経路ごとの状態と限界を表示し、終了コードには含めない（導入の誤りは brw setup で扱う）。
 */
export async function runStateCheck(cwd, deps = {}) {
  const d = norm({ ...deps, cwd });
  const root = repoRoot(d.cwd);
  if (!root) return usage(d.io, "git リポジトリ内で実行してください。");
  const install = d.check({ repoDir: root, home: d.home });
  for (const finding of install.findings) {
    d.io.out(`${finding.file ? `${finding.file}: ` : ""}${finding.message}\n修正: ${finding.fix}`);
  }
  const dx = d.diagnose({ pluginRoot: d.pluginRoot, codexRepoDir: root, featuresText: readText(join(d.codexHome, "config.toml")) ?? "", codexTrust: "unknown", env: {} });
  d.io.out("フック（経路ごと。クラウドは管理対象フックが前提のため非対応）:");
  for (const r of dx.routes) {
    d.io.out(`  ${r.host} ${r.environment === "local" ? "ローカル" : "クラウド"} ${r.event}: ${r.status}${r.reasonCode ? ` [${r.reasonCode}]` : ""}（${r.reason ?? ""}）`);
  }
  d.io.out("フックの対応範囲の限界:");
  for (const l of dx.limits) d.io.out(`  - [${l.id}] ${l.text}`);
  return 0;
}
