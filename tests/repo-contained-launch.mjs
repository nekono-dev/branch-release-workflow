// 導入先の入口が、本体と linked worktree から同じ runtime 置き場を解決することを確認する。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createBrwDistClone } from "./support/dist-fixture.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "brw-repo-contained-launch-")));
const source = fileURLToPath(new URL("../scripts/launcher/launch.mjs", import.meta.url));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const installEntry = (repo) => {
  const entry = join(repo, ".agent-hooks", "branch-release-workflow", "launch.mjs");
  mkdirSync(dirname(entry), { recursive: true });
  copyFileSync(source, entry);
  return entry;
};
const setVendor = (entry, sourceUrl) => writeFileSync(join(dirname(entry), "vendor.json"), JSON.stringify({ sourceUrl }));
const runEntry = (entry, args, { cwd, input = "", env = process.env }) => new Promise((resolveRun, rejectRun) => {
  const inputFile = join(root, `stdin-${Date.now()}-${Math.random()}.txt`);
  writeFileSync(inputFile, input);
  const stdinFd = openSync(inputFile, "r");
  const child = spawn(process.execPath, [entry, ...args], { cwd, env, stdio: [stdinFd, "pipe", "pipe"] });
  closeSync(stdinFd);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.once("error", rejectRun);
  child.once("close", (code) => resolveRun({ code, stdout, stderr }));
});

try {
  const main = join(root, "main");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "user.name", "Test");
  git(main, "config", "user.email", "test@example.invalid");
  writeFileSync(join(main, "README.md"), "test\n");
  git(main, "add", "README.md");
  git(main, "commit", "-q", "-m", "initial");

  const linked = join(root, "linked");
  git(main, "worktree", "add", "-q", "-b", "feature/test", linked);

  const mainEntry = installEntry(main);
  const linkedEntry = installEntry(linked);
  const expected = join(main, ".worktree", ".brw", "runtime");
  const mainLaunch = await import(pathToFileURL(mainEntry));
  const linkedLaunch = await import(pathToFileURL(linkedEntry));
  assert.equal(mainLaunch.resolveRuntimeDir(), expected, "導入先の頂点から本体の runtime を解決する");
  assert.equal(linkedLaunch.resolveRuntimeDir(), expected, "linked worktree からも本体と同じ runtime を解決する");

  const outside = join(root, "not-a-repository");
  mkdirSync(outside);
  const outsideEntry = installEntry(outside);
  const outsideLaunch = await import(pathToFileURL(outsideEntry));
  assert.throws(() => outsideLaunch.resolveRuntimeDir(), /Git リポジトリ|git repository/i, "Git 管理外を実行場所へ曖昧に解決しない");

  const bare = join(root, "bare.git");
  mkdirSync(bare);
  git(bare, "init", "--bare", "-q");
  const bareEntry = installEntry(bare);
  const bareLaunch = await import(pathToFileURL(bareEntry));
  assert.throws(() => bareLaunch.resolveRuntimeDir(), /Git リポジトリ|git repository/i, "bare repository を導入先として扱わない");

  const adminEntry = installEntry(join(main, ".git"));
  const adminLaunch = await import(pathToFileURL(adminEntry));
  assert.throws(() => adminLaunch.resolveRuntimeDir(), /Git リポジトリ|git repository/i, "Git 管理領域を導入先として扱わない");

  const dist = createBrwDistClone({ delayMs: 250 });
  try {
    const gitConfig = join(root, "gitconfig");
    writeFileSync(gitConfig, `[url "${dist.origin}"]\n\tinsteadOf = https://github.com/nekono-dev/branch-release-workflow.git\n`);
    const officialSourceEnv = { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" };
    const runtimeRepo = join(root, "runtime-repo");
    mkdirSync(runtimeRepo);
    git(runtimeRepo, "init", "-q", "-b", "main");
    const runtimeEntry = installEntry(runtimeRepo);
    setVendor(runtimeEntry, dist.origin);
    const runtimeLaunch = await import(pathToFileURL(runtimeEntry));
    const runtimeDir = join(runtimeRepo, ".worktree", ".brw", "runtime");
    const result = await runtimeLaunch.ensureRuntime({ repoDir: runtimeRepo, sourceUrl: dist.origin, timeoutMs: 5000 });
    assert.equal(result.status, "fetched", "取得物が無い場合は取得して配置する");
    assert.equal(result.runtimeDir, runtimeDir);
    assert.equal(git(runtimeDir, "rev-parse", "--is-shallow-repository"), "true", "浅い clone にする");
    assert.equal(git(runtimeDir, "rev-parse", "HEAD"), dist.firstCommit, "配布元の最新 commit を取得する");

    // 実際の linked worktree 内に入口を置き、親の runtime と同じ実体へ転送する。
    const runtimeLinked = join(root, "runtime-linked");
    git(runtimeRepo, "worktree", "add", "-q", "-b", "feature/launch", runtimeLinked);
    const runtimeLinkedEntry = installEntry(runtimeLinked);
    setVendor(runtimeLinkedEntry, join(root, "must-not-be-read.git"));
    rmSync(runtimeDir, { recursive: true });
    await runEntry(runtimeLinkedEntry, ["brw", "check"], { cwd: runtimeLinked, env: officialSourceEnv });
    assert.equal(existsSync(runtimeDir), true, "vendor.json の URL にかかわらず公式 URL から runtime を用意する");
    assert.equal(git(runtimeDir, "rev-parse", "--is-shallow-repository"), "true", "入口経由でも配布元から浅く取得する");
    assert.equal(git(runtimeDir, "rev-parse", "HEAD"), dist.firstCommit, "公式 URL のローカル Git 書き換え先 fixture を取得する");
    setVendor(runtimeLinkedEntry, join(root, "must-not-be-read.git"));
    const probe = `import { readFileSync, writeSync } from "node:fs"; const input = readFileSync(0, "utf8"); writeSync(1, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), run: process.env.BRW_RUN, input })); writeSync(2, "fixture-stderr"); process.exitCode = 23;`;
    writeFileSync(join(runtimeDir, "scripts", "agent-hooks.mjs"), probe);
    writeFileSync(join(runtimeDir, "scripts", "brw.mjs"), probe);
    const invocationCwd = join(runtimeLinked, "deep");
    mkdirSync(invocationCwd);
    const hook = await runEntry(runtimeLinkedEntry, ["hook", "codex", "PreToolUse", "arg with spaces", "$(literal)"], { cwd: invocationCwd, input: "hook-input\n" });
    assert.equal(hook.code, 23, "hook 転送先の終了コードを維持する");
    assert.equal(hook.stderr, "fixture-stderr", "hook 転送先の stderr を維持する");
    assert.notEqual(hook.stdout, "", `hook 転送先の stdout を維持する (stderr=${hook.stderr})`);
    assert.deepEqual(JSON.parse(hook.stdout), {
      args: ["codex", "PreToolUse", "arg with spaces", "$(literal)"],
      cwd: invocationCwd,
      run: 'node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw',
      input: "hook-input\n",
    }, "hook の argv・stdin・cwd と固定された再呼び出し形を渡す");
    const brw = await runEntry(runtimeLinkedEntry, ["brw", "check", "--arg", "value with spaces"], { cwd: invocationCwd, input: "brw-input\n" });
    assert.equal(brw.code, 23, "brw 転送先の終了コードを維持する");
    assert.equal(brw.stderr, "fixture-stderr", "brw 転送先の stderr を維持する");
    assert.deepEqual(JSON.parse(brw.stdout), {
      args: ["check", "--arg", "value with spaces"],
      cwd: invocationCwd,
      run: 'node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw',
      input: "brw-input\n",
    }, "brw の argv・stdin・cwd と絶対パスを含まない実行形を渡す");

    dist.stopOrigin();
    const cached = await runtimeLaunch.ensureRuntime({ repoDir: runtimeRepo, sourceUrl: dist.origin, timeoutMs: 5000 });
    assert.equal(cached.status, "ready", "取得物があれば取得元に接続しない");

    const failedRepo = join(root, "failed-repo");
    mkdirSync(failedRepo);
    git(failedRepo, "init", "-q", "-b", "main");
    const failedLaunch = await import(pathToFileURL(installEntry(failedRepo)));
    const failed = await failedLaunch.ensureRuntime({ repoDir: failedRepo, sourceUrl: join(root, "missing-origin.git"), timeoutMs: 5000 });
    assert.equal(failed.status, "unavailable", "取得に失敗したときは unavailable を返す");
    assert.equal(existsSync(failed.runtimeDir), false, "失敗時に runtime を作らない");

    const fallbackLines = [
      "BRW の取得物を取得できないため、操作を停止しました。",
      '次の手順: node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw check',
    ].join("\n") + "\n";
    const failedEntry = join(failedRepo, ".agent-hooks", "branch-release-workflow", "launch.mjs");
    for (const host of ["claude", "codex"]) {
      const denied = await runEntry(failedEntry, ["hook", host, "PreToolUse"], {
        cwd: failedRepo,
        env: officialSourceEnv,
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git commit -m test" } }),
      });
      assert.equal(denied.code, 0, `${host} の hook fallback は拒否応答を返して正常終了する`);
      assert.equal(denied.stderr, "", `${host} の hook fallback は診断を標準エラーへ出さない`);
      assert.deepEqual(JSON.parse(denied.stdout), {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: fallbackLines.trimEnd(),
        },
      }, `${host} の PreToolUse は安全側の拒否を返す: ${JSON.stringify(denied)}`);
    }
    for (const input of [
      JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls -la" } }),
      JSON.stringify({ tool_name: "Read", tool_input: { file_path: "README.md" } }),
    ]) {
      const passed = await runEntry(failedEntry, ["hook", "claude", "PreToolUse"], { cwd: failedRepo, env: officialSourceEnv, input });
      assert.equal(passed.code, 0, "対象外の PreToolUse は成功する");
      assert.equal(passed.stdout, "", "対象外の PreToolUse は応答しない");
      assert.equal(passed.stderr, "", "対象外の PreToolUse は出力しない");
    }
    const otherEvent = await runEntry(failedEntry, ["hook", "codex", "PermissionRequest"], {
      cwd: failedRepo,
      env: officialSourceEnv,
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git commit" } }),
    });
    assert.deepEqual(otherEvent, { code: 0, stdout: "", stderr: "" }, "PreToolUse 以外のイベントは応答しない");
    const failedBrw = await runEntry(failedEntry, ["brw", "check"], { cwd: failedRepo, env: officialSourceEnv });
    assert.equal(failedBrw.code, 1, "取得不能時の brw は非ゼロで終了する");
    assert.equal(failedBrw.stdout, "", "取得不能時の brw は標準出力へ出さない");
    assert.equal(failedBrw.stderr, fallbackLines, "取得不能時の brw は2行だけ標準エラーへ出す");
    assert.equal(failedBrw.stderr.includes(root), false, "利用者固有のパスを出さない");

    const unresolvedRepo = join(root, "unresolved-repo");
    mkdirSync(unresolvedRepo);
    const unresolvedEntry = installEntry(unresolvedRepo);
    const unresolved = await runEntry(unresolvedEntry, ["hook", "codex", "PreToolUse"], {
      cwd: unresolvedRepo,
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr merge 1" } }),
    });
    assert.equal(unresolved.code, 0, "Git ルートの解決失敗時も hook は安全側応答を返す");
    assert.deepEqual(JSON.parse(unresolved.stdout), {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: fallbackLines.trimEnd(),
      },
    }, "Git ルート解決失敗でも gh 操作を拒否する");
    assert.equal(unresolved.stderr, "", "Git ルート解決の生診断を出さない");

    const incompleteRepo = join(root, "incomplete-repo");
    mkdirSync(incompleteRepo);
    git(incompleteRepo, "init", "-q", "-b", "main");
    const incompleteLaunch = await import(pathToFileURL(installEntry(incompleteRepo)));
    mkdirSync(join(incompleteRepo, ".worktree", ".brw", "runtime"), { recursive: true });
    const incompleteRuntime = await incompleteLaunch.ensureRuntime({ repoDir: incompleteRepo, sourceUrl: dist.origin, timeoutMs: 5000 });
    assert.equal(incompleteRuntime.status, "unavailable", "実行物のない既存 runtime を完了扱いにしない");
    assert.equal(existsSync(incompleteRuntime.runtimeDir), true, "既存の不完全 runtime は勝手に削除しない");

    const symlinkRepo = join(root, "symlink-repo");
    const outside = join(root, "outside-runtime");
    mkdirSync(symlinkRepo);
    mkdirSync(outside);
    git(symlinkRepo, "init", "-q", "-b", "main");
    const symlinkLaunch = await import(pathToFileURL(installEntry(symlinkRepo)));
    symlinkSync(outside, join(symlinkRepo, ".worktree"));
    const parentSymlink = await symlinkLaunch.ensureRuntime({ repoDir: symlinkRepo, sourceUrl: dist.origin, timeoutMs: 5000 });
    assert.equal(parentSymlink.status, "unavailable", "配置親の symlink をたどらない");
    assert.deepEqual(await (await import("node:fs/promises")).readdir(outside), [], "symlink の外へ何も書かない");
    rmSync(join(symlinkRepo, ".worktree"));
    mkdirSync(join(symlinkRepo, ".worktree", ".brw"), { recursive: true });
    symlinkSync(outside, join(symlinkRepo, ".worktree", ".brw", "runtime"));
    const runtimeSymlink = await symlinkLaunch.ensureRuntime({ repoDir: symlinkRepo, sourceUrl: dist.origin, timeoutMs: 5000 });
    assert.equal(runtimeSymlink.status, "unavailable", "既存 runtime の symlink をたどらない");
    assert.deepEqual(await (await import("node:fs/promises")).readdir(outside), [], "runtime symlink の外へ何も書かない");

    const timeoutDist = createBrwDistClone({ delayMs: 2000 });
    try {
      const timeoutRepo = join(root, "timeout-repo");
      mkdirSync(timeoutRepo);
      git(timeoutRepo, "init", "-q", "-b", "main");
      const timeoutLaunch = await import(pathToFileURL(installEntry(timeoutRepo)));
      const savedPath = process.env.PATH;
      process.env.PATH = `${dirname(timeoutDist.gitPath)}:${savedPath}`;
      let timedOut;
      try { timedOut = await timeoutLaunch.ensureRuntime({ repoDir: timeoutRepo, sourceUrl: timeoutDist.origin, timeoutMs: 150 }); }
      finally { process.env.PATH = savedPath; }
      assert.equal(timedOut.status, "unavailable", "期限超過を unavailable として返す");
      assert.equal(existsSync(timedOut.runtimeDir), false, "期限超過時に runtime を作らない");
      assert.deepEqual(await (await import("node:fs/promises")).readdir(join(timeoutRepo, ".worktree", ".brw")), [], "期限超過後に lock や clone の途中状態を残さない");
    } finally {
      timeoutDist.cleanup();
    }

    const concurrentRepo = join(root, "concurrent-repo");
    mkdirSync(concurrentRepo);
    git(concurrentRepo, "init", "-q", "-b", "main");
    const concurrentRuntime = join(concurrentRepo, ".worktree", ".brw", "runtime");
    const countDir = join(root, "count-bin");
    mkdirSync(countDir);
    const countLog = join(root, "clone-count.log");
    const countedGit = join(countDir, "git");
    writeFileSync(countedGit, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${countLog}'\nexec '${dist.gitPath}' "$@"\n`);
    (await import("node:fs/promises")).chmod(countedGit, 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = `${countDir}:${savedPath}`;
    try {
      dist.resumeOrigin();
      const request = JSON.stringify({ repoDir: concurrentRepo, sourceUrl: dist.origin, timeoutMs: 5000 });
      const moduleUrl = pathToFileURL(source).href;
      const childScript = join(root, "runtime-competitor.mjs");
      writeFileSync(childScript, `import { writeFileSync } from "node:fs"; const m = await import(${JSON.stringify(moduleUrl)}); const r = await m.ensureRuntime(${request}); writeFileSync(process.argv[2], JSON.stringify(r));`);
      const runCompetitor = (index) => new Promise((resolveRun) => {
        const resultFile = join(root, `runtime-result-${index}.json`);
        const child = spawn(process.execPath, [childScript, resultFile], { cwd: root, env: process.env, stdio: "ignore" });
        child.once("close", (code) => resolveRun({ code, resultFile }));
      });
      const processes = await Promise.all([runCompetitor(1), runCompetitor(2)]);
      assert.deepEqual(processes.map(({ code }) => code), [0, 0], `競合する子プロセスが成功する: ${JSON.stringify(processes)}`);
      const results = processes.map(({ resultFile }) => JSON.parse(readFileSync(resultFile, "utf8")));
      assert.deepEqual(results.map(({ status }) => status).sort(), ["fetched", "ready"], `並行呼び出しの片方だけが取得する: ${JSON.stringify(results)}`);
      const cloneCalls = readFileSync(countLog, "utf8").trim().split("\n");
      assert.equal(cloneCalls.length, 1, "実際の git clone は 1 回だけ行う");
      assert.match(cloneCalls[0], /--depth 1/);
      assert.match(cloneCalls[0], /--no-local/);
      assert.equal(git(concurrentRuntime, "rev-parse", "HEAD"), dist.firstCommit);
    } finally {
      process.env.PATH = savedPath;
    }
  } finally {
    dist.cleanup();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
