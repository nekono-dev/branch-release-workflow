// 実機の検証（brw-fresh-start 8.1）: 遅れた版の BRW を実際の Claude プラグインとして導入し、配布元を進めてから、
// 導入された brw create を実行して、更新・起動し直し・作業場所の作成まで通ることを確かめる。
// 配布元を止めた場合（プラグインと git の clone の両方）は、中止（終了コード 1）して何も作られないことを確かめる。
// 使い方: BRW_REAL_ENV=1 node tests/real-env/brw-fresh-start-observe.mjs
// 結果は機械が読める JSON で /tmp/brw-real-env/brw-fresh-start/ に残す（BRW_REAL_ENV_DIR で場所を変えられる）。
// 安全: Claude の設定と claude の起動は、すべて CLAUDE_CONFIG_DIR・HOME・TMPDIR を一時の場所にした環境で行う（利用者の ~/.claude には触れない）。配布元はローカル（外へ出ない）。
// 起動し直しの証拠: 配布元の更新 commit にだけ、更新後の版が出す目印（BRW-UPDATED:<label>）を入れ、その目印が出力に現れることを観察する。
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createLab, teardownLab, MARKETPLACE, PLUGIN } from "./plugin-lab.mjs";
import { bumpPatch, entryOf, originVersion } from "./plugin-update-observe.mjs";
import { BRW_ROOT, WORK_DIR } from "./common.mjs";

const PLUGIN_ID = `${PLUGIN}@${MARKETPLACE}`;
const NOTICE = "を更新しました";
// 作業の環境（作業の子プロセス・git）: 利用者の設定を読まない。HOME・TMPDIR は呼び出し側で一時の場所にする
const gitEnvOf = (home) => ({
  PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "observe", GIT_AUTHOR_EMAIL: "observe@invalid.example", GIT_COMMITTER_NAME: "observe", GIT_COMMITTER_EMAIL: "observe@invalid.example",
});
const markerOf = (label) => `BRW-UPDATED:${label}`;

/**
 * 観察の結果（facts）から、受け入れの判定を作る（純粋関数。実機の出力を入れて使う）。
 * 各項目は、作業場所（worktree・ブランチ）・更新後の版（目印）・中止の語・片付けのすべてを見る。
 */
export function judgeBrwFreshStart(f) {
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok: ok === true, detail });
  const p = f.plugin ?? {};
  const g = f.git ?? {};
  add("plugin-stale-update", p.createCode === 0 && p.noticeShown === true && p.branchCreated === true && p.worktrees === 2
    && p.installedVersionAfter === p.expectedVersion && p.markerSeen === true,
    "導入された（遅れた版の）brw create が、配布元の新しい版へ更新し、更新後の版（目印）で起動し直して、作業場所（worktree 2）を作る");
  add("plugin-stopped-abort", p.stoppedCode === 1 && p.stoppedAbort === "unknown-latest" && p.stoppedBranch === false && p.stoppedWorktrees === p.worktreesBeforeStop,
    "配布元（プラグインの取得先）を止めた状態で中止し、ブランチも worktree も増やさない");
  add("git-stale-update", g.createCode === 0 && g.noticeShown === true && g.branchCreated === true && g.headAfter !== undefined && g.headAfter === g.originHead
    && g.worktrees === g.worktreesBefore + 1 && g.markerSeen === true,
    "git の clone（遅れた版）の brw create が、配布元へ fast-forward で更新し、更新後の版（目印）で起動し直して、作業場所の worktree を 1 つ増やす");
  add("git-stopped-abort", g.stoppedCode === 1 && g.stoppedAbort === "unknown-latest" && g.stoppedBranch === false && g.stoppedWorktrees === g.worktreesBeforeStop,
    "git の clone も、配布元を止めると中止し、ブランチも worktree も増やさない");
  add("run", !f.error && !f.blocked, "途中で例外・BLOCKED で止まっていない");
  add("cleanup", f.cleanupOk === true, "後片付け（配布元の停止・一時ディレクトリ・状態の記録）が成功した");
  return { ok: checks.every((c) => c.ok), checks };
}

export function exitCodeFor(report) {
  return report.ok ? 0 : 1;
}

/**
 * brw（BRW の CLI）を、分離された環境で、指定の場所（作業リポジトリ）から実行する。非同期にする:
 * 同じプロセスで配布元の HTTP サーバーが応答する必要があるため、同期の実行でイベントループを止めない（止めると最新の確認が届かない）。
 */
function brwRun(entry, args, cwd, env) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [entry, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { out += c; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 240000);
    child.on("error", () => { clearTimeout(timer); resolveRun({ status: 1, out }); });
    child.on("close", (code, signal) => { clearTimeout(timer); resolveRun({ status: code ?? (signal ? 128 : 1), out }); });
  });
}

const worktreeCount = (dir, env) => spawnSync("git", ["-C", dir, "worktree", "list", "--porcelain"], { env, encoding: "utf8" }).stdout.split("\n").filter((l) => l.startsWith("worktree ")).length;
const hasBranch = (dir, b, env) => spawnSync("git", ["-C", dir, "branch", "--list", b], { env, encoding: "utf8" }).stdout.trim().length > 0;
const abortOf = (out) => {
  const m = out.match(/\[fresh-start\] 中止: ([a-z-]+)/);
  return m ? m[1] : null;
};

/**
 * 配布元（bare 複製）を進める。更新後の版だけが出す目印（BRW-UPDATED:<label>）を、scripts/brw.mjs の末尾に入れる。
 * bumpTo を渡すと、プラグインの版（.claude-plugin/plugin.json）も上げる。進んだ commit の SHA を返す。
 */
function advanceWithMarker(lab, label, env, { bumpTo = null } = {}) {
  const work = join(lab.base, `work-${label}`);
  const git = (args, cwd) => {
    const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args[0]} が失敗: ${r.stderr.trim().split("\n")[0]}`);
    return r.stdout.trim();
  };
  git(["clone", "-q", lab.origin, work], lab.base);
  const brw = join(work, "scripts", "brw.mjs");
  writeFileSync(brw, `${readFileSync(brw, "utf8")}\nconsole.log("${markerOf(label)}");\n`);
  if (bumpTo) {
    const f = join(work, ".claude-plugin", "plugin.json");
    const j = JSON.parse(readFileSync(f, "utf8"));
    j.version = bumpTo;
    writeFileSync(f, `${JSON.stringify(j, null, 2)}\n`);
  }
  git(["add", "-A"], work);
  git(["commit", "-q", "-m", `観察: ${label}`], work);
  git(["push", "-q", "origin", "HEAD"], work);
  return lab.originHead();
}

async function observe(lab, facts) {
  const claude = (args, cwd = lab.base) => lab.claude(args, { cwd });
  const must = (r, what) => {
    if (r.code !== 0) throw new Error(`${what} が失敗（終了コード ${r.code}）: ${(r.err || r.out).trim().split("\n")[0]}`);
    return r;
  };
  const env = { ...lab.env, TMPDIR: lab.base }; // 作業の子プロセス（brw）の環境
  const gitEnv = gitEnvOf(lab.base);

  // 作業リポジトリ（宣言つき・commit 済み・既定のブランチは main）
  const project = lab.project;
  writeFileSync(join(project, ".branch-release-workflow.json"), readFileSync(join(BRW_ROOT, ".branch-release-workflow.json"), "utf8"));
  spawnSync("git", ["-C", project, "symbolic-ref", "HEAD", "refs/heads/main"], { env: gitEnv });
  spawnSync("git", ["-C", project, "add", "-A"], { env: gitEnv });
  must({ code: spawnSync("git", ["-C", project, "commit", "-q", "-m", "宣言"], { env: gitEnv, encoding: "utf8" }).status ?? 1, out: "", err: "commit 失敗" }, "宣言の commit");

  // 配備: 遅れた版の BRW を、実際の Claude プラグインとして user 単位で導入する（配布元の現在の版）
  must(await claude(["plugin", "marketplace", "add", lab.url]), "marketplace add");
  must(await claude(["plugin", "install", PLUGIN_ID, "--scope", "user"]), "plugin install");
  const e0 = entryOf(lab, "user");
  facts.installedVersionBefore = e0.version;

  // (1) 配布元を進める（版を上げ、目印を入れる）→ 導入は遅れる。導入された brw create を実行する
  const expectedVersion = bumpPatch(originVersion(lab));
  facts.expectedVersion = expectedVersion;
  advanceWithMarker(lab, "stale-plugin", gitEnv, { bumpTo: expectedVersion });
  const r1 = await brwRun(join(e0.installPath, "scripts", "brw.mjs"), ["create", "pl-x"], project, env);
  facts.plugin = {
    createCode: r1.status,
    noticeShown: r1.out.includes(NOTICE),
    markerSeen: r1.out.includes(markerOf("stale-plugin")),
    branchCreated: hasBranch(project, "dev/pl-x", gitEnv),
    worktrees: worktreeCount(project, gitEnv),
    installedVersionAfter: entryOf(lab, "user").version,
    expectedVersion,
    output: r1.out.slice(0, 1500),
  };

  // (2) 配布元を止める（取得できない）→ 中止し、ブランチも worktree も増やさない。更新後の導入の brw で起動する
  advanceWithMarker(lab, "stale-stopped-plugin", gitEnv, { bumpTo: bumpPatch(expectedVersion) });
  const currentEntry = entryOf(lab, "user");
  facts.plugin.currentInstallPath = currentEntry.installPath;
  facts.plugin.worktreesBeforeStop = worktreeCount(project, gitEnv);
  lab.server.closeAllConnections?.();
  await new Promise((r) => lab.server.close(() => r()));
  const r2 = await brwRun(join(currentEntry.installPath, "scripts", "brw.mjs"), ["create", "pl-stop"], project, env);
  facts.plugin.stoppedCode = r2.status;
  facts.plugin.stoppedAbort = abortOf(r2.out);
  facts.plugin.stoppedBranch = hasBranch(project, "dev/pl-stop", gitEnv);
  facts.plugin.stoppedWorktrees = worktreeCount(project, gitEnv);

  // (3) git の clone の形: 配布元（bare）から clone し、配布元を進めて遅れさせる。clone の brw で create する
  const gitForm = join(lab.base, "git-form");
  must({ code: spawnSync("git", ["clone", "-q", lab.origin, gitForm], { env: gitEnv, encoding: "utf8" }).status ?? 1, out: "", err: "clone 失敗" }, "git clone");
  advanceWithMarker(lab, "stale-git", gitEnv);
  const gitWorktreesBefore = worktreeCount(project, gitEnv);
  const r3 = await brwRun(join(gitForm, "scripts", "brw.mjs"), ["create", "gt-x"], project, env);
  facts.git = {
    createCode: r3.status,
    noticeShown: r3.out.includes(NOTICE),
    markerSeen: r3.out.includes(markerOf("stale-git")),
    branchCreated: hasBranch(project, "dev/gt-x", gitEnv),
    worktreesBefore: gitWorktreesBefore,
    worktrees: worktreeCount(project, gitEnv),
    headAfter: spawnSync("git", ["-C", gitForm, "rev-parse", "HEAD"], { env: gitEnv, encoding: "utf8" }).stdout.trim(),
    originHead: lab.originHead(),
    output: r3.out.slice(0, 1500),
  };

  // (4) git の clone の形で配布元を止める（配布元のパスを一時的に移す）→ 中止し、ブランチも worktree も増やさない
  facts.git.worktreesBeforeStop = worktreeCount(project, gitEnv);
  const movedOrigin = `${lab.origin}.stopped`;
  renameSync(lab.origin, movedOrigin);
  try {
    const r4 = await brwRun(join(gitForm, "scripts", "brw.mjs"), ["create", "gt-stop"], project, env);
    facts.git.stoppedCode = r4.status;
    facts.git.stoppedAbort = abortOf(r4.out);
    facts.git.stoppedBranch = hasBranch(project, "dev/gt-stop", gitEnv);
    facts.git.stoppedWorktrees = worktreeCount(project, gitEnv);
  } finally {
    renameSync(movedOrigin, lab.origin);
  }
  return facts;
}

/**
 * BRW_REAL_ENV=1 のときだけ動く。無効なら説明を標準出力に書き、終了コードを 0 にして戻る（process.exit は使わない: パイプへの出力が切り詰められるため）。
 * @returns {boolean} 実行してよいか
 */
export function realEnvGate() {
  if (process.env.BRW_REAL_ENV === "1") return true;
  process.stdout.write("brw-fresh-start-observe.mjs: 実環境検証用です。BRW_REAL_ENV=1 を付けたときだけ動きます（何もせず終了します）。\n");
  process.stdout.write("詳細は tests/real-env/README.md を参照してください。\n");
  process.exitCode = 0;
  return false;
}

/**
 * 後片付け（配布元の停止と一時ディレクトリの削除）。例外を投げず、結果を facts に記録する:
 * 成功なら cleanupOk:true、失敗（例外を含む）なら cleanupOk:false と cleanupError。作る前に止まった（lab が無い）ときは片付けるものが無いので成功。
 */
export async function cleanupLab(lab, facts, teardown = teardownLab) {
  if (!lab) {
    facts.cleanupOk = true;
    return;
  }
  try {
    const t = await teardown(lab);
    facts.cleanup = t;
    facts.cleanupOk = Boolean(t.serverClosed && t.dirsRemoved && t.stateRemoved);
    console.log(`後片付け: サーバー停止=${t.serverClosed} 一時ディレクトリ削除=${t.dirsRemoved} 状態ファイル削除=${t.stateRemoved}`);
  } catch (e) {
    facts.cleanupOk = false;
    facts.cleanupError = e.message;
    console.error(`後片付けが失敗: ${e.message}`);
  }
}

async function main() {
  if (!realEnvGate()) return;
  const facts = {};
  let lab = null;
  let blocked = null;
  try {
    lab = await createLab();
    console.log(`分離環境: 設定 ${lab.cfg}（CLAUDE_CONFIG_DIR）、配布元 ${lab.url}（一時の bare 複製）`);
    // claude の確認も分離環境で行う（親の環境の設定・認証を読ませない）
    const v = spawnSync("claude", ["--version"], { encoding: "utf8", env: lab.env, cwd: lab.base });
    if (v.error || v.status !== 0) {
      blocked = "claude CLI が使えない（分離環境で claude --version が失敗）";
    } else {
      facts.claudeVersion = (v.stdout || "").trim();
      await observe(lab, facts);
    }
  } catch (e) {
    console.error(`中止: ${e.message}`);
    facts.error = e.message;
  } finally {
    await cleanupLab(lab, facts);
    if (blocked) facts.blocked = blocked;
    // 結果は、片付けと途中失敗を含めた最終の状態で、最後に記録する（記録の失敗は標準エラーに出し、終了コードを非ゼロにする）
    const report = judgeBrwFreshStart(facts);
    try {
      const dir = join(WORK_DIR, "brw-fresh-start");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `result-${Date.now()}.json`);
      writeFileSync(file, `${JSON.stringify({ ok: report.ok, blocked, checks: report.checks, facts }, null, 2)}\n`);
      console.log(`結果（機械可読）: ${file}`);
    } catch (e) {
      console.error(`結果の記録に失敗: ${e.message}`);
      process.exitCode = 1;
    }
    console.log(`判定: ${report.ok ? "成功" : "失敗"}（${report.checks.filter((c) => c.ok).length}/${report.checks.length} 件）`);
    for (const c of report.checks) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.id}: ${c.detail}`);
    if (blocked) {
      console.log(`BLOCKED: ${blocked}`);
      process.exitCode = 2;
    } else {
      process.exitCode = exitCodeFor(report);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
