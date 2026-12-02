// Git 操作と完了公開の統合・回帰テスト（brw-enforcement 8.1）。selftest.mjs から呼ばれる（単独実行も可）。
// 実際の scripts/brw.mjs と scripts/agent-hooks.mjs を子プロセスとして spawn し、次の要素で端から端まで確かめる:
//   - 一時リポジトリと bare remote（origin は GitHub の形の URL。ssh の試験用スクリプトで bare remote へ送る）
//   - 偽の gh（tests/support/gh-shim.mjs を PATH の先頭に置く）。GitHub へは通信しない
//   - 書き込み件数: 偽 gh の要求ログ（GET・HEAD 以外）と、ssh の受け取り（git-receive-pack）の呼び出し回数
// 利用者の ~/.claude・~/.codex・~/.gitconfig には触れない（子プロセスの HOME と Git の設定を一時の場所へ向ける）。
import { brwEntry } from "./support/brw-entry.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decide } from "../scripts/decide.mjs";
import * as publish from "../scripts/publish.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";
import { hookInput } from "./support/hook-fixtures.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BRW = brwEntry();
const HOOKS = join(here, "../scripts/agent-hooks.mjs");
const SHIM = join(here, "support/gh-shim.mjs");
const GH_SSH = "git@github.com:acme/app.git";
const CONFIG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
// 試験用 ssh。受け取り（git-receive-pack）と取得の呼び出しを 1 行ずつ記録し、対象の GitHub パスを bare remote へ置き換える
const FAKE_SSH = `#!/bin/sh
printf '%s\\n' "$2" >> "$BRW_TEST_SSHLOG"
cmd=$(printf '%s' "$2" | sed "s#acme/app.git#$BRW_TEST_BARE#")
exec sh -c "$cmd"
`;

/** 偽 gh の要求ログを読む（無ければ空）。 */
const linesOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
const ghLogOf = (repo) => linesOf(repo.ghLog).map((l) => JSON.parse(l));
/** GitHub への書き込み（GET・HEAD 以外）の件数。拒否された要求も数える。 */
const writesOf = (repo) => ghLogOf(repo).filter((e) => e.method && !["GET", "HEAD"].includes(e.method)).length;
const unexpectedOf = (repo) => ghLogOf(repo).filter((e) => e.unexpected).length;
/** 遠隔への受け取り（push）の試行回数。拒否された試行も数える。 */
const pushesOf = (repo) => linesOf(repo.sshLog).filter((l) => l.includes("git-receive-pack")).length;

export const runIntegrationPublishChecks = async (eq) => {
  const sandbox = mkdtempSync(join(tmpdir(), "brw-int-"));
  const bin = join(sandbox, "bin");
  const home = join(sandbox, "home");
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec node "${SHIM}" "$@"\n`, { mode: 0o755 });
  const sshPath = join(sandbox, "fake-ssh.sh");
  writeFileSync(sshPath, FAKE_SSH, { mode: 0o755 });
  const repos = [];
  let seq = 0;

  /** 偽 gh の既定応答を作り、予期しない GitHub 呼び出しを検出する。 */
  const ghCfg = () => {
    const p = join(sandbox, `gh-${++seq}.json`);
    writeFileSync(p, JSON.stringify({ scenario: "success", routes: {} }));
    return p;
  };
  const defaultGh = ghCfg();

  /** 子プロセスの環境。PATH の先頭に偽 gh、ssh は試験用、HOME と Git の設定は一時の場所。 */
  const envOf = (repo, gh) => ({
    ...process.env,
    HOME: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    PATH: `${bin}:${process.env.PATH}`,
    GH_TOKEN: "test-token-int",
    BRW_NO_GH: "1",
    GIT_SSH_COMMAND: sshPath,
    GIT_SSH_VARIANT: "simple",
    BRW_TEST_BARE: repo.remote,
    BRW_TEST_SSHLOG: repo.sshLog,
    GHSHIM_CONFIG: gh ?? repo.gh,
    GHSHIM_LOG: repo.ghLog,
  });
  /** brw.mjs を実際に spawn する。 */
  const brw = (repo, args, { gh, stdin } = {}) => spawnSync("node", [BRW, ...args], { cwd: repo.dir, encoding: "utf8", env: envOf(repo, gh), input: stdin });
  /** git を実行する（origin の push は ssh の試験用スクリプトを通る）。失敗は例外。 */
  const git = (repo, cwd, ...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: envOf(repo) });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} が失敗: ${r.stderr}`);
    return r.stdout.trim();
  };
  /** 遠隔（bare）の ref の OID。無ければ null。 */
  const remoteRef = (repo, branch) => {
    const r = spawnSync("git", ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { cwd: repo.remote, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  /**
   * 宣言つきの一時リポジトリを作る。origin は GitHub の形の URL にし、既定では dev/foo にいる。
   * develop: true なら develop（baseBranch）を作って push し、そこから branch を切る。
   * recorded: 取り込み先（branch.<名前>.brwBase）。既定は保護ブランチ main（PR を伴う）。
   */
  const newRepo = ({ branch = "dev/foo", config = CONFIG, configPath, develop = false, recorded = "main" } = {}) => {
    const r = mkRepoWithRemote({ branch: develop ? "develop" : "main", config, ...(configPath ? { configPath } : {}) });
    if (develop) gitOut(r.dir, "push", "-q", "origin", "develop");
    if (branch !== (develop ? "develop" : "main")) gitOut(r.dir, "checkout", "-q", "-b", branch);
    gitOut(r.dir, "remote", "set-url", "origin", GH_SSH);
    if (recorded) gitOut(r.dir, "config", `branch.${branch}.brwBase`, recorded);
    const repo = { dir: r.dir, remote: r.remote, cleanup: r.cleanup, sshLog: join(sandbox, `ssh-${++seq}.log`), ghLog: join(sandbox, `gh-log-${seq}.log`), gh: defaultGh };
    repos.push(repo);
    return repo;
  };
  /** 作業を開始して作業 ID を返す（brw work start の標準出力）。 */
  const startWork = (repo, gh) => brw(repo, ["work", "start"], { gh }).stdout.trim();
  const workOf = (repo, id) => publish.readWork(repo.dir, id).work ?? {};
  const commitFile = (repo, name, text) => {
    writeFileSync(join(repo.dir, name), text);
    git(repo, repo.dir, "add", name);
    git(repo, repo.dir, "commit", "-q", "-m", `変更 ${name}`);
    return git(repo, repo.dir, "rev-parse", "HEAD");
  };
  try {
    // ================================================================
    // 1. ブランチ操作・片付け・プレビュー・旧宣言（既存の CLI の回帰）
    // ================================================================
    const dev = newRepo({ branch: "develop", develop: true, recorded: null });
    const created = brw(dev, ["create", "int-one"]);
    const wt1 = join(dev.dir, ".worktree/dev-int-one");
    eq("integration/8.1 create は命名規則に従い作業ブランチと worktree を作る", [created.status, existsSync(wt1)], [0, true]);
    writeFileSync(join(wt1, "one.txt"), "1");
    git(dev, wt1, "add", "one.txt");
    git(dev, wt1, "commit", "-q", "-m", "one");
    git(dev, wt1, "push", "-q", "origin", "dev/int-one");
    eq("integration/8.1 作業ブランチの push は遠隔に反映される", remoteRef(dev, "dev/int-one") === git(dev, wt1, "rev-parse", "HEAD"), true);
    // 作業ブランチを一度外し、遠隔から再開する（resume）
    git(dev, dev.dir, "worktree", "remove", "--force", wt1);
    git(dev, dev.dir, "branch", "-D", "dev/int-one");
    const resumed = brw(dev, ["resume", "dev/int-one"]);
    const resumedWt = join(dev.dir, ".worktree/dev-int-one");
    eq("integration/8.1 resume は遠隔の commit を持つ worktree を作り直す", [resumed.status, existsSync(resumedWt), git(dev, resumedWt, "log", "-1", "--format=%s")], [0, true, "one"]);
    const created2 = brw(dev, ["create", "int-two"]);
    const wt2 = join(dev.dir, ".worktree/dev-int-two");
    writeFileSync(join(wt2, "two.txt"), "2");
    git(dev, wt2, "add", "two.txt");
    git(dev, wt2, "commit", "-q", "-m", "two");
    // 取り込み先は現在の worktree のブランチ（dev/int-two）。開発ブランチ同士の取り込みは GitHub に触れない
    // 開発ブランチ同士の取り込みは、判定（decide）で allow になり、素の git merge で行う（旧コマンドは持たない）。GitHub には触れない
    const mergeVerdict = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git merge dev/int-one" }, cwd: wt2 }).verdict;
    const merged = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "--no-ff", "--no-edit", "dev/int-one"], { cwd: wt2, encoding: "utf8", env: envOf(dev) });
    eq("integration/8.1 merge は開発ブランチ同士をローカルで取り込み、PR を作らない", [created2.status, mergeVerdict, merged.status, existsSync(join(wt2, "one.txt")), writesOf(dev)], [0, "allow", 0, true, 0]);
    // 取り込み先（develop）へ取り込んだ後、片付け（finish）を行う
    git(dev, dev.dir, "merge", "--no-ff", "-q", "-m", "取り込み", "dev/int-one");
    git(dev, dev.dir, "push", "-q", "origin", "develop");
    const finished = brw(dev, ["finish", "dev/int-one"]);
    eq("integration/8.1 切り出し元へ取り込み済みの作業は finish で片付く", [finished.status, existsSync(wt1)], [0, false]);
    eq("integration/8.1 開発ブランチ作業で GitHub への書き込みは発生しない", writesOf(dev), 0);

    // 旧パスだけの宣言は認識しない。check が移す手順を示して止まる（brw-core-slim 6.2・要件 5.6）
    const legacy = newRepo({ branch: "dev/legacy", configPath: ".claude/branch-release-workflow.json" });
    const legacyCheck = brw(legacy, ["check", "--branches-only"]);
    eq("integration/8.1 旧パスだけの宣言では check が移す手順を示して止まる", [legacyCheck.status, legacyCheck.stdout.includes("git mv .claude/branch-release-workflow.json .branch-release-workflow.json")], [1, true]);

    // ================================================================
    // 2. 調査のみ・中断・別作業・準備前の呼び出し（PR は作られず、作業は保たれる）
    // ================================================================
    const inv = newRepo({ branch: "dev/foo" });
    const id1 = startWork(inv, defaultGh);
    eq("integration/8.1 work start は作業 ID を 1 つだけ出力する", /^w-[a-z0-9]+-[0-9a-f]{8}$/.test(id1), true);
    // 準備前の dry-run は拒否される（PR も push も行わない）
    const planEarly = brw(inv, ["pr", "--dry-run", "--work", id1]);
    eq("integration/8.1 準備前の plan は拒否される", [planEarly.status, planEarly.stderr.includes("準備済みの記録がありません")], [1, true]);
    eq("integration/8.1 準備前の呼び出しで GitHub への書き込みは 0 件、遠隔への push も 0 回", [writesOf(inv), pushesOf(inv)], [0, 0]);
    // 未コミットの作業は残り、commit しても push されない
    writeFileSync(join(inv.dir, "wip.txt"), "途中");
    eq("integration/8.1 未コミットの作業は残る", readFileSync(join(inv.dir, "wip.txt"), "utf8"), "途中");
    const headBefore = commitFile(inv, "keep.txt", "保持");
    eq("integration/8.1 commit した作業はローカルに残り、遠隔には ref が無い", [git(inv, inv.dir, "log", "-1", "--format=%s"), remoteRef(inv, "dev/foo")], ["変更 keep.txt", null]);
    // 中断: 理由を残して止める。以後の計画（pr --dry-run）は拒否され、書き込みは発生しない
    const paused = brw(inv, ["work", "pause", "--work", id1, "--reason", "途中で止める"]);
    eq("integration/8.1 pause は作業を中断し、理由を記録する", [paused.status, workOf(inv, id1).pausedReason], [0, "途中で止める"]);
    const planPaused = brw(inv, ["pr", "--dry-run", "--work", id1]);
    eq("integration/8.1 中断中の作業は計画できない", planPaused.status, 1);
    // 同じセッション・同じ HEAD で別の作業を始めても、前の作業の状態を引き継がない
    const id2 = startWork(inv, defaultGh);
    eq("integration/8.1 別の作業は別の作業 ID を持ち、中断した作業の状態を保つ", [id2 !== id1, workOf(inv, id1).pausedReason, workOf(inv, id2).status], [true, "途中で止める", "inProgress"]);
    const restricted = brw(inv, ["work", "restrict", "--work", id2, "--no-push"]);
    const id3 = startWork(inv, defaultGh);
    const r3 = workOf(inv, id3).restrictions ?? {};
    eq("integration/8.1 前の作業の禁止は次の作業へ引き継がれない", [restricted.status, workOf(inv, id2).restrictions?.noPush, !!r3.noPush, !!r3.noPr], [0, true, false, false]);
    eq("integration/8.1 調査・中断・別作業の間も GitHub への書き込みと push は 0 件", [writesOf(inv), pushesOf(inv), remoteRef(inv, "dev/foo")], [0, 0, null]);
    eq("integration/8.1 作業ツリーと未コミットの変更は残ったまま", [existsSync(join(inv.dir, "wip.txt")), git(inv, inv.dir, "rev-parse", "HEAD") === headBefore], [true, true]);

    // 公開計画と実行の競合・禁止・再試行は tests/publish-cli.mjs で内部 API を通じて検査する。

    // ================================================================
    // 4. フックと CLI の端から端（Claude・Codex の合成イベント）
    // ================================================================
    const hook = (repo, host, event, o = {}) => spawnSync("node", [HOOKS, host, event], {
      cwd: repo.dir,
      encoding: "utf8",
      env: envOf(repo),
      input: JSON.stringify(hookInput(host, event, { cwd: repo.dir, ...o })),
    });
    // 応答の形: PreToolUse は hookSpecificOutput.permissionDecision、PermissionRequest は decision.behavior
    const preDecision = (r) => JSON.parse(r.stdout || "{}").hookSpecificOutput?.permissionDecision ?? null;
    const claudeDecision = preDecision;
    const codexDecision = (r) => JSON.parse(r.stdout || "{}").hookSpecificOutput?.decision?.behavior ?? null;
    const hookRepo = newRepo({ branch: "dev/foo", recorded: "main" });
    const mainRepo = newRepo({ branch: "main", recorded: null });

    // 保護ブランチへの直接の commit・push は拒否される（各ホストの応答の形）
    eq("integration/8.1 Claude: 保護ブランチへの commit は deny", claudeDecision(hook(mainRepo, "claude", "PreToolUse", { command: "git commit -m x" })), "deny");
    eq("integration/8.1 Codex: 保護ブランチへの commit は deny（PreToolUse）", preDecision(hook(mainRepo, "codex", "PreToolUse", { command: "git commit -m x" })), "deny");
    eq("integration/8.1 Claude: 保護ブランチの HEAD への push は deny", claudeDecision(hook(hookRepo, "claude", "PreToolUse", { command: "git push origin HEAD:main" })), "deny");
    eq("integration/8.1 Codex: 保護ブランチの ref への push は deny（PreToolUse）", preDecision(hook(hookRepo, "codex", "PreToolUse", { command: "git push origin dev/foo:refs/heads/main" })), "deny");
    // 開発ブランチへの通常 push は確認省略（allow）。Codex は PermissionRequest で allow を返す
    eq("integration/8.1 Claude: 開発ブランチへの通常 push は allow（確認省略）", claudeDecision(hook(hookRepo, "claude", "PreToolUse", { command: "git push -u origin dev/foo" })), "allow");
    eq("integration/8.1 Codex: 開発ブランチへの通常 push は PermissionRequest で allow", codexDecision(hook(hookRepo, "codex", "PermissionRequest", { command: "git push -u origin dev/foo" })), "allow");
    // GitHub のマージと自動マージ予約は拒否される（gh・gh api・MCP）
    eq("integration/8.1 Claude: gh pr merge は deny", claudeDecision(hook(hookRepo, "claude", "PreToolUse", { command: "gh pr merge 7 --squash" })), "deny");
    eq("integration/8.1 Claude: gh pr merge --auto（自動マージ予約）は deny", claudeDecision(hook(hookRepo, "claude", "PreToolUse", { command: "gh pr merge 7 --auto --squash" })), "deny");
    eq("integration/8.1 Codex: gh api による merge は deny（PreToolUse）", preDecision(hook(hookRepo, "codex", "PreToolUse", { command: "gh api repos/acme/app/pulls/7/merge -X PUT" })), "deny");
    eq("integration/8.1 Claude: MCP の PR マージは deny", claudeDecision(hook(hookRepo, "claude", "PreToolUse", { tool: "mcp__github__merge_pull_request", toolInput: { owner: "acme", repo: "app", pullNumber: 7 } })), "deny");
    eq("integration/8.1 Codex: MCP の PR マージは deny（PreToolUse）", preDecision(hook(hookRepo, "codex", "PreToolUse", { tool: "mcp__github__merge_pull_request", toolInput: { owner: "acme", repo: "app", pullNumber: 7 } })), "deny");
    eq("integration/8.1 フックは GitHub へ通信せず、書き込みも 0 件", [writesOf(hookRepo), unexpectedOf(hookRepo)], [0, 0]);
  } finally {
    for (const r of repos) r.cleanup();
    rmSync(sandbox, { recursive: true, force: true });
  }
};

// 単独実行（node tests/integration-publish.mjs）。selftest.mjs と同じく失敗があれば終了コード 1
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
if (isMain) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runIntegrationPublishChecks(eq);
  console.log(failed ? `\n${failed} 件失敗` : "\nすべて成功");
  process.exit(failed ? 1 : 0);
}
