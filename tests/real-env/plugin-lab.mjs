// 実機の観察の道具（brw-fresh-start 1.1）。分離した Claude 設定と一時の配布元で、Claude プラグインの導入・更新を観察できる形にする。
// 使い方: BRW_REAL_ENV=1 node tests/real-env/plugin-lab.mjs            （作る→導入→導入の記録を読む→後片付け）
//         BRW_REAL_ENV=1 node tests/real-env/plugin-lab.mjs --cleanup  （前の実行が途中で止まって残した一時ディレクトリを片付ける）
// 後続の観察（1.2・1.3）は、この末尾の export（createLab）を import して使う。
//
// 安全の方針:
// - Claude の設定・認証は CLAUDE_CONFIG_DIR で一時ディレクトリに分離する（利用者の ~/.claude には書かない）。
// - 配布元は、このリポジトリを `git clone --bare` で複製した一時の bare リポジトリを、127.0.0.1 の git http-backend（スマートな HTTP）で公開する。外部へは出ない。
// - 後片付けは、この道具が作った一時ディレクトリ（接頭辞 PLUGIN_LAB_PREFIX）と、この道具の HTTP サーバーだけを対象にする。
// - 記録（作った一時ディレクトリ）は WORK_DIR/plugin-lab/ に、実行ごとに 1 ファイルで残す（途中で止まったときの --cleanup のため。他の実行の記録は消さない）。
// 標準モジュールのみ。BRW_REAL_ENV=1 のときだけ動く。
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BRW_ROOT, WORK_DIR, requireRealEnv } from "./common.mjs";

// 作る一時ディレクトリの接頭辞。後片付けはこの接頭辞のものだけを対象にする。
export const PLUGIN_LAB_PREFIX = "brw-plugin-lab-";
// 対象の導入（このリポジトリの marketplace.json が定める名前）
export const MARKETPLACE = "nekono-dev";
export const PLUGIN = "branch-release-workflow";
// 状態の記録の置き場（実行ごとに 1 ファイル。複数の実行が同じファイルを書き換えないため、途中停止の記録も消えない）
export const LAB_STATE_DIR = join(WORK_DIR, "plugin-lab");
// Claude 側の子プロセスに渡す環境（利用者の認証・プラグイン設定を読ませない。外部へ出る更新チェックも止める）
const CLAUDE_QUIET = { DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };

/**
 * 導入の記録（plugins/installed_plugins.json）を読む。version 2 でなければ null（形が違うときは判定しない）。
 * 各導入は scope・installPath・version・gitCommitSha（40 桁の SHA）を持つことを要求する。
 */
export function parseInstallRecord(obj) {
  if (!obj || obj.version !== 2 || typeof obj.plugins !== "object" || obj.plugins === null) return null;
  const out = [];
  for (const [plugin, entries] of Object.entries(obj.plugins)) {
    if (!Array.isArray(entries)) return null;
    for (const e of entries) {
      if (typeof e?.scope !== "string" || typeof e.installPath !== "string" || typeof e.version !== "string") return null;
      if (!/^[0-9a-f]{40}$/.test(e.gitCommitSha ?? "")) return null;
      out.push({
        plugin,
        scope: e.scope,
        installPath: e.installPath,
        version: e.version,
        gitCommitSha: e.gitCommitSha,
        ...(e.projectPath !== undefined ? { projectPath: e.projectPath } : {}),
      });
    }
  }
  return out;
}

/**
 * 後片付けの対象を選ぶ（純粋関数）。記録されたパスのうち、接頭辞が付いた末端の名前のものだけを消す対象にする。
 * 接頭辞の無いもの・`..` などで別の場所を指すものは refused として示し、消さない。
 */
export function planCleanup(state) {
  const remove = [];
  const refused = [];
  // 対象は一時ディレクトリ（tmpdir）の直下だけ。シンボリックリンクの違いで一致しないことを避けるため、そのままの形と実体の両方を許す。
  const tmpDirs = new Set([resolve(tmpdir()), realpathSync(tmpdir())]);
  for (const d of state?.dirs ?? []) {
    // resolve 前の文字列に `..` の段があれば拒否する（解決すると別の場所を指してしまうため）
    if (typeof d !== "string" || d.split(/[\\/]+/).includes("..")) { refused.push(d); continue; }
    // 検査と削除は同じ値（resolve 済みの絶対パス）で行う
    const abs = resolve(d);
    if (!tmpDirs.has(dirname(abs)) || !basename(abs).startsWith(PLUGIN_LAB_PREFIX)) { refused.push(d); continue; }
    let st = null;
    try { st = lstatSync(abs); } catch (e) {
      // 無いものは消す必要が無いので対象にする（記録だけ残っている場合の後片付け）
      if (e.code === "ENOENT") remove.push(abs);
      else refused.push(d);
      continue;
    }
    // シンボリックリンクや実ディレクトリでないものは、先をたどって消さないため拒否する
    if (st.isSymbolicLink() || !st.isDirectory()) refused.push(d);
    else remove.push(abs);
  }
  return { remove, refused };
}

/**
 * 記録の pid がまだ生きているか。ESRCH のときだけ不在（EPERM は別の利用者のプロセスとして生存扱い）。
 */
export function isProcessAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === "EPERM"; }
}

/** 実行の記録ファイルの場所（一時ディレクトリの名前ごとに 1 つ）。 */
export function recordFile(dir, base) {
  return join(dir, `${basename(base)}.json`);
}

/** 作った一時ディレクトリを、実行ごとの記録ファイルに書く。pid は作成したプロセス（既定は自分）。同じ名前の記録は上書きしない（wx）。 */
export function writeRecord(dir, base, pid = process.pid) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(recordFile(dir, base), `${JSON.stringify({ dirs: [base], pid, createdAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
}

/** 自分の記録ファイルだけを外す（他の実行や途中停止の記録には触らない）。 */
export function removeRecord(dir, base) {
  rmSync(recordFile(dir, base), { force: true });
}

/**
 * 記録ファイルを全部読み、記録された一時ディレクトリを片付ける（--cleanup）。
 * 作成した pid が生きている記録は実行中として active に示し、触らずに残す。
 * 拒否される項目が含まれる記録ファイルと、読めない記録は消さず kept に示す。
 */
export function cleanupAllRecords(dir) {
  const summary = { removed: [], refused: [], kept: [], active: [] };
  if (!existsSync(dir)) return summary;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    const file = join(dir, name);
    let st = null;
    try { st = JSON.parse(readFileSync(file, "utf8")); } catch { /* 読めない記録は残す */ }
    if (!st) { summary.kept.push(file); continue; }
    // pid が無い・整数でない記録は、生死を判定できないため残す
    if (!Number.isInteger(st.pid) || st.pid <= 0) { summary.kept.push(file); continue; }
    if (isProcessAlive(st.pid)) { summary.active.push(file); continue; }
    const plan = planCleanup(st);
    for (const d of plan.remove) { rmSync(d, { recursive: true, force: true }); summary.removed.push(d); }
    summary.refused.push(...plan.refused);
    if (plan.refused.length) summary.kept.push(file);
    else rmSync(file, { force: true });
  }
  return summary;
}

/** git http-backend（CGI）の出力を、ステータス・ヘッダー・本文に分ける。Status 行が無ければ 200。区切りが無ければ 500。 */
export function parseCgiOutput(buf) {
  let end = buf.indexOf("\r\n\r\n");
  let skip = 4;
  const lf = buf.indexOf("\n\n");
  if (lf !== -1 && (end === -1 || lf < end)) { end = lf; skip = 2; }
  if (end === -1) return { status: 500, headers: {}, body: Buffer.alloc(0) };
  let status = 200;
  const headers = {};
  for (const line of buf.subarray(0, end).toString("latin1").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i === -1) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (name === "status") status = Number.parseInt(value, 10) || 200;
    else headers[name] = value;
  }
  return { status, headers, body: buf.subarray(end + skip) };
}

/** 127.0.0.1 だけで、git http-backend を CGI として公開する HTTP サーバーを起動する。 */
function startGitHttp(projectRoot) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("error", () => res.destroy());
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const env = {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        REQUEST_METHOD: req.method ?? "GET",
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        CONTENT_LENGTH: String(body.length),
        REMOTE_ADDR: "127.0.0.1",
        ...(req.headers["content-encoding"] ? { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] } : {}),
        ...(req.headers["git-protocol"] ? { GIT_PROTOCOL: req.headers["git-protocol"] } : {}),
      };
      const cgi = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "ignore"] });
      const out = [];
      cgi.stdout.on("data", (c) => out.push(c));
      cgi.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
      cgi.on("close", () => {
        const r = parseCgiOutput(Buffer.concat(out));
        if (!res.headersSent) res.writeHead(r.status, r.headers);
        res.end(r.body);
      });
      cgi.stdin.end(body);
    });
  });
  return new Promise((resolveStart, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveStart(server));
  });
}

/** 一時の環境（分離した設定・配布元・プロジェクト）を作り、この実行の記録ファイルに書く。stateDir は記録の置き場（試験で差し替える）。 */
export async function createLab({ stateDir = LAB_STATE_DIR } = {}) {
  const base = mkdtempSync(join(tmpdir(), PLUGIN_LAB_PREFIX));
  // 作った直後に記録する（途中で止まっても --cleanup で片付けられるように）。記録できなければ作ったものを残さない
  try { writeRecord(stateDir, base); } catch (e) {
    rmSync(base, { recursive: true, force: true });
    throw e;
  }
  const cfg = join(base, "claude-config");
  const project = join(base, "project");
  const remotes = join(base, "remotes");
  const origin = join(remotes, "origin.git");
  mkdirSync(cfg);
  mkdirSync(remotes);
  mkdirSync(project);
  let server = null;
  try {
    // 配布元: このリポジトリの commit 済みの内容を、ローカルの bare 複製として作る（作業ツリーの未コミットの変更は含めない）
    const clone = spawnSync("git", ["-c", "init.defaultBranch=main", "clone", "--bare", "--no-local", "-q", BRW_ROOT, origin], {
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
      encoding: "utf8",
    });
    if (clone.status !== 0) throw new Error(`配布元の複製に失敗: ${clone.stderr.trim().split("\n")[0]}`);
    spawnSync("git", ["init", "-q", project], { env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    server = await startGitHttp(remotes);
  } catch (e) {
    // 途中で失敗したら、作ったものだけを片付けて呼び出し側へ伝える
    if (server?.listening) await new Promise((r) => server.close(() => r()));
    rmSync(base, { recursive: true, force: true });
    removeRecord(stateDir, base);
    throw e;
  }
  const url = `http://127.0.0.1:${server.address().port}/origin.git`;
  // 分離した環境: 利用者の ~/.claude・認証は読まない（CLAUDE_CONFIG_DIR のみ）
  const env = {
    PATH: process.env.PATH,
    HOME: base,
    CLAUDE_CONFIG_DIR: cfg,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...CLAUDE_QUIET,
  };
  const lab = {
    base, cfg, project, origin, url, server, env, stateDir,
    /**
     * claude を分離環境で実行する。cwd は指定がなければ base。
     * 非同期にする: 同じプロセスで配布元の HTTP サーバーが応答する必要があるため、同期の実行でイベントループを止めない。
     */
    claude(args, { cwd = base, timeout = 180000 } = {}) {
      return new Promise((resolveRun) => {
        const child = spawn("claude", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        let err = "";
        child.stdout.on("data", (c) => { out += c; });
        child.stderr.on("data", (c) => { err += c; });
        const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
        child.on("error", (e) => { clearTimeout(timer); resolveRun({ code: 1, out, err: err || e.message }); });
        child.on("close", (status, signal) => {
          clearTimeout(timer);
          resolveRun({ code: status ?? (signal ? 128 : 1), out, err });
        });
      });
    },
    /** 配布元の現在の commit（HEAD）。 */
    originHead() {
      return spawnSync("git", ["--git-dir", origin, "rev-parse", "HEAD"], { env, encoding: "utf8" }).stdout.trim();
    },
    teardown: () => teardownLab(lab),
  };
  return lab;
}

/** HTTP サーバーを閉じ、記録された一時ディレクトリだけを消す。消えたことを確かめて結果を返す。 */
export async function teardownLab(lab) {
  if (lab.server?.listening) {
    const closed = new Promise((r) => lab.server.close(() => r()));
    lab.server.closeAllConnections?.();
    await closed;
  }
  const serverClosed = !lab.server?.listening;
  const plan = planCleanup({ dirs: lab.base ? [lab.base] : [] });
  for (const d of plan.remove) rmSync(d, { recursive: true, force: true });
  // 自分の記録だけを外す（他の実行の記録は残す）
  removeRecord(lab.stateDir, lab.base);
  return {
    serverClosed,
    dirsRemoved: plan.remove.every((d) => !existsSync(d)),
    stateRemoved: !existsSync(recordFile(lab.stateDir, lab.base)),
  };
}

/** 導入の記録を読み、配布元の HEAD・導入先の plugin.json と照合する（読み取りのみ）。 */
export function readInstalled(lab) {
  const file = join(lab.cfg, "plugins", "installed_plugins.json");
  if (!existsSync(file)) return { ok: false, reason: "installed_plugins.json が無い" };
  let entries;
  try { entries = parseInstallRecord(JSON.parse(readFileSync(file, "utf8"))); } catch { entries = null; }
  if (!entries) return { ok: false, reason: "導入の記録の形式が想定と違う（版・コミットを判定できない）" };
  const head = lab.originHead();
  const rows = entries.map((e) => {
    const manifest = join(e.installPath, ".claude-plugin", "plugin.json");
    let pluginVersion = null;
    try { pluginVersion = JSON.parse(readFileSync(manifest, "utf8")).version ?? null; } catch { /* 読めなければ null */ }
    return {
      ...e,
      // 導入先は分離環境の中にあること（利用者の設定を指さないこと）
      inLab: e.installPath.startsWith(lab.base + "/"),
      manifestVersion: pluginVersion,
      matchesOrigin: e.gitCommitSha === head,
    };
  });
  const ok = rows.length > 0 && rows.every((r) => r.inLab && r.matchesOrigin && r.manifestVersion === r.version);
  return { ok, originHead: head, entries: rows };
}

// ---- 実行の入口 ----
async function main(argv) {
  requireRealEnv("plugin-lab.mjs");
  if (argv.includes("--cleanup")) {
    const s = cleanupAllRecords(LAB_STATE_DIR);
    if (!s.removed.length && !s.refused.length && !s.kept.length && !s.active.length) { console.log("記録がありません。片付ける一時ディレクトリはありません。"); return 0; }
    for (const d of s.refused) console.log(`拒否（この道具の接頭辞ではないため触らない）: ${d}`);
    for (const f of s.kept) console.log(`残す（記録が読めないか拒否項目がある）: ${f}`);
    for (const f of s.active) console.log(`実行中（生きている pid の記録のため触らない）: ${f}`);
    for (const d of s.removed) console.log(`削除: ${d}`);
    console.log("後片付け完了（この道具の記録だけを対象にしました）");
    // 実行中の記録は正常な状態なので失敗にしない
    return s.refused.length || s.kept.length ? 1 : 0;
  }

  let lab = null;
  let code = 1;
  try {
    lab = await createLab();
    console.log(`分離環境: 設定 ${lab.cfg}（CLAUDE_CONFIG_DIR）、配布元 ${lab.url}（一時の bare 複製。HEAD ${lab.originHead()}）`);
    const steps = [
      ["marketplace add", ["plugin", "marketplace", "add", lab.url], lab.base],
      ["install user", ["plugin", "install", `${PLUGIN}@${MARKETPLACE}`, "--scope", "user"], lab.base],
      ["install project", ["plugin", "install", `${PLUGIN}@${MARKETPLACE}`, "--scope", "project"], lab.project],
    ];
    for (const [name, args, cwd] of steps) {
      const r = await lab.claude(args, { cwd });
      console.log(`[${name}] 終了コード ${r.code}`);
      if (r.code !== 0) throw new Error(`${name} が失敗（終了コード ${r.code}）: ${(r.err || r.out).trim().split("\n")[0]}`);
    }
    const rec = readInstalled(lab);
    console.log(`導入の記録（機械可読）: ${JSON.stringify(rec)}`);
    if (!rec.ok) throw new Error(`導入の記録の照合に失敗: ${rec.reason ?? "配布元の HEAD・版・導入先が一致しない"}`);
    code = 0;
  } catch (e) {
    console.error(`中止: ${e.message}`);
  } finally {
    if (lab) {
      const t = await teardownLab(lab);
      console.log(`後片付け: サーバー停止=${t.serverClosed} 一時ディレクトリ削除=${t.dirsRemoved} 状態ファイル削除=${t.stateRemoved}`);
      // 後片付けが確かめられなかったときは成功にしない
      if (!(t.serverClosed && t.dirsRemoved && t.stateRemoved)) code = 1;
    }
  }
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
