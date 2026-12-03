// 実際の Codex で、ローカル配布元からの初回取得と導入先の skill 探索を観測する。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBrwDistClone, git } from "../support/dist-fixture.mjs";
import { requireRealEnv } from "./common.mjs";

requireRealEnv("repo-contained.mjs");
const root = mkdtempSync(join(tmpdir(), "brw-real-contained-"));
const fixture = createBrwDistClone();
const gitConfig = join(root, "gitconfig");
const official = "https://github.com/nekono-dev/branch-release-workflow.git";
const codexHome = join(root, "codex-home");
const userHome = join(root, "user-home");
const seed = join(root, "seed");
const clone = join(root, "clone");
const linked = join(root, "linked");
const runtime = join(clone, ".worktree/.brw/runtime");
const hooksPath = join(clone, ".codex/hooks.json");
const resultPath = join(root, "hook-timing.json");
const skill = ".agents/skills/branch-release-workflow/SKILL.md";

try {
  mkdirSync(seed);
  mkdirSync(codexHome);
  mkdirSync(userHome);
  writeFileSync(gitConfig, `[url "${fixture.origin}"]\n insteadOf = ${official}\n`);
  const env = {
    PATH: process.env.PATH,
    HOME: userHome,
    CODEX_HOME: codexHome,
    LANG: "C.UTF-8",
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    BRW_NO_GH: "1",
  };
  const version = spawnSync("codex", ["--version"], { env, encoding: "utf8", timeout: 5000 });
  assert.equal(version.status, 0, "Codex CLI の起動に失敗");
  console.log(version.stdout.trim());
  git(seed, ["init", "-q", "-b", "main"]);
  writeFileSync(join(seed, ".gitignore"), "/.worktree/\n");
  writeFileSync(join(seed, ".branch-release-workflow.json"), JSON.stringify({ workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "main" }));
  const setup = spawnSync(process.execPath, [join(fixture.clone, "scripts/brw.mjs"), "setup"], { cwd: seed, env, encoding: "utf8", timeout: 15000 });
  assert.equal(setup.status, 0, setup.stdout + setup.stderr);
  git(seed, ["add", "--", ".gitignore", ".branch-release-workflow.json", ".agent-hooks", ".agents", ".codex/hooks.json"]);
  git(seed, ["commit", "-qm", "BRW setup"]);
  git(root, ["clone", "-q", seed, clone]);
  git(clone, ["worktree", "add", "-q", "-b", "dev/linked", linked]);
  writeFileSync(join(codexHome, "config.toml"), `[projects."${clone}"]\ntrust_level = "trusted"\n[projects."${linked}"]\ntrust_level = "trusted"\n[model_providers.probe]\nname = "isolated"\nbase_url = "http://127.0.0.1:9/v1"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  assert.ok(!existsSync(runtime));

  const processCodex = spawn("codex", ["app-server"], { cwd: clone, env, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: processCodex.stdout });
  const waiting = new Map();
  lines.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    waiting.get(message.id)?.(message);
  });
  const send = (message) => processCodex.stdin.write(JSON.stringify(message) + "\n");
  const rpc = (id, method, params) => new Promise((ok, fail) => {
    const timer = setTimeout(() => { waiting.delete(id); fail(new Error(`${method} timeout`)); }, 8000);
    waiting.set(id, (m) => { clearTimeout(timer); waiting.delete(id); m.error ? fail(new Error(JSON.stringify(m.error))) : ok(m.result); });
    send({ id, method, params });
  });
  let timeoutSec;
  try {
    await rpc(1, "initialize", { clientInfo: { name: "brw-observe", version: "1" } });
    send({ method: "initialized" });
    const paths = await rpc(2, "skills/list", { cwds: [clone, linked], forceReload: true });
    for (const directory of [clone, linked]) {
      const skills = paths.data.find((s) => s.cwd === directory)?.skills;
      assert.ok(skills?.some((entry) => entry.enabled && entry.path === join(directory, skill)), directory);
      console.log(`skill OK: ${directory === clone ? "fresh clone" : "linked worktree"}`);
    }
    const { data } = await rpc(3, "hooks/list", { cwds: [clone, linked] });
    for (const directory of [clone, linked]) {
      const hooks = data.find((entry) => entry.cwd === directory)?.hooks ?? [];
      const source = hooks.filter((hook) => hook.eventName.toLowerCase() === "userpromptsubmit").map((hook) => hook.sourcePath);
      assert.deepEqual(source, [hooksPath], "両方の cwd で、親 checkout の BRW フック登録を 1 件読む");
    }
    const projectHooks = data.find((d) => d.cwd === clone)?.hooks;
    timeoutSec = projectHooks?.find((hook) => hook.sourcePath === hooksPath && hook.eventName.toLowerCase() === "userpromptsubmit")?.timeoutSec;
    assert.ok(timeoutSec > 0, "Codex のフック制限時間");
  } finally {
    lines.close();
    processCodex.stdin.end();
    processCodex.kill("SIGKILL");
  }

  // 計測用の一時フックから本番と同じコマンドへ転送し、実際のホストによる呼び出し時間を測る。
  const config = JSON.parse(readFileSync(hooksPath, "utf8"));
  const hook = config.hooks.UserPromptSubmit[0].hooks[0];
  const command = hook.command;
  const probe = join(root, "hook-probe.mjs");
  writeFileSync(probe, `
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
const input = readFileSync(0);
const start = performance.now();
const child = spawnSync("sh", ["-c", ${JSON.stringify(command)}], { input });
const elapsedMs = performance.now() - start;
writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ elapsedMs, code: child.status, acquired: existsSync(${JSON.stringify(join(runtime, ".git/shallow"))}) }));
if (child.stdout) process.stdout.write(child.stdout);
if (child.stderr) process.stderr.write(child.stderr);
process.exitCode = child.status ?? 1;
`);
  hook.command = `node "${probe}"`;
  writeFileSync(hooksPath, JSON.stringify(config));
  const host = spawnSync("codex", ["exec", "-C", clone, "-c", 'model_provider="probe"', "--ephemeral", "--json", "--dangerously-bypass-hook-trust", "Respond with OK."],
    { cwd: clone, env, encoding: "utf8", timeout: 9000, killSignal: "SIGKILL" });
  // モデル接続は不要。起動した一時フックが測定ファイルを作ったことを合否に使う。
  assert.ok(existsSync(resultPath), host.error?.code === "ETIMEDOUT"
    ? "codex exec が 9 秒の検証期限を超えるまでにフック計測が完了しませんでした"
    : `フック未観測 (exit ${host.status})\n${host.stderr?.slice(0, 600)}`);
  const timing = JSON.parse(readFileSync(resultPath, "utf8"));
  console.log(`実 Codex フック内の初回取得: ${Math.round(timing.elapsedMs)} ms / ${timeoutSec}s (status ${timing.code}, shallow ${timing.acquired})`);
  assert.equal(timing.code, 0);
  assert.equal(timing.acquired, true);
  assert.ok(timing.elapsedMs < timeoutSec * 1000);
} finally {
  try { fixture.cleanup(); }
  finally { rmSync(root, { recursive: true, force: true }); }
}
