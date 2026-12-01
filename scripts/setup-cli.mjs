// 導入（フックの登録）と状態の表示の CLI（brw-prune 2.3）: `brw setup`。
// 実処理は hook-install（登録）・hook-diagnose（稼働の診断）に任せる。ここでは結果の表示と終了コードを扱う。
// 終了コード: 0 完了・問題なし、1 誤り・設定のずれ・衝突（直す必要がある）、2 使い方の誤り。
// GitHub へは通信しない。
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_REL, LEGACY_CONFIG_REL, LEGACY_REASON, legacyOnlyDeclaration, loadConfig, repoRoot } from "./lib.mjs";
import { checkClaudeHooks, installCodexHooks } from "./hook-install.mjs";
import { diagnoseHooks } from "./hook-diagnose.mjs";
import { renderMessage } from "./guidance.mjs";
import { BRW_RUN } from "./brw-cmd.mjs";

const BRW_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 引数は取らない。移行（--migrate・--keep-confirm）は削除した（brw-core-slim U2）
const USAGE = "使い方: brw setup";

const consoleIo = { out: (s) => console.log(s), err: (s) => console.error(s) };

const norm = (deps = {}) => ({
  cwd: deps.cwd ?? process.cwd(),
  io: deps.io ?? consoleIo,
  pluginRoot: deps.pluginRoot ?? BRW_ROOT,
  codexHome: deps.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"),
  diagnose: deps.diagnose ?? diagnoseHooks,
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

/** 引数を読む。引数は無い（`brw setup` だけ）。ある場合は誤りを error で返す。 */
export function parseSetupArgs(args) {
  return args.length === 0 ? {} : { error: true };
}

// ---- フック ----

/** 導入（Codex のプロジェクト設定への登録）と Claude の登録の検査を行い、終了コードを返す。 */
function installHooks(d, root) {
  let codex;
  try {
    const launcherPath = realpathSync(join(d.pluginRoot, "scripts", "agent-hooks.mjs"));
    codex = installCodexHooks({ repoDir: root, launcherPath, featuresText: readText(join(d.codexHome, "config.toml")) ?? "" });
  } catch (e) {
    d.io.err(renderMessage(`Codex のフックを登録できませんでした: ${e.message}`));
    return 1;
  }
  const claude = checkClaudeHooks(d.pluginRoot);
  let code = 0;
  if (codex.status === "registered") d.io.out("Codex hooks: registered（変更なし）");
  else if (codex.status === "untrusted") d.io.out(`Codex hooks: untrusted（登録しました。Codex で /hooks を開き、BRW のフックを確認して信頼してください。信頼するまで読み込まれません）`);
  else {
    code = 1;
    // 補足は 1 行（衝突の最初の 1 件）。残りの詳細は brw check で確かめる（要件 3.6）
    const conflict = (codex.conflicts ?? []).map((c) => `  衝突: ${JSON.stringify(c)}`);
    d.io.err(renderMessage([`Codex hooks: ${codex.status} [${codex.reasonCode}]: ${codex.reason ?? ""}`, ...conflict].join("\n")));
  }
  if (claude.status === "registered") d.io.out("Claude hooks: registered（プラグインの登録を確認）");
  else {
    code = 1;
    d.io.err(renderMessage(`Claude hooks: ${claude.status} [${claude.reasonCode}]${claude.missing?.length ? `（不足: ${claude.missing.join(", ")}）` : ""}。`, "claude plugin update branch-release-workflow@nekono-dev"));
  }
  return code;
}

// ---- 入口 ----

/** `brw setup` を実行する。終了コードを返す。 */
export async function runSetup(args = [], deps = {}) {
  const d = norm(deps);
  const o = parseSetupArgs(args);
  if (o.error) return usage(d.io, USAGE);
  const root = repoRoot(d.cwd);
  if (!root) return usage(d.io, "git リポジトリ内で実行してください。");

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

  const code = installHooks(d, root);
  if (code === 0) d.io.out("導入を完了しました。");
  else d.io.out("導入を完了できませんでした（上の理由を解消してから再実行してください）。");
  return code;
}

/**
 * brw check の追加節（フックの稼働の表示）。リポジトリ内では 0、リポジトリ外では使い方の誤りとして 2 を返す。
 * フックは経路ごとの状態と限界を表示し、終了コードには含めない（導入の誤りは brw setup で扱う）。
 */
export async function runStateCheck(cwd, deps = {}) {
  const d = norm({ ...deps, cwd });
  const root = repoRoot(d.cwd);
  if (!root) return usage(d.io, "git リポジトリ内で実行してください。");
  const dx = d.diagnose({ pluginRoot: d.pluginRoot, codexRepoDir: root, featuresText: readText(join(d.codexHome, "config.toml")) ?? "", codexTrust: "unknown", env: {} });
  d.io.out("フック（経路ごと。クラウドは管理対象フックが前提のため非対応）:");
  for (const r of dx.routes) {
    d.io.out(`  ${r.host} ${r.environment === "local" ? "ローカル" : "クラウド"} ${r.event}: ${r.status}${r.reasonCode ? ` [${r.reasonCode}]` : ""}（${r.reason ?? ""}）`);
  }
  d.io.out("フックの対応範囲の限界:");
  for (const l of dx.limits) d.io.out(`  - [${l.id}] ${l.text}`);
  return 0;
}
