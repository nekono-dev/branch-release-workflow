#!/usr/bin/env node
// `brw pr`（brw-pr-handoff）: 完了公開（準備・計画・公開）を 1 つの入口にまとめ、PR 作成後に作業場所を片付ける調整役。
// 既存の公開の段階（brw work ready・公開の計画・公開）を、出力を捕捉する io で呼ぶ。済んだ段階は飛ばして再実行できる。
// 手順: 事前確認 → 作業の特定 → 本文の確認 → 別コミット（tidy）→ 準備 → 計画 → 公開 → 片付け（宣言の afterPublish.cleanup が有効なとき）。
// 雛形（--template）・計画だけ（--dry-run）・利用者の端末での承認（--confirmed、保存した計画だけを使う）も、この入口で行う（brw-core-slim 5.4）。
// 終了コード: 0 完了、1 途中で止まった（次の操作を表示。再実行で続きから進む）、2 使い方・入力の誤り。外部依存なし。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { branchBase, classifyBranch, currentBranch, git, legacyOnlyDeclaration, LEGACY_CONCLUSION, LEGACY_REASON, loadConfig, repoRoot, worktrees, CONFIG_REL } from "./lib.mjs";
import { cleanupAfterPr } from "./cleanup.mjs";
import { runBasePr } from "./base-pr.mjs";
import * as publish from "./publish.mjs";
import { defaultSession, readBody, resolveRepo, runPublish, runPlan, runWork } from "./publish-cli.mjs";
import { basePrGuidance, bodyPathOf, instruction, prepareBody, UNFILLED_MARK } from "./pr-template.mjs";
import { resolveTarget } from "./base-sync.mjs";
import { BRW_CLI_PATH, BRW_RUN } from "./brw-cmd.mjs";
import { render, renderApproval, renderMessage } from "./guidance.mjs";
import { RESUME_LINE_HEAD, RESUME_MANUAL_NOTE, readSessionHint, writeRecord } from "./resume-record.mjs";
import { plainPath, visible } from "./work-remainder.mjs";
import { previewTidy, tidyChanges } from "./tidy.mjs";

const consoleIo = { out: (s) => console.log(s), err: (s) => console.error(s) };
const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const VALUED = ["--title", "--body-file", "--completion", "--verification", "--target", "--work"];
// --template: 雛形を出す（brw-core-slim 5.4）。--dry-run: 計画を作って保存し、表示するだけ（push・PR を行わない）
const FLAGS = ["--failed", "--confirmed", "--template", "--dry-run"];

function parse(args) {
  const o = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (VALUED.includes(a)) {
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--") || o[a] !== undefined) return { error: `${a} には 1 回だけ値を指定してください。` };
      o[a] = v;
      i++;
    } else if (FLAGS.includes(a)) {
      if (o[a] !== undefined) return { error: `${a} は 1 回だけ指定してください。` };
      o[a] = true;
    } else return { error: a.startsWith("--") ? `不明なオプション: ${a}` : `余分な引数: ${a}` };
  }
  return { o };
}

/** 既存の段階を、出力を捕捉して呼ぶ。code と、出力の行を返す。 */
async function capture(fn, args, d) {
  const out = [];
  const err = [];
  const code = await fn(args, { cwd: d.cwd, session: d.session, stdinIsTTY: d.stdinIsTTY, io: { out: (s) => out.push(String(s)), err: (s) => err.push(String(s)) } });
  return { code, out, err, text: [...out, ...err].join("\n") };
}

/**
 * 開発ブランチ・恒常的な分岐元以外で `brw pr` を止めるときの理由と取るべき手順（分類ごと）。
 * 保護ブランチ・宣言外・detached HEAD のどれかで、利用者が次に何をすればよいかを示す。
 */
function notDevelopmentMessage(cls, branch, config) {
  if (!branch) return `detached HEAD のため、作業ブランチを確定できず、PR を作りません。開発ブランチは brw create で作った作業ブランチの worktree で行います。${basePrGuidance(config)}`;
  if (cls === "protected") return `'${branch}' は保護ブランチのため、ここでは PR を作りません（開発ブランチではないため）。作業は brw create で作った開発ブランチで行います。${basePrGuidance(config)}`;
  return `'${branch}' は宣言（workBranches・baseBranch など）に無いブランチのため、開発ブランチではなく、PR を作りません。開発ブランチは brw create で作ったブランチで行います。${basePrGuidance(config)}`;
}

/** 再実行のためのコマンド（利用者の端末での --confirmed を含められる）。 */
function rerunLine(o, extra = "") {
  let s = `${BRW_RUN} pr`;
  for (const k of VALUED) if (o[k] !== undefined && k !== "--work") s += ` ${k} ${shq(o[k])}`;
  if (o["--failed"]) s += " --failed";
  return `${s}${extra}`;
}

/** 計画の引数（planArgsOf の結果）を、表示する 1 行のコマンドにする。値は必要なときだけ引用する。 */
const planCommandLine = (prefix, args) => `${prefix}${args.map((a, i) => (i % 2 === 0 ? ` ${a}` : ` ${/^[\w./:@=-]+$/.test(a) ? a : shq(a)}`)).join("")}`;

/**
 * 作業 ID を指定せず計画を作る・承認するとき（--dry-run・--confirmed）の作業の選び方（brw-core-slim 8.2）。
 * 進行中（公開済み以外）の作業が 1 件ならその作業。0 件なら brw resume、2 件以上なら brw work list の 1 件を示して止める（自動では選ばない）。
 */
function workForPlan(cwd) {
  const file = publish.stateFileOf(cwd);
  if (!file) return { error: "Git リポジトリの中で実行してください。" };
  const { state, error } = publish.load(file);
  if (error) return { error };
  const open = Object.values(state.works).filter((w) => w.status !== "published");
  if (open.length === 1) return { work: open[0] };
  if (open.length === 0) return { halt: renderMessage("この worktree に進行中の作業がないため、計画は作りません。\n再開する作業は brw resume で確かめてください。", `${BRW_RUN} resume`) };
  return { halt: renderMessage(`進行中の作業が ${open.length} 件あるため、作業 ID は自動で選ばず、計画は作りません。\n一覧を確かめてから、--work <作業 ID> で 1 件を指定してください。`, `${BRW_RUN} work list`) };
}

/**
 * `brw pr` を実行する。
 * @param {string[]} args
 * @param {{cwd?: string, session?: Function, io?: {out: Function, err: Function}, stdinIsTTY?: boolean}} [deps]
 * @returns {Promise<number>} 終了コード
 */
export async function runPr(args, deps = {}) {
  const d = { cwd: deps.cwd ?? process.cwd(), session: deps.session, io: deps.io ?? consoleIo, stdinIsTTY: deps.stdinIsTTY ?? process.stdin.isTTY === true };
  // 停止の案内（brw-core-slim 2.2）: 結論に止まった段階、補足に直し方、次に実行は brw pr の再実行
  const stop = (stage, message, retry) => {
    d.io.err(renderMessage(`${message}（止まった段階: ${stage}）\n${retry ?? "原因を直して、もう一度 brw pr を実行すると続きから進みます。"}`, `${BRW_RUN} pr`));
    return 1;
  };
  const p = parse(args);
  if (p.error) { d.io.err(`エラー: ${p.error}`); return 2; }
  const o = p.o;
  // 雛形（--template）は単独で使う（brw-core-slim 5.4）
  if (o["--template"] === true) {
    if (Object.keys(o).length > 1) { d.io.err("エラー: 使い方: brw pr --template（ほかの引数は付けられません）"); return 2; }
    return runPrTemplate([], d);
  }
  if (o["--dry-run"] === true && o["--confirmed"] === true) { d.io.err("エラー: --dry-run と --confirmed は同時に使えません。"); return 2; }
  // --confirmed は利用者の対話端末からだけ受け付ける。副作用（分岐元の経路・片付け・計画・push・PR）より前に、何もせず止める
  if (o["--confirmed"] === true && !d.stdinIsTTY) {
    d.io.err(renderApproval({ line: "--confirmed は、利用者が自分の端末で実行したときだけ有効です。エージェントは付けないでください。この時点では push・PR・片付けを行っていません。", reason: "利用者が自分の端末で実行します。", command: rerunLine(o, " --confirmed") }));
    return 1;
  }

  // 1. 事前確認: 導入済み・開発ブランチ
  const root = repoRoot(d.cwd);
  if (!root) return stop("precheck", "git リポジトリ内で実行してください。");
  // 旧パスだけの宣言は、副作用（分岐元の経路・片付け・計画・push・PR）の前に止める（brw-core-slim 6.2・要件 5.6）
  if (legacyOnlyDeclaration(root)) {
    d.io.err(renderMessage(`${LEGACY_CONCLUSION}\n${LEGACY_REASON}`, `${BRW_RUN} check`));
    return 1;
  }
  const loaded = loadConfig(root);
  if (loaded.error || !loaded.config) return stop("precheck", loaded.error ?? "宣言ファイルがありません。規則を確認できないため、PR を作りません。");
  const config = loaded.config;
  const branch = currentBranch(d.cwd);
  const cls = branch ? classifyBranch(config, branch) : "undeclared";
  // 恒常的な分岐元は、分岐元からの PR（base-pr）へ渡す。引数の検査もそちらで行う
  if (cls === "base") return runBasePr(args, { cwd: d.cwd, session: deps.session, io: d.io, stdinIsTTY: d.stdinIsTTY }, { config, branch });
  if (cls !== "development") return stop("precheck", notDevelopmentMessage(cls, branch, config));
  const [main, ...others] = worktrees(d.cwd);

  // 2. 作業の特定: 指定 → 現在の作業 → 公開済みで片付けが残る作業 → 開始
  let work = null;
  if (o["--work"] !== undefined) {
    const r = publish.readWork(d.cwd, o["--work"]);
    if (!r.ok) return stop("work", r.error.message);
    work = r.work;
  } else {
    const cur = publish.currentWork(d.cwd);
    if (!cur.ok) return stop("work", cur.error.message);
    work = cur.work;
    if (!work) {
      const file = publish.stateFileOf(d.cwd);
      const loadedState = file ? publish.load(file) : { state: { works: {} } };
      if (loadedState.error) return stop("work", loadedState.error);
      const left = Object.values(loadedState.state.works).filter((w) => w.status === "published" && w.branch === branch && w.results?.pr?.outcome === "success").sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
      if (left) work = left;
    }
  }

  // 計画の作成・承認（--dry-run・--confirmed）で作業 ID を指定していないときは、自動で選ばず止める（brw-core-slim 8.2）
  // 公開済みの作業（この worktree のブランチの成功記録）への --confirmed の再実行は、計画を作らないので選択を行わず、下の finishUp へ進む（PR を増やさない）
  const rerunPublished = o["--confirmed"] === true && work?.status === "published";
  if ((o["--dry-run"] === true || o["--confirmed"] === true) && o["--work"] === undefined && !rerunPublished) {
    const pick = workForPlan(d.cwd);
    if (pick.error) return stop("work", pick.error);
    if (pick.halt) { d.io.err(pick.halt); return 1; }
    work = pick.work;
  }

  let workId = work?.workId;
  // 取り込み先と本文（保護対象への PR のときだけ使う）。計画の作成と公開で同じ値を使う
  const target = o["--target"] ?? branchBase(d.cwd, config, branch);
  const mayCreatePr = classifyBranch(config, target) !== "development";
  const bodyFile = o["--body-file"] ?? bodyPathOf(main.path, branch);
  // --dry-run: 公開の計画を作って保存し、表示するだけ。準備・別コミット・push・PR・片付けは行わない（brw-core-slim 5.4・U1）
  if (o["--dry-run"] === true) return dryRun({ d, work, workId, o, mayCreatePr, bodyFile });
  if (work && work.status === "published") return finishUp({ d, config, main, others, branch, workId, o, prOut: null });

  // 3. 本文の確認: 取り込み先が保護対象（PR を作りうる）のとき、記入済みの本文ファイルが無ければ副作用の前に止める
  if (mayCreatePr) {
    const bp = bodyProblem(bodyFile);
    if (bp) return stop("body", bp.message, bp.retry);
  }
  // 公開（7）: 計画 ID で実行する。承認が要るのに --confirmed が無いときは、利用者の端末で実行する 1 件を案内して止まる
  const publishNow = async (planId) => {
    const pubArgs = ["--work", workId, "--plan", planId];
    if (o["--title"] !== undefined) pubArgs.push("--title", o["--title"]);
    if (mayCreatePr) pubArgs.push("--body-file", bodyFile);
    if (o["--confirmed"]) pubArgs.push("--confirmed");
    const pub = await capture(runPublish, pubArgs, d);
    if (pub.code !== 0) {
      if (/通常の承認が必要/.test(pub.text)) {
        d.io.err(renderApproval({ line: "PR の公開には通常の承認が必要です。承認はエージェントが代行できません。", reason: "利用者が自分の端末で、作業ツリー（この worktree）の中から実行します（エージェントは --confirmed を付けない）。", command: rerunLine(o, " --confirmed") }));
        return 1;
      }
      if (/タイトルが必要/.test(pub.text)) return stop("publish", "新規の PR を作るにはタイトルが必要です。", `利用者にタイトルを確認し、--title を付けて、もう一度 brw pr を実行してください。`);
      return stop("publish", pub.text.trim());
    }
    for (const line of pub.out) d.io.out(line);
    if (/取り込みは push で完了/.test(pub.text)) {
      // 開発ブランチへの取り込みは PR を作らない。作業場所は片付けず、取り込みの手順を案内する
      return 0;
    }
    return finishUp({ d, config, main, others, branch, workId, o, prOut: pub.out });
  };

  // --confirmed（利用者の端末での承認）: 準備・計画を作り直さず、--dry-run で保存した計画だけを使う。照合は公開の実行時に行う（U1）
  if (o["--confirmed"] === true) {
    const cur = publish.currentPlan(d.cwd, work.workId);
    if (!cur.ok) return stop("plan", cur.error.message);
    // 計画を作るときの引数（題名・本文）。計画の作成（planArgsOf）と同じ条件で本文を読む
    const replan = planCommandLine(`${BRW_RUN} pr --dry-run`, displayArgsOf(work.workId, o, mayCreatePr, bodyFile));
    if (!cur.plan) {
      d.io.err(renderMessage("この作業に有効な公開の計画がありません。", replan));
      return 1;
    }
    const planId = cur.plan.planId;
    // (1) 版の照合（8.2）: 項目の比較より先に確かめる。版が変わっていれば、項目の差に関わらず計画を失効させ、実行しない
    const stale = publish.staleVersionOf(d.cwd, work.workId, planId);
    if (!stale.ok) return stop("plan", stale.error.message);
    if (stale.code) {
      // 失効の更新が失敗したときは、失効したとは扱わず止める（成功扱いにしない。計画は有効なまま残るため、何も実行しない）
      const exp = publish.expirePlan(d.cwd, work.workId, planId, stale.code);
      if (!exp.ok) return stop("plan", `計画の発行後に版（${stale.code}）が変わりましたが、計画を失効させられませんでした（${exp.error?.message ?? "原因不明"}）。何も実行していません。`, replan);
      d.io.err(renderMessage(`計画の発行後に版が変わったため、計画は失効しました（理由: ${stale.code}）。`, replan));
      return 1;
    }
    // (2) 対象リポジトリの ID を GitHub で取り直す（読み取りのみ。push・PR より前）。取れなければ何も実行せず止める
    let repoRes;
    try {
      repoRes = await resolveRepo(d.cwd, (d.session ?? defaultSession)(), work.branch);
    } catch (e) {
      repoRes = { error: `GitHub に接続できません（${e?.message ?? "原因不明"}）` };
    }
    if (repoRes.error) {
      // 次に実行するのは、利用者の端末で再実行する pr --confirmed の 1 件（元の引数を保持する。実在の作業 ID・引用済みの値）
      const retryConfirm = planCommandLine(`${BRW_RUN} pr --confirmed`, displayArgsOf(work.workId, o, mayCreatePr, bodyFile));
      d.io.err(renderMessage(`GitHub で対象リポジトリを確認できないため、何も実行していません（${repoRes.error}）。通信と認証を確認してから、同じ --confirmed を再実行してください。`, retryConfirm));
      return 1;
    }
    // (3) 項目の照合（8.2）: 保存した計画の照合項目を、実行の直前の値で作り直して比べる。差があれば何も実行しない
    let bodyText;
    if (mayCreatePr && existsSync(bodyFile)) {
      const b = readBody(d.cwd, bodyFile);
      if (b.error) return stop("plan", b.error);
      bodyText = b.text;
    }
    const fresh = publish.freshPlanItems(d.cwd, work.workId, { title: o["--title"], body: bodyText, repositoryId: repoRes.repo.id });
    if (!fresh.ok) return stop("plan", fresh.error.message);
    const diff = publish.diffPlanItems(cur.plan.items, fresh.items);
    if (diff.length > 0) {
      d.io.err(renderMessage(`計画の発行後に次の項目が変わったため、何も実行していません（差の項目: ${diff.join("、")}）。`, replan));
      return 1;
    }
    // (4) 作業の状態（HEAD・作業ツリー・作業の記録）の照合。通らなければ止める
    // 承認待ちで止まった後の続き（push 済み）も照合できる。push の再実行は publish.mjs の runPush が止める
    const v = publish.checkPlan(d.cwd, work.workId, planId, { continuing: "push" });
    if (!v.ok) {
      d.io.err(renderMessage(`${v.error.message}（理由: ${v.error.code ?? v.error.kind}）`, replan));
      return 1;
    }
    return publishNow(planId);
  }

  const needDeclaration = () => stop("ready", "--completion（完了の申告）と --verification（検証の要約）が必要です。", "例: brw pr --title '<タイトル>' --completion '<何を完了したか>' --verification '<何をどう確かめたか>'");
  if (!work && (o["--completion"] === undefined || o["--verification"] === undefined)) return needDeclaration();

  // 開始（作業が無いとき）
  if (!work) {
    const s = await capture(runWork, ["start"], d);
    if (s.code !== 0) return stop("work", s.text.trim());
    workId = s.out[s.out.length - 1]?.trim();
    work = publish.readWork(d.cwd, workId).work;
  }

  // 4. 別コミット（pushed の後は公開する内容が固まっているので行わない）
  if (work.status !== "pushed") {
    const t = tidyChanges(d.cwd);
    if (t.kind === "blocked") {
      d.io.err(renderMessage(`秘密情報らしい名前のファイルが未コミットの変更に含まれるため、コミットも公開も行いません: ${t.secretLike.join(", ")}\nコミットしないなら .gitignore に追加するか削除し、コミットすべきものなら名前を変えてから、もう一度 brw pr を実行してください。`, "git status --short"));
      return 1;
    }
    if (t.kind === "failed") return stop("tidy", t.message);
    if (t.kind === "committed") d.io.out(`作業外の変更を別コミットにしました（${t.files.length} 件）。`);
  }

  // 5. 準備: 未準備・準備後に HEAD が変わった場合は（再）準備する
  work = publish.readWork(d.cwd, workId).work;
  const head = git(d.cwd, "rev-parse", "--verify", "HEAD");
  // 準備後に HEAD が変わったときは、前回の申告・検証の要約・未通過の記録を引き継いで準備をやり直す（実態と違う検証結果で公開しない）
  let prev = null;
  if (work.status === "ready" && work.ready?.headOid !== head) {
    prev = work.ready;
    const r = await capture(runWork, ["resume", "--work", workId], d);
    if (r.code !== 0) return stop("ready", r.text.trim());
    work = publish.readWork(d.cwd, workId).work;
  }
  if (work.status === "inProgress") {
    const completion = o["--completion"] ?? prev?.completion;
    const verification = o["--verification"] ?? prev?.verification?.summary;
    if (completion === undefined || verification === undefined) return needDeclaration();
    const failed = o["--failed"] === true || (o["--verification"] === undefined && prev?.verification?.passed === false);
    const readyArgs = ["ready", "--work", workId, "--completion", completion, "--verification", verification];
    if (failed) readyArgs.push("--failed");
    if (o["--target"] !== undefined) readyArgs.push("--target", o["--target"]);
    const r = await capture(runWork, readyArgs, d);
    if (r.code !== 0) return stop("ready", r.text.trim());
  }

  // 6. 計画
  // 計画は --dry-run と同じ内部関数で作る（外部のコマンドに依存しない）。案内は出さない（pr が次の操作を決める）
  const plan = await capture(runPlan, planArgsOf(workId, o, mayCreatePr, bodyFile), d);
  if (plan.code !== 0) return stop("plan", plan.text.trim());
  const planId = /計画 ID: (\S+)/.exec(plan.text)?.[1];
  if (!planId) return stop("plan", "公開の計画の ID を読み取れませんでした。");

  // 7. 公開（今の計画で実行する）
  return publishNow(planId);
}

/** 本文ファイルの確認（保護対象への PR のとき）。問題があれば理由と次の手順を返す。無ければ null。 */
function bodyProblem(bodyFile) {
  if (!existsSync(bodyFile)) return { message: `PR の本文ファイルがありません（${bodyFile}）。`, retry: "先に brw pr --template を実行して本文の雛形と記入指示を得て、本文を書いてから、もう一度 brw pr を実行してください。" };
  if (readFileSync(bodyFile, "utf8").includes(UNFILLED_MARK)) return { message: `PR の本文ファイルが未記入です（先頭の「未記入」の印が残っています: ${bodyFile}）。`, retry: "本文を書き終えて、先頭の印の行を削除してから、もう一度 brw pr を実行してください。" };
  return null;
}

/** 計画の作成に渡す引数（内部の runPlan 用）。題名と本文は計画の照合項目になるため、公開の実行と同じ値を渡す。runPlan は --target を受け付けないため含めない。 */
function planArgsOf(workId, o, mayCreatePr, bodyFile) {
  const a = ["--work", workId];
  if (o["--title"] !== undefined) a.push("--title", o["--title"]);
  // 本文ファイルが無ければ、本文の照合項目は空（SHA-256 の空文字列）として計画する。公開の実行時は本文の確認で止まる
  if (mayCreatePr && existsSync(bodyFile)) a.push("--body-file", bodyFile);
  return a;
}

/**
 * 利用者に案内する pr の引数（表示用）。planArgsOf と同じ値に、利用者が明示した --target を加える。
 * 案内された行を端末で実行したときも同じ取り込み先になるよう、明示された値だけを保持する（推定した値は加えない）。
 */
function displayArgsOf(workId, o, mayCreatePr, bodyFile) {
  const a = planArgsOf(workId, o, mayCreatePr, bodyFile);
  if (o["--target"] !== undefined) a.push("--target", o["--target"]);
  return a;
}

/**
 * `pr --dry-run`: 公開の計画を作って保存し、表示する。push・PR・準備・片付けは行わない（brw-core-slim 5.4・U1）。
 * 計画は作業ごとに最新の 1 件だけを残す。同じ引数で再実行しても作業は増えず、遠隔は変わらない。
 */
async function dryRun({ d, work, workId, o, mayCreatePr, bodyFile }) {
  if (!work) {
    d.io.err(renderMessage("この worktree に計画を作る作業がありません。\n先に brw work start で作業を始め、brw work ready で完了を申告してください。", `${BRW_RUN} work start`));
    return 1;
  }
  if (work.status === "published") {
    d.io.err(renderMessage("この作業は公開済みのため、計画は作りません。", `${BRW_RUN} pr`));
    return 1;
  }
  // 準備の記録が無ければ、計画の作成（runPlan）が案内する。本文が無いときは本文の照合項目を空として計画する（公開の前に本文は確かめられる）
  if (!work.ready) return (d.io.err(renderMessage("準備済みの記録がありません。先に brw work ready を実行してください。", `${BRW_RUN} work ready`)), 1);
  const plan = await capture(runPlan, planArgsOf(workId, o, mayCreatePr, bodyFile), d);
  if (plan.code !== 0) return stopPlan(d, plan.text.trim());
  for (const line of plan.out) d.io.out(line);
  const writes = publish.currentPlan(d.cwd, workId).plan?.writes?.length ?? 0;
  d.io.out(writes > 0
    // 承認の全文は、計画と同じ題名・本文の引数を含める（照合項目が一致するように）
    ? renderApproval({ line: "公開の計画を保存しました（push・PR はまだ行っていません）。", reason: "利用者が自分の端末で実行します（エージェントは --confirmed を付けない）。", command: planCommandLine(`${BRW_RUN} pr --confirmed`, displayArgsOf(workId, o, mayCreatePr, bodyFile)) })
    : renderMessage("この計画では実行する書き込みがありません（禁止・承認の対象外などのため）。"));
  return 0;
}

/** 計画の作成が止まったときの案内（dryRun 用）。 */
function stopPlan(d, message) {
  d.io.err(renderMessage(`${message}\n止まった段階: plan。原因を直して、もう一度 ${BRW_RUN} pr --dry-run を実行してください。`, `${BRW_RUN} pr --dry-run`));
  return 1;
}

/**
 * 雛形（brw-core-slim 5.4）: `pr --template` が使う。本文置き場に雛形を書き出し、記入指示を出す。
 * 書き終えた本文・記入途中の本文は上書きしない。出力は io に出す。終了コードを返す。
 */
export function runPrTemplate(args, deps = {}) {
  const io = deps.io ?? consoleIo;
  const cwd = deps.cwd ?? process.cwd();
  if (args.length > 0) return templateFail(io, "使い方: brw pr --template（引数はありません）", 2);
  const root = repoRoot(cwd);
  if (!root) return templateFail(io, "git リポジトリ内で実行してください。", 2);
  const loaded = loadConfig(root);
  if (loaded.error) return templateFail(io, loaded.error);
  if (!loaded.config) return templateFail(io, `宣言ファイル ${CONFIG_REL} がありません。スキルの assets/config.example.json を元に作成してください。`);
  const config = loaded.config;
  const branch = currentBranch(cwd);
  if (!branch) return templateFail(io, "ブランチを確定できません（detached HEAD）。開発ブランチ、または恒常的な分岐元の worktree で実行してください。");
  const cls = classifyBranch(config, branch);
  if (cls === "base") return templateFromBase(io, cwd, config, branch);
  if (cls === "protected") return templateFail(io, `'${branch}' は保護ブランチで、開発ブランチではないため、本文を用意しません。${basePrGuidance(config)}`);
  if (cls !== "development") return templateFail(io, `'${branch}' は開発ブランチではないため、本文を用意しません。開発ブランチは brw create で作ったブランチの worktree で実行してください。`);
  const main = worktrees(cwd)[0]?.path ?? root;
  const base = branchBase(cwd, config, branch);
  const language = config.pullRequest.language;
  // 検証の要約が記録されていれば差し込む（準備の前は無い）
  const cur = publish.currentWork(cwd);
  const ver = cur.ok ? cur.work?.ready?.verification : null;
  const planned = previewTidy(cwd);
  if (planned?.secretLike.length) return templateFail(io, `秘密情報らしい名前のファイルが未コミットの変更に含まれます: ${planned.secretLike.join(", ")}。コミットしないなら .gitignore に追加するか削除してください（含まれたままでは brw pr が止まります）。`);
  emitBody(io, bodyPathOf(main, branch), { worktree: cwd, language, base, planned: planned?.files ?? [], verification: ver?.summary ?? null, failed: ver ? ver.passed === false : false }, language);
  return 0;
}

/** 雛形の失敗の出力（従来の brw の失敗と同じ文言）。使い方の誤りは終了コード 2、それ以外は指定の終了コード。 */
function templateFail(io, msg, code = 1) {
  if (code === 2) {
    io.err(`エラー: ${msg}`);
    return code;
  }
  const [line, ...rest] = String(msg).split("\n").map((l) => l.trim()).filter((l) => l !== "");
  io.err(render({ line: line ?? "操作を止めました", command: `${BRW_RUN} check`, reason: rest[0] }));
  return code;
}

/** 分岐元の worktree での雛形（brw-pr-handoff 7.4）。作成元（分岐元）と作成先（保護ブランチ）を示し、作業外の変更の節は該当なしとする。 */
function templateFromBase(io, cwd, config, branch) {
  const main = worktrees(cwd)[0]?.path ?? repoRoot(cwd);
  const language = config.pullRequest.language;
  const resolved = resolveTarget(config, undefined);
  const target = resolved.ok ? resolved.target : undefined;
  io.out(`作成元（分岐元）: ${branch}`);
  io.out(target !== undefined
    ? `作成先（保護ブランチ）: ${target}`
    : "作成先を決められない（宣言の保護ブランチが 1 つに決まらない）。brw pr --target <保護ブランチ> で指定してください。");
  const fromBase = { remote: publish.remoteNameOf(cwd, branch), base: branch, target };
  emitBody(io, bodyPathOf(main, branch), { worktree: cwd, language, base: target, noTidy: true }, language, fromBase);
  return 0;
}

/** 本文ファイルを用意して、状態と記入指示を出力する（書き終えた本文・記入途中の本文は上書きしない）。 */
function emitBody(io, path, ctx, language, fromBase) {
  const r = prepareBody(path, ctx);
  if (r.filled) {
    io.out(`本文は記入済みです（上書きしません）: ${path}`);
    io.out("書き直すときは、そのファイルを直接編集します。書き終えていれば、brw pr を実行してください。");
    return;
  }
  io.out(r.written ? `本文の雛形を書き出しました: ${path}` : `本文ファイルは既にあります（上書きしません）: ${path}`);
  io.out(instruction({ bodyPath: path, base: ctx.base, language, fromBase }));
}

/** 片付け（宣言で有効なとき）と、片付け後の案内。公開済みの作業を対象にする。 */
function finishUp({ d, config, main, others, branch, workId, o, prOut }) {
  const w = publish.readWork(d.cwd, workId);
  if (!w.ok) return (d.io.err(renderMessage(w.error.message)), 1);
  const push = w.work.results?.push;
  const pr = w.work.results?.pr;
  // 公開済みの作業を再実行したとき: PR は作らず、記録済みの PR の URL を報告する（同じ引数の再実行で PR を増やさない）
  if (prOut === null && pr?.url) d.io.out(`PR は作成済みです（新しく作成していません）: ${pr.url}`);
  if (!config.afterPublish?.cleanup) {
    d.io.out("宣言の afterPublish.cleanup が無効のため、片付けは行いません（何も削除していません）。");
    d.io.out(`PR がマージされた後に、本体（${main.path}）で brw finish ${branch} を実行して片付けてください。`);
    return 0;
  }
  const known = push?.oid && push?.remote && pr?.url && pr?.base ? { url: pr.url, base: pr.base, oid: push.oid, remote: push.remote } : null;
  // 切り出し元は片付けで消えるため、片付けの前に読んで再開の記録に残す（9.5）
  const base = branchBase(main.path, config, branch);
  // 9.7: 実行前に残したメモのセッションを、作業場所を消す前に読む（同じ作業場所・10 分以内のものだけ使われる）
  const wtPath = [main, ...others].find((w) => w.branch === branch)?.path ?? d.cwd;
  const hintSession = readSessionHint(main.path, wtPath, new Date());
  const r = cleanupAfterPr({ main, others, config, branch, workId, known });
  if (r.kind === "kept") {
    d.io.out(`PR は作成済みです。片付けは行いませんでした: ${r.reason}`);
    d.io.out(`原因を解消してから、もう一度 brw pr（この worktree の中）を実行するか、本体（${main.path}）で brw finish ${branch} を実行してください。`);
    return 1;
  }
  d.io.out(`片付けました: ${visible(r.branch)}（worktree: ${visible(r.worktree)}）`);
  if (r.stateNote) d.io.out(`注意: ${r.stateNote}`);
  recordResume(d, { main: r.main, branch: r.branch, pr, base, sessionId: hintSession });
  d.io.out("この PR の続きの作業（検証のやり直し・レビューの指摘への対応など）は、新しい作業ではなく、公開済みの作業ブランチから作業場所を作り直して再開します:");
  d.io.out(resumeLine(r.branch, r.main, r.worktree));
  d.io.out(`新しい作業は、本体で brw create <名前> を実行してください（本体: ${visible(r.main)}）。`);
  // 要件 4.9: 本体でセッションを開始した場合はホストが本体へ戻すため追加の操作は不要。作業場所の中で開始した場合は戻らないことがあるため、cd を示す
  d.io.out(`注意: 作業場所の中でセッションを開始していた場合は、続く操作の前に ${cdLine(r.main)} を実行してください。本体でセッションを開始していた場合は、ホストが本体へ戻すため追加の操作は不要です。`);
  // 実機（Claude Code）の観察: 作業場所が消えると、ツールが終了コード 1 と表示することがある。PR の作成と片付けは完了している
  d.io.out("注意: 作業場所が消えたため、ツールが「終了コード 1」と表示することがありますが、PR の作成と片付けは完了しています。");
  return 0;
}

/** PR の URL（https://<ホスト>/<owner>/<name>/pull/N）から owner/name を取る。取れなければ null。 */
function repositoryOf(url) {
  const m = /^https:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/\d+/.exec(url ?? "");
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * 片付けた作業の再開の記録を書く（brw-pr-handoff 7.2）。
 * 書けなくても片付けの結果は変えず、警告 1 行だけを出す。sessionId は PostToolUse が後から付けるので空のまま。
 */
function recordResume(d, { main, branch, pr, base, sessionId }) {
  let res;
  try {
    res = writeRecord(main, { branch, prUrl: pr?.url ?? null, repository: repositoryOf(pr?.url), sessionId: sessionId ?? null, base: base ?? null, at: new Date().toISOString() });
  } catch (e) {
    res = { ok: false, message: String(e?.message ?? e).split("\n")[0] };
  }
  if (!res.ok) d.io.out(`注意: 再開の記録を書けませんでした（${res.message}）。続きは brw resume ${visible(branch)} で再開できます。`);
}

/**
 * 案内に出す CLI の実行パス。CLI が削除する作業場所の中にあるときは、本体の同じ相対パスに置き換える。
 * 本体に同じ相対パスが無ければ null（実行できる形を示さない）。作業場所の外（プラグインの導入先など）はそのまま。
 */
function cliPathFor(cli, worktree, main) {
  const prefix = `${worktree}/`;
  if (!cli.startsWith(prefix)) return cli;
  const candidate = join(main, cli.slice(prefix.length));
  return existsSync(candidate) ? candidate : null;
}

/**
 * 続きの再開の案内。実行できる形（CLI のパス・ブランチ名がどちらも表示に使える形）のときだけコマンドで示す。
 * そうでなければ、利用している環境に従う手動の案内にする。
 */
function resumeLine(branch, main, worktree) {
  const cli = cliPathFor(BRW_CLI_PATH, worktree, main);
  if (!plainPath(branch) || cli === null || !plainPath(cli)) return `  ${RESUME_LINE_HEAD}brw resume ${visible(branch)}${RESUME_MANUAL_NOTE}`;
  const word = /^[\w./-]+$/.test(branch) ? branch : shq(branch);
  return `  ${RESUME_LINE_HEAD}node ${shq(cli)} resume ${word}`;
}

/** 作業場所が消えた後に移る本体の案内（cd のコマンド）。表示に使えないパスは、コマンドを示さない。 */
function cdLine(main) {
  if (!plainPath(main)) return `本体（${visible(main)}）へ移ってください（表示に使えない文字を含むため、cd のコマンドは示しません）`;
  return `cd ${shq(main)}`;
}
