// 期限つき外部コマンド実行（汎用部品）。Node 標準モジュールのみ。製品名を持たない（設計: proc.mjs）。
// 外部コマンドを新しいプロセスグループで起動し、絶対時刻の期限になったらグループ全体を SIGKILL して打ち切り、
// 終了（close）を待ってから timedOut: true で返す。spawnSync の timeout は孫プロセスを止めないため使わない。
//
// 契約（結果の形）:
//   { status, stdout, stderr, timedOut, signal, error, exited }
//   - status: 子の終了コード（終了していなければ null）
//   - timedOut: 期限切れで打ち切ったとき true
//   - signal: close で実際に通知された終了シグナル（通知が無ければ null。打ち切り後に終了を確認できなかった場合も、捏造せず null）
//   - error: 起動失敗・不正な期限などの理由（無ければ null）
//   - exited: 子の終了（close）を確認できたとき true。打ち切り後の終了待ちの上限を過ぎて確認できなかったとき、起動失敗、起動しなかったときは false。
//     exited が false のとき、子（または子が作った子孫）は残っている可能性がある。呼び出し側は状態を確定させない（設計: 期限切れ・強制終了の後は state を確定しない）。
// 期限（deadline）は絶対時刻（Date.now() の値、ミリ秒）。複数の呼び出しで同じ値を共有すると、合計が期限を超えない。
// 残りが setTimeout の上限（2^31-1 ms）を超える遠い期限は、上限に切り詰めて待ち直す（約 1 ms で期限切れにしない）。

import { spawn } from "node:child_process";

// 打ち切りの後、終了（close）を待つ上限。これを過ぎたら標準入出力を閉じて返す（逃げた子孫の安全弁。exited: false）
const KILL_GRACE_MS = 1000;
// setTimeout が扱える最大の遅延（これを超えると Node は 1 ms に切り詰めて即座に発火するため、分けて待つ）
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * 期限つきで外部コマンドを実行する。
 * @param {{cmd: string, args?: string[], cwd?: string, env?: object, deadline: number}} o
 * @returns {Promise<{status: number|null, stdout: string, stderr: string, timedOut: boolean, signal: string|null, error: string|null, exited: boolean}>}
 *   - 期限切れ: timedOut: true（子は SIGKILL。終了を確認できれば exited: true・signal は通知どおり）
 *   - 正常終了・失敗終了: timedOut: false、status は子の終了コード、exited: true
 *   - 起動失敗（実行ファイルが無い等）: error に理由、status は null、timedOut: false、exited: false
 *   - 期限が不正（数値でない）・期限を過ぎている: 起動せず timedOut: true（不正な期限は error）、exited: false
 */
export function runBounded({ cmd, args = [], cwd, env = process.env, deadline }) {
  const base = { status: null, stdout: "", stderr: "", timedOut: false, signal: null, error: null, exited: false };
  if (typeof deadline !== "number" || !Number.isFinite(deadline)) {
    return Promise.resolve({ ...base, error: "期限（絶対時刻）が数値ではありません" });
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve({ ...base, timedOut: true });

  return new Promise((resolveRun) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let done = false;
    let child;
    let timer = null;
    let grace = null;
    const finish = (extra) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolveRun({ ...base, stdout, stderr, timedOut, ...extra });
    };
    try {
      child = spawn(cmd, args, {
        cwd,
        // 認証の入力待ちを起こさない（端末のプロンプトを出さず、標準入力は閉じる）
        env: { ...env, GIT_TERMINAL_PROMPT: "0" },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      finish({ error: String(e?.message ?? e) });
      return;
    }
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("error", (e) => finish({ error: e.message }));
    // close: 子と標準入出力の終了を確認できた（exited: true）
    child.on("close", (code, signal) => finish({ status: typeof code === "number" ? code : null, signal: signal ?? null, exited: true }));

    const onDeadline = () => {
      timedOut = true;
      // プロセスグループ全体（子と孫）を打ち切る。既に終わっていれば何もしない
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* 既に終わっている */ }
      // 終了を待つ。上限を過ぎても終わらなければ、標準入出力を閉じて返す（終了は未確認。signal は捏造しない）
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish({ signal: null, exited: false });
      }, KILL_GRACE_MS);
    };
    // 期限まで待つ。残りが上限を超えるときは上限ごとに待ち直す
    const armTimer = () => {
      const left = deadline - Date.now();
      if (left > MAX_TIMER_MS) {
        timer = setTimeout(armTimer, MAX_TIMER_MS);
        return;
      }
      timer = setTimeout(onDeadline, Math.max(0, left));
    };
    armTimer();
  });
}
