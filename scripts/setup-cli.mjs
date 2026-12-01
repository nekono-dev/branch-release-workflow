// 導入（フックの登録と宣言の移行）と状態の表示の CLI（brw-prune 2.3）: `brw setup`・`brw setup --migrate`。
// 実処理は hook-install（登録）・hook-diagnose（稼働の診断）に任せる。ここでは宣言の移行、結果の表示、終了コードを扱う。
// 終了コード: 0 完了・問題なし、1 誤り・設定のずれ・衝突（直す必要がある）、2 使い方の誤り。
// GitHub へは通信しない。
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_REL, LEGACY_CONFIG_REL, loadConfig, repoRoot, validateConfig } from "./lib.mjs";
import { checkClaudeHooks, installCodexHooks } from "./hook-install.mjs";
import { diagnoseHooks } from "./hook-diagnose.mjs";
import { renderMessage } from "./guidance.mjs";

const BRW_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// --keep-confirm で明示的に確認を求める項目（移行時に autoApprove を false にする）
const KEEP_CONFIRM = { push: ["push"], pullRequest: ["pullRequest"], all: ["push", "pullRequest"] };
const USAGE = "使い方: brw setup | brw setup --migrate [--keep-confirm push|pullRequest|all]";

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

/** 引数を読む。誤りは error を返す。 */
export function parseSetupArgs(args) {
  const o = { migrate: false, keepConfirm: undefined };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--migrate") {
      o.migrate = true;
    } else if (a === "--keep-confirm") {
      const v = args[++i];
      if (typeof v !== "string" || !Object.hasOwn(KEEP_CONFIRM, v)) return { error: true };
      o.keepConfirm = v;
    } else return { error: true };
  }
  if (o.keepConfirm !== undefined && !o.migrate) return { error: true };
  return o;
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

// ---- 移行 ----

const show = (v) => (v === undefined ? "未指定" : JSON.stringify(v));

/**
 * 旧パスの宣言の移行計画を作る（書き込みはしない）。
 * 明示の制限（false など）は保つ。未指定の確認省略は新しい既定値（有効）になるため、変更点として示す。
 */
export function migrationOf(root, keepConfirm) {
  const legacyPath = join(root, LEGACY_CONFIG_REL);
  const newPath = join(root, CONFIG_REL);
  if (!existsSync(legacyPath)) return { status: "none" };
  let raw;
  try {
    raw = JSON.parse(readFileSync(legacyPath, "utf8"));
  } catch (e) {
    return { status: "invalid", error: `${LEGACY_CONFIG_REL} の JSON が不正です: ${e.message}` };
  }
  const errors = validateConfig(raw);
  if (errors.length) return { status: "invalid", error: `${LEGACY_CONFIG_REL} が不正です: ${errors.join("、")}` };
  if (existsSync(newPath)) {
    let cur;
    try { cur = JSON.parse(readFileSync(newPath, "utf8")); } catch { cur = undefined; }
    return { status: JSON.stringify(cur) === JSON.stringify(raw) ? "identical" : "conflict" };
  }
  const keys = keepConfirm ? KEEP_CONFIRM[keepConfirm] : [];
  const next = structuredClone(raw);
  if (keys.length) next.autoApprove = { ...(raw.autoApprove ?? {}), ...Object.fromEntries(keys.map((k) => [k, false])) };
  const changes = [`宣言の場所: ${LEGACY_CONFIG_REL} → ${CONFIG_REL}`];
  const notes = [];
  for (const k of ["push", "pullRequest"]) {
    const before = raw.autoApprove?.[k];
    const after = keys.includes(k) ? false : before;
    if (after !== before) changes.push(`autoApprove.${k}: ${show(before)} → ${show(after)}（確認を求める）`);
    if (after === undefined) notes.push(`autoApprove.${k} は未指定のままです。新しい既定値では確認を省きます（旧版は確認を求めていました）。従来どおり確認を求めるなら --keep-confirm ${k === "push" ? "push" : "pullRequest"} を指定してください。`);
  }
  return { status: "ready", legacyPath, newPath, text: `${JSON.stringify(next, null, 2)}\n`, changes, notes };
}

function runMigrate(d, root, o) {
  const m = migrationOf(root, o.keepConfirm);
  switch (m.status) {
    case "none": d.io.out("旧パスの宣言はありません。移行は不要です。"); return 0;
    case "invalid": d.io.err(renderMessage(m.error)); return 1;
    case "identical":
      d.io.out(`${CONFIG_REL} が旧パスの宣言と同じ内容で既にあります。旧パス ${LEGACY_CONFIG_REL} は参照されないため、不要なら git rm で削除してください。`);
      return 0;
    case "conflict":
      d.io.err(renderMessage(`${CONFIG_REL} と ${LEGACY_CONFIG_REL} の内容が違うため、移行を止めました（上書きしません）。\nどちらを使うか決めて、片方を直してください。`));
      return 1;
    default: break;
  }
  d.io.out("移行の差分（書き込む前の内容）:");
  for (const c of m.changes) d.io.out(`  - ${c}`);
  for (const n of m.notes) d.io.out(`  注意: ${n}`);
  try {
    writeFileSync(m.newPath, m.text, { flag: "wx" });
  } catch (e) {
    d.io.err(renderMessage(e.code === "EEXIST" ? `${CONFIG_REL} が既にあるため上書きしません。` : `${CONFIG_REL} を書けません: ${e.message}`));
    return 1;
  }
  d.io.out(`作成しました: ${CONFIG_REL}（旧パス ${LEGACY_CONFIG_REL} は残しています。内容を確認して commit したあと、旧パスを git rm してください）。`);
  d.io.out("注意: 新しい宣言は commit するまで CI やほかの clone からは見えません。");
  return 0;
}

// ---- 入口 ----

/** `brw setup` を実行する。終了コードを返す。 */
export async function runSetup(args = [], deps = {}) {
  const d = norm(deps);
  const o = parseSetupArgs(args);
  if (o.error) return usage(d.io, USAGE);
  const root = repoRoot(d.cwd);
  if (!root) return usage(d.io, "git リポジトリ内で実行してください。");
  if (o.migrate) return runMigrate(d, root, o);

  const loaded = loadConfig(root);
  if (loaded.error) {
    d.io.err(renderMessage(loaded.error));
    return 1;
  }
  if (!loaded.config) {
    d.io.err(renderMessage(`宣言ファイル ${CONFIG_REL} がありません。\n先に宣言を作って commit してください。`, `git add ${CONFIG_REL}`));
    return 1;
  }
  if (loaded.legacy) d.io.out(`注意: 旧パス ${LEGACY_CONFIG_REL} の宣言を使っています。新しいパスへの移行は brw setup --migrate で行えます（変更点を表示してから書き込みます）。`);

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
