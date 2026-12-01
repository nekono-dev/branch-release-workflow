#!/usr/bin/env node
// branch-release-workflow の CLI。サブコマンド:
//   create <名前> [--base b] [--carry]   作業ブランチ（と worktree）を命名規則に従って作成（--carry は追跡済みの未コミットの変更も新しい worktree へ移す）
//   finish [ブランチ] [--base b]  切り出し元へ取り込まれた（保護ブランチへの PR がある）作業ブランチの worktree を片付ける（1 件ずつ）
//   pr --completion <申告> --verification <要約> [--title <タイトル>] [--body-file <ファイル>] [--failed] [--target <取り込み先>]
//                              PR 作成の入口。作業外の変更の別コミット・準備・計画・公開・片付け（宣言で有効なとき）を順に行う
//   pr --template              PR 本文の雛形（本文置き場のファイル）と記入指示を出す。本文は、書き手が記入する
//   pr --dry-run [--work <id>] 公開の計画を作って保存し、表示する（push・PR は行わない）。承認は pr --confirmed --work <id> を利用者が端末で実行する
//   resume <ブランチ>          作業ブランチの続きを始める（無ければリモートかローカルのブランチから worktree を作る）
//   resume                     再開できる作業ブランチの一覧を表示する（ネットワークは使わない）
//   work start                 変更作業を始め、作業 ID を 1 つ出力する（調査だけの依頼では使わない）
//   work list                  この worktree の作業の一覧（作業 ID・ブランチ・作成時刻・完了の申告の有無）を出す。作業 ID は自動で選ばない
//   work resume --work <id>    中断した作業を明示して再開する（作業 ID を 1 つ出力する）
//   work restrict --work <id> --no-push|--no-pr   作業で push・PR 作成を禁止する（追加のみ。外せない）
//   work ready --work <id> --completion <申告> --verification <要約> [--failed] [--target <取り込み先>]   完了を申告して公開の準備を確定する
//   work pause --work <id> --reason <理由>   作業の次の公開を保留する（再開は work resume）
//   pr-merge <PR 番号>         取り込み先が恒常的な分岐元の PR を、利用者の端末で確認してから squash でマージする（エージェントからは実行できない）。終了コード: 0 マージ済み、1 実行せず・失敗、2 使い方
//   check [--branches-only]    宣言・workflow の整合検査を出す。続けてフックの稼働を経路ごとに表示する（--branches-only は宣言と分岐の整合だけを見る）
//                              終了コード: 0 問題なし、1 宣言・整合の誤り（フックの状態は終了コードに含めない）
//   setup                      導入: フックを登録する（引数は取らない）
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_REL, configRel, branchBase, checkName, classifyBranch, configCommitted, currentBranch, git, legacyOnlyDeclaration, LEGACY_CONCLUSION, LEGACY_MOVE_COMMAND, LEGACY_REASON, loadConfig, matchesAny, repoRoot, scanWorkflows, undeclaredCiBranches, worktrees } from "./lib.mjs";
import { remainderGuidanceForCwd } from "./agent-hooks.mjs";
import { decide } from "./decide.mjs";
import { mainWorktreeOf, visible } from "./work-remainder.mjs";
import { readRecords } from "./resume-record.mjs";
import { carryChanges } from "./carry.mjs";
import { finishBlocker, recordedState, removeBranch } from "./cleanup.mjs";
import { removeWorkRecordAt } from "./publish.mjs";
import { installWorktreeHooks } from "./hook-install.mjs";
import { runWork } from "./publish-cli.mjs";
import { runPrMerge } from "./pr-merge.mjs";
import { runPr } from "./pr-flow.mjs";
import { runSetup, runStateCheck } from "./setup-cli.mjs";
import { ignoreStatus, ignoreWarning, legacyMoveGuidance, placementOf, placementRoot, placementZone } from "./placement.mjs";
import { freshStart } from "./brw-fresh.mjs";
import { render, renderMessage } from "./guidance.mjs";
import { BRW_RUN } from "./brw-cmd.mjs";

// ---- 各サブコマンド -------------------------------------------------------------

// 共通判定（classifyBranch）の分類の表示名。判定の理由に使う
const CLASS_LABEL = { protected: "保護ブランチ", base: "恒常的な分岐元", undeclared: "宣言外のブランチ", development: "開発ブランチ" };

function need(root) {
  const { config, error } = loadConfig(root);
  if (error) fail(error);
  if (!config) fail(`宣言ファイル ${CONFIG_REL} がありません。スキルの assets/config.example.json を元に作成してください。`);
  return config;
}

// 拒否・停止の出力（brw-core-slim 2.2）。使い方の誤り（終了コード 2）は従来の 1 行のまま。
// それ以外は共通の render の 3 行にする: 結論は msg の 1 行目、補足は 2 行目（あれば）だけ、次に実行は next（無ければ brw check）。
// 回復手順の詳細は、利用者が brw check などで確かめる（要件 3.6）
function fail(msg, code = 1, next = null) {
  if (code === 2) {
    console.error(`エラー: ${msg}`);
    process.exit(code);
  }
  const [line, ...rest] = String(msg).split("\n").map((l) => l.trim()).filter((l) => l !== "");
  console.error(render({ line: line ?? "操作を止めました", command: next ?? `${BRW_RUN} check`, reason: rest[0] }));
  process.exit(code);
}

// 旧パスだけの宣言では、書き込みを行う前に止める（brw-core-slim 6.2・要件 5.6）。何も作らず、check の 1 件（移す手順）を示して終了コード 1 にする
function refuseLegacyOnly(root) {
  if (legacyOnlyDeclaration(root)) fail(`${LEGACY_CONCLUSION}\n${LEGACY_REASON}`, 1, `${BRW_RUN} check`);
}

// 作業ブランチ名の接頭辞（workBranches の最初の "xxx/*" 形式）
function branchPrefix(config) {
  const g = config.workBranches.find((w) => /\/\*+$/.test(w));
  return g ? g.replace(/\*+$/, "") : null;
}

// 作成の途中で失敗したときの後始末。作りかけの worktree とブランチを消す（無いものは無視する）
// 消すのは、このブランチ用に登録された worktree だけ（ブランチは作成前に存在しないと確かめてある。既存のほかの worktree には触れない）
function cleanupCreated(main, wt, branch) {
  if (worktrees(main).some((w) => w.path === wt && w.branch === branch)) git(main, "worktree", "remove", "--force", wt);
  git(main, "branch", "-D", branch);
}

// worktree を作った後の失敗の巻き戻し。宣言ファイルを worktree へ移していれば、先に元の場所へ戻す。
// 戻せたときだけ worktree とブランチを消す（未追跡の宣言ファイルを失わない）。戻せないときは worktree を残して手順を示す。常に終了する
function rollbackCreate({ root, main, wt, branch, rel, moved, why }) {
  if (moved) {
    try {
      // 元の場所に別のファイルができていれば上書きしない（失わないよう、worktree を残して手動の復旧を案内する）
      if (existsSync(join(root, rel))) throw new Error(`${join(root, rel)} に別のファイルが既にあります`);
      renameSync(join(wt, rel), join(root, rel));
    } catch (error) {
      fail(`${why}。さらに宣言ファイルを元の場所へ戻せなかったため、worktree は削除していません。\n  ${join(wt, rel)} を ${join(root, rel)} へ手で戻してから、\`git worktree remove --force ${wt}\` と \`git branch -D ${branch}\` で片付け、もう一度 brw create を実行してください。（${error.message}）`);
    }
  }
  cleanupCreated(main, wt, branch);
  fail(`${why}。作成した worktree とブランチは残していません。原因を直して、もう一度 brw create を実行してください。`);
}

// --carry: 元の作業ツリーの追跡済みの未コミットの変更を新しい worktree へ移し、結果を表示する。失敗は巻き戻す（元は変わらない）
function carryInto({ root, main, wt, branch, start, rel, moved }) {
  const startOid = git(root, "rev-parse", "--verify", "--quiet", `${start}^{commit}`);
  let r;
  try {
    r = startOid ? carryChanges({ source: root, worktree: wt, startOid, branch, exclude: moved ? [rel] : [] }) : { kind: "failed", reason: "開始点のコミットを確認できません。" };
  } catch (error) {
    r = { kind: "failed", reason: `変更を移す処理で例外が起きました: ${error.message}` };
  }
  if (r.kind === "failed") rollbackCreate({ root, main, wt, branch, rel, moved, why: `変更を移せませんでした: ${r.reason}（元の作業ツリーは変更していません）` });
  const list = (items) => items.map((f) => `    - ${f}`).join("\n");
  if (r.kind === "none") console.log("移す未コミットの変更（追跡済みのファイル）はありませんでした。");
  else {
    console.log(`未コミットの変更を新しい worktree へ移しました（${r.files.length} 件）。ステージ済みの変更はステージ済みのまま移ります。`);
    if (r.kind === "keptBoth")
      console.log(`注意: 元の作業ツリーで内容が変わっていた次のファイルは、元から取り除いていません（元にも残っています）:\n${list(r.kept)}\n取り除いたファイル:\n${list(r.removed)}`);
    console.log(`移した内容は、次のコマンドで再び取り出せます（作業を確認した後、brw finish が参照を削除します）: git stash apply ${r.recoveryRef}`);
  }
  if (r.skipped.length > 0) console.log(`未追跡のファイルは移していません（元の作業ツリーに残っています）:\n${list(r.skipped)}`);
}

// 配置先の所属を判定できないときの理由（create・resume で共通。要件 5.1）
const UNKNOWN_PLACEMENT = "配置先の状態を判定できません（配置先やその親のディレクトリがシンボリックリンクなど。この構成には対応していません）。worktree とブランチは作っていません。";

/**
 * --base の値を全件検査して 1 つに決める（brw-core-slim 5.2）。
 * 値が欠落・空・"--" で始まるものは使い方の誤り。値が食い違う重複は曖昧なので使い方の誤り。同じ値の重複は許容。指定が無ければ null。
 * 副作用より前に呼ぶ（この関数は書き込みをしない）。
 */
function baseValueOf(args, usage) {
  const values = args.flatMap((a, i) => (a === "--base" ? [args[i + 1]] : []));
  for (const v of values) if (v === undefined || v === "" || v.startsWith("--")) fail(`--base に値が必要です（使い方: ${usage}）。`, 2);
  const distinct = [...new Set(values)];
  if (distinct.length > 1) fail(`--base の値が食い違います（${distinct.join(" / ")}）。1 つに決めてください（使い方: ${usage}）。`, 2);
  return distinct[0] ?? null;
}

async function create(args) {
  const root = repoRoot(process.cwd()) ?? fail("git リポジトリ内で実行してください。", 2);
  refuseLegacyOnly(root);
  const config = need(root);
  // --base は全件を副作用の前に検査する（値の欠落・空・"--" 始まり・異なる値の重複は使い方の誤り）
  let name, base = baseValueOf(args, "create <名前> [--base <ブランチ>] [--carry]") ?? config.baseBranch, carry = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--base") {
      i++; // 値は検査済み
    }
    else if (args[i] === "--carry") carry = true;
    // 削除したオプションを含め、知らない「--」付きの引数は名前にせず使い方の誤りにする（brw-core-slim 5.2）
    else if (args[i].startsWith("--")) fail(`引数が不正です（不明なオプション: ${args[i]}）。`, 2);
    else if (!name) name = args[i];
    else fail("引数が不正です。", 2);
  }
  if (!name) fail("使い方: create <名前> [--base <ブランチ>] [--carry]", 2);
  // 最新化の確認（6.3・要件 1.6）: 使い方の検査（名前の有無・不明なオプション）の直後。ブランチの分類・命名の判定より前に行う（古い版の命名規則で拒否されて最新化に届かないのを避けるため）。止めるときは何も作らない
  const fresh = await freshStart(["create", ...args]);
  if (!fresh.proceed) {
    process.exitCode = fresh.exitCode;
    return;
  }
  const prefix = branchPrefix(config);
  const branch = matchesAny(config.workBranches, name) ? name : prefix ? prefix + name : fail(`workBranches（${config.workBranches.join(", ")}）に新規作成できるパターン（xxx/*）がありません。`);
  // 作れるのは共通判定で開発ブランチと分類されるものだけ（保護・分岐元・命名規則違反は拒否）
  const cls = classifyBranch(config, branch);
  if (cls === "protected") fail(`'${branch}' は保護ブランチです。`);
  if (cls === "base") fail(`'${branch}' は恒常的な分岐元のため、作業ブランチとして作れません。`);
  if (cls !== "development") {
    const bad = checkName(config, branch) ?? `'${branch}' は workBranches（${config.workBranches.join(", ")}）に一致しません。`;
    fail(`${bad}\n  namePattern: ${config.namePattern ?? "(なし)"} / 最大 ${config.maxNameLength} 文字`);
  }
  if (git(root, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`) !== null || git(root, "show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`) !== null)
    fail(`ブランチ ${branch} は既に存在します。`);
  if (git(root, "fetch", "origin", base, "--quiet") === null) console.error(`警告: origin/${base} を取得できませんでした。ローカルの ${base} を使います。`);
  const start = git(root, "show-ref", "--verify", "--quiet", `refs/remotes/origin/${base}`) !== null ? `origin/${base}`
    : git(root, "show-ref", "--verify", "--quiet", `refs/heads/${base}`) !== null ? base : fail(`分岐元ブランチ ${base} が見つかりません。`);
  // 導入時は、宣言ファイルが分岐元にまだ無い。作業ブランチで登録するため、新しい worktree へ移す
  const rel = configRel(root);
  const unregistered = git(root, "cat-file", "-e", `${start}:${rel}`) === null;
  // 配置先は常にリポジトリ本体の .worktree/（連携 worktree から実行しても入れ子にしない。brw-branch-gate 7.1・7.3）
  const main = worktrees(root)[0]?.path ?? root;
  const wt = placementOf(main, branch);
  // 配置先やその親がシンボリックリンクなどで所属を判定できないときは、worktree を作る前に止める（5.1）
  if (placementZone(main, wt) === "unknown")
    fail(UNKNOWN_PLACEMENT);
  if (existsSync(wt) || worktrees(root).some((w) => w.path === wt))
    fail(`配置先 ${wt} が既に存在する、または worktree として登録されているため、worktree を作りません（既存のものは変更していません）。`);
  mkdirSync(placementRoot(main), { recursive: true });
  try {
    execFileSync("git", ["worktree", "add", "--no-track", "-b", branch, wt, start], { cwd: root, stdio: "inherit" });
  } catch (error) {
    // 作成の途中で失敗したときは、作りかけの worktree とブランチを残さない
    cleanupCreated(main, wt, branch);
    fail(`worktree の作成に失敗しました（${error.message.split("\n")[0]}）。作りかけのものは残していません。原因を直して、もう一度 brw create を実行してください。`);
  }
  console.log(`ブランチと worktree を作成しました: ${branch}\n  worktree: ${wt}`);
  hooksForWorktree(main, wt);
  let moved = false;
  if (unregistered) {
    try {
      mkdirSync(dirname(join(wt, rel)), { recursive: true });
      renameSync(join(root, rel), join(wt, rel));
      moved = true;
      console.log(`${rel} は ${start} に登録されていないため、worktree へ移しました。この作業ブランチで commit して登録してください。`);
    } catch (error) {
      rollbackCreate({ root, main, wt, branch, rel, moved: false, why: `宣言ファイルを worktree へ移せませんでした（${error.message}）` });
    }
  }
  if (carry) carryInto({ root, main, wt, branch, start, rel, moved });
  // 最終成功の後に、配置先が無視されていなければ警告を 1 回だけ出す（巻き戻しで止まったときはここに来ない。導入先の設定は書き換えない）
  if (ignoreStatus(main) === "not-ignored") {
    const [first, ...rest] = ignoreWarning();
    console.log(`警告: ${first}`);
    for (const line of rest) console.log(line);
  }
  git(root, "config", `branch.${branch}.brwBase`, base); // finish が取り込み先を判定するため
}

// 新しい worktree で Codex のフックが読まれるようにする。Codex は linked worktree で親チェックアウトの .codex/hooks.json を読むが、
// worktree 自身に .codex/ ディレクトリがあるときだけ（8.4 実機）。登録と信頼は親に結び付く。親に BRW の登録が無ければ何もしない。
// 失敗しても作成は成功のまま、注意だけを表示する。
function hooksForWorktree(parent, wt) {
  try {
    const r = installWorktreeHooks({ parentDir: parent, worktreeDir: wt });
    if (r.status === "skipped") return;
    if (r.status === "failed") console.log(`注意: この worktree の .codex/ を作れず、Codex のフックが読まれない可能性があります。install-codex.mjs --repo ${wt} で確認してください。`);
    else console.log("Codex のフックをこの worktree で有効にしました（親チェックアウトの登録を読みます）。親で /hooks の承認が済んでいなければ、承認するまで読み込まれません（承認は親と共通）。");
  } catch (error) {
    console.log(`注意: この worktree の Codex フックの有効化に失敗しました: ${error.message}`);
  }
}

// 作業ブランチの切り出し元。create が記録したもの、無ければ宣言の baseBranch
const baseOf = branchBase;

// 切り出し元へ取り込まれた（または保護ブランチへの PR を作った）作業ブランチの worktree とローカルブランチを消す（1 件ずつ）。
// 自分の worktree の中からも実行できるよう、git の操作は本体の作業ツリーで行う
function finish(args) {
  const cwd = process.cwd();
  repoRoot(cwd) ?? fail("git リポジトリ内で実行してください。", 2);
  const [main, ...others] = worktrees(cwd);
  refuseLegacyOnly(main.path);
  const config = need(main.path);
  // 知らない "--" 付きの引数（削除した --merged を含む）は、ブランチとして扱わず使い方の誤りにする（brw-core-slim 5.2）
  const unknown = args.find((a) => a.startsWith("--") && a !== "--base");
  if (unknown) fail(`引数が不正です（不明なオプション: ${unknown}）。使い方: finish [ブランチ] [--base <切り出し元>]`, 2);
  // --base は全件を副作用の前に検査する（brw-core-slim 5.2）
  const baseArg = baseValueOf(args, "finish [ブランチ] [--base <切り出し元>]");
  const branch = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--base") ?? currentBranch(cwd) ?? fail("使い方: finish [ブランチ] [--base <切り出し元>]", 2);
  const base = baseArg ?? baseOf(main.path, config, branch);
  const why = finishBlocker(main, others, config, branch, base);
  if (why) fail(`${why}\n  ${branch} は片付けません。worktree は、切り出し元（${base}）へのマージか、保護ブランチへの PR 作成の後に片付けます。`);
  const recorded = recordedState(main.path, branch); // ブランチを消すと設定も消えるので、先に読む
  const wt = removeBranch(main, others, branch);
  console.log(`片付けました: ${branch}${wt ? `（worktree: ${wt.path}）` : ""}`);
  // 自動の片付けが途中で止まっていた作業の状態も、同じ手順で取り除く
  if (recorded) {
    const r = removeWorkRecordAt(recorded.file, recorded.workId);
    console.log(r.ok ? "作業状態の記録も取り除きました。" : `注意: 作業状態の記録を取り除けませんでした（${r.error.message}）: ${recorded.file}`);
  }
  console.log(`同じブランチで続けるときは \`brw resume ${branch}\`、新しい作業は \`brw create <名前>\` で、リモートから取得し直して作ります。`);
}

// 引数なしの resume の一覧（brw-pr-handoff 7.3・9.3）の上限
const RESUME_LIST_LIMIT = 20;

// 再開できる作業ブランチの一覧。取得済みの遠隔の追跡ブランチと再開の記録から作る（ネットワークは使わない）。
// 対象: 宣言の開発ブランチで、作業場所（worktree）が無いもの。公開の記録があるものを先頭（記録の新しい順）、続けて名前順。
function resumeList(main, others, config, all = false) {
  console.log("使い方: brw resume <ブランチ>（一覧: brw resume、全件: brw resume --all）");
  // 引数ありの resume は origin からだけ取得するため、一覧の候補も origin の追跡ブランチだけにする
  if (!(git(main.path, "remote") ?? "").split("\n").includes("origin")) {
    console.log("origin が無いので一覧を出せません。ブランチ名を指定して brw resume <ブランチ> で再開してください。");
    return;
  }
  const prefix = "refs/remotes/origin/";
  const names = new Set();
  for (const ref of (git(main.path, "for-each-ref", "--format=%(refname)", prefix) ?? "").split("\n").filter(Boolean)) {
    const b = ref.slice(prefix.length);
    if (b !== "HEAD") names.add(b);
  }
  const checkedOut = new Set([main, ...others].map((w) => w.branch));
  const candidates = [...names].filter((b) => classifyBranch(config, b) === "development" && !checkedOut.has(b));
  const records = new Map(readRecords(main.path).map((r, rank) => [r.branch, { ...r, rank }]));
  const list = [
    ...candidates.filter((b) => records.has(b)).sort((a, b) => records.get(a).rank - records.get(b).rank),
    ...candidates.filter((b) => !records.has(b)).sort(),
  ];
  if (list.length === 0) console.log("再開できる作業ブランチはありません。新しい作業は brw create <名前> で始めてください。");
  else {
    console.log("再開できる作業ブランチ（公開の記録があるものを先頭に、新しい順）:");
    // 既定は上限 RESUME_LIST_LIMIT 件まで。--all のときは全件を出す（要件 7.3）
    for (const b of all ? list : list.slice(0, RESUME_LIST_LIMIT)) {
      const rec = records.get(b);
      console.log(`  - ${visible(b)}${rec ? `（PR: ${visible(rec.prUrl ?? "なし")}、公開: ${visible(rec.at)}）` : ""}`);
    }
    if (!all && list.length > RESUME_LIST_LIMIT) console.log(`ほか ${list.length - RESUME_LIST_LIMIT} 件（brw resume --all で全件を表示できます）`);
  }
  console.log("注意: この一覧は取得済みの追跡ブランチに基づきます。最新でなければ git fetch を実行してから、もう一度確かめてください。");
}

// 作業ブランチの続きを始める。ローカルに無ければリモートから取得し直して worktree を作り、
// 残っていればリモートの更新（別の環境からの push など）を取り込んでから使う。引数が無いときは再開できる作業ブランチの一覧を出す
async function resume(args) {
  const cwd = process.cwd();
  repoRoot(cwd) ?? fail("git リポジトリ内で実行してください。", 2);
  const [main, ...others] = worktrees(cwd);
  refuseLegacyOnly(main.path);
  const config = need(main.path);
  // --all は引数なしの一覧だけに使える（ブランチ名と同時に指定すると使い方の誤り）
  const all = args.includes("--all");
  if (all && args.some((a) => a !== "--all" && !a.startsWith("--"))) fail("--all は引数なしの一覧にだけ使えます（ブランチ名と同時には指定できません）。", 2);
  if (args.length === 0 || (all && args.length === 1)) {
    resumeList(main, others, config, all);
    return;
  }
  const branch = args.find((a) => !a.startsWith("--")) ?? fail("使い方: resume <ブランチ>", 2);
  // 最新化の確認（6.3）: ブランチ名があるときだけ。分類・git fetch・書き込みの前。止めるときは何も作らない（一覧は対象外）
  const fresh = await freshStart(["resume", ...args]);
  if (!fresh.proceed) {
    process.exitCode = fresh.exitCode;
    return;
  }
  // 共通判定: 再開できるのは開発ブランチだけ（保護・分岐元・宣言外は拒否）
  const cls = classifyBranch(config, branch);
  if (cls !== "development") fail(`'${branch}' は${CLASS_LABEL[cls]}のため、作業ブランチとして再開できません。`);
  const remote = git(main.path, "fetch", "origin", branch, "--quiet") !== null;
  // 配置先の所属が判定できないときの文言（旧置き場の文字列は入れない）
  // 作成・再作成が成功した後に、配置先が無視されていなければ警告を 1 回出す（既存の worktree の再利用では呼ばない）
  const warnIfNotIgnored = () => {
    if (ignoreStatus(main.path) !== "not-ignored") return;
    const [first, ...rest] = ignoreWarning();
    console.log(`警告: ${first}`);
    for (const line of rest) console.log(line);
  };
  if (git(main.path, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`) !== null) {
    const wt = others.find((w) => w.branch === branch);
    if (!wt) {
      // ローカルにだけあるブランチ（リモートにあるならそれと同じ線上にあること）から worktree を作る
      if (main.branch === branch) fail(`${branch} は本体の作業ツリーで使用中のため、worktree を作れません。`);
      if (remote && git(main.path, "merge-base", "--is-ancestor", `refs/heads/${branch}`, `refs/remotes/origin/${branch}`) === null
        && git(main.path, "merge-base", "--is-ancestor", `refs/remotes/origin/${branch}`, `refs/heads/${branch}`) === null)
        fail(`${branch} がリモートと分岐しています（rebase された可能性があります）。差分を確かめてから取り込んでください。worktree は作っていません。`);
      // 作成先（配置先）の所属が判定できないときは、作らずに止める（5.1）
      const newWt = placementOf(main.path, branch);
      if (placementZone(main.path, newWt) === "unknown") fail(UNKNOWN_PLACEMENT);
      mkdirSync(placementRoot(main.path), { recursive: true });
      execFileSync("git", ["worktree", "add", newWt, branch], { cwd: main.path, stdio: "inherit" });
      if (remote && git(newWt, "merge", "--ff-only", "--quiet", `origin/${branch}`) === null)
        fail(`${branch} の worktree を作りましたが、リモートの更新を取り込めませんでした: ${newWt}`);
      console.log(`ローカルのブランチから worktree を作りました${remote ? "（リモートの更新を取り込みました）" : "（リモートにはまだありません）"}: ${branch}\n  worktree: ${newWt}`);
      hooksForWorktree(main.path, newWt);
      warnIfNotIgnored();
      return;
    }
    // 既存の worktree の所属を確かめてから再利用する。旧置き場は使わず拒否し、判定できないときは止める（7.5・5.1）。どちらも何も変更しない
    const zone = placementZone(main.path, wt.path);
    if (zone === "unknown") fail(UNKNOWN_PLACEMENT);
    if (zone === "legacy") {
      const g = legacyMoveGuidance(main.path, branch, wt.path);
      // 結論は 1 文（移す手順の詳細は補足と次に実行に分ける）
      fail(`作業ブランチ ${branch} の worktree は旧置き場 ${wt.path} にあり、BRW の配置先ではないため扱えません\nロックされているときは先に ${g.next[0]}、移したあとは ${g.next[2]} を実行してください。`, 1, g.next[1]);
    }
    if (remote) {
      if (git(wt.path, "status", "--porcelain") !== "") fail(`worktree ${wt.path} に commit していない変更があるため、リモートの更新を取り込めません。`);
      if (git(wt.path, "merge", "--ff-only", "--quiet", `origin/${branch}`) === null)
        fail(`${branch} がリモートと分岐しています（rebase された可能性があります）。差分を確かめてから取り込んでください。`);
    }
    console.log(`既存の worktree を使います${remote ? "（リモートの更新を取り込みました）" : "（リモートにはまだありません）"}: ${branch}\n  worktree: ${wt.path}`);
    return;
  }
  if (!remote) fail(`origin/${branch} を取得できません。`);
  // 作成先（配置先）の所属が判定できないときは、作らずに止める（5.1）
  const wt = placementOf(main.path, branch);
  if (placementZone(main.path, wt) === "unknown") fail(UNKNOWN_PLACEMENT);
  mkdirSync(placementRoot(main.path), { recursive: true });
  execFileSync("git", ["worktree", "add", "--track", "-b", branch, wt, `origin/${branch}`], { cwd: main.path, stdio: "inherit" });
  restoreBase(main.path, config, branch);
  console.log(`リモートから取得し直して worktree を作りました: ${branch}\n  worktree: ${wt}`);
  hooksForWorktree(main.path, wt);
  warnIfNotIgnored();
}

/**
 * 作業場所をリモートから作り直したとき、片付けで消えた切り出し元（brwBase）を再開の記録の base から戻す（brw-pr-handoff 9.5）。
 * brwBase が既にあれば上書きしない。記録が無い・base が無い・宣言で認められない（undeclared）なら何もしない（従来どおり）。
 */
function restoreBase(mainPath, config, branch) {
  const key = `branch.${branch}.brwBase`;
  if (git(mainPath, "config", key) !== null) return;
  const base = readRecords(mainPath).find((r) => r.branch === branch)?.base;
  if (!base || classifyBranch(config, base) === "undeclared") return;
  git(mainPath, "config", key, base);
  // 書き込みの結果を読み直して確かめてから成功を表示する。失敗は警告（終了コードは変えない）
  if (git(mainPath, "config", "--get", key) === base) console.log(`切り出し元（${base}）を再開の記録から復元しました: ${branch}`);
  else console.error(`警告: 切り出し元の復元に失敗しました（${branch} の brwBase を ${base} に設定できませんでした）。続きの公開で取り込み先が既存の PR と食い違うときは \`brw pr --target <取り込み先>\` を指定してください。`);
}

// 終了コードを返す（既存の宣言・workflow の誤りは 1）。認識しない宣言の項目は通知しない（brw-core-slim 6.1）。
// フックの状態は setup-cli の追加節で表示する（7.3）
async function check(args = []) {
  if (args.some((arg) => arg !== "--branches-only")) fail("使い方: check [--branches-only]", 2);
  const root = repoRoot(process.cwd()) ?? fail("git リポジトリ内で実行してください。", 2);
  // 旧パスだけの宣言は、新しい形への更新手順（移す 1 件）を示して止める（brw-core-slim 6.2・要件 5.6）。setup の注意文の案内先
  if (legacyOnlyDeclaration(root)) {
    console.log(renderMessage(`${LEGACY_CONCLUSION}\n${LEGACY_REASON}`, LEGACY_MOVE_COMMAND));
    return 1;
  }
  const config = need(root);
  const findings = [];
  if (!configCommitted(root))
    findings.push({ level: "error", message: `${configRel(root)} が commit されていません。CI やほかの clone から宣言が見えないため、commit してリポジトリに登録してください。` });
  for (const f of undeclaredCiBranches(config, scanWorkflows(root)))
    findings.push({ level: "warn", message: `${f.file}: push 対象 '${f.glob}' が宣言の workBranches / protectedBranches に含まれません（意図しない CI/デプロイの可能性）。` });
  // 宣言の誤り（ERROR）は、次に実行する 1 件（commit の手順）を添えた案内にする（brw-core-slim 2.2）。警告は従来どおり 1 行
  for (const f of findings) console.log(f.level === "error" ? renderMessage(f.message, `git add ${CONFIG_REL}`) : `WARN  ${f.message}`);
  console.log("\n注意: workflow の用途（本番向けかどうか）は機械判定できません。");
  const configFailed = findings.some((f) => f.level === "error");
  if (!findings.length) console.log("整合性の問題は見つかりませんでした。");
  if (args.includes("--branches-only")) return configFailed ? 1 : 0;
  const state = await runStateCheck(root);
  return configFailed ? 1 : state;
}

// 終了前の残りの確認（16.4）。コマンドを渡さず、全 worktree の残りを Stop と同じ判定で見る（フックが使えない環境向け）。
// 基準は本体の worktree にそろえ、どの worktree から実行しても同じ出力になるようにする。判定できなければ残り無しとして扱う。
function guardFinish() {
  const main = mainWorktreeOf(process.cwd());
  const guidance = main ? remainderGuidanceForCwd(main) : null;
  if (guidance === null) {
    console.log("[allow] 未コミットの変更も未 push の commit も残っていません。");
    return;
  }
  console.log(`[block] ${guidance}`);
  process.exit(1);
}

// Codex などフックが使えない環境向け。フックと同じ判定（decide）の結果を使い、コマンドは実行しない（brw-core-slim 4.3）。
// deny・ask は案内を表示して終了コード 1、allow・pass は終了コード 0
function guard(args) {
  if (args.length === 1 && args[0] === "--finish") return guardFinish();
  if (args.length !== 1) fail('使い方: guard "git commit / git push のコマンド" または guard --finish', 2);
  const d = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: args[0] }, cwd: process.cwd() });
  if (d.verdict === "deny" || d.verdict === "ask") {
    // 案内の書式（guided）はそのまま表示し、それ以外は 1 行の案内にそろえる
    const text = d.guided === true ? d.reason : renderMessage(d.reason);
    console.log(`[${d.verdict}] ${text}`);
    process.exit(1);
  }
  // 許可の表示は従来の固定の形（[allow] の後ろは空）にそろえる。理由は出さない
  console.log("[allow] ");
}

// Node は import.meta.url を実体のパスに解決するが、argv は Codex 導入先のリンクのまま。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
// 削除したコマンドと、代わりに使うコマンドの案内（終了コード 2 で 1 行）
const REMOVED = {
  hook: "brw hook は削除しました。フックは brw setup が登録するものを使ってください（brw setup）。",
  merge: "brw merge は削除しました。開発ブランチ間の取り込みは素の git merge で行ってください（git merge <取り込み元>）。",
  "pr-template": "brw pr-template は削除しました。代わりに brw pr --template で本文の雛形を出してください。",
  publish: "brw publish は削除しました。公開は brw pr で行い、承認は利用者が自分の端末で brw pr --confirmed --work <作業 ID> を実行してください。",
  pause: "brw pause は削除しました。代わりに brw work pause --work <作業 ID> --reason <理由> を使ってください。",
};

if (isMain) {
  const [sub, ...rest] = process.argv.slice(2);
  const cmds = {
    guard, create, finish, resume,
    pr: async (a) => { process.exitCode = await runPr(a); },
    // 導入・移行と状態検査（7.3）。終了コードは各関数が返す
    check: async (a) => { process.exitCode = await check(a); },
    setup: async (a) => { process.exitCode = await runSetup(a); },
    // 完了公開（7.2）。終了コードは各関数が返す
    work: async (a) => { process.exitCode = await runWork(a); },
    // PR のマージ（18.3）。利用者の端末でだけ実行できる（端末判定は pr-merge.mjs が行う）
    "pr-merge": async (a) => { process.exitCode = await runPrMerge(a); },
  };
  // 削除したコマンド（5.1・4.5）は終了コード 2 と、代わりの 1 件を 1 行で示す
  if (Object.hasOwn(REMOVED, sub)) fail(REMOVED[sub], 2);
  if (!Object.hasOwn(cmds, sub)) fail(`サブコマンドは ${Object.keys(cmds).join(" / ")} のいずれかです。`, 2);
  await cmds[sub](rest);
}
