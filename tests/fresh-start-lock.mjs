// 導入先ごとの排他と要確認の印（scripts/fresh-start/lock.mjs）の試験（brw-fresh-start 2.2）。
// 単独で実行する: node tests/fresh-start-lock.mjs （selftest.mjs には登録しない。登録は 2.3）。
// 基点ディレクトリは試験が作る一時ディレクトリ（os.tmpdir() 配下の専用の名前）で、試験の終わりに必ず削除する。
// 競合の試験は、複数の子プロセスを実際に同時に走らせて、排他の取得を競わせる。
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  acquireLock, clearMarkUnderLock, decideMark, decideReread, leaveMark, lockPath, markPath, readMark, removeMark,
} from "../scripts/fresh-start/lock.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const UPDATE_MS = 10 * 60 * 1000; // 更新の上限時間（試験では 10 分相当の値）
const TARGET = "/home/example/.claude/plugins/cache/nekono-dev/x/1.5.0"; // 導入先の実体のパス（ファイルは作らない）

/** 排他の所有者を、手で書いた記録として置く（所有者の生死・時刻を試験で決めるため）。 */
function plantLock(base, target, owner) {
  const dir = lockPath(base, target);
  mkdirSync(dir);
  if (owner !== null) writeFileSync(join(dir, "owner.json"), typeof owner === "string" ? owner : JSON.stringify(owner));
  return dir;
}

/** 子プロセスの本体: 基点・導入先・保持時間・開始の合図ファイルを受け取り、排他を 1 回だけ取って結果を表示する。 */
const CHILD = `import { existsSync } from "node:fs";
import { acquireLock } from "${pathToFileURL(resolve(here, "../scripts/fresh-start/lock.mjs")).href}";
const [base, target, holdMs, goFile] = process.argv.slice(2);
while (!existsSync(goFile)) await new Promise((r) => setTimeout(r, 2));
const r = await acquireLock({ base, target, waitMs: 0, staleMs: 60000 });
if (r.ok) {
  console.log("ACQUIRED " + process.pid);
  await new Promise((res) => setTimeout(res, Number(holdMs)));
  r.release();
} else {
  console.log("FAILED " + process.pid + " " + r.reason);
}
`;

/** 取り直し役の子: 基点・導入先・記録ファイル・開始の合図を受け取り、排他を取るまで待って保持し、ACQ / REL を記録に書く（書き込みは追記のみ）。 */
const RECLAIMER = `import { existsSync, appendFileSync } from "node:fs";
import { acquireLock } from "${pathToFileURL(resolve(here, "../scripts/fresh-start/lock.mjs")).href}";
const [base, target, logFile, goFile] = process.argv.slice(2);
while (!existsSync(goFile)) await new Promise((r) => setTimeout(r, 2));
const r = await acquireLock({ base, target, waitMs: 15000, staleMs: 1000 });
if (!r.ok) { console.log("FAILED " + r.reason); process.exit(0); }
appendFileSync(logFile, "ACQ " + process.pid + "\\n");
await new Promise((res) => setTimeout(res, 120));
appendFileSync(logFile, "REL " + process.pid + "\\n");
r.release();
console.log("DONE " + process.pid);
`;

/** 子を n 個同時に走らせ、一斉に排他を取りに行かせる。各子の結果（ACQUIRED / FAILED）を集める。 */
function raceChildren(base, target, n, holdMs) {
  const childFile = join(base, "race-child.mjs");
  writeFileSync(childFile, CHILD);
  const goFile = join(base, "go");
  const procs = [];
  for (let i = 0; i < n; i++) {
    const p = spawn(process.execPath, [childFile, base, target, String(holdMs), goFile], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => { out += c; });
    p.stderr.on("data", (c) => { err += c; });
    procs.push(new Promise((r) => p.on("close", (code) => r({ code, out, err }))));
  }
  // 全員の起動を待ってから合図を出す（同時に取りに行かせるため）
  setTimeout(() => writeFileSync(goFile, "go"), 400);
  return Promise.all(procs);
}

export const runFreshStartLockChecks = async (eq) => {
  const base = mkdtempSync(join(tmpdir(), "brw-fs-lock-"));
  try {
    // (a) 同時に 3 つの取得を競わせると、1 つだけが成功する
    {
      const target = `${TARGET}-race`;
      const results = await raceChildren(base, target, 3, 1500);
      const acquired = results.filter((r) => r.out.includes("ACQUIRED")).length;
      const failed = results.filter((r) => r.out.includes("FAILED")).length;
      eq("lock 競合: 同時に 3 つの取得を競わせると、成功は 1 つだけ", [acquired, failed], [1, 2]);
      eq("lock 競合: 子プロセスは全て正常に終わる（確認できない結果を成功にしない）", results.every((r) => r.code === 0), true);
      eq("lock 競合: 解放後は排他のディレクトリが残らない", existsSync(lockPath(base, target)), false);
    }

    // (b) 待ち時間の上限: 保持されたままの排他は、待ち時間を過ぎると取れなかったと返る
    {
      const target = `${TARGET}-wait`;
      const held = await acquireLock({ base, target, waitMs: 0, staleMs: 60000 });
      const start = Date.now();
      const r = await acquireLock({ base, target, waitMs: 300, staleMs: 60000, retryMs: 20 });
      const elapsed = Date.now() - start;
      eq("lock 待ち時間: 取れた排他の後の取得は待ち時間の上限で失敗（reason: timeout）", [held.ok, r.ok, r.reason], [true, false, "timeout"]);
      eq("lock 待ち時間: 待ちは上限の時間で終わる", elapsed >= 280 && elapsed < 300 + 2000, true);
      held.release();
      eq("lock 待ち時間: 解放後は取れる", (await acquireLock({ base, target, waitMs: 0, staleMs: 60000 })).ok, true);
    }

    // (c) 古い排他の取り直し: 所有者が存在せず、かつ時間が過ぎているときだけ取り直す
    {
      const now = Date.now();
      const alive = () => true;
      const dead = () => false;
      const unknown = () => null;
      const target = (n) => `${TARGET}-stale-${n}`;
      const old = now - 2 * 60000; // staleMs（60 秒）より前
      const recent = now - 1000;

      plantLock(base, target("alive"), { pid: 1, startedAt: old, token: "t1" });
      const a = await acquireLock({ base, target: target("alive"), waitMs: 0, staleMs: 60000, now: () => now, isAlive: alive });
      eq("lock 取り直し: 所有者が生きていれば、時間が過ぎていても取り直さない", a.ok, false);

      plantLock(base, target("recent"), { pid: 2, startedAt: recent, token: "t2" });
      const b = await acquireLock({ base, target: target("recent"), waitMs: 0, staleMs: 60000, now: () => now, isAlive: dead });
      eq("lock 取り直し: 所有者が存在しなくても、時間が過ぎていなければ取り直さない", b.ok, false);

      plantLock(base, target("unknown"), { pid: 3, startedAt: old, token: "t3" });
      const c = await acquireLock({ base, target: target("unknown"), waitMs: 0, staleMs: 60000, now: () => now, isAlive: unknown });
      eq("lock 取り直し: 所有者の生死を確認できなければ（null）取り直さない（安全側）", c.ok, false);

      plantLock(base, target("broken"), "{not json");
      const d = await acquireLock({ base, target: target("broken"), waitMs: 0, staleMs: 60000, now: () => now, isAlive: dead });
      eq("lock 取り直し: 記録が壊れていれば取り直さない（中止）", d.ok, false);

      plantLock(base, target("nowner"), null);
      const e = await acquireLock({ base, target: target("nowner"), waitMs: 0, staleMs: 60000, now: () => now, isAlive: dead });
      eq("lock 取り直し: 所有者の記録が無ければ（作成の途中）取り直さない", e.ok, false);

      plantLock(base, target("stale"), { pid: 4, startedAt: old, token: "t4" });
      const f = await acquireLock({ base, target: target("stale"), waitMs: 0, staleMs: 60000, now: () => now, isAlive: dead });
      eq("lock 取り直し: 所有者が存在せず、時間も過ぎた排他だけ取り直せる", f.ok, true);
      if (f.ok) f.release();
    }

    // 解放は自分の排他だけ（他の所有者の記録を消さない）
    {
      const target = `${TARGET}-release`;
      const mine = await acquireLock({ base, target, waitMs: 0, staleMs: 60000 });
      const dir = lockPath(base, target);
      writeFileSync(join(dir, "owner.json"), JSON.stringify({ pid: 999999, startedAt: Date.now(), token: "someone-else" }));
      mine.release();
      eq("lock 解放: 記録の所有者が自分でなければ、排他のディレクトリを消さない", existsSync(dir), true);
      rmSync(dir, { recursive: true, force: true });
    }

    // (d) 印の判定: 上限時間内なら中止、過ぎていれば再チェックに進める。壊れた印は中止
    {
      const t0 = 1_000_000;
      const target = `${TARGET}-mark`;
      leaveMark({ base, target, timedOutAt: t0 });
      const mark = readMark({ base, target });
      eq("lock 印: 残した印は読める", mark, { state: "ok", timedOutAt: t0 });
      eq("lock 印: 上限時間内なら中止", decideMark(mark, t0 + UPDATE_MS - 1, UPDATE_MS), "abort");
      eq("lock 印: 上限時間を過ぎていれば再チェックに進める", decideMark(mark, t0 + UPDATE_MS, UPDATE_MS), "recheck");
      eq("lock 印: 印が無ければ何もしない", decideMark({ state: "none" }, t0, UPDATE_MS), "none");
      eq("lock 印: 壊れた印は中止（安全側）", decideMark({ state: "unreadable" }, t0 + UPDATE_MS * 10, UPDATE_MS), "abort");
      writeFileSync(markPath(base, target), "{broken");
      eq("lock 印: 記録が壊れていると読み取りは unreadable", readMark({ base, target }).state, "unreadable");
      removeMark({ base, target });
      eq("lock 印: 削除すると印は無くなる", readMark({ base, target }).state, "none");
    }

    // (e) 読み直しの食い違い: 読み直した印が最初に読んだものと異なるときは、上限時間内なら中止、過ぎていれば再チェックに進む
    {
      const t0 = 2_000_000;
      const first = { state: "ok", timedOutAt: t0 };
      const newer = { state: "ok", timedOutAt: t0 + 5000 };
      eq("lock 読み直し: 異なる印（上限時間内）なら中止", decideReread(first, newer, t0 + 6000, UPDATE_MS), "abort");
      eq("lock 読み直し: 異なる印でも上限時間を過ぎていれば再チェックに進む", decideReread(first, newer, t0 + 5000 + UPDATE_MS, UPDATE_MS), "recheck");
      eq("lock 読み直し: 同じ印で上限時間を過ぎていれば再チェックに進む", decideReread(first, first, t0 + UPDATE_MS, UPDATE_MS), "recheck");
      eq("lock 読み直し: 印が無くなっていれば続行（none）", decideReread(first, { state: "none" }, t0, UPDATE_MS), "none");
      eq("lock 読み直し: 読み直しが壊れていれば中止", decideReread(first, { state: "unreadable" }, t0 + UPDATE_MS * 10, UPDATE_MS), "abort");
    }

    // 印を消す全体の流れ: 排他の中で読み直し、再チェックが最新なら印を消して続行、古ければ印を残して手動の復旧
    {
      const t0 = 3_000_000;
      const target = `${TARGET}-flow`;
      leaveMark({ base, target, timedOutAt: t0 });
      const first = readMark({ base, target });
      const notYet = await clearMarkUnderLock({ base, target, firstRead: first, now: t0 + 1000, updateMs: UPDATE_MS, waitMs: 0, staleMs: 60000, recheck: async () => ({ latest: true }) });
      eq("lock 流れ: 上限時間内は中止（再チェックを呼ばない）", [notYet.result, readMark({ base, target }).state], ["abort", "ok"]);

      const late = now3(t0, UPDATE_MS);
      let rechecked = 0;
      const old = await clearMarkUnderLock({ base, target, firstRead: first, now: late, updateMs: UPDATE_MS, waitMs: 0, staleMs: 60000, recheck: async () => { rechecked++; return { latest: false }; } });
      eq("lock 流れ: 上限を過ぎ再チェックが古ければ印を残して手動の復旧", [old.result, rechecked, readMark({ base, target }).state], ["manual", 1, "ok"]);

      const fixed = await clearMarkUnderLock({ base, target, firstRead: first, now: late, updateMs: UPDATE_MS, waitMs: 0, staleMs: 60000, recheck: async () => ({ latest: true }) });
      eq("lock 流れ: 上限を過ぎ再チェックが最新なら印を消して続行", [fixed.result, readMark({ base, target }).state], ["continue", "none"]);
      eq("lock 流れ: 続行の後は排他も残らない", existsSync(lockPath(base, target)), false);
    }

    // 印を消す直前に別の実行が新しい印を残した（競合）: 上限時間内なら中止し、再チェックを呼ばない
    {
      const t0 = 4_000_000;
      const target = `${TARGET}-conflict`;
      leaveMark({ base, target, timedOutAt: t0 });
      const first = readMark({ base, target });
      leaveMark({ base, target, timedOutAt: t0 + 900000 });
      let rechecked = 0;
      const r = await clearMarkUnderLock({ base, target, firstRead: first, now: t0 + 950000, updateMs: UPDATE_MS, waitMs: 0, staleMs: 60000, recheck: async () => { rechecked++; return { latest: true }; } });
      eq("lock 競合の印: 読み直した印が新しく上限時間内なら中止（再チェックを呼ばない）", [r.result, rechecked], ["abort", 0]);
      removeMark({ base, target });
    }

    // 確認不能（再チェックの結果が無い）も中止に倒す: 再チェックが成功を返さない値は続行させない
    {
      const t0 = 5_000_000;
      const target = `${TARGET}-unknown-check`;
      leaveMark({ base, target, timedOutAt: t0 });
      const first = readMark({ base, target });
      const r = await clearMarkUnderLock({ base, target, firstRead: first, now: t0 + UPDATE_MS, updateMs: UPDATE_MS, waitMs: 0, staleMs: 60000, recheck: async () => undefined });
      eq("lock 確認不能: 再チェックの結果が確かめられなければ続行しない（manual）", [r.result, readMark({ base, target }).state], ["manual", "ok"]);
      removeMark({ base, target });
    }
    // 印が読み直しの時点で消えていた（none）: 印を消す対象は無いが、上限時間を過ぎていれば再チェックを呼び、最新のときだけ続行する
    {
      const t0 = 6_000_000;
      const target = `${TARGET}-vanished`;
      leaveMark({ base, target, timedOutAt: t0 });
      const first = readMark({ base, target });
      removeMark({ base, target });
      let rechecked = 0;
      const old = await clearMarkUnderLock({ base, target, firstRead: first, now: t0 + UPDATE_MS, updateMs: UPDATE_MS, waitMs: 0, staleMs: 60000, recheck: async () => { rechecked++; return { latest: false }; } });
      eq("lock 消えた印: 読み直しで印が無くても再チェックを呼び、古ければ manual（続行しない）", [old.result, rechecked], ["manual", 1]);
      leaveMark({ base, target, timedOutAt: t0 });
      const first2 = readMark({ base, target });
      removeMark({ base, target });
      let rechecked2 = 0;
      const fresh = await clearMarkUnderLock({ base, target, firstRead: first2, now: t0 + UPDATE_MS, updateMs: UPDATE_MS, waitMs: 0, staleMs: 60000, recheck: async () => { rechecked2++; return { latest: true }; } });
      eq("lock 消えた印: 読み直しで印が無くても再チェックが最新なら続行し、再チェックを呼ぶ", [fresh.result, rechecked2], ["continue", 1]);
    }

    // 取り直しの窓: 古い排他を観察した後・回収ガードの前に、別の実行が取り直して新しい所有者が立った。
    // 新しい所有者の排他を消してはならず、取得は失敗する（同時取得を作らない）。
    {
      const target = `${TARGET}-window`;
      const deadPid = spawnSync(process.execPath, ["-e", "0"]).pid;
      plantLock(base, target, { pid: deadPid, startedAt: Date.now() - 600000, token: "stale-window" });
      const dir = lockPath(base, target);
      const r = await acquireLock({
        base, target, waitMs: 0, staleMs: 1000,
        afterObserve: () => {
          rmSync(dir, { recursive: true, force: true });
          mkdirSync(dir);
          writeFileSync(join(dir, "owner.json"), JSON.stringify({ pid: process.pid, startedAt: Date.now(), token: "fresh-owner" }));
        },
      });
      const token = existsSync(join(dir, "owner.json")) ? JSON.parse(readFileSync(join(dir, "owner.json"), "utf8")).token : null;
      eq("lock 取り直しの窓: 観察の後に新しい所有者が立ったら、取得は失敗する（同時取得を作らない）", [r.ok, r.reason], [false, "timeout"]);
      eq("lock 取り直しの窓: 新しい所有者の排他は消されず、記録も変わらない", token, "fresh-owner");
      rmSync(dir, { recursive: true, force: true });
    }

    // 製品名の検査: 汎用部品の名前（排他・印の名前とファイル）に製品名を含まない
    {
      // 基点ディレクトリの名前（試験が brw を含む名前で作る）は含めず、部品が作る名前だけを見る
      const lockName = basename(lockPath(base, TARGET));
      const markName = basename(markPath(base, TARGET));
      eq("lock 名前: 排他と印の名前に製品名（brw）を含まない", [/brw/i.test(lockName), /brw/i.test(markName)], [false, false]);
      const dirFiles = [];
      const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else dirFiles.push(p); } };
      walk(join(here, "../scripts/fresh-start"));
      const hits = dirFiles.filter((f) => /brw/i.test(readFileSync(f, "utf8")));
      eq("lock 閉鎖: scripts/fresh-start/ の全ファイルに brw を含まない（0 件）", hits.length, 0);
    }

    // 古い排他の取り直しを、複数の取り直し役が同時に狙う（取り直し直後の新しい所有者が存在する状況を含む）。
    // 同時に排他を保持する実行は、決して 2 つにならないこと。全員が必ず 1 回ずつ取れること。
    for (let round = 0; round < 3; round++) {
      const target = `${TARGET}-reclaim-${round}`;
      const deadPid = spawnSync(process.execPath, ["-e", "0"]).pid;
      plantLock(base, target, { pid: deadPid, startedAt: Date.now() - 600000, token: `dead-${round}` });
      const childFile = join(base, `reclaimer-${round}.mjs`);
      const logFile = join(base, `reclaim-log-${round}`);
      const goFile = join(base, `reclaim-go-${round}`);
      writeFileSync(childFile, RECLAIMER);
      writeFileSync(logFile, "");
      const procs = [];
      for (let i = 0; i < 5; i++) {
        const p = spawn(process.execPath, [childFile, base, target, logFile, goFile], { stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        p.stdout.on("data", (c) => { out += c; });
        procs.push(new Promise((r) => p.on("close", (code) => r({ code, out }))));
      }
      setTimeout(() => writeFileSync(goFile, "go"), 400);
      const results = await Promise.all(procs);
      const events = readFileSync(logFile, "utf8").split("\n").filter((l) => l.length > 0);
      let open = 0;
      let maxOpen = 0;
      for (const e of events) {
        if (e.startsWith("ACQ ")) open++;
        if (e.startsWith("REL ")) open--;
        if (open > maxOpen) maxOpen = open;
      }
      const acqPids = events.filter((e) => e.startsWith("ACQ ")).map((e) => e.split(" ")[1]);
      eq(`lock 取り直しの競合 round${round}: 同時に排他を保持する実行は常に 1 つ以下`, maxOpen <= 1, true);
      eq(`lock 取り直しの競合 round${round}: 全員が 1 回ずつ排他を取れ、子は正常に終わる`, [new Set(acqPids).size, acqPids.length, results.every((r) => r.code === 0)], [5, 5, true]);
      const prefix = basename(lockPath(base, target));
      eq(`lock 取り直しの競合 round${round}: 終了後に排他のディレクトリも取り直しの残骸（.reclaim・.stale）も残らない`, readdirSync(base).filter((n) => n.startsWith(prefix)).length, 0);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  eq("lock 後片付け: 試験の基点ディレクトリが消えている", existsSync(base), false);
};

// 上限時間を過ぎた時刻（テストの読みやすさのため）
function now3(t0, updateMs) { return t0 + updateMs; }

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runFreshStartLockChecks(eq);
  console.log(failed ? `${failed} 件失敗` : "すべて成功");
  process.exitCode = failed ? 1 : 0;
}
