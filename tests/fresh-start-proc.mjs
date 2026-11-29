// 期限つき外部コマンド実行（scripts/fresh-start/proc.mjs）の試験（brw-fresh-start 2.1）。
// 単独で実行する: node tests/fresh-start-proc.mjs （selftest.mjs には登録しない。登録は 2.3）。
// 孫プロセスを起こす応答しないコマンドが期限で打ち切られ、孫が残らないこと（打ち切りの前に生きていた確認つき）を確かめる。
// 孫の生死の確認に ps を使う。ps が確認できないときは成功にせず、試験を失敗にする（0 や死亡とは扱わない）。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runBounded } from "../scripts/fresh-start/proc.mjs";

// 期限の後に戻るまでの許容（打ち切りの SIGKILL と後片付けの時間）
const SLACK_MS = 3000;

/** ps で pid の生死を確かめる。ps が確認できなければ例外（確認不能は成功にしない）。 */
function psAlive(pid) {
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  if (r.error) throw new Error(`ps を実行できません: ${r.error.message}`);
  if (r.status === 1 && r.stdout.trim() === "" && r.stderr.trim() === "") return false;
  if (r.status !== 0) throw new Error(`ps が失敗しました（終了コード ${r.status}）: ${r.stderr.trim()}`);
  const stat = r.stdout.trim();
  if (stat === "") throw new Error("ps の出力が空です（確認不能）");
  return !stat.startsWith("Z");
}

/** プロセスグループ pgid の生存数（ゾンビを除く）。ps が確認できなければ例外。 */
function groupCount(pgid) {
  const r = spawnSync("ps", ["-eo", "pid=,pgid=,stat="], { encoding: "utf8" });
  if (r.error || r.status !== 0) throw new Error(`ps の一覧を取得できません（${r.error ? r.error.message : `終了コード ${r.status}`}）`);
  let n = 0;
  for (const line of r.stdout.split("\n")) {
    if (line.trim() === "") continue;
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!m) throw new Error(`ps の出力を解析できません: ${line}`);
    if (Number(m[2]) === pgid && !m[3].startsWith("Z")) n++;
  }
  return n;
}

/** ファイルに pid が書かれるまで待つ（最大 ms）。書かれた整数を返す。書かれなければ null。 */
async function waitPid(file, ms = 3000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (existsSync(file)) {
      const n = Number.parseInt(readFileSync(file, "utf8"), 10);
      if (Number.isInteger(n)) return n;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
}

/** 応答しない TCP サーバー（接続は受けるが何も返さない）。 */
function startSilentServer() {
  const sockets = new Set();
  const server = createServer((sock) => { sockets.add(sock); sock.on("close", () => sockets.delete(sock)); });
  return new Promise((resolveStart) => {
    server.listen(0, "127.0.0.1", () => resolveStart({
      port: server.address().port,
      close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
    }));
  });
}

export const runFreshStartProcChecks = async (eq) => {
  const dir = mkdtempSync(join(tmpdir(), "brw-fs-proc-"));
  try {
    // 1 孫プロセスを起こす応答しないコマンド: 期限で打ち切られ、打ち切りの前に生きていた孫が残らず、グループに生存者が 0
    {
      const gpFile = join(dir, "gp1");
      const pgFile = join(dir, "pg1");
      const script = `sleep 311 & echo $! > "${gpFile}"; echo $$ > "${pgFile}"; wait`;
      const start = Date.now();
      const p = runBounded({ cmd: "sh", args: ["-c", script], deadline: start + 1500 });
      const gp = await waitPid(gpFile);
      const pg = await waitPid(pgFile);
      const aliveBefore = gp === null ? null : psAlive(gp);
      const r = await p;
      const elapsed = Date.now() - start;
      eq("proc 孫: 期限より前は孫が生きている（空の確認にしない）", aliveBefore, true);
      eq("proc 孫: 期限切れは timedOut: true で返す", [r.timedOut, r.status, r.error], [true, null, null]);
      eq("proc 孫: 期限の時間どおりに戻る", elapsed >= 1400 && elapsed <= 1500 + SLACK_MS, true);
      eq("proc 孫: 打ち切り後に孫が残らない", gp === null ? null : psAlive(gp), false);
      eq("proc 孫: 打ち切り後にグループの生存者が 0", pg === null ? null : groupCount(pg), 0);
      eq("proc 孫: 通常の打ち切りは子の終了を確認できる（exited: true・signal は実際の SIGKILL）", [r.exited, r.signal], [true, "SIGKILL"]);
    }

    // 2 応答しない相手（git ls-remote）と孫: 期限で打ち切られ、グループに残らない
    {
      const silent = await startSilentServer();
      const gpFile = join(dir, "gp2");
      const pgFile = join(dir, "pg2");
      const script = `sleep 312 & echo $! > "${gpFile}"; echo $$ > "${pgFile}"; git ls-remote "http://127.0.0.1:${silent.port}/x.git" HEAD; wait`;
      const start = Date.now();
      let r;
      let gp = null;
      let pg = null;
      let aliveBefore = null;
      try {
        const p = runBounded({ cmd: "sh", args: ["-c", script], deadline: start + 1500 });
        gp = await waitPid(gpFile);
        pg = await waitPid(pgFile);
        aliveBefore = gp === null ? null : psAlive(gp);
        r = await p;
      } finally {
        await silent.close();
      }
      eq("proc 応答しない相手: 孫は打ち切りの前に生きていた", aliveBefore, true);
      eq("proc 応答しない相手: 期限切れは timedOut: true", r.timedOut, true);
      eq("proc 応答しない相手: 打ち切り後に孫が残らない", gp === null ? null : psAlive(gp), false);
      eq("proc 応答しない相手: 打ち切り後にグループの生存者が 0", pg === null ? null : groupCount(pg), 0);
    }

    // 3 複数の呼び出しの合計: 絶対時刻の期限を共有し、期限を過ぎた後の呼び出しは起動しない
    {
      const marker = join(dir, "marker3");
      const start = Date.now();
      const deadline = start + 1200;
      const a = await runBounded({ cmd: "sh", args: ["-c", "sleep 313"], deadline });
      const bStart = Date.now();
      const b = await runBounded({ cmd: "sh", args: ["-c", `touch "${marker}"`], deadline });
      const bElapsed = Date.now() - bStart;
      const total = Date.now() - start;
      eq("proc 合計: 1 件目は期限で打ち切られる", a.timedOut, true);
      eq("proc 合計: 期限を過ぎた後の呼び出しは起動せず timedOut: true", [b.timedOut, existsSync(marker), bElapsed < 200], [true, false, true]);
      eq("proc 合計: 複数の呼び出しの合計が上限（期限）を超えない", total <= 1200 + SLACK_MS, true);
    }

    // 4 正常終了: 終了コード 0、標準出力・標準エラーを返す。timedOut は偽
    {
      const r = await runBounded({ cmd: "sh", args: ["-c", "printf out; printf err 1>&2; exit 0"], deadline: Date.now() + 5000 });
      eq("proc 正常終了: status 0・標準出力・標準エラー・timedOut 偽", [r.status, r.stdout, r.stderr, r.timedOut, r.error], [0, "out", "err", false, null]);
      eq("proc 正常終了: 子の終了を確認できている（exited: true）", r.exited, true);
    }

    // 5 失敗終了: 終了コードをそのまま返す（期限切れとは別）
    {
      const r = await runBounded({ cmd: "sh", args: ["-c", "exit 3"], deadline: Date.now() + 5000 });
      eq("proc 失敗終了: status は子の終了コード・timedOut は偽", [r.status, r.timedOut, r.error], [3, false, null]);
    }

    // 6 起動失敗: 実行ファイルが無い。error を返し、期限切れとは区別する
    {
      const r = await runBounded({ cmd: "/nonexistent/brw-fresh-start-proc-probe", args: [], deadline: Date.now() + 5000 });
      eq("proc 起動失敗: error を返し、status は null・timedOut は偽", [r.status, r.timedOut, typeof r.error === "string" && r.error.length > 0], [null, false, true]);
      eq("proc 起動失敗: 子が動いていないので終了は未確認（exited: false）", r.exited, false);
    }

    // 7 認証の入力待ち: GIT_TERMINAL_PROMPT は 0 に強制され、標準入力は閉じられ（読み取りは即座に終わる）
    {
      const script = 'printf "%s" "$GIT_TERMINAL_PROMPT"; read x; printf "[%s]" "$x"';
      const r = await runBounded({ cmd: "sh", args: ["-c", script], env: { ...process.env, GIT_TERMINAL_PROMPT: "1" }, deadline: Date.now() + 5000 });
      eq("proc 入力待ち: GIT_TERMINAL_PROMPT=0 を強制し、標準入力からは読まずに終わる", [r.status, r.stdout, r.timedOut], [0, "0[]", false]);
    }

    // 8 期限が不正（数値でない）なら起動せず error を返す（確認不能は成功にしない）
    {
      const marker = join(dir, "marker8");
      const r = await runBounded({ cmd: "sh", args: ["-c", `touch "${marker}"`], deadline: Number.NaN });
      eq("proc 不正な期限: 起動せず error を返す", [r.timedOut, r.status, typeof r.error === "string", existsSync(marker)], [false, null, true, false]);
    }
    // 9 グループから逃げた子（setsid）が標準入出力を保持したまま残る: 安全弁で返るとき、終了は未確認（exited: false・signal は捏造しない）
    {
      const escFile = join(dir, "esc9");
      const script = `echo $$ > "${escFile}"; exec sleep 321`;
      const start = Date.now();
      const r = await runBounded({ cmd: "setsid", args: ["sh", "-c", script], deadline: start + 1500 });
      const escPid = await waitPid(escFile);
      let escAlive = null;
      try {
        escAlive = escPid === null ? null : psAlive(escPid);
      } finally {
        // 逃げた子は必ず止める（テストの後片付け）
        if (escPid !== null) {
          try { process.kill(escPid, "SIGKILL"); } catch { /* 既に無い */ }
        }
      }
      eq("proc 逃げた子: 打ち切り後も逃げた子は生きている（逃げたことの確認）", escAlive, true);
      eq("proc 逃げた子: 安全弁で返り、timedOut: true・exited: false・signal は捏造しない（null）", [r.timedOut, r.exited, r.signal, r.status], [true, false, null, null]);
    }

    // 10 遠い期限（setTimeout の上限を超える残り）は、上限に切り詰めて待ち直す（約 1 ms で期限切れにしない）
    {
      const r = await runBounded({ cmd: "sh", args: ["-c", "sleep 0.3; printf ok"], deadline: Date.now() + 2 ** 31 + 60000 });
      eq("proc 遠い期限: 上限を超える期限でも早期に期限切れにならず、正常に終わる", [r.timedOut, r.status, r.stdout, r.exited], [false, 0, "ok", true]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runFreshStartProcChecks(eq);
  console.log(failed ? `${failed} 件失敗` : "すべて成功");
  process.exitCode = failed ? 1 : 0;
}

