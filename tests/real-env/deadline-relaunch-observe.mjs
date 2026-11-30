// 実機の期限切れの打ち切りと起動し直しの観察（brw-fresh-start 1.3）。
// (a) 応答しない相手と、孫プロセスを起こすコマンドを、期限で打ち切ったあとに孫まで止まることを観察する（poc/design_03.md・design_04.md）。
// (b) 1.1 の道具で版を上げた更新を自ら行って新しい導入先を作り、その起動スクリプトを元の引数のまま子として実行し、終了コードが親に伝わることを観察する（design.md の起動し直し）。
// 使い方: BRW_REAL_ENV=1 node tests/real-env/deadline-relaunch-observe.mjs
// 食い違い・確認不能（ps の失敗）があれば終了コード 1。分離環境と利用者の ~/.claude には触れない。期限つき実行の本実装（タスク 2.1）はここでは作らず、観察用の最小のコードに留める。
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createLab, MARKETPLACE, PLUGIN, teardownLab } from "./plugin-lab.mjs";
import { advanceOrigin, entryOf, originVersion, parseUpdateJson } from "./plugin-update-observe.mjs";
import { bumpPatch } from "./plugin-update-observe.mjs";
import { BRW_ROOT, requireRealEnv } from "./common.mjs";

const PLUGIN_ID = `${PLUGIN}@${MARKETPLACE}`;
const GIT_ENV = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
// 期限の後に戻るまでの許容（打ち切りの SIGKILL と後片付けの時間）
const SLACK_MS = 3000;
// 引数の転送の観察: 子（更新後の brw.mjs）に渡す引数の配列。子が受け取った argv（process.argv）をそのまま記録して、渡した配列と一致するかを確かめる。
// 出力と終了コードも併せて見る（`url` は宣言つきの一時リポジトリの中で呼ぶ）。
const ARG_CASES = [
  { args: ["url", "dev/alpha", "dev/beta"], expectedExitCode: 0, expectText: "https://dev-alpha.example.com" },
  { args: ["url", "extra", "dev/alpha"], expectedExitCode: 1, expectText: "'extra'" },
  { args: ["url", "dev/beta", "dev/alpha"], expectedExitCode: 0, expectText: "https://dev-beta.example.com" },
];

const isSha = (x) => typeof x === "string" && /^[0-9a-f]{40}$/.test(x);
const isStr = (x) => typeof x === "string" && x.length > 0;
const isInt = (x) => Number.isInteger(x);

/** 期限切れの 1 件（応答しない相手・孫プロセス）が、期限どおりに打ち切られ、グループに生存者が残らないことを確かめる。 */
function deadlineOk(d, grand) {
  if (!d || !isInt(d.deadlineMs) || d.deadlineMs <= 0) return false;
  const inWindow = isInt(d.elapsedMs) && d.elapsedMs >= d.deadlineMs && d.elapsedMs <= d.deadlineMs + SLACK_MS;
  const base = d.expired === true && inWindow && isInt(d.groupAliveAfter) && d.groupAliveAfter === 0;
  if (!grand) return base;
  return base && d.aliveBeforeKill === true && d.aliveAfterKill === false;
}

/**
 * 観察の結果（facts）を判定する（純粋関数）。値が欠けている観察、型・形が違う値、ps の失敗（null = 確認不能）は成功にしない。
 * 3 件: 1 応答しない相手の打ち切り（要件 3.5）/ 2 孫プロセスの打ち切り（要件 3.5）/ 3 更新後の起動し直し・引数の転送・終了コードの伝達（要件 2.3）。
 */
export function judgeDeadlineRelaunch(f) {
  const checks = [];
  const add = (id, req, name, ok) => checks.push({ id, req, name, ok: ok === true });
  const d = f.deadline ?? {};
  add("deadline-unresponsive", "3.5", "応答しない相手を期限で打ち切り、グループに生存者が残らない",
    deadlineOk(d.unresponsive, false));
  add("deadline-grandchild", "3.5", "孫プロセスを起こすコマンドを期限で打ち切り、打ち切りの前に生きていた孫が後に残らない",
    deadlineOk(d.grandchild, true));
  const r = f.relaunch ?? {};
  const cases = Array.isArray(r.cases) ? r.cases : [];
  add("relaunch", "2.3", "更新後の導入先の起動スクリプトに元の引数を渡して子として起動し、期待の出力と終了コードが親に伝わる",
    isStr(r.expectedVersion) && r.updateCode === 0 && r.updateOutcome === "updated"
      && isStr(r.installPathAfter) && r.installPathAfter.endsWith(`/${r.expectedVersion}`)
      && r.restartEntry === `${r.installPathAfter}/scripts/brw.mjs`
      && cases.length === ARG_CASES.length
      && cases.every((c) => Array.isArray(c?.args) && isInt(c.expectedExitCode) && isInt(c.childExitCode) && isInt(c.parentExitCode)
        && c.childExitCode === c.expectedExitCode && c.parentExitCode === c.childExitCode && c.outputMatches === true && c.argvMatches === true));
  return { ok: checks.length === 3 && checks.every((c) => c.ok), checks };
}

/** 食い違いがあれば非ゼロ（終了コード 1）、すべて設計どおりなら 0。 */
export function exitCodeFor(report) {
  return report.ok ? 0 : 1;
}

/** 期待する文字列が、標準出力または標準エラーに含まれるか（空の期待は一致にしない）。 */
export function containsExpected(stdout, stderr, text) {
  if (typeof text !== "string" || text.length === 0) return false;
  return String(stdout ?? "").includes(text) || String(stderr ?? "").includes(text);
}

/** 子が受け取った argv（子の process.argv の 2 番目以降）が、渡した引数の配列と完全に一致するか（純粋関数）。記録が無ければ一致しない。 */
export function argvEqual(expected, observed) {
  if (!Array.isArray(expected) || !Array.isArray(observed)) return false;
  return expected.length === observed.length && expected.every((x, i) => x === observed[i]);
}

/** 子の argv の記録（JSON の文字列配列）を読む（純粋関数）。配列でない・文字列以外を含む・JSON でないものは null（確認不能）。 */
export function parseArgvEcho(text) {
  if (typeof text !== "string") return null;
  let v;
  try { v = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return null;
  return v;
}

/**
 * ps -eo pid=,pgid=,stat= の結果から、プロセスグループ pgid の生存数（ゾンビを除く）を読む（純粋関数）。
 * ps の起動の失敗・終了コード非 0・解析できない行は確認不能として null を返す（0 と扱わない）。
 */
export function parseGroupAlive(res, pgid) {
  if (!res || res.error || res.status !== 0 || typeof res.stdout !== "string") return null;
  let n = 0;
  for (const line of res.stdout.split("\n")) {
    if (line.trim() === "") continue;
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!m) return null;
    if (Number(m[2]) === pgid && !m[3].startsWith("Z")) n++;
  }
  return n;
}

/**
 * ps -o stat= -p <pid> の結果から、pid の生死を読む（純粋関数）。
 * 対象の pid が無いとき（終了コード 1・出力と標準エラーが空）は死亡（false）。ps の失敗や解析できない状態は確認不能（null）。
 * ゾンビ（Z）は死亡とみなす。
 */
export function parsePidAlive(res) {
  if (!res || res.error || typeof res.stdout !== "string") return null;
  const stat = res.stdout.trim();
  if (res.status === 1 && stat === "" && (res.stderr ?? "") === "") return false;
  if (res.status !== 0 || stat === "") return null;
  if (!/^[A-Za-z][A-Za-z+<>NLsl]*$/.test(stat)) return null;
  return !stat.startsWith("Z");
}

// ---- 観察用の最小のプロセス操作（期限つき実行の本実装は 2.1） ----

/** pid の生死（確認できなければ null）。pid が分からない（整数でない）ときも確認不能。 */
function pidAlive(pid) {
  if (!isInt(pid) || pid <= 0) return null;
  return parsePidAlive(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }));
}

/** プロセスグループ pgid の生存数（確認できなければ null）。 */
function groupAlive(pgid) {
  return parseGroupAlive(spawnSync("ps", ["-eo", "pid=,pgid=,stat="], { encoding: "utf8" }), pgid);
}

/** 生存者が 0 になるまで最大 ms 待つ（SIGKILL の反映の遅れを吸収する）。最後まで残れば残数、確認できなければ null。 */
async function waitGroupGone(pgid, ms = 2000) {
  const until = Date.now() + ms;
  let n = groupAlive(pgid);
  while (n !== null && n > 0 && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 50));
    n = groupAlive(pgid);
  }
  return n;
}

/**
 * 新しいプロセスグループで起動し、期限（deadlineMs）になったらグループ全体を SIGKILL する。
 * 期限の直前に pidFile の孫が生きていたかを記録し、打ち切り後に孫が生きていないか・グループに生存者が残らないかを確かめる。
 */
function runWithDeadline(cmd, args, { deadlineMs, env, cwd, pidFile = null, started }) {
  return new Promise((resolveRun) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, { detached: true, env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", () => {});
    child.stderr.on("data", () => {});
    const pgid = child.pid;
    started(pgid);
    let expired = false;
    let aliveBeforeKill = null;
    let grandPid = null;
    const readPid = () => {
      if (!pidFile || !existsSync(pidFile)) return null;
      const n = Number.parseInt(readFileSync(pidFile, "utf8"), 10);
      return Number.isInteger(n) ? n : null;
    };
    const timer = setTimeout(() => {
      expired = true;
      grandPid = readPid();
      aliveBeforeKill = pidFile ? pidAlive(grandPid) : null;
      try { process.kill(-pgid, "SIGKILL"); } catch { /* 既に終わっている */ }
    }, deadlineMs);
    child.on("exit", async (code, signal) => {
      clearTimeout(timer);
      const elapsedMs = Date.now() - t0;
      if (grandPid === null) grandPid = readPid();
      const groupAliveAfter = await waitGroupGone(pgid);
      const aliveAfterKill = pidFile ? pidAlive(grandPid) : null;
      resolveRun({ expired, code, signal, elapsedMs, deadlineMs, aliveBeforeKill, aliveAfterKill, groupAliveAfter, grandPid, pgid });
    });
  });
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

/** 起動し直しの親（一時ディレクトリに置く最小のスクリプト）。entry を引数のまま子として起動し、子の終了コードを返す。 */
const RELAUNCH_PARENT = `import { spawnSync } from "node:child_process";
const [entry, ...args] = process.argv.slice(2);
console.log(\`RESTART_ENTRY=\${entry}\`);
const echo = process.env.BRW_ARGV_ECHO_MODULE;
const r = spawnSync(process.execPath, [...(echo ? ["--import", echo] : []), entry, ...args], { stdio: "inherit", env: { ...process.env, FRESH_START_RESTARTED: "1" } });
const code = r.status ?? 1;
console.log(\`CHILD_EXIT=\${code}\`);
process.exitCode = code;
`;

/** 子の起動前に読み込まれる最小のモジュール（--import）。子の process.argv の 2 番目以降を、指定のファイルに書くだけ（子の動作は変えない）。 */
const ARGV_ECHO = `import { writeFileSync } from "node:fs";
writeFileSync(process.env.BRW_ARGV_ECHO, JSON.stringify(process.argv.slice(2)));
`;

/** 親プロセスを起動し、終了コードと標準出力・標準エラーを集める。extraEnv は子に渡す追加の環境変数（argv の記録の場所など）。 */
function runParent(parentFile, entry, args, cwd, extraEnv = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [parentFile, entry, ...args], { cwd, env: { ...GIT_ENV, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("close", (code) => resolveRun({ code: code ?? 1, out, err }));
  });
}

/** 期限つきの観察（応答しない相手・孫プロセス）。 */
async function observeDeadline(lab, killList) {
  const started = (pgid) => killList.push({ pgid });
  const silent = await startSilentServer();
  let unresponsive;
  try {
    unresponsive = await runWithDeadline("git", ["ls-remote", `http://127.0.0.1:${silent.port}/x.git`, "HEAD"], {
      deadlineMs: 1500, env: GIT_ENV, cwd: lab.base, started,
    });
  } finally {
    await silent.close();
  }
  const pidFile = join(lab.base, "grandchild.pid");
  const grandchild = await runWithDeadline("sh", ["-c", `sleep 305 & echo $! > "${pidFile}"; wait`], {
    deadlineMs: 1000, env: GIT_ENV, cwd: lab.base, pidFile, started,
  });
  if (grandchild.grandPid) killList.push({ pid: grandchild.grandPid });
  return {
    unresponsive: { deadlineMs: unresponsive.deadlineMs, expired: unresponsive.expired, elapsedMs: unresponsive.elapsedMs, groupAliveAfter: unresponsive.groupAliveAfter, code: unresponsive.code, signal: unresponsive.signal },
    grandchild: { deadlineMs: grandchild.deadlineMs, expired: grandchild.expired, elapsedMs: grandchild.elapsedMs, aliveBeforeKill: grandchild.aliveBeforeKill, aliveAfterKill: grandchild.aliveAfterKill, groupAliveAfter: grandchild.groupAliveAfter, code: grandchild.code, signal: grandchild.signal },
  };
}

/** 宣言つきの一時のリポジトリ（作業ブランチ dev/probe）を分離環境の中に作る。宣言は assets の例をそのまま使う。 */
function makeDeclaredRepo(base) {
  const dir = join(base, "declared-repo");
  mkdirSync(dir);
  const git = (args) => {
    const r = spawnSync("git", ["-c", "user.name=brw-observe", "-c", "user.email=observe@invalid.example", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: GIT_ENV, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args[0]} が失敗: ${r.stderr.trim().split("\n")[0]}`);
  };
  git(["init", "-q", "-b", "main"]);
  git(["commit", "-q", "--allow-empty", "-m", "init"]);
  copyFileSync(join(BRW_ROOT, "assets", "config.example.json"), join(dir, ".branch-release-workflow.json"));
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "宣言"]);
  git(["checkout", "-q", "-b", "dev/probe"]);
  return dir;
}

/** 更新後の導入先を作り、その起動スクリプトに元の引数を渡して子として起動する。 */
async function observeRelaunch(lab) {
  const claude = (args, cwd = lab.base) => lab.claude(args, { cwd });
  const must = (r, what) => {
    if (r.code !== 0) throw new Error(`${what} が失敗（終了コード ${r.code}）: ${(r.err || r.out).trim().split("\n")[0]}`);
    return r;
  };
  must(await claude(["plugin", "marketplace", "add", lab.url]), "marketplace add");
  must(await claude(["plugin", "install", PLUGIN_ID, "--scope", "user"]), "install user");
  const expectedVersion = bumpPatch(originVersion(lab));
  advanceOrigin(lab, "relaunch-bump", { bumpTo: expectedVersion });
  must(await claude(["plugin", "marketplace", "update", MARKETPLACE]), "marketplace update");
  const u = await claude(["plugin", "update", PLUGIN_ID, "--scope", "user", "--json"]);
  const entry = entryOf(lab, "user");
  const installPathAfter = entry?.installPath ?? null;
  const restartEntry = installPathAfter ? join(installPathAfter, "scripts", "brw.mjs") : null;
  const parentFile = join(lab.base, "relaunch-parent.mjs");
  writeFileSync(parentFile, RELAUNCH_PARENT);
  const repo = makeDeclaredRepo(lab.base);
  const echoFile = join(lab.base, "argv-echo.mjs");
  writeFileSync(echoFile, ARGV_ECHO);
  const echoUrl = pathToFileURL(echoFile).href;
  const cases = [];
  for (const [i, spec] of ARG_CASES.entries()) {
    const recordFile = join(lab.base, `argv-${i}.json`);
    const r = await runParent(parentFile, restartEntry ?? "", spec.args, repo, { BRW_ARGV_ECHO: recordFile, BRW_ARGV_ECHO_MODULE: echoUrl });
    const childExit = Number((/CHILD_EXIT=(-?\d+)/.exec(r.out) ?? [])[1]);
    const argvObserved = parseArgvEcho(existsSync(recordFile) ? readFileSync(recordFile, "utf8") : null);
    cases.push({
      args: spec.args,
      expectedExitCode: spec.expectedExitCode,
      childExitCode: Number.isInteger(childExit) ? childExit : null,
      parentExitCode: r.code,
      argvObserved,
      argvMatches: argvEqual(spec.args, argvObserved),
      outputMatches: containsExpected(r.out, r.err, spec.expectText),
      printedEntry: (/RESTART_ENTRY=(.*)/.exec(r.out) ?? [])[1] ?? null,
      childStdout: r.out.replace(/^RESTART_ENTRY=.*\n?/m, "").replace(/^CHILD_EXIT=.*\n?/m, "").trim().slice(0, 200),
      childStderr: r.err.trim().slice(0, 200),
    });
  }
  return {
    expectedVersion,
    updateCode: u.code,
    updateOutcome: parseUpdateJson(u.out)?.outcome ?? null,
    installPathAfter,
    restartEntry,
    cases,
  };
}

async function observe(lab, killList) {
  const deadline = await observeDeadline(lab, killList);
  const relaunch = await observeRelaunch(lab);
  const facts = { deadline, relaunch };
  const report = judgeDeadlineRelaunch(facts);
  const unknown = [deadline.unresponsive.groupAliveAfter, deadline.grandchild.groupAliveAfter, deadline.grandchild.aliveBeforeKill, deadline.grandchild.aliveAfterKill].some((v) => v === null);
  if (unknown) console.log("確認不能: ps の結果を読めなかった項目があるため、観察は失敗とします（0 や死亡とは扱わない）");
  for (const x of report.checks) {
    console.log(`${x.ok ? "設計どおり" : "食い違い"} [${x.id}] （要件 ${x.req}）${x.name ?? ""}`);
  }
  console.log(`観察結果（機械可読）: ${JSON.stringify({ ok: report.ok, checks: report.checks.map(({ id, ok, req }) => ({ id, ok, req })), facts })}`);
  return report;
}

async function main() {
  requireRealEnv("deadline-relaunch-observe.mjs");
  let lab = null;
  let code = 1;
  const killList = [];
  try {
    lab = await createLab();
    console.log(`分離環境: 設定 ${lab.cfg}（CLAUDE_CONFIG_DIR）、配布元 ${lab.url}（一時の bare 複製）`);
    code = exitCodeFor(await observe(lab, killList));
  } catch (e) {
    console.error(`中止: ${e.message}`);
  } finally {
    // 観察で起動した孫プロセスを、記録した対象だけ止める（残っていれば片付けの失敗として扱う）
    for (const k of killList) {
      try { if (k.pgid) process.kill(-k.pgid, "SIGKILL"); } catch { /* 既に無い */ }
      try { if (k.pid) process.kill(k.pid, "SIGKILL"); } catch { /* 既に無い */ }
    }
    let leftover = 0;
    let leftoverUnknown = false;
    for (const k of killList) {
      if (!k.pgid) continue;
      const n = await waitGroupGone(k.pgid, 1000);
      if (n === null) leftoverUnknown = true;
      else leftover += n;
    }
    if (lab) {
      const t = await teardownLab(lab);
      console.log(`後片付け: サーバー停止=${t.serverClosed} 一時ディレクトリ削除=${t.dirsRemoved} 状態ファイル削除=${t.stateRemoved} 残った孫プロセス=${leftoverUnknown ? "確認不能" : leftover}`);
      if (!(t.serverClosed && t.dirsRemoved && t.stateRemoved)) code = 1;
    }
    if (leftover > 0 || leftoverUnknown) code = 1;
  }
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
