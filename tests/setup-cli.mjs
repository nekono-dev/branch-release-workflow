// 導入・移行と使い方の誤りの契約テスト（brw-prune 3.3）。selftest.mjs から呼ばれる。
// 残す振る舞い: フックの導入と再導入、フックの状態の表示、--ruleset・--migrate・--keep-confirm の使い方の誤り（終了コード 2）、--branches-only の表示。
// 一時リポジトリだけを使い、GitHub へは通信しない。CODEX_HOME は空の一時ディレクトリへ向ける。利用者の ~/.codex・~/.claude には触れない。
import { brwEntry } from "./support/brw-entry.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ghEnv } from "../scripts/github-client.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";

// scripts/setup-cli.mjs が無い間も失敗として数えられるよう、名前が無くても落ちない形にする
const cli = await import("../scripts/setup-cli.mjs").catch(() => ({}));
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
    cwd: dir, io: { out: (s) => out.push(s), err: (s) => err.push(s) }, codexHome: NO_CODEX, pluginRoot: ROOT, diagnose: STUB_DIAG, ...extra,
  });
  return { code, text: [...out, ...err].join("\n"), out: out.join("\n"), err: err.join("\n") };
};

/** runStateCheck（brw check の追加節）を実行する。 */
const checkRun = async (dir, extra = {}) => {
  const out = [];
  const err = [];
  const code = await cli.runStateCheck(dir, {
    cwd: dir, io: { out: (s) => out.push(s), err: (s) => err.push(s) }, codexHome: NO_CODEX, pluginRoot: ROOT, diagnose: STUB_DIAG, ...extra,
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

export const runSetupCliChecks = async (eq) => {
  if (!cli.runSetup || !cli.runStateCheck) {
    eq("setup/7.3 scripts/setup-cli.mjs が未実装", false, true);
    cleanupAll();
    return;
  }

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
      const code = await cli.runStateCheck(r.dir, { cwd: r.dir, io: { out: (s) => out.push(s), err: (s) => out.push(s) }, codexHome: NO_CODEX, pluginRoot: ROOT });
      eq("check/7.3 実際のフック診断の結果を経路ごとに表示する（子プロセスで確かめる）", [code, out.join("\n").includes("PreToolUse")], [0, true]);
    } finally { r.cleanup(); }
  }

  // ---- 実際の CLI（brw.mjs）の配線。非対話で、フック・使い方の誤り・--branches-only だけを確かめる ----
  {
    const r = ghRepo(CONFIG);
    try {
      const env = { ...process.env, CODEX_HOME: NO_CODEX };
      const s = spawnSync("node", [BRW, "setup"], { cwd: r.dir, env, encoding: "utf8" });
      eq("setup/7.3 brw setup は非対話でフックを導入し、終了コード 0 で、Ruleset の案内を出さない（実際の CLI の配線）", [s.status, (s.stdout + s.stderr).includes("--ruleset")], [0, false]);
      const u = spawnSync("node", [BRW, "setup", "--ruleset", "on"], { cwd: r.dir, env, encoding: "utf8" });
      const m = spawnSync("node", [BRW, "setup", "--migrate"], { cwd: r.dir, env, encoding: "utf8" });
      eq("setup/7.3 brw setup --migrate は削除済みの使い方の誤り（終了コード 2）", m.status, 2);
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
