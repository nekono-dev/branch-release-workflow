// 完了公開の作業状態（brw-enforcement 4.1）と公開準備の確定（4.2）・公開計画の発行と検証（4.3）・push の実行と照合（4.4）:
// 作業 ID の発行、同一 worktree の別作業の区別、中断と明示再開、操作別の結果と作業の禁止の保存、
// 完了申告と取り込み先の確定（markReady）、許可された書き込みだけの計画（issuePlan・checkPlan）、
// 計画どおりの push（runPush）を扱う。PR の作成・再利用（4.5、publish-pr.mjs）・フック接続（6.x）には踏み込まない。
// GitHub の API へは通信しない（計画の発行は読み取りと状態の記録だけ。push と遠隔 ref の読み取りは git の通信で行う）。
// 既存 PR の検索結果と対象リポジトリ ID は、呼び出し側が GitHub クライアントで確認済みの値を受け取る。
// 外部依存なし（Node 標準ライブラリのみ）。
//
// 状態は worktree ごとに 1 つのファイルへ保存する（Git の共通ディレクトリ配下 brw/work/<worktree の識別子>.json）。
// 更新はロックを取り、同じ場所の一時ファイルへ書いてから置き換える（読む側が書きかけを見ない）。
// 同時に更新された・壊れている・読めない場合は安全側に倒す（新しい作業は始めず、禁止は維持されたものとして扱う）。
// PR 本文・資格情報は保存しない。保存するのは決まった項目だけで、自由文は秘密らしい値を伏せて長さを制限する。
import { githubRepoOf, unknownDestinationText } from "./remote-url.mjs";
import { randomBytes, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { classifyBranch, configMatchesHead, currentBranch, git, loadConfig, repoRoot } from "./lib.mjs";
import { classifyCommand } from "./operation-policy.mjs";
import { evaluateAll } from "./operation-decision.mjs";

/** 作業の状態。準備済み以降の遷移は 4.2〜4.5 が使う。 */
export const WORK_STATUSES = ["inProgress", "ready", "pushed", "published"];
/** 状態の遷移（元 → 先）。公開済みからは戻らない。 */
const TRANSITIONS = {
  inProgress: ["ready"],
  ready: ["inProgress", "pushed", "published"],
  pushed: ["published"],
  published: [],
};
/** 操作別の結果。成功・対象外・明示禁止による省略・通常確認待ち・失敗。 */
export const RESULT_OUTCOMES = ["success", "notApplicable", "prohibited", "needsApproval", "failed"];
export const RESULT_OPERATIONS = ["push", "pr"];

const STATE_VERSION = 1;
const WORK_ID = /^w-[a-z0-9]+-[0-9a-f]{8}$/;
const SESSION_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const CODE = /^[a-z][a-z0-9-]{0,39}$/;
const TEXT_MAX = 200;
const LOCK_STALE_MS = 60_000;

export const fail = (kind, message) => ({ ok: false, error: { kind, message } });

/**
 * 記録してよい URL を `origin + pathname` に正規化して返す。https 以外、認証情報・クエリ・フラグメント付き、長すぎるものは null。
 * 秘密情報が URL から状態ファイルへ入らないようにする。
 */
export function safeUrl(text) {
  if (typeof text !== "string" || text.length > 500 || /[\s"'<>]/.test(text) || /[?#]/.test(text)) return null;
  let u;
  try { u = new URL(text); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || !u.host) return null;
  return u.origin + u.pathname;
}

/** 資格情報らしい文字列を伏せ、長さを制限する。自由文を状態へ保存する前に必ず通す。 */
const redact = (text) => String(text)
  .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, "***")
  .replace(/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***")
  .replace(/(token|password|passwd|secret|authorization)\s*[=:]\s*\S+/gi, "$1=***")
  .replace(/(:\/\/)[^\s/@]+@/g, "$1***@")
  .replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);

// ---- 保存場所 ----

/** 状態ファイルの場所。Git のリポジトリの外なら null。同じ worktree（作業ディレクトリ）は同じファイルになる。 */
export function stateFileOf(cwd) {
  const top = repoRoot(cwd);
  const common = git(cwd, "rev-parse", "--git-common-dir");
  if (!top || !common) return null;
  let real;
  try { real = realpathSync(top); } catch { return null; }
  const id = createHash("sha256").update(real).digest("hex").slice(0, 16);
  return join(resolve(cwd, common), "brw", "work", `${id}.json`);
}

const worktreeIdOf = (file) => file.slice(file.lastIndexOf("/") + 1, -".json".length);

/** 状態を読む。ファイルが無ければ空の状態、壊れていれば error。 */
export function load(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { state: { version: STATE_VERSION, worktreeId: worktreeIdOf(file), current: null, works: {}, plans: [] } };
    return { error: `作業状態を読めません: ${e.code ?? e.message}` };
  }
  try {
    const s = JSON.parse(text);
    if (s?.version !== STATE_VERSION || typeof s.works !== "object" || s.works === null || Array.isArray(s.works)) throw new Error("形式が違います");
    // 計画の配列は作業の記録とは別の項目。無い状態（計画を持つ前に作られた記録）は空として扱う
    if (s.plans !== undefined && !Array.isArray(s.plans)) throw new Error("計画の形式が違います");
    return { state: { ...s, current: typeof s.current === "string" ? s.current : null, plans: Array.isArray(s.plans) ? s.plans : [] } };
  } catch (e) {
    return { error: `作業状態が壊れています（${e.message}）。作業の禁止は維持されたものとして扱います。状態ファイルを確認してください: ${file}` };
  }
}

/** 一時ファイルへ書いてから置き換える。 */
function save(file, state) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(state, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** 60 秒を超え、持ち主のプロセスもいないロックか。 */
const isStale = (file) => {
  const pid = Number(readFileSync(file, "utf8"));
  return Date.now() - statSync(file).mtimeMs > LOCK_STALE_MS && !(pid > 0 && alive(pid));
};

/** ロックを取る。取れなければ待ち、期限内に取れなければ null。持ち主がいなくなった古いロックは外す。 */
export function acquire(lockFile, waitMs) {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lockFile, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") return null;
    }
    try {
      if (isStale(lockFile)) {
        // 確認と削除の間に別の待機側が新しいロックを取っても消さないよう、一意の名前へ移してから改めて確認する
        const moved = `${lockFile}.stale.${process.pid}.${randomBytes(4).toString("hex")}`;
        renameSync(lockFile, moved);
        if (isStale(moved)) rmSync(moved, { force: true });
        else {
          // 移したのは新しく取られたロックだった。元の名前へ戻す（戻せなければ相手が取り直した後なので触れない）
          try { linkSync(moved, lockFile); } catch { /* 既に別のロックがある */ }
          rmSync(moved, { force: true });
        }
      }
    } catch { /* 読めなければ次の周回で再試行 */ }
    if (Date.now() >= until) return null;
    sleep(20);
  }
}

/**
 * 状態ファイルを直接指して、この作業の記録だけを取り除く（worktree が消えた後でも使える）。
 * 他の記録が 1 つでも残るときはファイルを残し、残らなければファイルを削除する。壊れた状態には触れない。
 * @returns {{ok: true, removedFile: boolean} | {ok: false, error: {kind: string, message: string}}}
 */
export function removeWorkRecordAt(file, workId, { lockWaitMs = 3000 } = {}) {
  const lock = `${file}.lock`;
  if (!existsSync(file)) return { ok: true, removedFile: false };
  if (!acquire(lock, lockWaitMs)) return fail("conflict", "別の処理が作業状態を更新中です。");
  try {
    const { state, error } = load(file);
    if (error) return fail("conflict", error);
    delete state.works[workId];
    if (state.current === workId) state.current = null;
    // この作業の計画も一緒に取り除く（分岐元の計画は作業に属さないので残す）
    state.plans = state.plans.filter((p) => p.workId !== workId);
    if (Object.keys(state.works).length > 0 || state.plans.length > 0) {
      save(file, state);
      return { ok: true, removedFile: false };
    }
    rmSync(file, { force: true });
    return { ok: true, removedFile: true };
  } catch (e) {
    return fail("conflict", `作業状態を削除できません: ${e.code ?? e.message}`);
  } finally {
    rmSync(lock, { force: true });
    // 状態ファイルが無くなったときは、公開の実行ロックの残りも片付ける
    if (!existsSync(file)) rmSync(`${file}.run.lock`, { force: true });
  }
}

/**
 * 状態をロックの中で読み、`fn(state)` で更新する。`fn` が結果（ok:false なら保存しない）を返す。
 * 壊れた状態には書かない（上書きして禁止を失わないため）。
 */
export function update(cwd, fn, { lockWaitMs = 3000, allowCorrupt = false } = {}) {
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  if (!acquire(lock, lockWaitMs)) return fail("conflict", "別の処理が作業状態を更新中です。少し待ってからやり直してください。");
  try {
    const { state, error } = load(file);
    if (error && !allowCorrupt) return fail("conflict", error);
    const out = fn(state);
    if (out.ok) save(file, state);
    return out;
  } catch (e) {
    return fail("conflict", `作業状態を保存できません: ${e.code ?? e.message}`);
  } finally {
    rmSync(lock, { force: true });
  }
}

export const now = () => new Date().toISOString();
// 中断は次の副作用を保留するため、セッションの関連付けも外す（終了時の案内の対象から外れる。再開時にホストが付け直す）
const pauseRecord = (w, reason) => { w.pausedReason = redact(reason); delete w.sessionId; w.updatedAt = now(); };
export const idError = (id) => (typeof id === "string" && WORK_ID.test(id) ? null : fail("invalidInput", "作業 ID の形式が正しくありません。"));
const sessionError = (s) => (s === undefined || (typeof s === "string" && SESSION_ID.test(s)) ? null : fail("invalidInput", "セッション ID の形式が正しくありません。"));

/** 現在の作業が別の作業なら、その作業を中断として記録する（公開済みは対象外）。 */
function interruptCurrent(state, nextId, reason) {
  const cur = state.works[state.current];
  if (cur && state.current !== nextId && cur.status !== "published" && !cur.pausedReason) pauseRecord(cur, reason);
}

// ---- 公開 API ----
// いずれも { ok: true, ... } か { ok: false, error: { kind, message } } を返す。kind は invalidInput（入力が不正）か conflict（状態が合わない・衝突）。

/** 新しい変更作業を始め、作業 ID を発行する。同じセッション・HEAD でも別の ID になり、以前の作業の状態は引き継がない。 */
export function startWork(cwd, { sessionId, lockWaitMs } = {}) {
  const bad = sessionError(sessionId);
  if (bad) return bad;
  const branch = currentBranch(cwd);
  if (!branch) return fail("invalidInput", "現在のブランチを確定できないため（detached HEAD など）、作業を始めません。");
  return update(cwd, (state) => {
    let workId;
    do workId = `w-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`; while (state.works[workId]);
    interruptCurrent(state, workId, "別の作業を始めたため中断");
    const t = now();
    const work = { workId, worktreeId: state.worktreeId, branch, status: "inProgress", restrictions: { noPush: false, noPr: false }, results: {}, createdAt: t, updatedAt: t };
    if (sessionId) work.sessionId = sessionId;
    state.works[workId] = work;
    state.current = workId;
    return { ok: true, work };
  }, { lockWaitMs });
}

/** 作業の次の副作用を保留する。理由は必須。 */
export function pauseWork(cwd, workId, reason, { lockWaitMs } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  if (typeof reason !== "string" || !redact(reason)) return fail("invalidInput", "中断の理由を指定してください。");
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    if (w.status === "published") return fail("conflict", "公開済みの作業は中断できません。");
    pauseRecord(w, reason);
    if (state.current === workId) state.current = null;
    return { ok: true, work: w };
  }, { lockWaitMs });
}

/**
 * 作業 ID を明示して再開する。同じ worktree・ブランチの作業だけ再開でき、会話や HEAD からの推測はしない。
 * 準備済みの記録があり、その後に HEAD が進んでいたら準備済みを取り消す（検証と公開対象を取り直させる）。
 */
export function resumeWork(cwd, workId, { sessionId, lockWaitMs } = {}) {
  const bad = idError(workId) ?? sessionError(sessionId);
  if (bad) return bad;
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    if (w.status === "published") return fail("conflict", "公開済みの作業は再開できません。");
    const branch = currentBranch(cwd);
    if (branch !== w.branch) return fail("conflict", `作業 ${workId} のブランチは ${w.branch} ですが、現在は ${branch ?? "ブランチなし"} です。作業のブランチに戻ってから再開してください。`);
    interruptCurrent(state, workId, "別の作業を再開したため中断");
    if (w.ready && w.ready.headOid !== git(cwd, "rev-parse", "HEAD")) {
      delete w.ready;
      w.status = "inProgress";
      // 古い公開の成功記録を残すと、4.2 以降が公開済みと誤認する
      if (w.results && typeof w.results === "object") for (const op of RESULT_OPERATIONS) delete w.results[op];
    }
    delete w.pausedReason;
    if (sessionId) w.sessionId = sessionId;
    w.updatedAt = now();
    state.current = workId;
    return { ok: true, work: w };
  }, { lockWaitMs });
}

/**
 * 作業をホストのセッションに関連付ける（PostToolUse から呼ぶ）。現在の作業で、公開済みでない場合だけ書き込む。
 * 作業が現在の作業でなければ（別の作業・中断中・記録なし）関連付けず conflict を返す。
 * onlyIfUnset が真なら、別のセッションが関連付け済みの作業を上書きしない（work start の関連付けに使う）。
 */
export function attachSession(cwd, workId, sessionId, { lockWaitMs, onlyIfUnset = false } = {}) {
  const bad = idError(workId) ?? (typeof sessionId === "string" && SESSION_ID.test(sessionId) ? null : fail("invalidInput", "セッション ID の形式が正しくありません。"));
  if (bad) return bad;
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    if (state.current !== workId) return fail("conflict", `作業 ${workId} は現在の作業ではないため、セッションに関連付けません。`);
    if (w.status === "published") return fail("conflict", "公開済みの作業は関連付けません。");
    if (onlyIfUnset && w.sessionId !== undefined && w.sessionId !== sessionId) return fail("conflict", "作業は別のセッションに関連付け済みのため、関連付けを変えません。");
    w.sessionId = sessionId;
    w.updatedAt = now();
    return { ok: true, work: w };
  }, { lockWaitMs });
}

/** 作業の禁止（push・PR 作成）を追加する。外すことはできない（追加指示は厳しくする方向だけ）。 */
export function setRestrictions(cwd, workId, restrictions, { lockWaitMs } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  const keys = Object.keys(restrictions ?? {});
  if (keys.some((k) => (k !== "noPush" && k !== "noPr") || typeof restrictions[k] !== "boolean")) return fail("invalidInput", "禁止は noPush・noPr（真偽値）で指定してください。");
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    w.restrictions = restrictionsOf(w);
    for (const k of keys) if (restrictions[k]) w.restrictions[k] = true;
    w.updatedAt = now();
    return { ok: true, work: w };
  }, { lockWaitMs });
}

/** 操作別の結果を記録する。保存するのは outcome・code・https の url だけで、PR 本文や詳細な文面は保存しない。 */
export function recordResult(cwd, workId, operation, result, { lockWaitMs } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  if (!RESULT_OPERATIONS.includes(operation)) return fail("invalidInput", `操作は ${RESULT_OPERATIONS.join("・")} のいずれかで指定してください。`);
  if (!RESULT_OUTCOMES.includes(result?.outcome)) return fail("invalidInput", `結果は ${RESULT_OUTCOMES.join("・")} のいずれかで指定してください。`);
  if (result.code != null && !(typeof result.code === "string" && CODE.test(result.code))) return fail("invalidInput", "理由の識別子の形式が正しくありません。");
  const url = result.url != null ? safeUrl(result.url) : null;
  if (result.url != null && !url) return fail("invalidInput", "URL は認証情報・クエリ・フラグメントを含まない https のものだけ記録できます。");
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    const rec = { outcome: result.outcome, code: result.code ?? null };
    if (url) rec.url = url;
    w.results[operation] = rec;
    w.updatedAt = now();
    return { ok: true, work: w };
  }, { lockWaitMs });
}

/** 状態（inProgress・ready・pushed・published）を決まった遷移だけで進める。公開済みになった作業は現在の作業から外れる。 */
export function setStatus(cwd, workId, status, { lockWaitMs } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  if (!WORK_STATUSES.includes(status)) return fail("invalidInput", `状態は ${WORK_STATUSES.join("・")} のいずれかで指定してください。`);
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    if (!TRANSITIONS[w.status].includes(status)) return fail("conflict", `作業の状態を ${w.status} から ${status} へは変更できません。`);
    w.status = status;
    w.updatedAt = now();
    if (status === "published") {
      delete w.sessionId;
      if (state.current === workId) state.current = null;
    }
    return { ok: true, work: w };
  }, { lockWaitMs });
}

// ---- 完了申告と公開準備（4.2） ----

/** 判別用の code を持つ失敗の結果。kind は invalidInput（入力・宛先の不備）か conflict（状態・Git の状態との食い違い）。 */
export const failC = (kind, code, message) => ({ ok: false, error: { kind, code, message } });

// リモートの URL の読み取りは remote-url.mjs に一本化している（呼び出し側の互換のため再エクスポートする）
export { githubRepoOf };
const NAME_PART = /^[A-Za-z0-9_.-]{1,100}$/;

/** 作業ブランチの push 先リモート名（pushRemote → remote.pushDefault → 追跡先 → origin の順）。 */
/** 本体（最初の worktree）のパス。確定できなければ null。 */
export const worktreeMainOf = (cwd) => {
  const out = git(cwd, "worktree", "list", "--porcelain");
  return out?.match(/^worktree (.+)$/m)?.[1] ?? null;
};

export const remoteNameOf = (cwd, branch) => git(cwd, "config", `branch.${branch}.pushRemote`) || git(cwd, "config", "remote.pushDefault") || git(cwd, "config", `branch.${branch}.remote`) || "origin";

/** 完了申告・検証・対象リポジトリの入力を検査する。Git の状態は見ない（作業の状態とともに後で確認する）。 */
function readyInputError(input) {
  if (typeof input?.completion !== "string" || !redact(input.completion)) return failC("invalidInput", "completion-missing", "完了申告（依頼の完了条件を満たした旨）を文字列で指定してください。");
  const v = input.verification;
  if (!v || typeof v !== "object" || typeof v.passed !== "boolean" || typeof v.summary !== "string" || !redact(v.summary)) return failC("invalidInput", "verification-missing", "検証の結果（passed と要約）を指定してください。");
  if (v.passed !== true) return failC("conflict", "verification-failed", "検証が成功していないため、公開の準備はしません。");
  const r = input.repository;
  if (!r || typeof r !== "object" || !Number.isSafeInteger(r.id) || r.id <= 0 || !NAME_PART.test(r.owner ?? "") || !NAME_PART.test(r.name ?? ""))
    return failC("invalidInput", "repository-invalid", "対象リポジトリの ID（正の整数）・所有者・名前を指定してください。");
  if (input.target !== undefined && typeof input.target !== "string") return failC("invalidInput", "integration-invalid", "取り込み先は文字列のブランチ名で指定してください。");
  return null;
}

/**
 * 完了申告と取り込み先から、公開の準備を確定する（状態を ready にし、準備の記録を書く）。
 * 確定するもの: 作業 ID・worktree・開発ブランチ・head OID（HEAD が作業ブランチの先端と一致）・push 先（GitHub のリポジトリと refs/heads/<ブランチ>）・取り込み先・完了申告・検証の要約・禁止の固定。
 * 取り込み先は、呼び出し側の明示指定（target）→ 記録済みの brwBase → 宣言の baseBranch の順に決め、既存 PR（existing: findOpenPull の結果）の取り込み先と食い違えば明示指定を求めて止める。
 * 取り込み先が開発ブランチなら publication は push（PR は作らない）、保護対象・分岐元なら pr（PR を伴う公開）。
 * 未コミットの変更、検証の失敗、宛先・取り込み先が確定できない場合は準備済みにしない。PR 本文・資格情報は受け取らず記録しない。
 * @param {{completion: string, verification: {passed: boolean, summary: string}, repository: {id: number, owner: string, name: string}, target?: string, existing?: object}} input
 */
export function markReady(cwd, workId, input = {}, { lockWaitMs } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  const inputBad = readyInputError(input);
  if (inputBad) return inputBad;
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    if (w.worktreeId !== state.worktreeId) return failC("conflict", "work-worktree-mismatch", "作業の記録と worktree が一致しません。");
    if (w.status !== "inProgress") return failC("conflict", "work-status", `作業の状態が ${w.status} のため、公開の準備はできません。`);
    if (w.pausedReason) return failC("conflict", "work-paused", "中断中の作業は準備できません。`brw work resume` で再開してください。");

    const branch = currentBranch(cwd);
    if (branch !== w.branch) return failC("conflict", "work-branch-mismatch", `作業のブランチ ${w.branch} と現在のブランチ（${branch ?? "なし"}）が一致しません。`);
    const root = repoRoot(cwd);
    const loaded = root ? loadConfig(root) : { config: null, error: "Git リポジトリの外です。" };
    if (loaded.error || !loaded.config) return failC("conflict", "declaration-invalid", loaded.error ?? "宣言ファイルがありません。規則を確認できないため準備しません。");
    const config = loaded.config;
    const cls = classifyBranch(config, branch);
    if (cls !== "development") return failC("conflict", "branch-not-development", `'${branch}' は開発ブランチではない（${cls}）ため、公開の準備はできません。`);

    // 公開する内容は、コミット済みで作業ブランチの先端と一致している HEAD に限る
    const dirty = git(cwd, "status", "--porcelain");
    if (dirty === null) return failC("conflict", "git-state-unknown", "作業ツリーの状態を確認できません。");
    if (dirty !== "") return failC("conflict", "uncommitted", "未コミットの変更があるため、公開の準備はしません。commit してから再実行してください。");
    const head = git(cwd, "rev-parse", "--verify", "HEAD");
    if (!head || git(cwd, "rev-parse", "--verify", `refs/heads/${branch}`) !== head) return failC("conflict", "head-unknown", "HEAD のコミットを作業ブランチと照合できません。");

    // push 先: push 用のリモート（無ければ既定のリモート）の URL が、指定の GitHub リポジトリを指していることを確認する
    const remote = remoteNameOf(cwd, branch);
    const url = git(cwd, "remote", "get-url", "--push", remote);
    const repo = githubRepoOf(url);
    if (!repo) return failC("invalidInput", "destination-unknown", unknownDestinationText(remote, url));
    const want = input.repository;
    if (repo.owner.toLowerCase() !== want.owner.toLowerCase() || repo.name.toLowerCase() !== want.name.toLowerCase())
      return failC("invalidInput", "destination-mismatch", "push 先のリモートが指定の対象リポジトリと一致しません。");

    // 既存 PR の検索結果（findOpenPull）。確定できないなら取り込み先を決められないため止める
    const ex = input.existing;
    if (ex !== undefined && ex?.ok !== true) return failC("conflict", "pr-unconfirmed", "既存 PR の検索が確定できないため、取り込み先を決められません。");
    const pullBase = ex?.pull ? ex.pull.baseRef : null;
    if (ex?.pull && typeof pullBase !== "string") return failC("conflict", "pr-unconfirmed", "既存 PR の取り込み先を読み取れないため、取り込み先を決められません。");

    // 取り込み先: 明示指定 → 記録済みの brwBase → 宣言の既定値。記録・既定値と既存 PR が食い違えば明示指定を求める
    const recorded = git(cwd, "config", `branch.${branch}.brwBase`) || null;
    let ref;
    let source;
    if (input.target !== undefined) { ref = input.target; source = "explicit"; }
    else if (recorded) { ref = recorded; source = "recorded"; }
    else { ref = config.baseBranch; source = "declared"; }
    if (git(cwd, "check-ref-format", "--branch", ref) === null) return failC("invalidInput", "integration-invalid", `取り込み先の名前 ${ref} が正しくありません。`);
    if (ref === branch) return failC("invalidInput", "integration-self", "作業のブランチ自身は取り込み先にできません。");
    const kind = classifyBranch(config, ref);
    if (kind === "undeclared") return failC("invalidInput", "integration-undeclared", `取り込み先 '${ref}' は宣言に無いブランチです。取り込み先を明示指定してください。`);
    if (source !== "explicit" && pullBase != null && pullBase !== ref)
      return failC("conflict", "base-conflict", `既存 PR の取り込み先（${pullBase}）と${source === "recorded" ? "記録済みの分岐元" : "宣言の既定値"}（${ref}）が食い違います。取り込み先を明示指定してください。`);

    const at = now();
    w.ready = {
      headOid: head,
      repositoryId: want.id,
      pushRef: `refs/heads/${branch}`,
      integration: { repositoryId: want.id, ref, kind, source },
      publication: kind === "development" ? "push" : "pr",
      completion: redact(input.completion),
      verification: { passed: true, summary: redact(input.verification.summary) },
      restrictions: restrictionsOf(w),
      readyAt: at,
    };
    w.status = "ready";
    w.updatedAt = at;
    return { ok: true, work: w, ready: w.ready };
  }, { lockWaitMs });
}

// ---- 公開計画（4.3） ----

// 名前を安全に扱えるかの検査。シェルに渡す前の確認で、先頭に "-"（オプションとして解釈される）は認めない
export const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SAFE_REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** 版の比べ方。計画を保存するときと検証するときに同じ入力から同じ値になる。 */
const digestOf = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

/**
 * 計画の前提となる版（宣言・禁止・準備の記録・push 先）を現在の状態から求める。
 * 値は要約（ハッシュ）だけで、URL・資格情報・PR 本文は計画にも状態にも残さない。
 */
/** 宣言の版（宣言の内容と登録の状態のハッシュ）。読めなければ null。分岐元の計画・作業の計画の両方が使う。 */
export function declarationVersionOf(root) {
  if (!root) return null;
  const { config, error } = loadConfig(root);
  return error || !config ? null : digestOf({ config, registered: configMatchesHead(root) });
}

/** push 先の版（ブランチの push 先 URL のハッシュ）。URL の原文は残さない。作業の計画・分岐元の計画の両方が使う。 */
export function destinationVersionOf(cwd, branch) {
  return digestOf(git(cwd, "remote", "get-url", "--push", remoteNameOf(cwd, branch)) ?? null);
}

function versionsOf(cwd, root, w) {
  return {
    declaration: declarationVersionOf(root),
    restrictions: digestOf(restrictionsOf(w)),
    ready: digestOf(w.ready ?? null),
    destination: destinationVersionOf(cwd, w.branch),
  };
}

/** 分岐元の計画の版（宣言・push 先）。比べる順もこの順。 */
const BASE_VERSION_KEYS = ["declaration", "destination"];
/** 作業の計画の版（宣言・禁止・準備・push 先）。比べる順もこの順。 */
const WORK_VERSION_KEYS = ["declaration", "restrictions", "ready", "destination"];

/**
 * 保存した版と現在の版を、指定の順で比べ、最初に違う版のキー名を返す（同じなら null）。
 * 版を持たない旧い計画は、保存値が無い（undefined）として扱うため、現在値と違い、失効させる。
 */
function changedVersionOf(stored, current, keys) {
  const saved = stored ?? {};
  return keys.find((k) => (current[k] ?? null) !== (saved[k] ?? null)) ?? null;
}

/**
 * 分岐元の計画の版（宣言・push 先）を現在の状態と比べる（読み取りのみ）。
 * 戻り値: 違う版の名前（例: "destination-changed"）、同じなら null。通信や項目の比較より前に使う。
 */
export function staleBaseVersionOf(cwd, branch, plan) {
  const current = { declaration: declarationVersionOf(repoRoot(cwd)), destination: destinationVersionOf(cwd, branch) };
  const key = changedVersionOf(plan.versions, current, BASE_VERSION_KEYS);
  return key ? `${key}-changed` : null;
}

/**
 * 計画の前提（作業の状態・worktree・ブランチ・HEAD・作業ツリー）を照合する。読み取りのみ。
 * 問題があれば失敗の結果、なければ確認した値（ok・branch・head・root）を返す。
 */
function workGitState(cwd, state, w) {
  if (w.worktreeId !== state.worktreeId) return failC("conflict", "work-worktree-mismatch", "作業の記録と worktree が一致しません。");
  if (w.status !== "ready" && w.status !== "pushed") return failC("conflict", "work-status", `作業の状態が ${w.status} のため、計画は扱えません。`);
  if (w.pausedReason) return failC("conflict", "work-paused", "中断中の作業は計画できません。`brw work resume` で再開してください。");
  if (!w.ready) return failC("conflict", "work-not-ready", "準備済みの記録がありません。先に公開の準備を確定してください。");
  const branch = currentBranch(cwd);
  if (branch !== w.branch) return failC("conflict", "work-branch-mismatch", `作業のブランチ ${w.branch} と現在のブランチ（${branch ?? "なし"}）が一致しません。`);
  const head = git(cwd, "rev-parse", "--verify", "HEAD");
  if (!head || head !== w.ready.headOid) return failC("conflict", "head-changed", "準備時の commit と現在の HEAD が一致しません。公開の準備をし直してください。");
  const dirty = git(cwd, "status", "--porcelain");
  if (dirty === null) return failC("conflict", "git-state-unknown", "作業ツリーの状態を確認できません。");
  if (dirty !== "") return failC("conflict", "uncommitted", "未コミットの変更があるため、計画は扱えません。");
  const root = repoRoot(cwd);
  if (!root) return failC("invalidInput", "declaration-invalid", "Git リポジトリの外です。");
  return { ok: true, branch, head, root };
}

// ---- 計画の保存と照合項目（brw-core-slim 8.1・U1） ----

/** 計画の状態。有効（承認を待つ）・使用済み（8.3 が消費した）。新しい計画を作ると、同じ作業の有効な計画は取り除く。 */
export const PLAN_VALID = "valid";
export const PLAN_CONSUMED = "consumed";

const sha256Hex = (text) => createHash("sha256").update(text).digest("hex");

/**
 * push 先の URL を正規化する（照合と計画 ID に使う）。`git remote get-url --push` の値をそのまま渡す。
 * 次の規則で userinfo（`user@` など）を扱う。
 * - コロンを含む userinfo（`user:password@`）は資格情報として常に除く
 * - http・https の userinfo（トークンだけの `token@` を含む）は資格情報として常に除く
 * - ssh・git+ssh のスキーム、または scp 形式（[user@]host:path）で、コロンを含まない userinfo（ユーザー名）は残す。
 *   ssh の接続先（`ssh -G` の User・Match user）はユーザー名で変わりうるため、計画 ID に反映する
 * ホストは小文字にし、ポートとパスは残す（ポートが違えば別の URL）。scp 形式は ssh://[user@]host/path に直す。
 */
export function normalizePushUrl(raw) {
  const s = String(raw ?? "").trim();
  const sshLike = (scheme) => scheme === "ssh" || scheme === "git+ssh";
  let m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/]*)(\/.*)?$/.exec(s);
  if (m) {
    const [, scheme0, authority, path = ""] = m;
    const scheme = scheme0.toLowerCase();
    const at = authority.lastIndexOf("@");
    const userinfo = at >= 0 ? authority.slice(0, at) : null;
    const hostport = authority.slice(at + 1).toLowerCase();
    const keepUser = userinfo !== null && !userinfo.includes(":") && sshLike(scheme);
    return `${scheme}://${keepUser ? `${userinfo}@` : ""}${hostport}${path.replace(/\/+$/, "")}`;
  }
  // scp 形式: [user@]host:path。userinfo にコロンがあれば資格情報として除く
  m = /^(?:([^@/]*)@)?([^:/@]+):(.*)$/.exec(s);
  if (m) {
    const [, user, host, path] = m;
    const keepUser = user !== undefined && !user.includes(":") && user !== "";
    return `ssh://${keepUser ? `${user}@` : ""}${host.toLowerCase()}/${path.replace(/^\/+/, "").replace(/\/+$/, "")}`;
  }
  return s;
}

/**
 * 照合項目を作る（計画 ID の 10 項目）。値は次のとおり。
 * - pushUrl: 正規化した push 先 URL の SHA-256（原文と資格情報は残さない）
 * - title: 前後の空白を除いた題名の SHA-256（題名が無ければ null）
 * - bodySha256: 本文の SHA-256（本文が無ければ空文字列の SHA-256）
 * 値が無い項目は null。createdAt などの時刻は入れない。分岐元の経路は作業 ID を持たないので workId は null。
 */
export function planItemsOf({ workId, branch, headSha, pushUrl, pushBranch, repoId, base, targetClass, title, body }) {
  return {
    workId: workId ?? null,
    branch: branch ?? null,
    headSha: headSha ?? null,
    pushUrl: pushUrl === undefined || pushUrl === null ? null : sha256Hex(normalizePushUrl(pushUrl)),
    pushBranch: pushBranch ?? null,
    repoId: repoId ?? null,
    base: base ?? null,
    targetClass: targetClass ?? null,
    title: typeof title === "string" ? sha256Hex(title.trim()) : null,
    bodySha256: sha256Hex(typeof body === "string" ? body : ""),
  };
}

/** 計画 ID: 照合項目を辞書順のキーの正規化 JSON にし、その SHA-256 の先頭 16 桁。同じ内容は同じ ID になる。 */
export const planIdOf = (items) => {
  const canonical = Object.fromEntries(Object.keys(items).sort().map((k) => [k, items[k] ?? null]));
  return sha256Hex(JSON.stringify(canonical)).slice(0, 16);
};

/** 作業（分岐元は null）の計画 ID に一致する有効な計画を 1 件引く。無ければ null。 */
export function validPlanOf(state, workId, planId) {
  return (state.plans ?? []).find((p) => p.status === PLAN_VALID && p.workId === workId && p.planId === planId) ?? null;
}

/**
 * 有効な計画のうち、通常の承認が要る操作（"push"・"pr" の一部または全部）を返す（読み取りのみ）。
 * push と PR のどちらかが承認待ちなら、push も PR も行う前に止めるための判定に使う（brw-core-slim 8.6）。
 * 計画が無い・読めないときは空配列（後段の runPush が計画の不一致として止める）。
 */
export function approvalHeldOf(cwd, workId, planId) {
  const file = stateFileOf(cwd);
  if (!file || typeof planId !== "string") return [];
  const { state, error } = load(file);
  if (error) return [];
  const p = validPlanOf(state, workId, planId);
  return Array.isArray(p?.approvalHeld) ? p.approvalHeld : [];
}

/** 作業の有効な計画（最新の 1 件）を引く。無ければ null。 */
const currentPlanIn = (state, workId) => (state.plans ?? []).find((p) => p.status === PLAN_VALID && p.workId === workId) ?? null;

/**
 * 計画を保存する。同じ作業・同じブランチの有効な計画は取り除き、新しい 1 件だけを有効にする。
 * 使用済みの計画は履歴として残す（同じ計画 ID を再び使わせないため）。
 */
function storePlan(state, plan, at) {
  state.plans = state.plans.filter((p) => !(p.status === PLAN_VALID && p.workId === plan.workId && p.branch === plan.branch));
  const stored = { ...plan, status: PLAN_VALID, issuedAt: at };
  state.plans.push(stored);
  return stored;
}

/** この作業の有効な計画を読む（読み取りのみ）。無ければ plan: null。 */
export function currentPlan(cwd, workId) {
  const bad = idError(workId);
  if (bad) return bad;
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  // 承認待ちで止まった後の続き（消費済み・push 成功）も、--confirmed の照合では現在の計画とみなす
  return { ok: true, plan: currentPlanIn(state, workId) ?? continuingPlanIn(state, workId) };
}

/**
 * 分岐元からの PR の計画を保存する（作業の記録は作らない。作業 ID は null で、分岐元の名前で同じ計画を置き換える）。
 * 通信も遠隔の書き換えもしない。
 */
export function issueBasePlan(cwd, { branch, headSha, pushUrl, pushBranch, repoId, base, targetClass, title, body, writes = [], lockWaitMs } = {}) {
  const items = planItemsOf({ workId: null, branch, headSha, pushUrl, pushBranch, repoId, base, targetClass, title, body });
  // 分岐元の計画の版は宣言と push 先（分岐元は作業の記録を持たないため、禁止・準備の版は無い）。URL の原文は保存しない
  const versions = { declaration: declarationVersionOf(repoRoot(cwd)), destination: destinationVersionOf(cwd, branch) };
  const plan = { planId: planIdOf(items), workId: null, branch, items, headOid: headSha, repositoryId: repoId, writes, versions };
  return update(cwd, (state) => ({ ok: true, plan: storePlan(state, plan, now()) }), { lockWaitMs });
}

/** 分岐元の有効な計画（最新の 1 件）を読む（読み取りのみ）。無ければ plan: null。 */
export function currentBasePlan(cwd, branch) {
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  return { ok: true, plan: (state.plans ?? []).find((p) => p.status === PLAN_VALID && p.workId === null && p.branch === branch) ?? null };
}

/** 分岐元からの PR の有効な計画を、計画 ID で確かめる（読み取りのみ）。一致する有効な計画が無ければ plan-not-found。 */
export function findBasePlan(cwd, { branch, planId }) {
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  const plan = validPlanOf(state, null, planId);
  if (!plan || plan.branch !== branch) return failC("conflict", "plan-not-found", "この分岐元の有効な計画ではありません。brw pr --dry-run で計画をし直してください。");
  return { ok: true, plan };
}

/**
 * 公開計画を発行する。準備済み（または push 成功後の途中）の作業について、許可された書き込みだけを計画として保存する。
 * 照合: 作業 ID・worktree・状態・ブランチ・HEAD（準備時の head OID）・未コミットの有無・対象リポジトリ ID・push 先の GitHub 対象・
 *       登録済みの宣言・取り込み先の分類と公開方法。
 * 既存 PR は呼び出し側が findOpenPull の結果として渡す（existing）。保護対象への公開で必須。
 *   同じ head・base の PR があれば再利用として PR は計画しない。head・base が違えば成功扱いせず止める。
 * push と PR は共通判定（evaluateAll）で個別に判定し、確認省略の対象だけを writes に入れる。
 *   禁止・通常確認待ち・既に成功した push は writes に入れず、excluded で理由を返す（計画に残さない）。
 *   PR は push が計画されている（または成功済み）場合にだけ計画する。push が禁止・未確認なら PR も計画しない。
 * 通信も遠隔の書き換えもしない（ローカルの Git 照会と状態の記録だけ）。
 * @param {{id: number, owner: string, name: string}} repository 呼び出し側が確定した対象リポジトリ
 * @param {object} [existing] findOpenPull の結果（{ok, pull}）
 * @returns {{ok: true, plan: object, excluded: object[], reuse: object|null} | {ok: false, error: object}}
 */
export function issuePlan(cwd, workId, { repository, existing, lockWaitMs, title, body } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  if (!repository || typeof repository !== "object" || !Number.isSafeInteger(repository.id) || repository.id <= 0 || !NAME_PART.test(repository.owner ?? "") || !NAME_PART.test(repository.name ?? ""))
    return failC("invalidInput", "repository-invalid", "対象リポジトリの ID（正の整数）・所有者・名前を指定してください。");
  return update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    const g = workGitState(cwd, state, w);
    if (!g.ok) return g;
    const loaded = loadConfig(g.root);
    if (loaded.error || !loaded.config) return failC("conflict", "declaration-invalid", loaded.error ?? "宣言ファイルがありません。規則を確認できないため計画しません。");
    const config = loaded.config;
    const ready = w.ready;
    if (ready.repositoryId !== repository.id) return failC("invalidInput", "destination-mismatch", "準備時の対象リポジトリ ID と一致しません。");

    // push 先: GitHub の同じリポジトリを指していることを確認する（読み取りのみ）
    const remote = remoteNameOf(cwd, g.branch);
    const destUrl = git(cwd, "remote", "get-url", "--push", remote);
    const dest = githubRepoOf(destUrl);
    if (!dest || !SAFE_REMOTE_NAME.test(remote)) return failC("invalidInput", "destination-unknown", unknownDestinationText(remote, destUrl));
    if (dest.owner.toLowerCase() !== repository.owner.toLowerCase() || dest.name.toLowerCase() !== repository.name.toLowerCase())
      return failC("invalidInput", "destination-mismatch", "push 先のリモートが指定の対象リポジトリと一致しません。");

    // 分類: 準備時の取り込み先・公開方法が、現在の宣言と食い違っていないこと
    const base = ready.integration.ref;
    if (classifyBranch(config, g.branch) !== "development") return failC("conflict", "branch-not-development", `'${g.branch}' は開発ブランチではないため、計画できません。`);
    const kind = classifyBranch(config, base);
    const publication = kind === "development" ? "push" : "pr";
    if (kind !== ready.integration.kind || publication !== ready.publication) return failC("conflict", "integration-changed", "準備時の取り込み先の分類が現在の宣言と一致しません。公開の準備をし直してください。");
    if (!SAFE_BRANCH.test(g.branch) || !SAFE_BRANCH.test(base)) return failC("invalidInput", "name-unsafe", "ブランチ名を安全に確認できないため、計画しません。");

    // 既存 PR: 保護対象への公開では必須。同じ head・base なら再利用（PR は計画しない）、食い違えば止める
    let reuse = null;
    if (publication === "pr") {
      if (existing?.ok !== true) return failC("conflict", "pr-unconfirmed", "既存 PR の検索が確定できないため、PR の計画は立てません。");
      if (existing.pull) {
        if (typeof existing.pull.headOid !== "string" || existing.pull.headOid.toLowerCase() !== g.head.toLowerCase())
          return failC("conflict", "pr-head-differs", "既存 PR の head が準備時の commit と一致しません。再確認してください。");
        if (existing.pull.baseRef !== base) return failC("conflict", "base-conflict", `既存 PR の取り込み先（${existing.pull.baseRef}）が準備時の取り込み先（${base}）と一致しません。`);
        reuse = { number: Number.isSafeInteger(existing.pull.number) ? existing.pull.number : null, url: safeUrl(existing.pull.url) };
      }
    }

    // 判定: push と PR を個別に判定する。確認省略の対象だけを writes に入れる
    const restrictions = restrictionsOf(w);
    const writes = [];
    const excluded = [];
    let pushAvailable = false;
    if (w.results?.push?.outcome === "success") {
      // 既に成功した push は再度の書き込みに入れない（同じ OID の確認は 4.4 が行う）
      excluded.push({ operation: "push", code: "already-pushed", approval: "notApplicable" });
      pushAvailable = true;
    } else {
      const d = evaluateAll(classifyCommand(`git push ${remote} ${g.branch}`, cwd), restrictions);
      if (d.verdict === "eligibleForApproval") {
        writes.push({ operation: "push", remote, ref: ready.pushRef, oid: g.head });
        pushAvailable = true;
      } else excluded.push({ operation: "push", code: d.code, approval: d.approval });
    }
    if (publication === "pr" && reuse === null) {
      if (!pushAvailable) excluded.push({ operation: "pr", code: "push-not-planned", approval: "notApplicable" });
      else {
        const d = evaluateAll(classifyCommand(`gh pr create --repo ${repository.owner}/${repository.name} --base ${base} --head ${g.branch} --title brw`, cwd), restrictions, { origin: "brw-publish" });
        if (d.verdict === "eligibleForApproval") writes.push({ operation: "pr", base, head: g.branch, repositoryId: repository.id });
        else excluded.push({ operation: "pr", code: d.code, approval: d.approval });
      }
    }

    // 照合項目から計画 ID を作る（createdAt は入れない。同じ内容は同じ ID）
    const items = planItemsOf({
      workId,
      branch: g.branch,
      headSha: g.head,
      pushUrl: destUrl,
      pushBranch: g.branch,
      repoId: repository.id,
      base,
      targetClass: kind,
      title,
      body,
    });
    const at = now();
    // 通常の承認が要る操作。push と PR の一方でも承認が要るなら、どちらも行う前に止める（8.6）。計画 ID の項目には入れない
    const approvalHeld = excluded.filter((x) => x.approval === "normal").map((x) => x.operation);
    const plan = {
      planId: planIdOf(items),
      workId,
      branch: g.branch,
      items,
      headOid: g.head,
      repositoryId: repository.id,
      versions: versionsOf(cwd, g.root, w),
      writes,
      approvalHeld,
    };
    const stored = storePlan(state, plan, at);
    w.updatedAt = at;
    return { ok: true, plan: stored, excluded, reuse };
  }, { lockWaitMs });
}

/**
 * 発行済みの計画が今も有効かを確認する（読み取りのみ）。副作用の前に呼ぶ（実行は 4.4・4.5）。
 * 作業の状態・HEAD・作業ツリー・宣言・禁止・準備の記録・push 先のいずれかが計画の発行時と変わっていれば失効とし、書き込みを止める。
 * 別の計画 ID や、再発行された後の古い計画 ID も失効扱い（plan-not-found）になる。
 */
export function checkPlan(cwd, workId, planId, { continuing = false } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  const v = verifyPlan(cwd, state, workId, planId, { continuing });
  return v.ok ? { ok: true, plan: v.plan } : v;
}

/**
 * 同じ公開の続きとして使える、push で消費済みの計画を引く。無ければ null（読み取りのみ）。
 * push が成功し（results.push が success）、PR の段階をまだ始めていない（started.pr が無い）ことが前提。
 * stage = "push": 前回の呼び出しが PR の承認待ちで止まった後（results.pr が needsApproval）の、push を飛ばす続きだけ。
 *   push の途中（PR の結果がまだ無い）の別の呼び出しは、ここでは使えない（同時の --confirmed は plan-not-found で止まる）。
 * stage = "pr": push の直後の PR の段階、または承認待ちで止まった後の続き。PR が失敗・禁止などで記録されていれば使えない（再利用させない）。
 */
function continuingPlanOf(state, workId, planId, stage) {
  const w = state.works[workId];
  const st = w?.started;
  if (!st || st.push?.planId !== planId || st.pr || w?.results?.push?.outcome !== "success") return null;
  const prOutcome = w.results?.pr?.outcome;
  if (stage === "push" && prOutcome !== "needsApproval") return null;
  if (stage === "pr" && prOutcome !== undefined && prOutcome !== "needsApproval") return null;
  return (state.plans ?? []).find((p) => p.status === PLAN_CONSUMED && p.consumedBy === "push" && p.workId === workId && p.planId === planId) ?? null;
}

/**
 * 作業の続きとして使える消費済みの計画を、作業 ID から引く（読み取りのみ）。無ければ null。
 * 承認待ちで止まった後に、利用者の端末の --confirmed で続きを行うための照合に使う（continuingPlanOf の "push"）。
 */
export function continuingPlanIn(state, workId) {
  const planId = state.works[workId]?.started?.push?.planId;
  return typeof planId === "string" ? continuingPlanOf(state, workId, planId, "push") : null;
}

/**
 * 読み込み済みの状態に対して計画の有効性を確認する（読み取りのみ）。checkPlan と runPush が共通で使う。
 * 成功時は作業（w）・Git 上の確認値（g: branch・head・root）・計画（plan）を返す。
 * continuing: "push" は承認待ちの続き（push を飛ばす段階）、"pr" は push の直後・承認待ちの続きの PR の段階を、消費済みでも有効とみなす。
 *   どちらも push が成功した計画だけが対象。既定の false は有効な計画だけを見る。
 */
export function verifyPlan(cwd, state, workId, planId, { continuing = false } = {}) {
  const w = state.works[workId];
  if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
  const plan = typeof planId === "string"
    ? validPlanOf(state, workId, planId) ?? (continuing ? continuingPlanOf(state, workId, planId, continuing) : null)
    : null;
  if (!plan)
    return failC("conflict", "plan-not-found", "この作業の有効な計画ではありません。公開の計画をし直してください。");
  const g = workGitState(cwd, state, w);
  if (!g.ok) return g;
  const current = versionsOf(cwd, g.root, w);
  const stored = plan.versions ?? {};
  for (const k of ["declaration", "restrictions", "ready", "destination"]) {
    if (current[k] !== stored[k]) return failC("conflict", `${k}-changed`, `計画の発行後に${({ declaration: "宣言", restrictions: "作業の禁止", ready: "公開の準備", destination: "push 先" })[k]}が変わったため、計画は失効しました。計画をし直してください。`);
  }
  return { ok: true, w, g, plan };
}

// ---- 承認の照合と失効（brw-core-slim 8.2・U1） ----

/** 失効した計画の状態（8.2）。版（宣言・禁止・準備・push 先）が計画の発行後に変わったときに付ける。使えない計画として残す。 */
export const PLAN_EXPIRED = "expired";

/**
 * 照合項目を現在の状態から作り直す（読み取りのみ。GitHub へは通信しない）。保存した計画の項目と比べるために使う。
 * 作業 ID・ブランチ・HEAD・push 先は実行の直前の値を使う。対象リポジトリ ID は呼び出し側が GitHub で取り直した値（repositoryId）を使い、
 * 無ければ準備の記録の値。取り込み先・分類は準備の記録の値を使う。
 * 題名と本文は呼び出し側が渡した値を使う（渡されなければ null と、空文字列の SHA-256）。
 */
export function freshPlanItems(cwd, workId, { title, body, repositoryId } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  const w = state.works[workId];
  if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
  if (!w.ready) return failC("conflict", "work-not-ready", "準備済みの記録がありません。先に公開の準備を確定してください。");
  const branch = currentBranch(cwd);
  const pushUrl = git(cwd, "remote", "get-url", "--push", remoteNameOf(cwd, w.branch));
  const headSha = git(cwd, "rev-parse", "--verify", "HEAD");
  const items = planItemsOf({
    workId,
    branch,
    headSha,
    pushUrl,
    pushBranch: branch,
    repoId: repositoryId ?? w.ready.repositoryId,
    base: w.ready.integration.ref,
    targetClass: w.ready.integration.kind,
    title,
    body,
  });
  return { ok: true, items };
}

/**
 * 計画の版（宣言・作業の禁止・準備・push 先）のうち、発行の後に変わったものを探す（読み取りのみ）。
 * 項目の比較や通信より前に使う（版が変わった計画は、項目の差より先に失効させる）。
 * 戻り値: { ok: true, code: "<キー>-changed" または null }。計画が無い・作業が無いときは null（後の照合が plan-not-found などで止める）。
 */
export function staleVersionOf(cwd, workId, planId) {
  const bad = idError(workId);
  if (bad) return bad;
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  const plan = validPlanOf(state, workId, planId);
  const w = state.works[workId];
  const root = repoRoot(cwd);
  if (!plan || !w || !root) return { ok: true, code: null };
  const key = changedVersionOf(plan.versions, versionsOf(cwd, root, w), WORK_VERSION_KEYS);
  return { ok: true, code: key ? `${key}-changed` : null };
}

/** 保存した計画の項目と、作り直した項目を比べ、違う項目名の一覧を返す（同じなら空の配列）。 */
export function diffPlanItems(stored, fresh) {
  return Object.keys(fresh).filter((k) => (stored?.[k] ?? null) !== (fresh[k] ?? null));
}

/**
 * 計画を失効させる（状態をロックの中で更新する）。有効な計画だけが対象で、消費（consumed）とは別の状態にする。
 * 失効した計画 ID は、以後の承認でも検証でも使えない（validPlanOf が有効な計画だけを見るため）。
 */
export function expirePlan(cwd, workId, planId, reason) {
  return update(cwd, (state) => {
    const p = validPlanOf(state, workId, planId);
    if (!p) return { ok: true, expired: false };
    p.status = PLAN_EXPIRED;
    p.expiredReason = redact(reason);
    return { ok: true, expired: true };
  });
}

// ---- 計画の消費（brw-core-slim 8.3・U1） ----

/**
 * 計画を使用済み（consumed）にする。状態ロックの中で、verifyPlan が通った後に呼ぶ。
 * stage は消費した段階（"push" は公開の push の開始、"pr" は PR の段階で計画がまだ有効だったとき）。
 */
export function consumeLocked(v, stage, at) {
  v.plan.status = PLAN_CONSUMED;
  v.plan.consumedAt = at;
  v.plan.consumedBy = stage;
}

/**
 * push の開始を状態ロックの中で記録し、計画を使用済みにする（8.3）。verifyPlan・判定の後に呼ぶ。
 * 承認した headSha（計画の照合項目）と現在の HEAD が一致するときだけ成功する。成功時は push に使う OID（承認した headSha）を返す。
 * 開始の記録（started.push）は承認した OID と計画 ID を持つ。以後、この計画は push の再実行に使えない。
 */
export function consumeForPush(v, execution, planId) {
  const approved = v.plan.items?.headSha ?? null;
  if (!approved || v.g.head !== approved)
    return failC("conflict", "head-changed", "計画の発行後に HEAD が変わったため、push していません。公開の計画をし直してください。");
  const at = now();
  consumeLocked(v, "push", at);
  // 新しい公開の試行なので、前の試行の PR の結果は引き継がない（前の失敗が新しい計画の PR を止めないようにする）
  if (v.w.results && typeof v.w.results === "object") delete v.w.results.pr;
  v.w.started = { push: { at, oid: approved, execution, planId } };
  v.w.updatedAt = at;
  return { ok: true, head: approved };
}

/**
 * 分岐元からの PR の計画を使用済みにする（8.3）。状態ロックの中で、計画 ID・分岐元・承認した headSha を確かめてから消費する。
 * 分岐元は push を行わないため、計画は PR の作成の直前に消費する（作業の記録は持たない）。
 */
export function consumeBasePlan(cwd, { branch, planId, headSha, lockWaitMs } = {}) {
  return update(cwd, (state) => {
    const plan = validPlanOf(state, null, planId);
    if (!plan || plan.branch !== branch) return failC("conflict", "plan-not-found", "この分岐元の有効な計画ではありません。brw pr --dry-run で計画をし直してください。");
    if ((plan.items?.headSha ?? null) !== (headSha ?? null))
      return failC("conflict", "head-changed", "計画の発行後に分岐元の commit が変わったため、PR を作っていません。計画をし直してください。");
    plan.status = PLAN_CONSUMED;
    plan.consumedAt = now();
    plan.consumedBy = "pr";
    return { ok: true, plan };
  }, { lockWaitMs });
}

// ---- push の実行と照合（4.4） ----

// 操作の結果を記録・返す際の文言。資格情報・URL・git の出力そのものは含めない
const PUSH_MESSAGES = {
  "work-restriction": "この作業では push が禁止されているため、push していません。",
  "normal-approval": "push には通常の承認が必要なため、push していません。利用者の確認を経て個別に実行してください。",
  "push-denied": "共通判定が push を拒否したため、push していません。",
  "remote-unreadable": "遠隔の状態を読めないため、push していません。通信を確認して再実行してください。",
  "push-rejected": "遠隔に別の commit があり push が拒否されました（non-fast-forward）。取り込みの状況を確認してください。",
  "remote-rejected": "遠隔（フックやルールセット）が push を拒否しました。遠隔側の設定を確認してください。",
  "push-failed": "push に失敗しました。",
  "remote-mismatch": "push の後、遠隔の ref が準備時の OID と一致しません。",
  "already-published": "同じ OID が遠隔に公開済みのため、push せず成功扱いにしました。",
};

/** git の子プロセスに渡す環境変数。資格情報の対話入力で止まらないようにし、git の出力言語を固定して拒否の判定文字列を安定させる。 */
const pushEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" });

/**
 * 遠隔の対象ブランチの OID を読む（読み取りのみ）。通信できなければ error、ref が無ければ oid: null。
 * 資格情報や URL は読まず返さない（リモート名だけで照会する）。
 */
export function remoteOidOf(cwd, remote, branch) {
  const r = spawnSync("git", ["ls-remote", remote, `refs/heads/${branch}`], { cwd, encoding: "utf8", env: pushEnv(), stdio: ["ignore", "pipe", "ignore"], timeout: 120_000 });
  if (r.error || r.status !== 0) return { error: true, oid: null };
  const hit = String(r.stdout ?? "").split("\n").map((l) => l.trim().split(/\s+/)).find((p) => p[1] === `refs/heads/${branch}`);
  return { error: false, oid: hit ? hit[0].toLowerCase() : null };
}

/**
 * push の前の確認（読み取りのみ）。対象リポジトリ・push 先の GitHub リポジトリ・登録済み宣言・開発ブランチの分類を見る。
 * 成功時は push に使うリモート名を返す。
 */
export function pushPreflight(cwd, g, w, repository) {
  const remote = remoteNameOf(cwd, g.branch);
  if (!SAFE_REMOTE_NAME.test(remote) || !SAFE_BRANCH.test(g.branch))
    return failC("invalidInput", "name-unsafe", "リモート名またはブランチ名を安全に確認できないため、push しません。");
  if (w.ready.repositoryId !== repository.id) return failC("invalidInput", "destination-mismatch", "準備時の対象リポジトリ ID と一致しません。");
  // push 先は Git が実際に使う URL（insteadOf の展開後）で確認する
  const destUrl = git(cwd, "remote", "get-url", "--push", remote);
  const dest = githubRepoOf(destUrl);
  if (!dest) return failC("invalidInput", "destination-unknown", unknownDestinationText(remote, destUrl));
  if (dest.owner.toLowerCase() !== repository.owner.toLowerCase() || dest.name.toLowerCase() !== repository.name.toLowerCase())
    return failC("invalidInput", "destination-mismatch", "push 先のリモートが指定の対象リポジトリと一致しません。");
  const loaded = loadConfig(g.root);
  if (loaded.error || !loaded.config) return failC("conflict", "declaration-invalid", loaded.error ?? "宣言ファイルがありません。規則を確認できないため push しません。");
  if (classifyBranch(loaded.config, g.branch) !== "development") return failC("conflict", "branch-not-development", `'${g.branch}' は開発ブランチではないため、push しません。`);
  return { ok: true, remote };
}

/**
 * push の可否を判定する（読み取りのみ）。
 * 禁止（作業の制限）・判定の拒否・通常確認待ち・実行（確認省略による自動 / 通常確認を経た個別）のどれかを返す。
 * push は固定の形（<OID>:refs/heads/<ブランチ>）のコマンドとして共通判定に渡し、実行するものと同じ内容を判定する。
 */
function decidePush(cwd, w, g, remote, confirmed) {
  const restrictions = restrictionsOf(w);
  if (restrictions.noPush) return { kind: "prohibited" };
  const d = evaluateAll(classifyCommand(`git push ${remote} ${g.head}:refs/heads/${g.branch}`, cwd), restrictions);
  if (d.approval === "prohibited") return { kind: "prohibited" };
  if (d.verdict === "deny" || d.compliance !== "compliant") return { kind: "denied", code: CODE.test(d.code) ? d.code : "push-denied" };
  if (d.verdict === "eligibleForApproval") return { kind: "proceed", execution: "auto" };
  if (confirmed) return { kind: "proceed", execution: "confirmed" };
  return { kind: "needsApproval" };
}

/** 確認省略で push するときは、計画にその push（リモート・ref・OID）が含まれていなければならない。計画に無い書き込みは行わない。 */
const plannedPush = (plan, g, w, remote) => (plan.writes ?? []).some((x) => x.operation === "push" && x.remote === remote && x.ref === w.ready.pushRef && x.oid === g.head);

/** 判定の結果を、記録する操作別の結果（outcome・code）に写す。 */
const outcomeOf = (d) => {
  if (d.kind === "prohibited") return { outcome: "prohibited", code: "work-restriction" };
  if (d.kind === "needsApproval") return { outcome: "needsApproval", code: "normal-approval" };
  return { outcome: "failed", code: d.code };
};

/** 呼び出し側へ返す結果。failed だけ ok:false（error に判別の code と文言）。 */
function pushResult(outcome, code) {
  if (outcome === "failed") return { ok: false, outcome, error: { kind: "conflict", code, message: PUSH_MESSAGES[code] ?? "push を行えませんでした。" } };
  return { ok: true, outcome, code };
}

/** 操作の結果を記録してから返す（記録は状態ロックを取る recordResult で行う）。記録に失敗したら、その失敗を返す。 */
function finish(cwd, workId, { outcome, code, lockWaitMs }) {
  const rec = recordResult(cwd, workId, "push", { outcome, code }, { lockWaitMs });
  if (!rec.ok) return rec;
  return pushResult(outcome, code);
}

/** 成功（遠隔の ref が準備時の OID を指す）を記録し、作業を pushed にする。記録できなかった場合は recorded: false で知らせる。 */
function finishSuccess(cwd, workId, { execution, oid, remote, lockWaitMs }) {
  const code = execution === "auto" ? null : execution;
  // 結果の記録と「準備済み → pushed」の遷移を 1 回の状態ロックで行い、片方だけ残らないようにする
  const rec = update(cwd, (state) => {
    const w = state.works[workId];
    if (!w) return fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
    w.results = w.results && typeof w.results === "object" ? w.results : {};
    // 公開記録: push 先のリモート名と公開した OID（片付けが遠隔の先端を確かめるために使う）
    w.results.push = { outcome: "success", code, remote, oid };
    if (w.status === "ready") w.status = "pushed";
    w.updatedAt = now();
    return { ok: true, work: w };
  }, { lockWaitMs });
  return { ok: true, outcome: "success", execution, oid, recorded: rec.ok };
}

/**
 * 計画どおりに push を行い、遠隔の ref が準備時の OID になったことを読み取りで確かめる。
 * 順序: (1) 計画・対象・宣言の確認（副作用なし） → (2) 判定と遠隔の現在の OID（既に同じ OID なら push せず成功扱い）
 *       → (3) 状態ロック内で計画・制限・判定を取り直し、操作の開始を記録 → (4) 通常 push（OID を明示）→ (5) 遠隔の ref を読んで照合。
 * 同じ worktree の公開は runPush の外側のロックで直列化する。通信中は状態ロックを保持しない。
 * 強制 push・削除・ref の glob は使わない（refspec は <OID>:refs/heads/<ブランチ> の 1 つだけ）。
 * @param {{planId: string, repository: {id: number, owner: string, name: string}, confirmed?: boolean, lockWaitMs?: number}} opts
 *   confirmed は、利用者が通常の承認を与えたときだけ true（判定が通常確認待ちの push を個別に実行する）。
 * @returns 成功・禁止による省略・通常確認待ち・失敗を outcome で返す。計画・対象の不一致など副作用の前の拒否は ok:false（記録しない）。
 */
export function runPush(cwd, workId, { planId, repository, confirmed = false, lockWaitMs } = {}) {
  const bad = idError(workId);
  if (bad) return bad;
  if (typeof confirmed !== "boolean") return failC("invalidInput", "confirmed-invalid", "通常確認の有無は真偽値で指定してください。");
  if (!repository || typeof repository !== "object" || !Number.isSafeInteger(repository.id) || repository.id <= 0 || !NAME_PART.test(repository.owner ?? "") || !NAME_PART.test(repository.name ?? ""))
    return failC("invalidInput", "repository-invalid", "対象リポジトリの ID（正の整数）・所有者・名前を指定してください。");
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  mkdirSync(dirname(file), { recursive: true });
  // 同じ worktree の公開を 1 つずつにする。状態ロックは短く保ち、push の通信中もこのロックだけは保持する
  const runLock = `${file}.run.lock`;
  if (!acquire(runLock, lockWaitMs ?? 3000)) return failC("conflict", "publish-busy", "この worktree で別の公開が実行中です。終わってからやり直してください。");
  try {
    return pushLocked(cwd, file, workId, { planId, repository, confirmed, lockWaitMs });
  } finally {
    rmSync(runLock, { force: true });
  }
}

function pushLocked(cwd, file, workId, { planId, repository, confirmed, lockWaitMs }) {
  // (1)(2) 副作用の前の確認（読み取りのみ）
  const loaded = load(file);
  if (loaded.error) return fail("conflict", loaded.error);
  // 承認待ちで止まった後の続き（push は済み、計画は使用済み）: push を飛ばし、PR の段階へ進めるための結果を返す（8.3）
  const v = verifyPlan(cwd, loaded.state, workId, planId, { continuing: "push" });
  if (!v.ok) return v;
  if (v.plan.status === PLAN_CONSUMED) {
    const st = v.w.started.push;
    return { ok: true, outcome: "success", execution: st.execution, oid: st.oid, recorded: true, continued: true };
  }
  const pre = pushPreflight(cwd, v.g, v.w, repository);
  if (!pre.ok) return pre;
  const d = decidePush(cwd, v.w, v.g, pre.remote, confirmed);
  if (d.kind === "denied") return finish(cwd, workId, { ...outcomeOf(d), lockWaitMs });

  const { head, branch } = v.g;
  const before = remoteOidOf(cwd, pre.remote, branch);
  // 既に同じ OID が遠隔にあれば push は要らない（禁止の作業でも、PR 側の処理は進めてよい）
  // 計画の消費と開始の記録は、状態ロックの中で行う（push はしないが、この計画は以後使えなくする）
  if (!before.error && before.oid === head) {
    const c = update(cwd, (state) => {
      const v2 = verifyPlan(cwd, state, workId, planId);
      if (!v2.ok) return v2;
      return consumeForPush(v2, "already-published", planId);
    }, { lockWaitMs });
    if (!c.ok) return c;
    return finishSuccess(cwd, workId, { execution: "already-published", oid: head, remote: pre.remote, lockWaitMs });
  }
  if (d.kind === "prohibited") return finish(cwd, workId, { ...outcomeOf(d), lockWaitMs });
  if (d.kind === "needsApproval") return finish(cwd, workId, { ...outcomeOf(d), lockWaitMs });
  if (before.error) return finish(cwd, workId, { outcome: "failed", code: "remote-unreadable", lockWaitMs });
  if (d.execution === "auto" && !plannedPush(v.plan, v.g, v.w, pre.remote))
    return failC("conflict", "plan-push-missing", "計画に push が含まれていないため、push していません。公開の計画をし直してください。");

  // (3) 操作の開始を状態ロック内で記録する。直前に計画・制限・判定を取り直し、変わっていれば実行しない（開始後は取り消せない）
  const started = update(cwd, (state) => {
    const v2 = verifyPlan(cwd, state, workId, planId);
    if (!v2.ok) return v2;
    const pre2 = pushPreflight(cwd, v2.g, v2.w, repository);
    if (!pre2.ok) return pre2;
    const d2 = decidePush(cwd, v2.w, v2.g, pre2.remote, confirmed);
    if (d2.kind !== "proceed") {
      const stop = outcomeOf(d2);
      v2.w.results = v2.w.results && typeof v2.w.results === "object" ? v2.w.results : {};
      v2.w.results.push = { outcome: stop.outcome, code: stop.code };
      v2.w.updatedAt = now();
      return { ok: true, stop };
    }
    if (d2.execution === "auto" && !plannedPush(v2.plan, v2.g, v2.w, pre2.remote))
      return failC("conflict", "plan-push-missing", "計画に push が含まれていないため、push していません。公開の計画をし直してください。");
    // 計画を使用済みにし、承認した headSha を開始として記録する（この時点で計画は再利用できない）
    const c = consumeForPush(v2, d2.execution, planId);
    if (!c.ok) return c;
    return { ok: true, proceed: d2, remote: pre2.remote, head: c.head };
  }, { lockWaitMs });
  if (!started.ok) return started;
  if (started.stop) return pushResult(started.stop.outcome, started.stop.code);

  // (4) 通常の push。OID は状態ロック内で確認した値（started.head）を使い、refspec は 1 つだけ（強制・削除・glob は使わない）。
  // タグ・サブモジュールは対象外にして、この push の範囲を明示の ref に限る
  const pushHead = started.head;
  const p = spawnSync("git", ["push", "--no-follow-tags", "--no-recurse-submodules", started.remote, `${pushHead}:refs/heads/${branch}`], { cwd, encoding: "utf8", env: pushEnv(), stdio: ["ignore", "ignore", "pipe"], timeout: 600_000 });

  // (5) 遠隔の ref を読んで照合する（応答が無くても、遠隔が同じ OID なら成功として扱う）
  const after = remoteOidOf(cwd, started.remote, branch);
  if (!after.error && after.oid === pushHead) return finishSuccess(cwd, workId, { execution: started.proceed.execution, oid: pushHead, remote: started.remote, lockWaitMs });
  // 分岐（non-fast-forward・fetch first）と、遠隔のフック・ルールセットによる拒否を区別する
  const text = String(p.stderr ?? "");
  const code = after.error ? "remote-unreadable"
    : p.status === 0 ? "remote-mismatch"
      : /non-fast-forward|fetch first/.test(text) ? "push-rejected"
        : /remote rejected|hook declined|pre-receive|update hook/.test(text) ? "remote-rejected"
          : "push-failed";
  return finish(cwd, workId, { outcome: "failed", code, lockWaitMs });
}

/** 作業 1 件を読む。 */
export function readWork(cwd, workId) {
  const bad = idError(workId);
  if (bad) return bad;
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  const work = state.works[workId];
  return work ? { ok: true, work } : fail("invalidInput", `作業 ${workId} はこの worktree に記録がありません。`);
}

/** この worktree で進行中（中断されていない）の作業。無ければ work: null。 */
export function currentWork(cwd) {
  const file = stateFileOf(cwd);
  if (!file) return fail("invalidInput", "Git リポジトリの中で実行してください。");
  const { state, error } = load(file);
  if (error) return fail("conflict", error);
  const w = state.works[state.current];
  return { ok: true, work: w && !w.pausedReason && w.status !== "published" ? w : null };
}

/**
 * 共通判定（operation-decision.mjs）の `context.restrictions` に渡す形で禁止を返す。
 * 状態を読めない・作業が見つからない場合は、禁止が付いているものとして扱う（安全側）。
 */
export function getRestrictions(cwd, workId) {
  const r = readWork(cwd, workId);
  if (!r.ok) return { noPush: true, noPr: true };
  return restrictionsOf(r.work);
}

/** 作業の禁止を取り出す。項目が無い・形が違う場合は禁止ありとして扱う（安全側）。 */
export function restrictionsOf(work) {
  const r = work?.restrictions;
  if (!r || typeof r !== "object" || Array.isArray(r) || typeof r.noPush !== "boolean" || typeof r.noPr !== "boolean") return { noPush: true, noPr: true };
  return { noPush: r.noPush, noPr: r.noPr };
}
