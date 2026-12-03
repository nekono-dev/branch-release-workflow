// 導入・移行と使い方の誤りの契約テスト（brw-prune 3.3）。selftest.mjs から呼ばれる。
// setup/check/clean-legacy の統合、フック状態の表示、使い方の誤り（終了コード 2）を確認する。
// 一時リポジトリと HOME だけを使う。統合 setup の取得元は一時 bare に remap し、利用者の ~/.codex・~/.claude には触れない。
import { brwDist, brwEntry } from "./support/brw-entry.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ghEnv } from "../scripts/github-client.mjs";
import { installCodexHooks } from "../scripts/hook-install.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";

const cli = await import("../scripts/setup-cli.mjs");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BRW = brwEntry();
const CONFIG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", baseBranches: ["release"] };
const LEGACY = ".claude/branch-release-workflow.json";
const ROOT_CONFIG = ".branch-release-workflow.json";
const STUB_DIAG = () => ({
  routes: [{ host: "claude", environment: "local", event: "PreToolUse", status: "active", reasonCode: null, reason: "stub", probes: [], managedHooksRequired: false }],
  limits: [{ id: "stub-limit", host: "both", text: "stub" }],
});

// ---- 実行の補助 ----

const scratch = mkdtempSync(join(tmpdir(), "brw-setup-scratch-"));
/** 存在しない CODEX_HOME（利用者の Codex 設定を読まないため）。 */
const NO_CODEX = join(scratch, "no-codex-home");
const cleanupAll = () => rmSync(scratch, { recursive: true, force: true });

/** runSetup を実行する。既定は空の環境・偽の診断。 */
const setupRun = async (dir, args, extra = {}) => {
  const out = [];
  const err = [];
  const code = await cli.runSetup(args, {
    cwd: dir, io: { out: (s) => out.push(s), err: (s) => err.push(s) }, codexHome: NO_CODEX, home: NO_CODEX, pluginRoot: ROOT, diagnose: STUB_DIAG,
    install: async ({ repoDir }) => {
      const r = installCodexHooks({ repoDir, launcherPath: join(ROOT, "scripts/agent-hooks.mjs"), featuresText: "" });
      return { written: r.changes.length ? [".codex/hooks.json"] : [], hooks: r.status, notes: [] };
    },
    ...extra,
  });
  return { code, text: [...out, ...err].join("\n"), out: out.join("\n"), err: err.join("\n") };
};

/** runStateCheck（brw check の追加節）を実行する。 */
const checkRun = async (dir, extra = {}) => {
  const out = [];
  const err = [];
  const code = await cli.runStateCheck(dir, {
    cwd: dir, io: { out: (s) => out.push(s), err: (s) => err.push(s) }, codexHome: NO_CODEX, home: NO_CODEX, pluginRoot: ROOT, diagnose: STUB_DIAG, ...extra,
  });
  return { code, text: [...out, ...err].join("\n") };
};

/** origin を GitHub のリポジトリ（acme/app）にした一時リポジトリ。通信はしない（URL の文字列だけ）。 */
const ghRepo = (config) => {
  const r = mkRepoWithRemote({ branch: "dev/foo", config });
  gitOut(r.dir, "remote", "set-url", "origin", "https://github.com/acme/app.git");
  return r;
};

const codexHooksOf = (dir) => join(dir, ".codex", "hooks.json");
const filesUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? filesUnder(path) : [path];
});

export const runSetupCliChecks = async (eq) => {
  if (!cli.runSetup || !cli.runStateCheck) {
    eq("setup/7.3 scripts/setup-cli.mjs が未実装", false, true);
    cleanupAll();
    return;
  }
  eq("setup/5.1 setup は引数なしを導入として受理する", cli.parseSetupArgs([]), { mode: "install" });
  eq("setup/5.1 --skills-dir は探索先を 1 件受理する", cli.parseSetupArgs(["--skills-dir", "/tmp/skills"]), { mode: "install", skillsDir: "/tmp/skills" });
  eq("setup/5.1 --clean-legacy と --yes を受理する", cli.parseSetupArgs(["--clean-legacy", "--yes"]), { mode: "clean", approved: true });
  eq("setup/5.1 複数モードや余分な引数は拒否する", [cli.parseSetupArgs(["--skills-dir", "/tmp/s", "--yes"]).error, cli.parseSetupArgs(["--clean-legacy", "--skills-dir", "/tmp/s"]).error], [true, true]);

  // ---- 旧パスの宣言（移行は削除した。旧パスの扱いは brw-core-slim 6.x が担当） ----
  {
    const r = mkRepoWithRemote({ branch: "dev/foo", config: CONFIG, configPath: LEGACY });
    try {
      const plain = await setupRun(r.dir, []);
      eq("setup/7.3 旧パスの宣言だけでは、setup は新しいパスへ書かず導入も行わず、brw check の案内を出して止まる", [existsSync(join(r.dir, ROOT_CONFIG)), plain.code, plain.text.includes(" check")], [false, 1, true]);
    } finally { r.cleanup(); }
  }
  {
    // 子の gh へ BRW_ で始まる変数を継承させない（引数の 1 つだけを GH_TOKEN に渡す）
    const e = ghEnv("github.com", "only-one-token", { BRW_TEST_TOKEN_A: "a-token", BRW_TEST_TOKEN_B: "b-token", PATH: "/usr/bin" });
    eq("setup/7.3 子の gh の環境には BRW_ の変数を残さず、引数の 1 つだけを GH_TOKEN に渡す", [e.BRW_TEST_TOKEN_A, e.BRW_TEST_TOKEN_B, e.GH_TOKEN, e.PATH], [undefined, undefined, "only-one-token", "/usr/bin"]);
  }
  // ---- 削除したオプションは使い方の誤り（終了コード 2。1 行の案内。新しいパスへ書かない） ----
  {
    const r = mkRepoWithRemote({ branch: "dev/foo", config: CONFIG, configPath: LEGACY });
    try {
      const mig = await setupRun(r.dir, ["--migrate"]);
      eq("setup/7.3 setup --migrate は使い方の誤り（終了コード 2）で、案内は 1 行、新しいパスへ書かない", [mig.code, mig.err.split("\n").length, existsSync(join(r.dir, ROOT_CONFIG))], [2, 1, false]);
      const kc = await setupRun(r.dir, ["--migrate", "--keep-confirm", "push"]);
      eq("setup/7.3 setup --migrate --keep-confirm push は使い方の誤り（終了コード 2）", kc.code, 2);
      const alone = await setupRun(r.dir, ["--keep-confirm", "push"]);
      eq("setup/7.3 setup --keep-confirm は単独でも使い方の誤り（終了コード 2）", alone.code, 2);
    } finally { r.cleanup(); }
  }

  // ---- フックの導入（非対話・再導入） ----
  {
    const r = ghRepo(CONFIG);
    try {
      const res = await setupRun(r.dir, []);
      eq("setup/7.3 非対話の導入でフック（Codex の .codex/hooks.json）を登録し、終了コード 0。Ruleset や --ruleset の案内は出さない", [res.code, existsSync(codexHooksOf(r.dir)), res.text.includes("Ruleset"), res.text.includes("--ruleset")], [0, true, false, false]);
      const first = readFileSync(codexHooksOf(r.dir), "utf8");
      const again = await setupRun(r.dir, []);
      eq("setup/7.3 フックの再導入は変更なしで終わる（ファイルの内容が同じ）", [again.code, readFileSync(codexHooksOf(r.dir), "utf8") === first, again.text.includes("registered")], [0, true, true]);
    } finally { r.cleanup(); }
  }

  // ---- 使い方の誤り（削除したオプションは終了コード 2。フックは登録しない） ----
  {
    const r = ghRepo(CONFIG);
    try {
      const res = await setupRun(r.dir, ["--ruleset", "on"]);
      eq("setup/7.3 brw setup --ruleset on は使い方の誤り（終了コード 2）で、フックも登録しない", [res.code, existsSync(codexHooksOf(r.dir))], [2, false]);
    } finally { r.cleanup(); }
  }
  {
    const r = ghRepo(CONFIG);
    try {
      const failed = await setupRun(r.dir, [], { install: async () => { throw Object.assign(new Error("fixture failure"), { written: ["first-file"] }); } });
      eq("setup/5.1 途中失敗は既に書いたファイルとエラーを表示する", [failed.code, failed.text.includes("first-file"), failed.text.includes("fixture failure")], [1, true, true]);
    } finally { r.cleanup(); }
  }

  // ---- 統合 CLI: 実際の brw setup/check/clean-legacy をローカル配布元で実行 ----
  {
    const dist = brwDist();
    const root = mkdtempSync(join(tmpdir(), "brw-setup-global-git-"));
    const home = join(root, "home");
    const globalGit = join(root, "gitconfig");
    const externalSkills = join(root, "explicit-skills");
    const pluginFiles = [join(ROOT, "hooks/hooks.json"), ...filesUnder(join(ROOT, ".claude-plugin"))];
    const pluginBytes = pluginFiles.map((file) => readFileSync(file));
    mkdirSync(home);
    writeFileSync(globalGit, `[url "${dist.origin}"]\n\tinsteadOf = https://github.com/nekono-dev/branch-release-workflow.git\n`);
    const r = ghRepo(CONFIG);
    const cliEnv = { ...process.env, HOME: home, CODEX_HOME: join(home, ".codex"), GIT_CONFIG_GLOBAL: globalGit, GIT_CONFIG_NOSYSTEM: "1" };
    const cliRun = (args) => spawnSync("node", [BRW, ...args], { cwd: r.dir, env: cliEnv, encoding: "utf8" });
    try {
      const setup = cliRun(["setup"]);
      const setupText = setup.stdout + setup.stderr;
      eq("setup/5.1 setup は配布物・skill・hooks を導入し、書き込み先と信頼承認を表示する", [setup.status, setup.error?.code ?? null, existsSync(join(r.dir, ".agent-hooks/branch-release-workflow/launch.mjs")), existsSync(join(r.dir, ".agents/skills/branch-release-workflow/SKILL.md")), setupText.includes("書き込みました:"), setupText.includes("信頼")], [0, null, true, true, true, true]);
      const launch = spawnSync("node", [join(r.dir, ".agent-hooks/branch-release-workflow/launch.mjs"), "brw", "guard", "git push origin HEAD:main"], { cwd: r.dir, env: cliEnv, encoding: "utf8" });
      eq("setup/5.1 導入先内 launcher から brw guard が配布物へ転送される", [launch.status, (launch.stdout + launch.stderr).includes("[deny]")], [1, true]);
      eq("setup/5.1 既定導入は HOME に書かない", existsSync(join(home, ".agents")), false);
      const hooks = readFileSync(codexHooksOf(r.dir), "utf8");
      const again = cliRun(["setup"]);
      eq("setup/5.1 再実行は同じ hook 登録を保持する", [again.status, readFileSync(codexHooksOf(r.dir), "utf8") === hooks], [0, true]);
      const linked = cliRun(["setup", "--skills-dir", externalSkills]);
      eq("setup/5.1 --skills-dir は導入先 skill への明示リンクを作る", [linked.status, existsSync(join(externalSkills, "branch-release-workflow")), (linked.stdout + linked.stderr).includes("リンクを作成")], [0, true, true]);
      eq("setup/5.1 外部 skill リンク先には SKILL と references だけを公開する", [existsSync(join(externalSkills, "branch-release-workflow/SKILL.md")), existsSync(join(externalSkills, "branch-release-workflow/references")), existsSync(join(externalSkills, "branch-release-workflow/scripts"))], [true, true, false]);
      const invalid = cliRun(["setup", "--skills-dir"]);
      eq("setup/5.1 setup の不正な引数は終了コード 2", invalid.status, 2);
      const check = cliRun(["check"]);
      eq("setup/5.1 check は導入状態を検査し、問題と修正コマンドを表示する", [check.status, (check.stdout + check.stderr).includes(".gitignore"), (check.stdout + check.stderr).includes("printf")], [0, true, true]);
      const launcher = join(home, ".local/bin/brw");
      mkdirSync(join(home, ".local/bin"), { recursive: true });
      writeFileSync(launcher, `#!/bin/sh\nexec node "${join(home, ".local/share/branch-release-workflow/scripts/brw.mjs")}" "$@"\n`);
      const listed = cliRun(["setup", "--clean-legacy"]);
      eq("setup/5.1 clean-legacy は終了コード 0 で検出理由と明示承認の手順を出す", [listed.status, (listed.stdout + listed.stderr).includes(launcher), (listed.stdout + listed.stderr).includes("検出理由"), (listed.stdout + listed.stderr).includes("--yes"), existsSync(launcher)], [0, true, true, true, true]);
      const removed = cliRun(["setup", "--clean-legacy", "--yes"]);
      eq("setup/5.1 --yes は期待された壊れた BRW launcher だけを撤去する", [removed.status, existsSync(launcher), (removed.stdout + removed.stderr).includes("撤去しました")], [0, false, true]);
      eq("setup/5.1 hooks/hooks.json と .claude-plugin 定義を byte-for-byte 保持する", pluginFiles.every((file, index) => readFileSync(file).equals(pluginBytes[index])), true);
    } finally {
      r.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  }

  // ---- 状態の表示（brw check の追加節） ----
  {
    const r = ghRepo(CONFIG);
    try {
      const c = await checkRun(r.dir);
      eq("check/7.3 フックの状態は経路ごとに表示し、Ruleset の節は出さない", [c.code, c.text.includes("フック"), c.text.includes("PreToolUse"), c.text.includes("Ruleset")], [0, true, true, false]);
      eq("check/7.3 フックの限界（対応していない経路）も一緒に表示する", c.text.includes("stub-limit"), true);
    } finally { r.cleanup(); }
  }
  {
    // 実際の診断（子プロセスで応答を確かめる）を使う経路。GitHub には触れない
    const r = ghRepo(CONFIG);
    try {
      const out = [];
      const code = await cli.runStateCheck(r.dir, { cwd: r.dir, io: { out: (s) => out.push(s), err: (s) => out.push(s) }, codexHome: NO_CODEX, home: NO_CODEX, pluginRoot: ROOT });
      eq("check/7.3 実際のフック診断の結果を経路ごとに表示する（子プロセスで確かめる）", [code, out.join("\n").includes("PreToolUse")], [0, true]);
    } finally { r.cleanup(); }
  }

  // ---- 実際の CLI（brw.mjs）の配線。setup の使い方の誤りと --branches-only を確かめる ----
  {
    const r = ghRepo(CONFIG);
    try {
      const env = { ...process.env, HOME: NO_CODEX, CODEX_HOME: NO_CODEX };
      const u = spawnSync("node", [BRW, "setup", "--ruleset", "on"], { cwd: r.dir, env, encoding: "utf8" });
      const m = spawnSync("node", [BRW, "setup", "--migrate"], { cwd: r.dir, env, encoding: "utf8" });
      eq("setup/7.3 brw setup --migrate は未対応引数で終了コード 2", m.status, 2);
      eq("setup/7.3 brw setup --ruleset on は使い方の誤り（終了コード 2）", u.status, 2);
      const c = spawnSync("node", [BRW, "check", "--ruleset"], { cwd: r.dir, env, encoding: "utf8" });
      eq("check/7.3 brw check --ruleset は使い方の誤り（終了コード 2）", c.status, 2);
      const b = spawnSync("node", [BRW, "check", "--branches-only"], { cwd: r.dir, env, encoding: "utf8" });
      eq("check/7.3 --branches-only の出力にはフックの節も Ruleset の節も出ない", [b.status, b.stdout.includes("フック"), b.stdout.includes("Ruleset")], [0, false, false]);
      const bo = spawnSync("node", [BRW, "check", "--branches-only", "--ruleset"], { cwd: r.dir, env, encoding: "utf8" });
      eq("check/7.3 --branches-only と --ruleset の同時指定は使い方の誤り（終了コード 2）", bo.status, 2);
    } finally { r.cleanup(); }
  }

  cleanupAll();
};
