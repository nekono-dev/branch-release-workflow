// 導入先ごとの排他と要確認の印（汎用部品）。Node 標準モジュールのみ。製品名を持たない（設計: lock.mjs）。
//
// 排他: 基点ディレクトリ（呼び出し側が渡す。OS の一時ディレクトリ配下を想定）に、導入先の実体のパスのハッシュを名前にした
//   ディレクトリ（fresh-start-lock-<ハッシュ>）を mkdir（原子的）で作って取る。中の owner.json に所有者の PID・作成時刻・トークンを書く。
//   - 取れないときは待ち時間（waitMs）まで短い間隔で再試行し、過ぎたら { ok: false, reason: "timeout" }。
//   - 解放は、記録のトークンが自分のものだったときだけ行う（他の所有者の排他を消さない）。
//
// 古い排他の取り直し（回収）: 次の条件をすべて満たすときだけ行う。
//   所有者の記録が読める・所有者のプロセスが存在しない（isAlive === false）・作成から staleMs を超えている。
//   回収は、回収ガード（<排他のディレクトリ>.reclaim）を mkdir で取れた 1 つの実行だけが行う（同時に回収するのは 1 つ）。
//   ガードを持つ間に、所有者のトークンが観察時と同じであることを再確認してから、排他のディレクトリを消す。
//   現在の所有者の排他を名前の変更などで外す経路は無い（外した後に別の実行の排他を戻す、という競合を作らない）。
//   ガードの中で同一性を確かめられなければ、何も消さずに取得を失敗（待ち時間の後に timeout）にする。
//   限界: 回収の途中で回収役が止まると .reclaim が残り、以後その導入先は取り直せず、待ち時間の後に失敗する（手動で消す）。
//   記録が無い・壊れている・生死を確認できない（null）排他は取り直さない（安全側）。
//
// 要確認の印: 期限切れで終わった更新の後は、排他を解放せず（呼び出し側は release を呼ばない）、基点ディレクトリに
//   印（fresh-start-mark-<ハッシュ>.json、時刻 timedOutAt を書いたファイル）を残す。印の判定:
//   - decideMark: 印が無い → "none"。読めない → "abort"（安全側）。timedOutAt から updateMs 未満 → "abort"（上限時間内は中止）。
//     updateMs 以上 → "recheck"（再チェックに進める）。
//   - decideReread: 排他の中で読み直した印で判定する（読めなければ安全側に倒す。印が無くなっていれば "none"）。
//   - clearMarkUnderLock: 上限時間を過ぎた印だけ、排他の中で読み直し、印が無くなっていた場合も含めて再チェック（recheck）を行い、
//     再チェックが最新を返したときに限って印を消して続行する。古ければ印を残して "manual"（手動の復旧）。
//     排他を取れなければ "lock-failed"。
//
// 基点ディレクトリは引数で差し替えられる（試験は専用の一時ディレクトリを使う）。proc.mjs には依存しない。

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** 導入先の実体のパスから、排他と印の名前に使うハッシュを作る（存在すれば実体のパスを使う）。 */
function keyOf(target) {
  let p = resolve(target);
  try { p = realpathSync(p); } catch { /* 存在しなければそのままの絶対パス */ }
  return createHash("sha256").update(p).digest("hex").slice(0, 32);
}

/** 排他のディレクトリの場所。 */
export function lockPath(base, target) {
  return join(base, `fresh-start-lock-${keyOf(target)}`);
}

/** 印のファイルの場所。 */
export function markPath(base, target) {
  return join(base, `fresh-start-mark-${keyOf(target)}.json`);
}

/** 既定の生死の確認（kill(pid, 0)）。存在しなければ false、確認できなければ null。 */
export function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) {
    if (e.code === "ESRCH") return false;
    if (e.code === "EPERM") return true;
    return null;
  }
}

/** 所有者の記録を読む。形が違う・読めないときは null（取り直さない・解放もしない）。 */
function readOwner(dir) {
  try {
    const o = JSON.parse(readFileSync(join(dir, "owner.json"), "utf8"));
    if (!Number.isInteger(o?.pid) || o.pid <= 0) return null;
    if (!Number.isFinite(o?.startedAt)) return null;
    if (typeof o?.token !== "string" || o.token.length === 0) return null;
    return o;
  } catch {
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 古い排他を回収できるなら回収する。回収できたら true（呼び出し側はすぐ取りに行く）。
 * 回収ガードを mkdir で取れた実行だけが行い、ガードの中で所有者のトークンが観察時と同じことを確かめてから消す（上の冒頭コメント）。
 */
function tryStale(dir, { now, isAlive, staleMs, afterObserve }) {
  const observed = readOwner(dir);
  if (!observed) return false;                              // 記録が無い・壊れている（作成の途中を含む）: 取り直さない
  if (isAlive(observed.pid) !== false) return false;        // 生きている・生死を確認できない: 取り直さない
  if (now() - observed.startedAt <= staleMs) return false;  // 作成から時間が過ぎていない: 取り直さない
  // 試験用の差し込み口（本番では指定しない）: 観察と回収ガードの間に、別の実行が割り込む状況を作る
  if (afterObserve) afterObserve();
  const guard = `${dir}.reclaim`;
  try {
    mkdirSync(guard);                                       // 回収は同時に 1 つの実行だけ
  } catch (e) {
    if (e.code === "EEXIST") return false;
    throw e;
  }
  try {
    const current = readOwner(dir);
    // 観察後に別の実行が取り直した・取り直されて新しい所有者が立った・消えた場合は、何も消さない
    if (!current || current.token !== observed.token) return false;
    rmSync(dir, { recursive: true, force: true });
    return true;
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

/**
 * 導入先の排他を取る。
 * @returns {Promise<{ok: true, token: string, release: () => void} | {ok: false, reason: "timeout"}>}
 */
export async function acquireLock({ base, target, waitMs, staleMs, now = Date.now, isAlive = processAlive, pid = process.pid, retryMs = 25, afterObserve }) {
  const dir = lockPath(base, target);
  const until = now() + waitMs;
  for (;;) {
    try {
      mkdirSync(dir);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (tryStale(dir, { now, isAlive, staleMs, afterObserve })) continue;
      if (now() >= until) return { ok: false, reason: "timeout" };
      await sleep(retryMs);
      continue;
    }
    const token = randomBytes(12).toString("hex");
    try {
      writeFileSync(join(dir, "owner.json"), JSON.stringify({ pid, startedAt: now(), token }), { flag: "wx" });
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    return {
      ok: true,
      token,
      // 自分の排他だけを解放する（記録のトークンが一致したときだけ消す）
      release: () => {
        const o = readOwner(dir);
        if (o && o.token === token) rmSync(dir, { recursive: true, force: true });
      },
    };
  }
}

/** 期限切れで終わった更新の後に、時刻 timedOutAt の印を残す（排他は解放しない。呼び出し側の責任）。 */
export function leaveMark({ base, target, timedOutAt }) {
  if (!Number.isFinite(timedOutAt)) throw new Error("timedOutAt は時刻（ミリ秒）で指定してください");
  mkdirSync(base, { recursive: true });
  const file = markPath(base, target);
  const tmp = `${file}.tmp-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify({ timedOutAt }));
  renameSync(tmp, file);
}

/** 印を読む: { state: "none" } | { state: "ok", timedOutAt } | { state: "unreadable" }（壊れた印）。 */
export function readMark({ base, target }) {
  const file = markPath(base, target);
  if (!existsSync(file)) return { state: "none" };
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    if (Number.isFinite(v?.timedOutAt)) return { state: "ok", timedOutAt: v.timedOutAt };
  } catch { /* 下で unreadable */ }
  return { state: "unreadable" };
}

/** 印の判定: "none"（印が無い）・"abort"（読めない、または上限時間内）・"recheck"（上限時間を過ぎた）。 */
export function decideMark(mark, now, updateMs) {
  if (mark?.state === "none") return "none";
  if (mark?.state !== "ok") return "abort";
  return now - mark.timedOutAt >= updateMs ? "recheck" : "abort";
}

/**
 * 排他の中で読み直した印の判定。読み直しが印を失っていれば "none"、読めなければ "abort"。
 * 読み直した印で判定する（最初に読んだ印と同じなら、最初の印の判定と同じ結果になる）。
 */
export function decideReread(first, reread, now, updateMs) {
  if (reread?.state === "none") return "none";
  if (reread?.state !== "ok") return "abort";
  return decideMark(reread, now, updateMs);
}

/** 印を消す（排他の中で呼ぶこと）。 */
export function removeMark({ base, target }) {
  rmSync(markPath(base, target), { force: true });
}

/**
 * 上限時間を過ぎた印を、排他の中で読み直して、再チェックが最新のときだけ消して続行する。
 * 印が読み直しの時点で無くなっていた場合も、再チェックを行う（最新なら続行、古ければ手動の復旧）。
 * @returns {Promise<{result: "none"|"abort"|"continue"|"manual"|"lock-failed"}>}
 *   none: 最初から印が無い / abort: 上限時間内、または読み直しで中止 / continue: 再チェックが最新（印は消す）/ manual: 古いまま（印を残し手動の復旧）/ lock-failed: 排他を取れなかった
 */
export async function clearMarkUnderLock({ base, target, firstRead, now, updateMs, waitMs, staleMs, recheck }) {
  const first = decideMark(firstRead, now, updateMs);
  if (first === "none") return { result: "none" };
  if (first === "abort") return { result: "abort" };
  const lock = await acquireLock({ base, target, waitMs, staleMs });
  if (!lock.ok) return { result: "lock-failed" };
  try {
    const d = decideReread(firstRead, readMark({ base, target }), now, updateMs);
    if (d === "abort") return { result: "abort" };
    const r = await recheck();
    if (r?.latest === true) {
      removeMark({ base, target });
      return { result: "continue" };
    }
    return { result: "manual" };
  } finally {
    lock.release();
  }
}
