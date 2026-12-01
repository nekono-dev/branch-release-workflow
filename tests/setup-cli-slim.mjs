// 導入（setup-cli.mjs）をフックと移行だけにする単体試験（brw-prune 2.3）。
// 対象: 要件 3.2（--ruleset は使い方の誤り 2）、3.4（setup は GitHub へ通信しない）、3.5（認証の環境変数を読まない）、6.6（フックの導入と移行は従来どおり）。
// 単独実行: node tests/setup-cli-slim.mjs（selftest.mjs からは runSetupCliSlimChecks を呼ぶ）
// GitHub へは実際に接続しない。接続が呼ばれたかは makeSession の注入で数える。利用者の ~/.codex には触れない。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";
import * as cli from "../scripts/setup-cli.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETUP_CLI_PATH = join(ROOT, "scripts", "setup-cli.mjs");
const BASE = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
const LEGACY = ".claude/branch-release-workflow.json";
const ROOT_CONFIG = ".branch-release-workflow.json";
const STUB_DIAG = () => ({
  routes: [{ host: "claude", environment: "local", event: "PreToolUse", status: "active", reasonCode: null, reason: "stub", probes: [], managedHooksRequired: false }],
  limits: [{ id: "stub-limit", host: "both", text: "stub" }],
});

/** origin を GitHub のリポジトリ（acme/app）にした一時リポジトリ。URL の文字列だけで、通信はしない。 */
const ghRepo = (opt = {}) => {
  const r = mkRepoWithRemote({ branch: "dev/foo", ...opt });
  gitOut(r.dir, "remote", "set-url", "origin", "https://github.com/acme/app.git");
  return r;
};

/** GitHub 接続の呼び出しを数えるだけの makeSession。実際の接続は作らない。 */
const countingSession = () => {
  const calls = [];
  const makeSession = (args) => {
    calls.push(args);
    throw new Error("setup は GitHub へ接続してはならない");
  };
  return { calls, makeSession };
};

/** 出力を集める io。 */
const captureIo = () => {
  const out = [];
  const err = [];
  return { out, err, io: { out: (s) => out.push(s), err: (s) => err.push(s) } };
};

export const runSetupCliSlimChecks = async (eq) => {
  // ---- 引数（要件 3.2）: --ruleset は未知のオプションとして誤りにする ----
  eq("prune/2.3 setup --ruleset on は引数の誤り", cli.parseSetupArgs(["--ruleset", "on"]).error === true, true);
  eq("prune/2.3 setup --ruleset off は引数の誤り", cli.parseSetupArgs(["--ruleset", "off"]).error === true, true);
  eq("prune/6.6 引数なしの setup は誤りにしない", cli.parseSetupArgs([]).error, undefined);
  eq("prune/6.6 --migrate は従来どおり受け付ける", cli.parseSetupArgs(["--migrate"]).migrate, true);
  eq("prune/6.6 --migrate --keep-confirm push は従来どおり受け付ける", cli.parseSetupArgs(["--migrate", "--keep-confirm", "push"]).keepConfirm, "push");

  // ---- 公開の面: Ruleset の対象・認証の定数は外れる（要件 3.5・2.3 の完了の判定） ----
  const exported = Object.keys(cli);
  eq("prune/2.3 rulesetTargetOf は公開されない", exported.includes("rulesetTargetOf"), false);
  eq("prune/3.5 認証の環境変数名の定数（ADMIN_TOKEN_ENV）は公開されない", exported.includes("ADMIN_TOKEN_ENV"), false);
  eq("prune/3.5 認証の環境変数名の定数（WORK_TOKEN_ENV）は公開されない", exported.includes("WORK_TOKEN_ENV"), false);
  eq("prune/2.3 移行（migrationOf）と導入の入口（runSetup・runStateCheck）は残る", ["migrationOf", "runSetup", "runStateCheck"].every((n) => exported.includes(n)), true);

  // ---- 源の文字列: Ruleset・認証変数・GitHub 接続の部品が残らない（2.3 の完了の判定・3.5） ----
  const src = readFileSync(SETUP_CLI_PATH, "utf8");
  eq("prune/2.3 setup-cli.mjs に Ruleset の語が無い", /ruleset/i.test(src), false);
  eq("prune/3.5 setup-cli.mjs に BRW_SETUP_GH_TOKEN が無い", src.includes("BRW_SETUP_GH_TOKEN"), false);
  eq("prune/3.5 setup-cli.mjs に BRW_WORK_GH_TOKEN が無い", src.includes("BRW_WORK_GH_TOKEN"), false);
  eq("prune/3.4 setup-cli.mjs は GitHub の接続部品を import しない", /github-client|publish\.mjs|ruleset-/.test(src), false);
  eq("prune/2.3 norm の不要な依存（stdinIsTTY・ask）が残らない", /stdinIsTTY|\bask\b/.test(src), false);

  // ---- 入口（要件 3.2・3.4）: --ruleset は使い方の誤り 2、GitHub へ接続しない ----
  {
    const r = ghRepo({ config: BASE });
    try {
      const s = countingSession();
      const c = captureIo();
      // 接続が呼ばれた場合は例外になるため、落とさず記録だけする
      const code = await cli.runSetup(["--ruleset", "on"], { cwd: r.dir, io: c.io, makeSession: s.makeSession }).catch((e) => `threw: ${e.message}`);
      eq("prune/3.2 setup --ruleset on は終了コード 2", code, 2);
      eq("prune/3.2 setup --ruleset on は GitHub へ接続しない", s.calls.length, 0);
      eq("prune/3.2 使い方の表示は --ruleset を含まない", c.err.join("\n").includes("--ruleset"), false);
    } finally {
      r.cleanup();
    }
  }

  // ---- 導入（要件 3.4・6.6）: 引数なしの setup は GitHub へ接続せず、フックの結果（0 か 1）を返す ----
  {
    const r = ghRepo({ config: BASE });
    try {
      const s = countingSession();
      const codex = mkdtempSync(join(tmpdir(), "brw-slim-codex-"));
      const c = captureIo();
      const code = await cli.runSetup([], { cwd: r.dir, io: c.io, makeSession: s.makeSession, env: { BRW_SETUP_GH_TOKEN: "x", BRW_WORK_GH_TOKEN: "y" }, codexHome: codex, pluginRoot: ROOT, diagnose: STUB_DIAG });
      eq("prune/3.4 setup は GitHub へ接続しない", s.calls.length, 0);
      eq("prune/6.6 setup の終了コードはフックの結果（0 か 1）", code === 0 || code === 1, true);
      eq("prune/6.6 setup の表示にフックの行がある", c.out.join("\n").includes("Codex hooks") || c.err.join("\n").includes("Codex hooks"), true);
      rmSync(codex, { recursive: true, force: true });
    } finally {
      r.cleanup();
    }
  }

  // ---- 移行（要件 6.6）: 旧パスの宣言を新しいパスへ写す（従来どおり） ----
  {
    const r = ghRepo({ config: BASE, configPath: LEGACY });
    try {
      const c = captureIo();
      const code = await cli.runSetup(["--migrate"], { cwd: r.dir, io: c.io });
      eq("prune/6.6 setup --migrate は従来どおり 0 で終わる", code, 0);
      eq("prune/6.6 setup --migrate は新しいパスの宣言を作る", JSON.parse(readFileSync(join(r.dir, ROOT_CONFIG), "utf8")).baseBranch, "develop");
    } finally {
      r.cleanup();
    }
  }

  // ---- 状態検査（契約: runStateCheck(cwd, deps)）: リポジトリ外は 2、内は 0、表示は deps の io へ出す ----
  {
    const outside = mkdtempSync(join(tmpdir(), "brw-slim-outside-"));
    try {
      const c = captureIo();
      const code = await cli.runStateCheck(outside, { io: c.io, cwd: outside, env: {}, codexHome: outside, pluginRoot: ROOT, diagnose: STUB_DIAG });
      eq("prune/2.3 runStateCheck はリポジトリ外で 2 を返す", code, 2);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  }
  {
    const r = ghRepo({ config: BASE });
    try {
      const s = countingSession();
      const c = captureIo();
      const code = await cli.runStateCheck(r.dir, { io: c.io, cwd: r.dir, env: {}, codexHome: join(tmpdir(), "brw-slim-none"), pluginRoot: ROOT, diagnose: STUB_DIAG, makeSession: s.makeSession });
      eq("prune/2.3 runStateCheck はリポジトリ内で 0 を返す", code, 0);
      eq("prune/2.3 runStateCheck の表示は deps の io へ出る（フックの行）", c.out.join("\n").includes("フック"), true);
      eq("prune/3.4 runStateCheck は GitHub へ接続しない", s.calls.length, 0);
    } finally {
      r.cleanup();
    }
  }
};

// 単独実行時は自前の eq で結果を出し、失敗があれば終了コード 1
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runSetupCliSlimChecks(eq);
  process.exit(failed ? 1 : 0);
}
