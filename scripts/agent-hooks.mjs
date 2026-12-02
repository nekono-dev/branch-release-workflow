#!/usr/bin/env node
// Claude Code と Codex のフック応答（brw-enforcement 6.1）: ホストの入力を操作判定へ渡し、ホストの応答の形に変換する。
// 操作の判定（分類・規則・計画・確認省略）は判定器 decide.mjs が行う。ここはホストの入出力の形（responseOf・HOST_EVENTS の再公開）だけを扱う。
// 6.2（PostToolUse・Stop）では、作業 ID の関連付けと終了時の案内を扱う。6.3（フックの登録）には踏み込まない。外部依存なし（Node 標準ライブラリと内部モジュールのみ）。
//
// 内部の判定 verdict と、ホストへの応答:
//   deny   拒否。PreToolUse（両ホスト）と PermissionRequest（Codex）で拒否を返す。
//   ask    確認を求める。Claude の PreToolUse だけが ask を返す（Codex は返さず、ホストの承認に任せる）。
//   allow  確認を省略する。Claude の PreToolUse と、Codex の PermissionRequest だけが返す。Codex の PreToolUse は返さない。
//   pass   応答を返さない（ホストの通常の承認に任せる）。
// 確認省略は、単独の操作で、判定が適合かつ確認省略の対象のときに限る。信頼済み BRW の publish は計画の書き込みに限る。
// PostToolUse は応答を返さず、成功した信頼済みの `brw work start|resume` の作業 ID をセッションに関連付ける（書き込みはここだけ）。
// Stop は読み取りだけで、準備済みで未公開の作業があるときに、同じ作業 ID での再試行か中断を block の応答で案内する。
//
// 実行ファイルとしても使える: `node scripts/agent-hooks.mjs <claude|codex> <イベント名>` が標準入力の JSON を読み、応答を標準出力へ書く。
import { existsSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BRW_RUN } from "./brw-cmd.mjs";
import { git, redactSecrets, sanitize } from "./lib.mjs";
import { attachSession, load, restrictionsOf, stateFileOf } from "./publish.mjs";
import { RESUME_LINE_HEAD, RESUME_MANUAL_NOTE, attachSession as attachResumeRecord, resumableFor, writeSessionHint } from "./resume-record.mjs";
import { declaredNoPushOf, mainWorktreeOf, remainderGuidance, remaindersOf } from "./work-remainder.mjs";
import { HOST_EVENTS, decideHook, isTrustedCli, restrictionsFor, scanWords, stripCd } from "./decide.mjs";
// 判定器の公開名は、従来どおり agent-hooks.mjs から参照できる（brw.mjs guard などの呼び出し元のため）
export { HOST_EVENTS, decideHook, denyOfCommand, internalErrorDecision, prMergeReason, scanWords } from "./decide.mjs";

const PREFIX = "[branch-release-workflow] ";
// sanitize は scripts/lib.mjs に置く（branch-gate.mjs と共有し、循環 import を避ける）。ここからも従来どおり参照できる。
export { sanitize };
/**
 * 判定をホストの応答の形にする。応答を返さないときは null。
 * PermissionRequest の応答は decision.behavior（allow・deny）。PreToolUse は permissionDecision（deny・Claude は allow・ask）。
 */
export function responseOf(host, event, d) {
  if (!d || d.verdict === "pass") return null;
  // 案内の書式（複数行）は、行を保つ（資格情報らしい値だけを伏せる）。それ以外は 1 行にする
  const reason = d.guided === true ? redactSecrets(d.reason) : PREFIX + sanitize(d.reason);
  // 書き換え（updatedInput）は持たない（brw-core-slim 4.1・U5）。rewrite の判定は、ここで応答にしない（null）
  if (event === "PermissionRequest") {
    if (d.verdict === "deny") return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: reason } } };
    if (d.verdict === "allow") return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
    return null;
  }
  if (d.verdict === "deny") return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
  if (host === "claude" && (d.verdict === "allow" || d.verdict === "ask")) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d.verdict, permissionDecisionReason: reason } };
  return null;
}

// ---- 作業 ID の関連付け（PostToolUse）と終了時の案内（Stop）（6.2） ----

const WORK_ID_ONE = /^w-[a-z0-9]+-[0-9a-f]{8}$/;
const WORK_ID_IN_TEXT = /w-[a-z0-9]+-[0-9a-f]{8}/g;
const SESSION_RE = /^[A-Za-z0-9._:-]{1,200}$/;

/** 入力をオブジェクトにする。オブジェクトでなければ null。 */
const eventOf = (input) => {
  let ev = input;
  if (typeof input === "string") {
    try { ev = JSON.parse(input); } catch { return null; }
  }
  return ev && typeof ev === "object" && !Array.isArray(ev) ? ev : null;
};
const cwdOf = (ev) => (typeof ev.cwd === "string" && ev.cwd !== "" ? ev.cwd : null);
const sessionOf = (ev) => (typeof ev.session_id === "string" && SESSION_RE.test(ev.session_id) ? ev.session_id : null);

/**
 * 信頼済み BRW の作業コマンドか。`node <brw.mjs の実体> work start` と `node <brw.mjs の実体> work resume --work <id>` の形だけ認める。
 * 戻り値: null（作業コマンドではない・信頼できない）| { dir, kind: "start"|"resume", workId? }
 */
function workCallOf(command, cwd) {
  const cd = stripCd(command);
  if (!cd.ok) return null;
  const w = scanWords(cd.rest);
  if (!w || w[0] !== "node" || w[2] !== "work") return null;
  const dir = cd.dir === null ? cwd : resolve(cwd, cd.dir);
  if (w[1] === undefined || !isTrustedCli(resolve(dir, w[1]))) return null;
  if (w.length === 4 && w[3] === "start") return { dir, kind: "start" };
  if (w.length === 6 && w[3] === "resume" && w[4] === "--work" && WORK_ID_ONE.test(w[5])) return { dir, kind: "resume", workId: w[5] };
  return null;
}

/**
 * 成功した実行の出力文字列。成功と確認できなければ null（安全側）。実機（8.4）で確認した入力の形に合わせる。
 *   Claude  オブジェクト `{stdout, stderr, interrupted, isImage, noOutputExpected}`。exit_code は届かない
 *           （PostToolUse は成功した呼び出しだけに届き、失敗は別のイベント）。このため exit_code が無いときは interrupted:false を成功の根拠にする。
 *   Codex   終了コードを含まない出力の文字列（失敗した呼び出しにも届く）。失敗の出力を成功と取り違えないよう、
 *           「注意:」の行を除いて作業 ID だけの 1 行になる出力に限る（brw work start|resume は作業 ID を 1 つだけ出す）。
 * exit_code が届いたときは 0 だけを成功とする。
 */
const successOutput = (tr) => {
  if (typeof tr === "string") {
    const ls = tr.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !/^注意:/.test(l));
    return ls.length === 1 && WORK_ID_ONE.test(ls[0]) ? ls[0] : null;
  }
  if (!tr || typeof tr !== "object" || Array.isArray(tr) || tr.interrupted === true) return null;
  if (tr.exit_code !== undefined ? tr.exit_code !== 0 : tr.interrupted !== false) return null;
  return [tr.stdout, tr.output].filter((s) => typeof s === "string").join("\n");
};

/**
 * PostToolUse: 成功した `brw work start|resume` の作業 ID を、ホストのセッションに関連付ける。
 * 出力は作業 ID の探索にだけ使い、採用は状態ファイルで決める（現在の作業で、中断中でなく、公開済みでないこと）。
 * 条件を満たさない・判定できない場合は何も書かない。応答は返さない。
 */
function recordWorkStart(input) {
  try {
    const ev = eventOf(input);
    if (!ev || ev.tool_name !== "Bash" || typeof ev.tool_input?.command !== "string") return;
    const cwd = cwdOf(ev);
    const session = sessionOf(ev);
    if (!cwd || !session) return;
    const call = workCallOf(ev.tool_input.command, cwd);
    if (!call) return;
    const out = successOutput(ev.tool_response);
    if (out === null) return;
    const ids = [...new Set(out.match(WORK_ID_IN_TEXT) ?? [])];
    const file = stateFileOf(call.dir);
    if (!file) return;
    const { state, error } = load(file);
    if (error) return;
    const cur = state.current;
    if (typeof cur !== "string" || !ids.includes(cur)) return;
    if (call.workId !== undefined && call.workId !== cur) return;
    const w = state.works[cur];
    if (!w || w.pausedReason || w.status === "published") return;
    if (call.kind === "start" && w.status !== "inProgress") return;
    // 開始の関連付けは、別のセッションが関連付け済みの作業を上書きしない（再開は明示の再開として置き換える）
    attachSession(call.dir, cur, session, { onlyIfUnset: call.kind === "start" });
  } catch {
    // 関連付けに失敗しても、ホストの処理は止めない（記録されないだけ）
  }
}

/**
 * 作業が終了時の案内の対象か。準備済み（ready）で push が残る作業、または push 済みで PR が残る作業。
 * 明示禁止で残りの操作が無い作業、中断済み、公開済みは対象外。準備の後に HEAD が変わった作業は "stale"。
 */
function pendingOf(w, head) {
  if (!w || typeof w !== "object" || w.status === "published" || w.pausedReason) return null;
  const r = restrictionsOf(w);
  const publication = w.ready?.publication;
  if (w.status === "ready") {
    if (r.noPush) return null;
    return w.ready?.headOid === head ? "ready" : "stale";
  }
  if (w.status === "pushed") {
    if (publication === "pr" && r.noPr) return null;
    return "pushed";
  }
  return null;
}

/**
 * 公開の案内（16.3 で残りの案内と分けた既存の処理）の本文。セッションに結び付いた、準備済みで未公開の作業だけを案内する。
 * セッション ID・状態ファイル・HEAD が無い・読めないときは null。この案内の中だけで止まり、残りの案内には影響させない。読み取りだけを行い、状態を書き換えない。
 */
function publishGuidance(ev, remainder = null) {
  try {
    const cwd = cwdOf(ev);
    const session = sessionOf(ev);
    if (!cwd || !session) return null;
    const file = stateFileOf(cwd);
    if (!file) return null;
    const { state, error } = load(file);
    if (error) return null;
    const head = git(cwd, "rev-parse", "--verify", "HEAD");
    if (!head) return null;
    const lines = [];
    const pending = [];
    for (const w of Object.values(state.works)) {
      if (!w || w.sessionId !== session) continue;
      const kind = pendingOf(w, head);
      if (kind === null) continue;
      const id = w.workId;
      pending.push({ id, kind });
      if (kind === "stale") lines.push(`- 作業 ${id}: 準備の後に HEAD が変わりました。\`${BRW_RUN} work resume --work ${id}\` で再開して準備をやり直すか、\`${BRW_RUN} work pause --work ${id} --reason\`（具体的な理由を書く）で中断してください。`);
      else lines.push(`- 作業 ${id}: 公開を続けるには、\`${BRW_RUN} pr --dry-run --work ${id}\` で計画を作り、表示された案内（利用者が自分の端末で \`${BRW_RUN} pr --confirmed --work ${id}\` を実行する）に従ってください。中断するなら、具体的な理由を書いて \`${BRW_RUN} work pause --work ${id} --reason\` を実行してください。`);
    }
    if (lines.length === 0) return null;
    if (remainder) {
      const ids = pending.map(({ id }) => id).join("・");
      const stale = pending.some(({ kind }) => kind === "stale");
      return `準備済みで公開が終わっていない作業 ${ids} があります。${stale ? "準備後に HEAD が変わっているため、作業を再開して準備をやり直してください。" : "残りへの対応後、公開を続けるか中断してください。"}`;
    }
    return `準備済みで公開が終わっていない作業があります。次のいずれかを行ってから終了してください。\n${lines.join("\n")}`;
  } catch {
    return null;
  }
}

/**
 * 残りの案内（16.3）の本文。リポジトリの全 worktree の Git の状態だけで評価する（セッション・状態ファイル・HEAD に依存しない）。
 * 各 worktree の push 禁止は、その worktree の作業の制限（restrictionsFor）か、
 * 宣言の autoApprove.push が明示的に false のとき真（未登録の既定の false とは区別する）。読み取りだけを行い、判定できなければ null。
 */
function remainderGuidanceOf(ev) {
  const cwd = cwdOf(ev);
  if (!cwd) return null;
  return remainderGuidanceForCwd(cwd);
}

/**
 * 残りの案内の本文（16.4 で Stop と brw guard --finish が共用する）。
 * 残りが無い・判定できないときは null（案内しない側に倒す）。読み取りだけを行う。
 */
export function remainderGuidanceForCwd(cwd) {
  try {
    const remainders = remaindersOf(cwd);
    if (remainders.length === 0) return null;
    // 宣言は本体（先頭の worktree）から読む（remaindersOf と同じ読み方。実パスは -z の一覧から取る）
    const declaredNoPush = declaredNoPushOf(cwd);
    const items = remainders.map((r) => ({ ...r, noPush: declaredNoPush || restrictionsFor(r.path).noPush === true }));
    return remainderGuidance(items, { noPush: false, cwd });
  } catch {
    return null;
  }
}

/**
 * Stop: 公開の案内（準備済みで未公開の作業）と残りの案内（作業ブランチの未コミット・未 push）を、1 つの block にまとめる。
 * 残りがあるときは次の手順を 1 件にし、準備済みの作業は結論に添える。読み取りだけを行う。
 * stop_hook_active が真なら、どちらも案内せず終了させる（案内の繰り返しによる無限ループを防ぐ）。両方とも無ければ案内しない。
 */
function stopGuidance(input) {
  try {
    const ev = eventOf(input);
    if (!ev || ev.stop_hook_active === true) return null;
    const remainder = remainderGuidanceOf(ev);
    const publication = publishGuidance(ev, remainder);
    if (remainder === null) return publication === null ? null : { decision: "block", reason: PREFIX + publication };
    if (publication === null) return { decision: "block", reason: remainder };
    const [headline, ...steps] = remainder.split("\n");
    return { decision: "block", reason: [`${headline} ${publication}`, ...steps].join("\n") };
  } catch {
    return null;
  }
}

// ---- 続きの作業の案内（UserPromptSubmit）と再開の関連付け（PostToolUse の brw pr の成功）（brw-pr-handoff 9.4） ----

/** 案内の文字数の上限。モデルへ渡す文脈なので短く保つ。 */
const RESUME_MAX = 500;

/**
 * 表示や案内文を乱す文字（制御・書式・行区切り・私用・未割り当て・代理）を除き、空白を 1 つにまとめる。
 * 空白の扱いを先に決めるため、改行や行区切りは空白になる。\p 指定で書くため、ソースに生の文字は入らない。
 */
export function harmlessText(s) {
  return String(s).replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}]/gu, "").replace(/ +/g, " ").trim();
}

/**
 * 本体（メインの worktree）の場所。実行先（cwd・cd 先）のリポジトリの本体を使う。
 * 実行先が Git のリポジトリでないときは、CLAUDE_PROJECT_DIR が <本体>/.worktree/<別名> の形（配置先）のときの本体を使う。旧置き場の形では導かない（要件 7.4。旧置き場は配置先として認めない）。
 * ただし実行先が消えている（削除済みの作業場所）ときは、その実行先が導いた本体の配下（<本体>/ で始まり、.. を含まない）のときだけ使う。
 * どれにも当てはまらなければ null（付けない側に倒す）。読み取りだけを行う。UserPromptSubmit と PostToolUse（brw pr）が共通で使う。
 * strict（PostToolUse）のときは、存在する Git の外の実行先からは導出しない（消えている実行先の導出だけを認める）。
 */
function mainOfStart(start, { strict = false } = {}) {
  const direct = start ? mainWorktreeOf(start) : null;
  if (direct) return direct;
  if (strict && (!start || existsSync(start))) return null;
  const pd = process.env.CLAUDE_PROJECT_DIR;
  const m = typeof pd === "string" ? /^(.+)[\\/]\.worktree[\\/][^\\/]+$/.exec(pd) : null;
  if (!m) return null;
  if (start && !existsSync(start)) {
    if (start.split(/[\\/]/).includes("..") || !resolve(start).startsWith(resolve(m[1]) + sep)) return null;
  }
  return mainWorktreeOf(m[1]);
}

/**
 * 案内の文面。ブランチ名は無害化して入れる。BRW の実行形（絶対パス）で長すぎるときは短い形（brw）にし、
 * それでも上限を超えるなら null（案内しない側に倒す）。
 */
function resumeTextOf(branch) {
  const b = harmlessText(branch);
  const make = (run) => `${PREFIX}作業ブランチ ${b} の作業場所は削除済みです。この PR の続きの作業（検証のやり直し・レビューの指摘への対応など）なら \`${run} resume ${b}\` で作業場所を作り直してください。新しい作業なら \`${run} create <名前>\` を使ってください（新しい依頼なら、この案内は無視してかまいません）。`;
  for (const run of [BRW_RUN, "brw"]) {
    const text = make(run);
    if (text.length <= RESUME_MAX) return text;
  }
  return null;
}

/**
 * UserPromptSubmit: 続きの作業の案内を文脈（additionalContext）として返す。
 * 対象が無い・判定できない・例外のときは何も返さない。読み取りだけを行い、作業場所・記録・通信は変えない（作業場所は brw resume が作る）。
 */
function resumeGuidanceOf(input) {
  try {
    const ev = eventOf(input);
    if (!ev) return null;
    const session = sessionOf(ev);
    if (!session) return null;
    const start = mainOfStart(cwdOf(ev));
    if (!start) return null;
    const entry = resumableFor(start, session, new Date());
    if (!entry) return null;
    const text = resumeTextOf(entry.branch);
    if (text === null) return null;
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } };
  } catch {
    return null;
  }
}

/**
 * 信頼済みの `node <brw.mjs の実体> pr …` の呼び出しか。オプションの形は問わない（失敗した実行は成功の判定で外す）。
 * 戻り値: null（pr ではない・信頼できない）| { dir }
 */
function brwPrCallOf(command, cwd) {
  const cd = stripCd(command);
  if (!cd.ok) return null;
  const w = scanWords(cd.rest);
  if (!w || w[0] !== "node" || w[2] !== "pr") return null;
  const dir = cd.dir === null ? cwd : resolve(cwd, cd.dir);
  if (w[1] === undefined || !isTrustedCli(resolve(dir, w[1]))) return null;
  return { dir };
}

/**
 * PreToolUse: 信頼済みの brw pr の呼び出しを実行の前に見て、セッションの手がかり（メモ）を書く（brw-pr-handoff 9.7）。
 * 実機の Claude Code は、片付けつきの brw pr を「終了コード 1」と報告し PostToolUse を送らないことがあるため、実行前に残す。
 * 判定と応答は変えない（副作用はメモだけ）。対象外・書けないときは何もせず、例外も出さない。
 */
function recordSessionHint(input) {
  try {
    const ev = eventOf(input);
    if (!ev || ev.tool_name !== "Bash" || typeof ev.tool_input?.command !== "string") return;
    const cwd = cwdOf(ev);
    const session = sessionOf(ev);
    if (!cwd || !session) return;
    const call = brwPrCallOf(ev.tool_input.command, cwd);
    if (!call) return;
    const main = mainOfStart(call.dir, { strict: true });
    if (!main) return;
    writeSessionHint(main, { sessionId: session, dir: realpathSync(call.dir), now: new Date() });
  } catch {
    // メモを書けなくても、判定と応答は変えない
  }
}

/** brw pr の出力の本文。Claude のオブジェクトは既存の successOutput（成功のときだけ本文）、Codex の文字列はそのまま。 */
const prOutputText = (tr) => (typeof tr === "string" ? tr : successOutput(tr));

/** 案内の行の見出し（末尾の空白を除いた RESUME_LINE_HEAD）。本文が空の行も見出しで判定する。 */
const RESUME_HEADING = RESUME_LINE_HEAD.trimEnd();
/** 正規表現の文字を文字どおりに一致させる。 */
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// pr-flow が生成する 2 形式の行全体（本文の後ろに余計な文字があれば一致しない）。CLI の部分は shq で単一引用符に入る
const RESUME_NODE_RE = /^node '(?:[^']|'\\'')*' resume ([\w./-]+|'(?:[^']|'\\'')*')$/;
const RESUME_MANUAL_RE = new RegExp(`^brw resume \`([^\`]+)\`${escapeRe(RESUME_MANUAL_NOTE)}$`);

/**
 * 案内の行（見出しで始まる 1 行）からブランチ名を取り出す。
 * 行全体が pr-flow の生成する 2 形式のどちらかに一致するときだけ取り出す。見出しだけ・末尾に余計な本文のある行は null。
 */
function branchOfResumeLine(line) {
  if (!line.startsWith(RESUME_LINE_HEAD)) return null;
  const rest = line.slice(RESUME_LINE_HEAD.length);
  const manual = RESUME_MANUAL_RE.exec(rest);
  if (manual) return manual[1];
  const node = RESUME_NODE_RE.exec(rest);
  if (!node) return null;
  const v = node[1];
  return v.startsWith("'") ? v.slice(1, -1).replace(/'\\''/g, "'") : v;
}

/**
 * brw pr（片付けの後）の出力から、案内の行（見出し「続きの再開:」）のブランチ名を 1 つ取り出す。
 * エラーの行があるとき、見出しの行が無いとき、見出しの行のうち 1 つでも取り出せないとき（本文が空を含む）、
 * ブランチが 2 種類以上のときは null（付けない側に倒す）。
 */
function resumeBranchOfPrOutput(text) {
  const ls = text.split("\n").map((l) => l.trim());
  if (ls.some((l) => l.startsWith("エラー:"))) return null;
  const lines = ls.filter((l) => l.startsWith(RESUME_HEADING));
  if (lines.length === 0) return null;
  const names = new Set();
  for (const l of lines) {
    const b = branchOfResumeLine(l);
    if (b === null) return null;
    names.add(b);
  }
  return names.size === 1 ? [...names][0] : null;
}

/**
 * PostToolUse: 信頼済みの brw pr が成功したとき、直近 2 分以内の再開の記録（sessionId が空の最新 1 件）にセッションを付ける。
 * 成功の根拠は、出力に案内の行があり、エラーの行が無いこと（Claude のオブジェクトは従来の成功判定も満たすこと）。
 * 付けるのは案内の行のブランチの記録だけ。本体は cwd（削除済みなら CLAUDE_PROJECT_DIR の導出）で決め、決まらなければ付けない。出力の内容では本体を決めない。応答は返さず、失敗しても何もしない。
 */
function attachResumeSession(input) {
  try {
    const ev = eventOf(input);
    if (!ev || ev.tool_name !== "Bash" || typeof ev.tool_input?.command !== "string") return;
    const cwd = cwdOf(ev);
    const session = sessionOf(ev);
    if (!cwd || !session) return;
    const call = brwPrCallOf(ev.tool_input.command, cwd);
    if (!call) return;
    const text = prOutputText(ev.tool_response);
    if (text === null) return;
    const branch = resumeBranchOfPrOutput(text);
    if (branch === null) return;
    const main = mainOfStart(call.dir, { strict: true });
    if (!main) return;
    attachResumeRecord(main, session, new Date(), { branch });
  } catch {
    // 関連付けに失敗しても、ホストの処理は止めない（記録されないだけ）
  }
}

/** ホストのイベントを処理し、応答（オブジェクトまたは null）を返す。 */
export function handleHook(host, event, input) {
  if (!HOST_EVENTS[host]?.includes(event)) return null;
  // PostToolUse は関連付けだけを行い、応答は返さない。Stop は Claude・Codex とも block の形で案内する
  if (event === "PostToolUse") {
    recordWorkStart(input);
    attachResumeSession(input);
    return null;
  }
  if (event === "Stop") return stopGuidance(input);
  if (event === "UserPromptSubmit") return resumeGuidanceOf(input);
  // PreToolUse: 判定の前に、片付けの手がかり（メモ）だけを書く（判定・応答は変えない）
  if (event === "PreToolUse") recordSessionHint(input);
  return responseOf(host, event, decideHook(host, event, input));
}

/** 標準入力の文字列を処理し、標準出力へ書く文字列を返す（応答が無ければ空文字）。 */
export function runHook(host, event, text) {
  const r = handleHook(host, event, text);
  return r ? JSON.stringify(r) : "";
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
if (isMain) {
  let text = "";
  for await (const c of process.stdin) text += c;
  const out = runHook(process.argv[2], process.argv[3], text);
  if (out) process.stdout.write(out);
}
