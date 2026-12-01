#!/usr/bin/env node
// 判定ロジックと各サブコマンドの自己テスト。一時 git リポジトリで実行する。 使い方: node tests/selftest.mjs
// テスト名に含まれる「<機能名>/AC-n」は、導入時の受け入れ条件を識別するための履歴上のラベル。
import { brwEntry } from "./support/brw-entry.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decide } from "../scripts/decide.mjs";
import { globToRegExp, legacyOnlyDeclaration, loadConfig, normalizeConfig, parsePushBranches, undeclaredCiBranches, validateConfig } from "../scripts/lib.mjs";
import { runSupportChecks } from "./support/selftest-support.mjs";
import { runEnforcementChecks } from "./enforcement.mjs";
import { runBranchGateChecks } from "./branch-gate.mjs";
import { runDecideChecks } from "./decide.mjs";
import { runGuidanceChecks } from "./guidance.mjs";
import { runRefusalChecks } from "./refusal-subcommands.mjs";
import { runCarryChecks } from "./carry.mjs";
import { runCleanupChecks } from "./cleanup.mjs";
import { runPrFlowChecks } from "./pr-flow.mjs";
import { runPrTemplateChecks } from "./pr-template.mjs";
import { runPrEntryChecks } from "./pr-entry.mjs";
import { runBodyDocsChecks } from "./body-docs.mjs";
import { runTidyChecks } from "./tidy.mjs";
import { runDecisionChecks } from "./decision.mjs";
import { runRemoteUrlChecks } from "./remote-url.mjs";
import { runGithubWriteChecks } from "./github-write.mjs";
import { runGithubClientChecks } from "./github-client.mjs";
import { runWorkStateChecks } from "./work-state.mjs";
import { runReadyChecks } from "./ready.mjs";
import { runPublishPlanChecks } from "./publish-plan.mjs";
import { runPublishPushChecks } from "./publish-push.mjs";
import { runPublishPrChecks } from "./publish-pr.mjs";
import { runAgentHookChecks } from "./agent-hooks.mjs";
import { runAgentHookSessionChecks } from "./agent-hooks-session.mjs";
import { runHookInstallChecks } from "./hook-install.mjs";
import { runHookDiagnoseChecks } from "./hook-diagnose.mjs";
import { runBranchOpsChecks } from "./branch-ops.mjs";
import { runPlacementChecks } from "./placement.mjs";
import { runPlacementIntegrationChecks } from "./placement-integration.mjs";
import { runPublishCliChecks } from "./publish-cli.mjs";
import { runCliSurfaceChecks } from "./cli-surface.mjs";
import { runSetupCliChecks } from "./setup-cli.mjs";
import { runIntegrationPublishChecks } from "./integration-publish.mjs";
import { runIntegrationEnforcementChecks } from "./integration-enforcement.mjs";
import { runIntegrationBasePrChecks } from "./integration-base-pr.mjs";
import { runIntegrationResumeChecks } from "./integration-resume.mjs";
import { runResumeObserveChecks } from "./resume-observe.mjs";
import { runBodyPlacementJudgeChecks } from "./body-placement-judge.mjs";
import { runHookLoggerChecks } from "./hook-logger.mjs";
import { runStopObserveChecks } from "./stop-observe.mjs";
import { runTtyObserveChecks } from "./tty-observe.mjs";
import { runEnforceObserveChecks } from "./enforce-observe.mjs";
import { runWorkRemainderChecks } from "./work-remainder.mjs";
import { runInstructionChecks } from "./instructions.mjs";
import { runPrMergeChecks, runPrMergeCliChecks, runPrMergeReviewChecks } from "./pr-merge.mjs";
import { runBaseSyncGitChecks } from "./base-sync-git.mjs";
import { runBaseSyncChecks } from "./base-sync.mjs";
import { runCreateOrReusePrChecks } from "./create-or-reuse-pr.mjs";
import { runBasePrChecks } from "./base-pr.mjs";
import { runBasePrObserveChecks } from "./base-pr-observe.mjs";
import { runRealEnvCleanupChecks } from "./real-env-cleanup.mjs";
import { runRealEnvPluginLabChecks } from "./real-env-plugin-lab.mjs";
import { runPluginUpdateObserveChecks } from "./real-env-plugin-update-observe.mjs";
import { runDeadlineRelaunchObserveChecks } from "./real-env-deadline-relaunch-observe.mjs";
import { runRealEnvBrwFreshStartChecks } from "./real-env-brw-fresh-start.mjs";
import { runFreshStartProcChecks } from "./fresh-start-proc.mjs";
import { runFreshStartLockChecks } from "./fresh-start-lock.mjs";
import { runFreshStartChecks } from "./fresh-start.mjs";
import { runFreshStartStrategiesChecks } from "./fresh-start-strategies.mjs";
import { runFreshStartBrwChecks } from "./fresh-start-brw.mjs";
import { runFreshStartDistChecks } from "./fresh-start-dist.mjs";
import { runResumeRecordChecks, runResumeRecordStrictChecks } from "./resume-record.mjs";
import { runResumeListChecks } from "./resume-list.mjs";
import { runPruneEquivalenceChecks } from "./prune-equivalence.mjs";
import { runPruneCliChecks } from "./prune-cli.mjs";
import { runUserPromptSubmitChecks } from "./user-prompt-submit.mjs";
import { decideHook } from "../scripts/agent-hooks.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";

// gh で GitHub Variables を読まない（結果を手元の環境に左右させない）。子プロセスにも引き継ぐ
process.env.BRW_NO_GH = "1";
// 一時ディレクトリの後始末: この実行専用の親ディレクトリを作り、TMPDIR をそこへ向ける。
// os.tmpdir() を使う全テストと子プロセスの一時物がこの下に集まるため、終了時にこの親だけを消せば漏れなく片付く。
// 自分が作ったパスだけを消すので、他セッションの /tmp/brw-* には触れない。
const runTmp = mkdtempSync(join(tmpdir(), "brw-selftest-run-"));
process.env.TMPDIR = runTmp;
const cleanupRunTmp = () => { try { rmSync(runTmp, { recursive: true, force: true }); } catch { /* 後始末の失敗でテスト結果は変えない */ } };
process.on("exit", cleanupRunTmp);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanupRunTmp(); process.exit(130); });
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const brw = brwEntry();
let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
};

const g = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "ignore" });
// 宣言は commit して登録する。register: false なら作業ツリーに置くだけにする
const mkRepo = (branch, config, { register = true, settings } = {}) => {
  const d = mkdtempSync(join(tmpdir(), "brw-"));
  g(d, "init", "-q", "-b", "main");
  g(d, "commit", "-q", "--allow-empty", "-m", "i");
  if (config || settings) mkdirSync(join(d, ".claude"));
  if (settings) writeFileSync(join(d, ".claude/settings.json"), JSON.stringify(settings));
  if (config) {
    writeFileSync(join(d, ".branch-release-workflow.json"), JSON.stringify(config));
    if (register) {
      g(d, "add", ".branch-release-workflow.json");
      g(d, "commit", "-q", "-m", "宣言");
    }
  }
  if (branch !== "main") g(d, "checkout", "-q", "-b", branch);
  return d;
};
const run = (cwd, ...args) => spawnSync("node", [brw, ...args], { cwd, encoding: "utf8" });
const cfg = { workBranches: ["dev/*"], protectedBranches: ["main", "develop"], namePattern: "^dev/[a-z0-9]+(-[a-z0-9]+)*$" };
// 判定器 decide の verdict を 3 値にする（pass は allow と見なす）
const d = (cmd, repo) => { const v = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: cmd }, cwd: repo }).verdict; return v === "pass" ? "allow" : v; };

const onMain = mkRepo("main", cfg);
const onDev = mkRepo("dev/foo", cfg);
// origin を登録したリポジトリ（push の送り先を確定できる実際の形）。origin の無いリポジトリでは送り先を確定できず deny になる
const onDevRemote = mkRepo("dev/foo", cfg);
g(onDevRemote, "remote", "add", "origin", (() => { const b = mkdtempSync(join(tmpdir(), "brw-bare-")); execFileSync("git", ["init", "-q", "--bare", b]); return b; })());
const onOther = mkRepo("feature/x", cfg);
const noCfg = mkRepo("main", null);
const badCfg = mkRepo("dev/foo", { workBranches: "x" });

// 共通宣言・旧パス互換・Codex の CLI 判定と導入を実際の一時リポジトリで検証する。
const shared = mkRepo("dev/foo", null);
writeFileSync(join(shared, ".branch-release-workflow.json"), JSON.stringify(cfg));
g(shared, "add", ".branch-release-workflow.json");
g(shared, "commit", "-q", "-m", "shared");
eq("branch-guard/AC-12 共通宣言を読み込める", loadConfig(shared).config.workBranches, cfg.workBranches);
eq("branch-guard/AC-12 共通宣言を登録後に check が成功する", run(shared, "check").status, 0);
mkdirSync(join(shared, ".claude"));
writeFileSync(join(shared, ".claude/branch-release-workflow.json"), "invalid JSON");
eq("branch-guard/AC-12 ルート宣言を旧パスより優先する", loadConfig(shared).config.workBranches, cfg.workBranches);
// 旧パスの宣言は読まない（brw-core-slim 6.2・要件 5.6）。旧パスだけのリポジトリは legacyOnlyDeclaration で検出する
const legacyOnly = mkRepo("dev/foo", null);
mkdirSync(join(legacyOnly, ".claude"));
writeFileSync(join(legacyOnly, ".claude/branch-release-workflow.json"), JSON.stringify(cfg));
eq("branch-guard/AC-12 旧パスの宣言は読まず、旧パスだけの状態として検出する", [loadConfig(legacyOnly).config, legacyOnlyDeclaration(legacyOnly)], [null, true]);
// 4.3: guard はフックと同じ判定を使うため、登録済みの origin が無い fixture の push は「送り先を確定できない」で止まる。
// 通常のリポジトリ（origin あり）での作業ブランチの push は通す、という元の意図を、origin を足した fixture で確かめる
const guardRemote = mkRepo("dev/foo", cfg);
g(guardRemote, "remote", "add", "origin", "https://github.com/acme/app.git");
eq("branch-guard/AC-13 Codex guard は作業ブランチを許可（origin のあるリポジトリ）", run(guardRemote, "guard", "git push origin dev/foo").status, 0);
eq("branch-guard/AC-13 Codex guard は保護ブランチへの送り先を拒否", run(shared, "guard", "git push origin HEAD:main").status, 1);
eq("branch-guard/AC-13 Codex guard は不明な操作を確認扱いで停止", run(shared, "guard", "git push --all").status, 1);
// 1.6: 手順書の経路も作成・再開の拒否を共通の判定で止める（commit・push の従来の結果は変えない）
g(shared, "branch", "dev/other");
const guardCreate = run(shared, "guard", "git switch -c dev/x");
eq("brw-branch-gate/1.6 guard は作成の拒否を終了コード 1 で返す", guardCreate.status, 1);
eq("brw-branch-gate/1.6 guard の作成の拒否は BRW の手順を示す", [guardCreate.stdout.includes("[deny]"), guardCreate.stdout.includes("brw create")], [true, true]);
// 共通の判定の次に実行（作成の名前 dev/x を示す。この一時リポジトリは dev/foo 上なので、開始点の確認の形になる）
eq("brw-core-slim/3.2 guard の作成の拒否は、次に実行の 1 件に作成の名前（create 'dev/x'）を示す（名前は実在する）", /次に実行: .*brw\.mjs' create 'dev\/x'/m.test(guardCreate.stdout), true);
// 3.2 追記（7 回目のレビュー）: guard も、グローバルオプションの値を空白で続けた git のブランチ操作を止める。照会は従来どおり通す
for (const command of ["env -C /other git --work-tree /other switch -c dev/foo","env -C /other git --git-dir /other/.git switch -c dev/foo","git -c core.x=1 --work-tree /x checkout -b dev/foo","env -i git --git-dir /x switch -c dev/foo","sudo git --work-tree /x switch -c dev/foo","time git --git-dir /x checkout -b dev/foo"]) {
  const gb = run(shared, "guard", command);
  eq(`brw-core-slim/3.2 追記 guard: ${command} は拒否・次に実行が brw check・未確認の文`, [gb.status, /次に実行: node '[^\n]*brw\.mjs' check(\n|$)/m.test(gb.stdout), gb.stdout.includes("元の操作の対象は確認していないため、brw check で確かめてください")], [1, true, true]);
}
for (const command of ["git branch --list","git worktree list","git log --oneline"]) {
  eq(`brw-core-slim/3.2 追記 guard: 照会 ${command} は従来どおり通す`, run(shared, "guard", command).status, 0);
}
// 3.2 追記（6 回目のレビュー）: guard でも、env -C で対象を移す構文は brw check の 1 件と未確認の文
const guardEnvC = run(shared, "guard", "env -C /other git switch -c dev/x");
eq("brw-core-slim/3.2 追記 guard: env -C の対象移動は、次に実行が brw check で、理由に未確認の文（3 行以内）", [guardEnvC.status, /次に実行: node '[^\n]*brw\.mjs' check(\n|$)/m.test(guardEnvC.stdout), guardEnvC.stdout.includes("元の操作の対象は確認していないため、brw check で確かめてください"), guardEnvC.stdout.split("\n").length <= 4], [1, true, true, true]);
// 3.2 追記（5 回目のレビュー）: guard でも、GIT_DIR で対象を確定できない作成は brw check の 1 件と未確認の文
const guardEnv = run(shared, "guard", "GIT_DIR=/other/.git git switch -c dev/x");
eq("brw-core-slim/3.2 追記 guard: GIT_DIR で対象を確定できない作成は、次に実行が brw check で、理由に未確認の文", [guardEnv.status, /次に実行: node '[^\n]*brw\.mjs' check(\n|$)/m.test(guardEnv.stdout), guardEnv.stdout.includes("元の操作の対象は確認していないため、brw check で確かめてください")], [1, true, true]);
// 3.2 追記（4 回目のレビュー）: guard でも、別のリポジトリを cd で指す旧置き場の再開は brw check の 1 件。同じ場所では従来どおり移す手順
const legacyRepo = mkRepo("develop", cfg);
g(legacyRepo, "branch", "dev/leg");
mkdirSync(join(legacyRepo, ".claude", "worktrees"), { recursive: true });
g(legacyRepo, "worktree", "add", join(legacyRepo, ".claude", "worktrees", "dev-leg"), "dev/leg");
const guardLegacyCd = run(shared, "guard", `cd '${legacyRepo}' && git switch dev/leg`);
eq("brw-core-slim/3.2 追記 guard: 別のリポジトリを cd で指す旧置き場の再開は、次に実行が brw check の 1 件で、移す手順を含まない", [guardLegacyCd.status, /次に実行: node '[^\n]*brw\.mjs' check(\n|$)/m.test(guardLegacyCd.stdout), guardLegacyCd.stdout.includes("git worktree move")], [1, true, false]);
const guardLegacySame = run(legacyRepo, "guard", "git switch dev/leg");
eq("brw-core-slim/3.2 追記 guard: 同じ場所の旧置き場の再開は、従来どおり git worktree move の案内", [guardLegacySame.status, guardLegacySame.stdout.includes("git worktree move")], [1, true]);
// 3.2 追記: cd で対象を移す素の作成は、guard でも次に実行が brw check の 1 件（対象を移す形を作らない）
mkdirSync(join(shared, "sub"), { recursive: true });
const guardCd = run(shared, "guard", "cd sub && git switch -c dev/x");
eq("brw-core-slim/3.2 追記 guard の cd 付きの素の作成は、次に実行が brw check の 1 件で、cd を含まない", [guardCd.status, /次に実行: node '[^\n]*brw\.mjs' check(\n|$)/m.test(guardCd.stdout), /次に実行: cd /.test(guardCd.stdout)], [1, true, false]);
eq("brw-branch-gate/1.6 guard は再開の拒否を終了コード 1 で返す", run(shared, "guard", "git switch dev/other").status, 1);
eq("brw-branch-gate/1.6 guard は作業ブランチの commit を従来どおり許可", run(shared, "guard", "git commit -m x").status, 0);
// 1.6: 作成先が展開で決まる作成は、判定不能として guard でも拒否する（フックと同じ）
eq("brw-branch-gate/1.6 guard は作成先を確定できない作成（判定不能）を終了コード 1 で拒否する", run(shared, "guard", 'git switch -c "$X"').status, 1);
// 1.6: 宣言ファイルが壊れていると、作成は guard とフックの両方で拒否する（一致させる）
const brokenDecl = mkRepoWithRemote({ branch: "main", config: cfg, register: false });
writeFileSync(join(brokenDecl.dir, ".branch-release-workflow.json"), "{ 壊れた");
const brokenHook = decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git switch -c dev/x" }, cwd: brokenDecl.dir });
eq("brw-branch-gate/1.6 宣言が壊れていると、フックは作成を拒否する", brokenHook.verdict, "deny");
eq("brw-branch-gate/1.6 宣言が壊れていると、guard も作成を終了コード 1 で拒否する（フックと一致）", run(brokenDecl.dir, "guard", "git switch -c dev/x").status, 1);
brokenDecl.cleanup();
// 1.6: PR 作成の拒否（開発ブランチ間の取り込み）を guard が終了コード 1 で返す
const prRepo = mkRepoWithRemote({ branch: "dev/foo", config: cfg });
gitOut(prRepo.dir, "remote", "set-url", "origin", "https://github.com/acme/app.git");
const guardPr = run(prRepo.dir, "guard", "gh pr create --base dev/bar --head dev/foo --title t");
eq("brw-branch-gate/1.6 guard は PR 作成の拒否を終了コード 1 で返す", [guardPr.status, guardPr.stdout.includes("[deny]")], [1, true]);
// brw-pr-handoff 1.1・1.6: 規則に適合する直接の PR 作成も、guard が終了コード 1 で拒否し、brw pr を案内する
const guardPrOk = run(prRepo.dir, "guard", "gh pr create --base develop --head dev/foo --title t --body b");
eq("brw-pr-handoff/1.6 guard は規則に適合する直接の PR 作成も拒否し、brw pr --template と brw pr を案内する", [guardPrOk.status, guardPrOk.stdout.includes("[deny]"), /brw\.mjs.? pr --template/.test(guardPrOk.stdout), /brw\.mjs.? pr[`\s]/.test(guardPrOk.stdout)], [1, true, true, true]);
eq("brw-pr-handoff/6.3 直接の gh pr create を試みた呼び出し側に、BRW を知らなくても辿れる brw pr への案内を返す（guard の拒否）", [guardPrOk.status, /brw\.mjs.? pr --template/.test(guardPrOk.stdout), /brw\.mjs.? pr[`\s]/.test(guardPrOk.stdout)], [1, true, true]);
prRepo.cleanup();
const newSetup = mkRepo("develop", null);
writeFileSync(join(newSetup, ".branch-release-workflow.json"), JSON.stringify(cfg));
eq("branch-guard/AC-12 未登録の共通宣言で worktree を作成できる", run(newSetup, "create", "shared-setup").status, 0);
eq("branch-guard/AC-12 共通宣言は新規 worktree へ移される", existsSync(join(newSetup, ".worktree/dev-shared-setup/.branch-release-workflow.json")), true);
const skillsDir = mkdtempSync(join(tmpdir(), "brw-skills-"));
const install = () => spawnSync("node", [join(root, "scripts/install-codex.mjs"), "--skills-dir", skillsDir], { encoding: "utf8" });
eq("branch-guard/AC-13 Codex skill をリンクできる", install().status, 0);
eq("branch-guard/AC-13 Codex skill の再導入は成功する", install().status, 0);
eq("branch-guard/AC-13 リンクから本体を読める", readFileSync(join(skillsDir, "branch-release-workflow/SKILL.md"), "utf8"), readFileSync(join(root, "SKILL.md"), "utf8"));
const linkedCli = join(skillsDir, "branch-release-workflow/scripts/brw.mjs");
const linkedGuard = spawnSync("node", [linkedCli, "guard", "git push origin HEAD:main"], { cwd: shared, encoding: "utf8" });
eq("branch-guard/AC-13 リンク経由の CLI が保護ブランチへの push を拒否する", linkedGuard.status, 1);
eq("branch-guard/AC-13 リンク経由の CLI が判定結果を表示する", linkedGuard.stdout.includes("[deny]"), true);
rmSync(join(skillsDir, "branch-release-workflow"));
mkdirSync(join(skillsDir, "branch-release-workflow"));
writeFileSync(join(skillsDir, "branch-release-workflow/keep"), "keep");
eq("branch-guard/AC-13 Codex の既存の別の導入先を上書きしない", install().status, 1);
eq("branch-guard/AC-13 既存の内容を維持する", readFileSync(join(skillsDir, "branch-release-workflow/keep"), "utf8"), "keep");

// ---- branch-guard ----
eq("branch-guard/AC-1 作業ブランチが空の宣言は不正", validateConfig({ workBranches: [], protectedBranches: [] }).length, 1);
eq("branch-guard/AC-1 不正な宣言ファイルは読み込みでエラー", typeof loadConfig(badCfg).error, "string");
eq("branch-guard/AC-1 正常な宣言は検証を通る", validateConfig(cfg), []);
eq("branch-guard/AC-2 保護ブランチの commit は deny", d("git commit -m x", onMain), "deny");
eq("branch-guard/AC-2 作業ブランチの commit は allow", d("git commit -m x", onDev), "allow");
eq("branch-guard/AC-2 宣言外ブランチの commit は deny", d("git commit -m x", onOther), "deny");
eq("branch-guard/AC-3 宣言ファイルが無ければ判定しない", d("git commit -m x", noCfg), "allow");
const enabledNoCfg = mkRepo("main", null, { settings: { enabledPlugins: { "branch-release-workflow@nekono-dev": true } } });
eq("branch-guard/AC-10 プラグインを有効にしたリポジトリで宣言が無ければ deny", d("git commit -m x", enabledNoCfg), "deny");
eq("branch-guard/AC-10 無効にしていれば判定しない", d("git commit -m x", mkRepo("main", null, { settings: { enabledPlugins: { "branch-release-workflow@nekono-dev": false } } })), "allow");
// 期待値は判定器 decide（フックと guard が使う唯一の判定）の結果。旧経路の ask は decide では deny（宣言の不正・送り先の未確定）
eq("branch-guard/AC-3 宣言が不正なら deny（判定を行わず理由を示す）", d("git push", badCfg), "deny");
eq("branch-guard/AC-3 --all は deny（更新先を確定できない）", d("git push --all origin", onDev), "deny");
eq("branch-guard/AC-4 HEAD:main への push は deny", d("git push origin HEAD:main", onDev), "deny");
eq("branch-guard/AC-4 refs/heads/main への push は deny", d("git push origin dev/foo:refs/heads/main", onDev), "deny");
eq("branch-guard/AC-4 作業ブランチの push は allow", d("git push -u origin dev/foo", onDevRemote), "allow");
eq("branch-guard/AC-4 引数なし push は現在のブランチで判定", d("git push", onMain), "deny");
eq("branch-guard/AC-4 タグの push は deny（直接更新。開発ブランチだけが対象）", d("git push origin refs/tags/v1", onMain), "deny");
eq("branch-guard/AC-4 git -C を判定", d(`git -C ${onMain} commit -m x`, onDev), "deny");
eq("branch-guard/AC-4 cd && git を判定", d(`cd ${onMain} && git commit -m x`, onDev), "deny");
eq("branch-guard/AC-4 連結コマンドの2つ目も判定", d("git status && git push origin main", onDev), "deny");
eq("branch-guard/AC-4 git 以外は allow", d("echo git commit", onMain), "allow");
eq("branch-guard/AC-4 リダイレクトは送り先と見なさない", [d("git push origin dev/foo 2>&1", onDevRemote), d("git push 2>/dev/null", onDevRemote), d("git push -u origin dev/foo > log.txt", onDevRemote)], ["allow", "allow", "allow"]);
eq("branch-guard/AC-4 リダイレクトがあっても保護ブランチへの push は deny", d("git push origin main 2>&1", onDev), "deny");

const created = mkRepo("develop", cfg);
const bad = run(created, "create", "Bad_Name");
eq("branch-guard/AC-5 命名規則違反は終了コード 1", bad.status, 1);
eq("branch-guard/AC-5 命名規則違反はブランチを作らない", spawnSync("git", ["branch", "--list", "dev/*"], { cwd: created, encoding: "utf8" }).stdout.trim(), "");
eq("branch-guard/AC-5 規則に合う名前は作成される", run(created, "create", "good-name").status, 0);

// 導入: 未登録の宣言は新しい worktree へ移り、そこで commit すると登録される
const setup = mkRepo("develop", cfg, { register: false });
eq("branch-guard/AC-11 未登録の宣言は整合検査でエラー", run(setup, "check").status, 1);
const setupWt = join(setup, ".worktree/dev-setup");
eq("branch-guard/AC-11 作業ブランチを作ると未登録の宣言が worktree へ移る", [run(setup, "create", "setup").status, existsSync(join(setupWt, ".branch-release-workflow.json")), existsSync(join(setup, ".branch-release-workflow.json"))], [0, true, false]);
g(setupWt, "add", ".branch-release-workflow.json");
g(setupWt, "commit", "-q", "-m", "宣言");
eq("branch-guard/AC-11 commit した宣言は整合検査を通る", run(setupWt, "check").status, 0);

// 旧パスだけの宣言（brw-core-slim 6.2・要件 5.6）: 書き込みは deny、brw の直接の実行は副作用の前に止まる。読み取りは通す
{
  const legacyDev = mkRepo("dev/foo", null);
  mkdirSync(join(legacyDev, ".claude"));
  writeFileSync(join(legacyDev, ".claude/branch-release-workflow.json"), JSON.stringify(cfg));
  g(legacyDev, "add", ".claude/branch-release-workflow.json");
  g(legacyDev, "commit", "-q", "-m", "旧パスの宣言");
  // 書き込みの前後を比べる材料（refs・worktree の一覧・.git の中身・.worktree の有無）
  const tree = (dir, p = join(dir, ".git"), out = []) => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      const f = join(p, e.name);
      out.push(f.slice(dir.length));
      if (e.isDirectory() && e.name !== "objects") tree(dir, f, out);
    }
    return out;
  };
  const snap = (dir) => JSON.stringify([
    spawnSync("git", ["for-each-ref", "--format=%(refname)"], { cwd: dir, encoding: "utf8" }).stdout,
    spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: dir, encoding: "utf8" }).stdout,
    tree(dir).sort(),
    existsSync(join(dir, ".worktree")),
  ]);
  const before = snap(legacyDev);
  const refused = [
    ["create", "x"], ["resume", "dev/foo"], ["finish"], ["pr", "--completion", "c", "--verification", "v"],
    ["work", "start"], ["work", "ready", "--work", "w-0000000000-00000000", "--completion", "c", "--verification", "v"],
  ].map((args) => { const r = run(legacyDev, ...args); return [args[0], r.status, r.stderr.includes("旧パス"), snap(legacyDev) === before]; });
  eq("branch-guard/6.2 旧パスだけの宣言では create・resume・finish・pr・work start・work ready が終了コード 1 で、何も作らず止まる", refused, [
    ["create", 1, true, true], ["resume", 1, true, true], ["finish", 1, true, true], ["pr", 1, true, true], ["work", 1, true, true], ["work", 1, true, true],
  ]);
  const chk = run(legacyDev, "check");
  eq("branch-guard/6.2 旧パスだけの宣言では check が移す手順を 1 件示し、終了コード 1 になる", [chk.status, chk.stdout.includes("git mv .claude/branch-release-workflow.json .branch-release-workflow.json")], [1, true]);
  eq("branch-guard/6.2 旧パスだけの宣言の commit・push は deny、読み取りは通る", [d("git commit -m x", legacyDev), d("git push origin dev/foo", legacyDev), d("git status", legacyDev), run(legacyDev, "guard", "git commit -m x").status], ["deny", "deny", "allow", 1]);
  eq("branch-guard/6.2 旧パスだけの宣言の検出は新しいパスの宣言があれば偽になる", [legacyOnlyDeclaration(legacyDev), (() => { writeFileSync(join(legacyDev, ".branch-release-workflow.json"), JSON.stringify(cfg)); return legacyOnlyDeclaration(legacyDev); })()], [true, false]);
  const plainDev = mkRepo("dev/foo", null);
  eq("branch-guard/6.2 宣言も旧パスも無いリポジトリは通常どおり通す（deny にしない）", d("git commit -m x", plainDev), "allow");
}

// push 後の片付けと再開。一時の bare リポジトリを origin にする
const remote = mkdtempSync(join(tmpdir(), "brw-remote-"));
g(remote, "init", "-q", "--bare");
const fin = mkRepo("develop", cfg);
g(fin, "remote", "add", "origin", remote);
g(fin, "push", "-q", "origin", "develop");
const hasBranch = (b) => spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${b}`], { cwd: fin }).status === 0;
// 切り出し元（origin/develop）へ取り込む。squash なら変更だけを 1 commit で入れる
const land = (branch, { squash = false } = {}) => {
  const tmp = mkdtempSync(join(tmpdir(), "brw-land-"));
  g(tmp, "clone", "-q", "-b", "develop", remote, ".");
  g(tmp, "fetch", "-q", "origin", branch);
  if (squash) {
    g(tmp, "merge", "-q", "--squash", `origin/${branch}`);
    g(tmp, "commit", "-q", "-m", "squash");
  } else g(tmp, "merge", "-q", "--no-ff", "-m", "merge", `origin/${branch}`);
  g(tmp, "push", "-q", "origin", "develop");
};
run(fin, "create", "fin-work");
const finWt = join(fin, ".worktree/dev-fin-work");
writeFileSync(join(finWt, "a.txt"), "a");
g(finWt, "add", "a.txt");
g(finWt, "commit", "-q", "-m", "w");
g(finWt, "push", "-q", "origin", "dev/fin-work");
eq("branch-guard/AC-8 push しただけ（切り出し元へ未取り込み）なら片付けず終了コード 1", run(finWt, "finish").status, 1);
eq("branch-guard/AC-8 片付けなかった worktree は残る", existsSync(finWt), true);
land("dev/fin-work");
writeFileSync(join(finWt, "dirty.txt"), "x");
eq("branch-guard/AC-8 commit していない変更があれば片付けない", run(finWt, "finish").status, 1);
rmSync(join(finWt, "dirty.txt"));
eq("branch-guard/AC-8 切り出し元へ取り込まれていれば worktree の中から片付けられる", run(finWt, "finish").status, 0);
eq("branch-guard/AC-8 worktree とローカルブランチが消える", [existsSync(finWt), hasBranch("dev/fin-work")], [false, false]);
eq("branch-guard/AC-8 作業ブランチでなければ片付けない", run(fin, "finish", "develop").status, 1);
run(fin, "create", "fin-squash");
const sqWt = join(fin, ".worktree/dev-fin-squash");
writeFileSync(join(sqWt, "b.txt"), "b");
g(sqWt, "add", "b.txt");
g(sqWt, "commit", "-q", "-m", "b1");
writeFileSync(join(sqWt, "b.txt"), "bb");
g(sqWt, "commit", "-q", "-am", "b2");
g(sqWt, "push", "-q", "origin", "dev/fin-squash");
land("dev/fin-squash", { squash: true });
run(fin, "create", "fin-open");
const openWt = join(fin, ".worktree/dev-fin-open");
g(openWt, "commit", "-q", "--allow-empty", "-m", "o");
g(openWt, "push", "-q", "origin", "dev/fin-open");
// 1 件ずつの finish: squash merge で取り込まれたブランチは片付き、未取り込みのブランチは残す（brw-core-slim 5.2 で --merged を削除）
const swept = run(fin, "finish", "dev/fin-squash");
const keptOpen = run(fin, "finish", "dev/fin-open");
eq("branch-guard/AC-8 finish <ブランチ> は squash merge で取り込まれたブランチを片付け、未取り込みのブランチは残す", [swept.status, existsSync(sqWt), keptOpen.status, existsSync(openWt)], [0, false, 1, true]);
// brw-core-slim 8.7: finish <ブランチ> は取り込み済みのローカルブランチも消し、未取り込みのローカルブランチは残す
eq("brw-core-slim/8.7 finish <ブランチ> は取り込み済みのローカルブランチを消し、未取り込みのローカルブランチは残す", [hasBranch("dev/fin-squash"), hasBranch("dev/fin-open")], [false, true]);
// submodule を含む worktree も片付けられる
const sub = mkRepo("main", null);
g(fin, "pull", "-q", "--no-rebase", "origin", "develop"); // land で進んだ origin/develop に追いつく
g(fin, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
g(fin, "commit", "-q", "-m", "sub");
g(fin, "push", "-q", "origin", "develop");
run(fin, "create", "fin-sub");
const subWt = join(fin, ".worktree/dev-fin-sub");
g(subWt, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
g(subWt, "push", "-q", "origin", "dev/fin-sub");
land("dev/fin-sub");
eq("branch-guard/AC-8 submodule を含む worktree も片付けられる", [run(subWt, "finish").status, existsSync(subWt)], [0, false]);
// resume の作る場所も配置先（.worktree/）に揃えてある（brw-branch-gate 7.2）
const finResumeWt = join(fin, ".worktree/dev-fin-work");
eq("branch-guard/AC-9 リモートのブランチから worktree を作り直せる", run(fin, "resume", "dev/fin-work").status, 0);
eq("branch-guard/AC-9 作り直した worktree はリモートの commit を持ち、追跡先がリモートになる", [
  spawnSync("git", ["log", "-1", "--format=%s"], { cwd: finResumeWt, encoding: "utf8" }).stdout.trim(),
  spawnSync("git", ["rev-parse", "--abbrev-ref", "@{u}"], { cwd: finResumeWt, encoding: "utf8" }).stdout.trim(),
], ["w", "origin/dev/fin-work"]);
// 別の環境から push された更新は、残っている worktree へ取り込んでから使う
const other = mkdtempSync(join(tmpdir(), "brw-other-"));
g(other, "clone", "-q", "-b", "dev/fin-work", remote, ".");
g(other, "commit", "-q", "--allow-empty", "-m", "from-other");
g(other, "push", "-q", "origin", "dev/fin-work");
eq("branch-guard/AC-9 worktree が残っていれば、リモートの更新を取り込んで使う", [
  run(fin, "resume", "dev/fin-work").status,
  spawnSync("git", ["log", "-1", "--format=%s"], { cwd: finResumeWt, encoding: "utf8" }).stdout.trim(),
], [0, "from-other"]);

const autoCfg = { ...cfg, workBranches: ["develop", "dev/*"], protectedBranches: ["main"], baseBranch: "develop", autoApprove: { push: true, pullRequest: true } };
eq("brw-pr-handoff/5.1 宣言ファイルは、片付けの有効・無効を表す設定（afterPublish.cleanup）を持てる", [validateConfig({ ...autoCfg, afterPublish: { cleanup: false } }), validateConfig({ ...autoCfg, afterPublish: { cleanup: true } })], [[], []]);
eq("brw-pr-handoff/5.2 片付けの設定が省略された宣言は有効として読まれ、false の明示だけが無効になる", [normalizeConfig(autoCfg).afterPublish.cleanup, normalizeConfig({ ...autoCfg, afterPublish: {} }).afterPublish.cleanup, normalizeConfig({ ...autoCfg, afterPublish: { cleanup: true } }).afterPublish.cleanup, normalizeConfig({ ...autoCfg, afterPublish: { cleanup: false } }).afterPublish.cleanup], [true, true, true, false]);
eq("brw-pr-handoff/5.4 設定の無い既存の宣言も検証を通り、片付け有効・日本語で読まれる", [validateConfig(autoCfg), normalizeConfig(autoCfg).pullRequest.language], [[], "ja"]);
// 6.1: 認識しない下位キー（cleanups）は黙って無視する。型違い・オブジェクト以外は宣言の不正
eq("brw-pr-handoff/5.6 片付けの設定の型違い・オブジェクト以外は宣言の不正として報告し、未知のキーは無視する（6.1）", [
  validateConfig({ ...autoCfg, afterPublish: { cleanup: "yes" } }).length, validateConfig({ ...autoCfg, afterPublish: { cleanups: true } }).length,
  validateConfig({ ...autoCfg, afterPublish: true }).length, validateConfig({ ...autoCfg, afterPublish: null }).length, validateConfig({ ...autoCfg, afterPublish: [] }).length,
], [1, 0, 1, 1, 1]);
eq("brw-pr-handoff/5.7 本文の言語は ja・en だけを受け付け、省略は ja になる", [
  validateConfig({ ...autoCfg, pullRequest: { language: "en" } }), normalizeConfig({ ...autoCfg, pullRequest: { language: "en" } }).pullRequest.language,
  validateConfig({ ...autoCfg, pullRequest: { language: "fr" } }).length, validateConfig({ ...autoCfg, pullRequest: { lang: "ja" } }).length, validateConfig({ ...autoCfg, pullRequest: "ja" }).length,
], [[], "en", 1, 0, 1]);
eq("brw-pr-handoff/5.3 導入の記入例は片付けを有効にする既定値を持ち、検証を通る", (() => { const ex = JSON.parse(readFileSync(new URL("../assets/config.example.json", import.meta.url), "utf8")); return [ex.afterPublish, ex.pullRequest, validateConfig(ex)]; })(), [{ cleanup: true }, { language: "ja" }, []]);
// 6.1: autoApprove の認識しない下位キー（merge）は黙って無視する。値の型違いとオブジェクト以外は不正のまま
eq("branch-guard/AC-14 autoApprove の値が真偽値でない・オブジェクト以外なら不正（未知のキーは無視する）", [validateConfig({ ...autoCfg, autoApprove: { push: "yes" } }).length, validateConfig({ ...autoCfg, autoApprove: { merge: true } }).length, validateConfig({ ...autoCfg, autoApprove: true }).length], [1, 0, 1]);
// 要件 2.14, 2.16: commit の項目は省略・true・false を受け付け、型違いは不正。未知のキーのエラー文言は commit を含む
eq("enforcement/2.14 autoApprove.commit は省略・true・false を受け付け、型違いは不正", [validateConfig(autoCfg), validateConfig({ ...autoCfg, autoApprove: { commit: true } }), validateConfig({ ...autoCfg, autoApprove: { commit: false } }), validateConfig({ ...autoCfg, autoApprove: { commit: "yes" } }).length], [[], [], [], 1]);
eq("enforcement/2.14 autoApprove がオブジェクト以外のときのエラー文言は commit を含む項目名を示す", [validateConfig({ ...autoCfg, autoApprove: "on" })[0].includes("（push・pullRequest・commit）")], [true]);
const onDevAuto = mkRepo("dev/feat", autoCfg);
// 旧経路の PR の確認省略は廃止した（PR の作成は brw pr の計画経路で判定する）。ここでは省かれない（allow にならない）ことを判定の結果で確かめる
eq("branch-guard/AC-15 切り出し元以外・取り込み先の省略・保護ブランチからの PR は allow にならない", [
  d('gh pr create --base main --title "t" --body "b"', onDevAuto),
  d('gh pr create --title "t" --body "b"', onDevAuto),
  d('gh pr create --base develop --title "t" --body "b"', mkRepo("main", autoCfg)),
  d('gh pr create --base develop --head other:dev/feat --title "t"', onDevAuto),
].map((v) => v !== "allow"), [true, true, true, true]);
eq("branch-guard/AC-15 他のリポジトリ・ブラウザ・展開・別のコマンドを伴う PR は allow にならない", [
  d('gh pr create -R x/y --base develop --title "t"', onDevAuto),
  d("gh pr create --base develop --web", onDevAuto),
  d('gh pr create --base develop --title "t" --body "$(cat f)"', onDevAuto),
  d('gh pr create --base develop --title "t"; rm -rf x', onDevAuto),
  d("gh pr merge 1", onDevAuto),
].map((v) => v !== "allow"), [true, true, true, true, true]);

const t0 = Date.now();
for (let i = 0; i < 16; i++) d("git commit -m x", onDev);
eq("branch-guard/AC-6 判定 16 件が 10 秒以内", Date.now() - t0 <= 10_000, true);

const imports = [];
for (const dir of ["scripts"])
  for (const f of readdirSync(join(root, dir)).filter((f) => f.endsWith(".mjs")))
    for (const m of readFileSync(join(root, dir, f), "utf8").matchAll(/from "([^"]+)"/g)) imports.push(m[1]);
eq("branch-guard/AC-7 import は標準モジュールと相対パスのみ", imports.filter((m) => !m.startsWith("node:") && !m.startsWith(".")), []);


const wf = [{ file: "w", push: [{ glob: "release/**" }, { glob: "dev/**" }, { glob: "main" }] }];
eq("workflow/AC-3 宣言外の push 対象を警告", undeclaredCiBranches(cfg, wf), [{ file: "w", glob: "release/**" }]);
eq("workflow: flow 形式", parsePushBranches('on:\n  push:\n    branches: ["dev/**", main]\n'), [{ glob: "dev/**" }, { glob: "main" }]);
eq("workflow: block 形式", parsePushBranches("on:\n  push:\n    branches:\n      - 'dev/**'\n      - develop # コメント\n  pull_request:\n"), [{ glob: "dev/**" }, { glob: "develop" }]);
eq("workflow: 全 push", parsePushBranches("on: [push, pull_request]\n"), [{ any: true }]);
eq("workflow: tags のみはブランチ対象外", parsePushBranches("on:\n  push:\n    tags: ['v*']\n"), []);
eq("workflow: push 空指定は全ブランチ", parsePushBranches("on:\n  push:\n  pull_request:\n"), [{ any: true }]);
eq("glob: dev/* は dev/a/b に合わない", globToRegExp("dev/*").test("dev/a/b"), false);
eq("glob: dev/** は dev/a/b に合う", globToRegExp("dev/**").test("dev/a/b"), true);

// check --branches-only は preview を含まない宣言で通る（brw-prune 3.1）
const brRepo = mkRepo("dev/foo", cfg);
eq("workflow/AC-3 preview を含まない宣言で --branches-only の整合検査が通る", run(brRepo, "check", "--branches-only").status, 0);


// ---- 宣言の互換読み込みとブランチ分類（brw-enforcement 1.1） ----
import * as lib from "../scripts/lib.mjs";
{
  const base = { workBranches: ["dev/*", "release/*"], protectedBranches: ["main"], baseBranch: "develop" };
  const cls = (c, b) => (lib.classifyBranch ? lib.classifyBranch(lib.normalizeConfig(c), b) : "未実装");
  // 要件 1.1, 1.3: ルート宣言を優先し、旧パスだけでも既存の書式で読む
  const both = mkRepo("dev/foo", base);
  writeFileSync(join(both, ".branch-release-workflow.json"), JSON.stringify({ ...base, baseBranch: "root-base" }));
  // 旧パスの宣言は読まない（brw-core-slim 6.2）。新しいパスがあれば旧パスは見ない（mkRepo が .claude を作っている）
  writeFileSync(join(both, ".claude/branch-release-workflow.json"), JSON.stringify(base));
  eq("enforcement/6.3 ルート宣言があれば旧パスは見ず、旧パスだけの状態にもならない", [lib.loadConfig(both).config.baseBranch, lib.legacyOnlyDeclaration(both)], ["root-base", false]);
  const legacyOnlyRepo = mkRepo("dev/foo", null);
  mkdirSync(join(legacyOnlyRepo, ".claude"));
  writeFileSync(join(legacyOnlyRepo, ".claude/branch-release-workflow.json"), JSON.stringify(base));
  eq("enforcement/6.3 旧パスだけの宣言は読まず、legacyOnlyDeclaration で検出する", [lib.loadConfig(legacyOnlyRepo).config, lib.legacyOnlyDeclaration(legacyOnlyRepo)], [null, true]);
  // 要件 2.14, 2.16: 宣言でも commit の項目を読む（省略は有効、false の明示だけが無効、非真偽値は読み込み時に拒否）
  const legacyCommit = (a) => lib.loadConfig(mkRepo("dev/foo", a === undefined ? base : { ...base, autoApprove: a }));
  const commitOf = (a) => lib.autoApproveOf(legacyCommit(a).config, true).commit;
  eq("enforcement/2.14 宣言で commit の省略・true は有効、false だけが無効になる", [commitOf(undefined), commitOf({ commit: true }), commitOf({ commit: false }), commitOf({ push: false })], [true, true, false, true]);
  const legacyNo = legacyCommit({ commit: "no" });
  eq("enforcement/2.14 宣言で commit が真偽値でなければ読み込み時に拒否する", [legacyNo.config === undefined, typeof legacyNo.error === "string" && legacyNo.error.includes("autoApprove.commit は true / false にしてください")], [true, true]);
  // 要件 2.1, 6.3: 恒常的な分岐元は baseBranch と固定名の baseBranches から解決する
  eq("enforcement/1.3 恒常的な分岐元は baseBranch と baseBranches の重複なしの和", lib.normalizeConfig({ ...base, baseBranches: ["staging", "develop"] }).permanentBases, ["develop", "staging"]);
  eq("enforcement/1.3 baseBranches にパターンや空文字は書けない", [validateConfig({ ...base, baseBranches: ["rel/*"] }).length, validateConfig({ ...base, baseBranches: [""] }).length, validateConfig({ ...base, baseBranches: "x" }).length, validateConfig({ ...base, baseBranches: ["staging"] }).length], [1, 1, 1, 0]);
  // 要件 1.3, 2.1: 保護対象を開発指定より優先し、分岐元は開発から除く
  const dup = { ...base, workBranches: ["dev/*", "main", "develop", "staging", "feature/x"], baseBranches: ["staging"] };
  eq("enforcement/1.3 保護指定は開発指定より優先する", cls(dup, "main"), "protected");
  eq("enforcement/1.3 恒常的な分岐元は開発指定と重複しても開発ではない", [cls(dup, "develop"), cls(dup, "staging")], ["base", "base"]);
  eq("enforcement/1.3 開発ブランチ・宣言外の分類", [cls(dup, "feature/x"), cls(dup, "dev/a"), cls(dup, "other/z"), cls(dup, null)], ["development", "development", "undeclared", "undeclared"]);
  eq("enforcement/1.3 命名規則に合わない開発指定は宣言外扱い", cls({ ...base, namePattern: "^dev/[a-z]+$" }, "dev/A1"), "undeclared");
  eq("enforcement/1.3 一時的な brwBase は分岐元の集合に入らない", lib.normalizeConfig(base).permanentBases, ["develop"]);
  // 要件 4.1, 6.4: 個別の分岐元は公開と片付けで共用する
  const br = mkRepo("dev/foo", base);
  eq("enforcement/6.4 個別の分岐元が無ければ宣言の baseBranch", lib.branchBase ? lib.branchBase(br, lib.normalizeConfig(base), "dev/foo") : "未実装", "develop");
  g(br, "config", "branch.dev/foo.brwBase", "dev/parent");
  eq("enforcement/6.4 記録済みの brwBase を優先する", lib.branchBase ? lib.branchBase(br, lib.normalizeConfig(base), "dev/foo") : "未実装", "dev/parent");
  // 要件 2.1, 2.6: 登録済み宣言で項目ごとの既定値、明示 false は維持
  const aa = (a, reg) => (lib.autoApproveOf ? lib.autoApproveOf(lib.normalizeConfig(a === undefined ? base : { ...base, autoApprove: a }), reg) : "未実装");
  eq("enforcement/2.1 登録済み宣言で未指定の項目は既定で有効（commit を含む）", [aa(undefined, true), aa({}, true), aa({ push: true }, true)], [{ push: true, pullRequest: true, commit: true }, { push: true, pullRequest: true, commit: true }, { push: true, pullRequest: true, commit: true }]);
  eq("enforcement/2.6 明示的な false は維持し、他の項目だけ既定を適用", [aa({ push: false }, true), aa({ pullRequest: false }, true)], [{ push: false, pullRequest: true, commit: true }, { push: true, pullRequest: false, commit: true }]);
  eq("enforcement/2.14 commit の明示的な false だけが commit を無効にし、他の項目は既定のまま", [aa({ commit: false }, true), aa({ commit: true, push: false }, true)], [{ push: true, pullRequest: true, commit: false }, { push: false, pullRequest: true, commit: true }]);
  eq("enforcement/2.14 未登録・編集中の宣言は commit も既定を適用しない", aa({ push: true, commit: true }, false), { push: false, pullRequest: false, commit: false });
}

// ---- テスト補助の動作確認（brw-enforcement 1.2） ----
await runSupportChecks(eq);

// ---- 操作の分類と対象の確定（brw-enforcement 2.1） ----
await runEnforcementChecks(eq);
await runBranchGateChecks(eq);
await runDecideChecks(eq);
// 案内の書式（brw-core-slim 2.2）。render の単体試験を、ゲートの試験の直後に登録する
await runGuidanceChecks(eq);
// サブコマンドの代表的な拒否の出力（brw-core-slim 2.2）。一時リポジトリの上で brw を動かす
await runRefusalChecks(eq);
await runCarryChecks(eq);
await runTidyChecks(eq);
await runPrTemplateChecks(eq);
await runBodyDocsChecks(eq);
await runCleanupChecks(eq);
await runPrFlowChecks(eq);
await runPrEntryChecks(eq);
await runGithubWriteChecks(eq);

// ---- 操作可否の共通判定（brw-enforcement 2.3） ----
await runDecisionChecks(eq);
await runRemoteUrlChecks(eq);

// ---- GitHub クライアントの土台（brw-enforcement 3.1） ----
await runGithubClientChecks(eq);

// ---- 作業 ID と中断・再開の記録（brw-enforcement 4.1） ----
await runWorkStateChecks(eq);

// ---- 完了申告と公開準備の確定（brw-enforcement 4.2） ----
await runReadyChecks(eq);

// ---- 公開計画の発行と検証（brw-enforcement 4.3） ----
await runPublishPlanChecks(eq);

// ---- 公開の push 実行と照合（brw-enforcement 4.4） ----
await runPublishPushChecks(eq);

// ---- 完了公開の PR 再利用・作成（brw-enforcement 4.5） ----
await runPublishPrChecks(eq);

// ---- フックの応答と公開計画の照合（brw-enforcement 6.1） ----
await runAgentHookChecks(eq);

// ---- 作業 ID の関連付けと終了時の案内（brw-enforcement 6.2） ----
await runAgentHookSessionChecks(eq);

// ---- 再開の案内（UserPromptSubmit）と登録・診断（brw-pr-handoff 9.4） ----
await runUserPromptSubmitChecks(eq);

// ---- フックの登録と導入状態（brw-enforcement 6.3） ----
await runHookInstallChecks(eq);

// ---- フックの稼働と対応経路の診断（brw-enforcement 6.4） ----
await runHookDiagnoseChecks(eq);

// ---- CLI のブランチ操作と共通判定、開発間のローカル取り込み、片付け条件（brw-enforcement 7.1） ----
await runBranchOpsChecks(eq);

// ---- 配置先の部品と、配置先・旧置き場の統合（brw-branch-gate 6.1・6.2・7.3） ----
await runPlacementChecks(eq);
await runPlacementIntegrationChecks(eq);

// ---- 完了公開の CLI（brw-enforcement 7.2） ----
await runPublishCliChecks(eq);
// ---- CLI の表面（brw-core-slim 5.2: 削除した引数と work list） ----
await runCliSurfaceChecks(eq);

// ---- 導入・移行と状態検査の CLI（brw-enforcement 7.3） ----
await runSetupCliChecks(eq);

// ---- Git 操作と完了公開の統合・回帰（brw-enforcement 8.1） ----
await runIntegrationPublishChecks(eq);

// ---- 統合と回帰（再開・終了時の検出・保護の除外・確認省略・保護向け PR の案内。brw-enforcement 19.1） ----
await runIntegrationEnforcementChecks(eq);

// ---- 分岐元からの PR の統合（brw-pr-handoff 8.1） ----
await runIntegrationBasePrChecks(eq);

// ---- 続きの再開の統合試験（brw-pr-handoff 9.6 の前半） ----
await runIntegrationResumeChecks(eq);

// ---- 続きの再開の実機観測の判定部分（brw-pr-handoff 9.6 の後半。実機は呼ばない） ----
runResumeObserveChecks(eq);
runBodyPlacementJudgeChecks(eq);

// ---- 実環境検証用フックロガーの秘匿（brw-enforcement 8.4） ----
await runHookLoggerChecks(eq);

// ---- 実環境の Stop 観測の引数・記録フック・判定・整形（brw-enforcement 14.1） ----
await runStopObserveChecks(eq);

// ---- 実環境の標準入出力の端末判定の引数・記録・判定・整形（brw-enforcement 14.2） ----
await runTtyObserveChecks(eq);

// ---- 実環境の追加した規則の観測の引数・記録の検証・判定・計画（brw-enforcement 19.2） ----
await runEnforceObserveChecks(eq);

// ---- 作業ブランチの残りの検出（brw-enforcement 16.1） ----
await runWorkRemainderChecks(eq);

// ---- 利用者向けの指示文面の追従（brw-enforcement 17.1） ----
runInstructionChecks(eq);

// ---- PR の取り込み先からマージの可否の判定（brw-enforcement 18.2） ----
runPrMergeChecks(eq);

// ---- brw pr-merge の CLI（brw-enforcement 18.3） ----
await runPrMergeCliChecks(eq);
await runPrMergeReviewChecks(eq);

// ---- 分岐元の取り込みと差の判定を実際の git で再現する（brw-pr-handoff 5.1） ----
await runBaseSyncGitChecks(eq);

// ---- 分岐元の取り込み・差の数・作成先の決定（brw-pr-handoff 7.2）と、作業の記録なしの PR 再利用・作成（7.1） ----
await runBaseSyncChecks(eq);
await runCreateOrReusePrChecks(eq);

// ---- 分岐元からの PR の調整役（brw-pr-handoff 7.3） ----
await runBasePrChecks(eq);

// ---- 分岐元からの PR の実環境の観測の道具（brw-pr-handoff 5.2・8.2）。判定・記録の検証のみ（実 GitHub・実ホストは呼ばない） ----
await runBasePrObserveChecks(eq);
await runRealEnvCleanupChecks(eq);
await runRealEnvPluginLabChecks(eq);
await runPluginUpdateObserveChecks(eq);
await runDeadlineRelaunchObserveChecks(eq);
await runRealEnvBrwFreshStartChecks(eq);
await runFreshStartProcChecks(eq);
await runFreshStartLockChecks(eq);
await runFreshStartChecks(eq);
await runFreshStartStrategiesChecks(eq);
await runFreshStartBrwChecks(eq);
await runFreshStartDistChecks(eq);

// ---- 再開の記録の書き読み・再開の判定・セッションの関連付け（brw-pr-handoff 9.2） ----
await runResumeRecordChecks(eq);
await runResumeRecordStrictChecks(eq);
await runResumeListChecks(eq);

// ---- 読み捨ての同等性（brw-prune 5.1〜5.3）：削除済みの preview・deploy の有無で結果が変わらない ----
await runPruneEquivalenceChecks(eq);
// ---- CLI の使い方の誤りと注意の表示（brw-prune 5.2） ----
await runPruneCliChecks(eq);

console.log(failed ? `\n${failed} 件失敗` : "\nすべて成功");
process.exit(failed ? 1 : 0);
