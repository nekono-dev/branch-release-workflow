// 導入先へ単独でコピーされる入口。取得物の配置先は、このファイルが属する Git worktree から導く。
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
const OFFICIAL_SOURCE_URL = "https://github.com/nekono-dev/branch-release-workflow.git";
// 取得と排他の待ち時間を3秒で打ち切る。入口解決や起動の時間は別にかかるため、実機での全体時間は6.2で確認する。
const DEFAULT_FETCH_TIMEOUT_MS = 3_000;
const BRW_RUN = 'node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw';
const UNAVAILABLE_GUIDANCE = [
  "BRW の取得物を取得できないため、操作を停止しました。",
  `次の手順: ${BRW_RUN} check`,
].join("\n");

function sourceUrlOf(launchFile = fileURLToPath(import.meta.url)) {
  try {
    const vendor = JSON.parse(readFileSync(join(dirname(resolve(launchFile)), "vendor.json"), "utf8"));
    if (typeof vendor.sourceUrl === "string" && vendor.sourceUrl.length > 0) return vendor.sourceUrl;
  } catch {
    // An absent or unreadable vendor record uses the official source.
  }
  return OFFICIAL_SOURCE_URL;
}

const gitEnvironment = () => {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANG: "C" };
  // 呼び出し元の Git 環境変数で別リポジトリへ向けられないようにする。
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM"]) {
    delete env[name];
  }
  return env;
};

const gitCommonDirOf = (directory) => {
  const result = spawnSync("git", ["-C", directory, "rev-parse", "--path-format=absolute", "--is-inside-work-tree", "--git-common-dir"], {
    encoding: "utf8",
    env: gitEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
  });
  const values = result.status === 0 ? result.stdout.trim().split(/\r?\n/) : [];
  if (result.error || values.length !== 2 || values[0] !== "true" || !isAbsolute(values[1])) {
    const detail = result.error?.message ?? result.stderr?.trim();
    throw new Error(`入口の場所から Git リポジトリを解決できません${detail ? `: ${detail}` : ""}`);
  }
  return resolve(values[1]);
};

/** 入口のファイルが属する通常の導入先 clone の本体ルートを返す。 */
export function mainRepoOf(launchFile = fileURLToPath(import.meta.url)) {
  if (typeof launchFile !== "string" || launchFile.length === 0) {
    throw new TypeError("入口のファイルパスが必要です");
  }
  const entry = resolve(launchFile);
  const absoluteCommonDir = gitCommonDirOf(dirname(entry));

  // 標準 clone/worktree では共通 Git ディレクトリは <本体>/.git。
  // 別配置の git dir から誤った runtime の場所を推測しない。
  if (absoluteCommonDir.split(/[\\/]/).at(-1) !== ".git") {
    throw new Error("Git の共通ディレクトリが <本体>/.git ではないため、入口の本体を解決できません");
  }
  return dirname(absoluteCommonDir);
}

/** `<本体>/.worktree/.brw/runtime/` を返す。解決不能時は曖昧な fallback をせず失敗する。 */
export function resolveRuntimeDir(launchFile = fileURLToPath(import.meta.url)) {
  return join(mainRepoOf(launchFile), ".worktree", ".brw", "runtime");
}

const statKind = (path) => {
  try {
    const stat = lstatSync(path);
    return stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "directory" : "other";
  } catch (error) {
    if (error.code === "ENOENT") return "missing";
    throw error;
  }
};

// mkdir は各要素を lstat で確認してから行い、導入先外への symlink を通らない。
function ensurePrivateParent(repoDir) {
  const root = realpathSync(repoDir);
  if (statKind(root) !== "directory") throw new Error("導入先がディレクトリではありません");
  let parent = root;
  for (const name of [".worktree", ".brw"]) {
    parent = join(parent, name);
    const kind = statKind(parent);
    if (kind === "symlink" || kind === "other") throw new Error(`配置先にディレクトリではない要素があります: ${name}`);
    if (kind === "missing") {
      try { mkdirSync(parent); } catch (error) { if (error.code !== "EEXIST") throw error; }
      if (statKind(parent) !== "directory") throw new Error(`配置先が安全なディレクトリではありません: ${name}`);
    }
  }
  return { root, parent };
}

function lockOwner(lockDir) {
  try {
    const owner = JSON.parse(readFileSync(join(lockDir, "owner.json"), "utf8"));
    if (typeof owner.token !== "string" || owner.token.length === 0) return null;
    return owner;
  } catch {
    return null;
  }
}

async function acquireRuntimeLock(lockDir, deadline) {
  for (;;) {
    try {
      mkdirSync(lockDir);
      const owner = { token: randomBytes(16).toString("hex") };
      try { writeFileSync(join(lockDir, "owner.json"), JSON.stringify(owner), { flag: "wx" }); }
      catch (error) { rmSync(lockDir, { recursive: true, force: true }); throw error; }
      return {
        owns: () => lockOwner(lockDir)?.token === owner.token,
        release: () => { if (lockOwner(lockDir)?.token === owner.token) rmSync(lockDir, { recursive: true, force: true }); },
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (statKind(lockDir) === "symlink" || statKind(lockDir) === "other") throw new Error("取得の排他先が安全なディレクトリではありません");
    if (Date.now() >= deadline) return null;
    await wait(Math.min(25, Math.max(1, deadline - Date.now())));
  }
}

function cloneBounded({ sourceUrl, stageDir, cwd, deadline }) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve({ ok: false, timedOut: true, reason: "取得の時間上限を超えました" });
  return new Promise((resolveClone) => {
    let child;
    let settled = false;
    let timedOut = false;
    let groupKillAvailable = true;
    let childClosed = false;
    let timer;
    let killGrace;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killGrace);
      resolveClone(result);
    };
    try {
      child = spawn("git", ["clone", "--depth", "1", "--no-local", "--", sourceUrl, stageDir], {
        cwd,
        env: gitEnvironment(),
        detached: true,
        stdio: "ignore",
      });
    } catch (error) {
      finish({ ok: false, reason: error.message });
      return;
    }
    child.once("error", (error) => { if (!timedOut) finish({ ok: false, reason: error.message }); });
    child.once("close", (code) => {
      childClosed = true;
      if (timedOut) {
        if (!groupKillAvailable) finish({ ok: false, timedOut: true, reason: "取得の時間上限を超えました" });
        return;
      }
      finish(code === 0 ? { ok: true } : { ok: false, reason: `git clone が終了コード ${code ?? "不明"} で失敗しました` });
    });
    const stopTimedOutGroup = async () => {
      timedOut = true;
      const finishTimeout = () => finish({ ok: false, timedOut, reason: "取得の時間上限を超えました" });
      try { process.kill(-child.pid, "SIGKILL"); }
      catch {
        // Windows など負の PID のプロセスグループを扱わない環境では、子だけを止めて終了を待つ。
        groupKillAvailable = false;
        try { child.kill("SIGKILL"); } catch { /* 子が既に終了 */ }
        if (childClosed) { finishTimeout(); return; }
        killGrace = setTimeout(finishTimeout, 1000);
        return;
      }
      killGrace = setTimeout(finishTimeout, 1000);
      for (;;) {
        try { process.kill(-child.pid, 0); } catch (error) {
          if (error.code === "ESRCH") { finishTimeout(); return; }
          if (error.code === "EINVAL") {
            groupKillAvailable = false;
            try { child.kill("SIGKILL"); } catch { /* 子が既に終了 */ }
            if (childClosed) { finishTimeout(); return; }
            return;
          }
        }
        if (settled) return;
        await wait(20);
      }
    };
    timer = setTimeout(stopTimedOutGroup, Math.max(1, remaining));
  });
}

function isCompleteRuntime(runtimeDir) {
  try {
    if (statKind(runtimeDir) !== "directory" || realpathSync(runtimeDir) !== runtimeDir) return false;
    const scriptsDir = join(runtimeDir, "scripts");
    const brwEntry = join(scriptsDir, "brw.mjs");
    const hooksEntry = join(scriptsDir, "agent-hooks.mjs");
    return statKind(join(runtimeDir, ".git")) === "directory"
      && statKind(scriptsDir) === "directory"
      && lstatSync(brwEntry).isFile()
      && lstatSync(hooksEntry).isFile();
  } catch {
    return false;
  }
}

/** 取得物が無い場合だけ、既定ブランチを浅く取得して同じ親の runtime へ原子的に配置する。 */
export async function ensureRuntime({ repoDir, sourceUrl, timeoutMs }) {
  let runtimeDir = typeof repoDir === "string" ? join(resolve(repoDir), ".worktree", ".brw", "runtime") : "";
  let stageDir = "";
  let lock;
  try {
    if (typeof repoDir !== "string" || !repoDir || typeof sourceUrl !== "string" || !sourceUrl || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error("取得元・導入先・正の時間上限が必要です");
    }
    const deadline = Date.now() + timeoutMs;
    const paths = ensurePrivateParent(repoDir);
    runtimeDir = join(paths.parent, "runtime");
    const currentKind = statKind(runtimeDir);
    if (currentKind === "symlink" || currentKind === "other") throw new Error("既存 runtime が安全なディレクトリではありません");
    if (currentKind === "directory") {
      if (!isCompleteRuntime(runtimeDir)) throw new Error("既存 runtime が不完全です。安全のため削除・置き換えを行いません");
      return { status: "ready", runtimeDir };
    }

    const lockDir = join(paths.parent, "runtime.lock");
    lock = await acquireRuntimeLock(lockDir, deadline);
    if (!lock) {
      if (isCompleteRuntime(runtimeDir)) return { status: "ready", runtimeDir };
      throw new Error("取得の排他待ちが時間上限を超えました");
    }
    if (statKind(runtimeDir) === "symlink" || statKind(runtimeDir) === "other") throw new Error("既存 runtime が安全なディレクトリではありません");
    if (statKind(runtimeDir) === "directory") {
      if (!isCompleteRuntime(runtimeDir)) throw new Error("既存 runtime が不完全です。安全のため削除・置き換えを行いません");
      return { status: "ready", runtimeDir };
    }

    stageDir = join(paths.parent, `.runtime-${process.pid}-${randomBytes(12).toString("hex")}`);
    const result = await cloneBounded({ sourceUrl, stageDir, cwd: paths.root, deadline });
    if (!result.ok) throw new Error(result.reason);
    if (Date.now() > deadline) throw new Error("取得の時間上限を超えました");
    if (!isCompleteRuntime(stageDir)) throw new Error("取得した clone に必要な BRW 実行物がありません");
    if (!lock.owns()) throw new Error("取得の排他所有者が変わったため、runtime を配置しません");
    if (statKind(paths.parent) !== "directory" || statKind(runtimeDir) !== "missing") throw new Error("runtime の配置先が安全な状態ではありません");
    if (statKind(stageDir) !== "directory" || realpathSync(stageDir) !== stageDir) throw new Error("取得した clone の配置先が安全ではありません");
    renameSync(stageDir, runtimeDir);
    stageDir = "";
    return { status: "fetched", runtimeDir };
  } catch (error) {
    return { status: "unavailable", runtimeDir, reason: error?.message ?? String(error) };
  } finally {
    if (stageDir) { try { rmSync(stageDir, { recursive: true, force: true }); } catch { /* 失敗時も unavailable と排他の期限切れで安全側に倒す */ } }
    try { lock?.release(); } catch { /* lock が残った場合、後続は期限切れで止まる */ }
  }
}

/** 共有 runtime を用意し、shell を介さず入口の呼び出しを転送する。 */
export async function launch(args = process.argv.slice(2), { launchFile = fileURLToPath(import.meta.url), cwd = process.cwd() } = {}) {
  const [mode, ...forwardedArgs] = args;
  if (mode !== "hook" && mode !== "brw") {
    process.stderr.write("使い方: launch.mjs <hook <ホスト> <イベント> | brw <サブコマンド...>>\n");
    return 2;
  }
  let fetched;
  try {
    const repoDir = mainRepoOf(launchFile);
    fetched = await ensureRuntime({ repoDir, sourceUrl: sourceUrlOf(launchFile), timeoutMs: DEFAULT_FETCH_TIMEOUT_MS });
  } catch {
    // ルート解決の失敗も取得不能として扱い、Git 操作への保護を黙って外さない。
    fetched = { status: "unavailable" };
  }
  if (fetched.status === "unavailable") return unavailableResponse(mode, forwardedArgs);

  const executable = join(fetched.runtimeDir, "scripts", mode === "hook" ? "agent-hooks.mjs" : "brw.mjs");
  const child = spawn(process.execPath, [executable, ...forwardedArgs], {
    cwd,
    env: { ...process.env, BRW_RUN },
    stdio: "inherit",
  });
  return new Promise((resolveExit) => {
    child.once("error", (error) => {
      process.stderr.write(`BRW の取得物を起動できません: ${error.message}\n`);
      resolveExit(1);
    });
    child.once("close", (code) => resolveExit(code ?? 1));
  });
}

function unavailableResponse(mode, forwardedArgs) {
  if (mode === "brw") {
    writeSync(2, `${UNAVAILABLE_GUIDANCE}\n`);
    return 1;
  }
  if (mode !== "hook") return 1;

  const [host, event] = forwardedArgs;
  if ((host !== "claude" && host !== "codex") || event !== "PreToolUse") return 0;
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return 0;
  }
  if (input?.tool_name !== "Bash" || typeof input?.tool_input?.command !== "string" || !/\b(git|gh)\b/.test(input.tool_input.command)) return 0;

  const response = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: UNAVAILABLE_GUIDANCE,
    },
  };
  writeSync(1, `${JSON.stringify(response)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  launch().then((code) => { process.exitCode = code; }, (error) => {
    process.stderr.write(`BRW の入口を実行できません: ${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  });
}
