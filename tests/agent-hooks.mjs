// Claude Code と Codex のフック応答（brw-enforcement 6.1）の契約テスト。selftest.mjs から呼ばれる。
// 実際のホストは呼ばず、入力の形（fixture）と応答の形を確かめる。
// 公開計画の検証は一時リポジトリの計画を使い、遠隔（bare remote）には触れない。
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as publish from "../scripts/publish.mjs";
import { runPublishPr } from "../scripts/publish-pr.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";
import { hookInput } from "./support/hook-fixtures.mjs";

// scripts/agent-hooks.mjs は 6.1 で作る。未実装の間は「未実装」として失敗する（RED の確認用）
const agentModule = await import("../scripts/agent-hooks.mjs").catch(() => null);
const handleHook = agentModule?.handleHook ?? (() => ({ missing: "未実装" }));
const denyOfCommand = agentModule?.denyOfCommand ?? (() => null);
// 判定の結果（verdict・reason・code）。ホストの応答の形になる前の値で、理由の連結長を確かめるときに使う
const decideHookOf = agentModule?.decideHook ?? (() => ({ verdict: "missing", reason: "未実装", code: "" }));
const prMergeReasonOf = agentModule?.prMergeReason ?? (() => "");
const { mergeAlternative } = await import("../scripts/operation-decision.mjs");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BRW = join(root, "scripts/brw.mjs");
const HOOK_CLI = join(root, "scripts/agent-hooks.mjs");
const CONFIG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
const GH = "https://github.com/acme/app.git";
const REPO = { id: 4242, owner: "acme", name: "app" };
const DONE = "依頼の完了条件を満たした";
const VERIFIED = { passed: true, summary: "npm test が成功" };
const PULL = { ok: true, pull: null };
// 資格情報らしい値。応答や理由に出てはならない
const SECRET = "ghp_abcdefghij0123456789";
const TITLE = "件名 テスト";

/** 一時リポジトリ。origin を GitHub の形にする（判定と計画の照合に使う。通信はしない）。 */
const repoOf = ({ branch = "dev/foo", config = CONFIG, register = true } = {}) => {
  const r = mkRepoWithRemote({ branch, config, register });
  // 導入済みの形に近づける: 恒常的な分岐元（develop）がリモートにある（分岐元の commit を未 push と数えないため。16.3 で追加）
  gitOut(r.dir, "push", "-q", "origin", "main:refs/heads/develop");
  gitOut(r.dir, "remote", "set-url", "origin", GH);
  return r;
};

/** 応答を取り出す。Claude の PreToolUse は permissionDecision、PermissionRequest は decision.behavior。 */
const preOf = (host, command, cwd) => handleHook(host, "PreToolUse", hookInput(host, "PreToolUse", { cwd, command }))?.hookSpecificOutput?.permissionDecision ?? null;
const preReasonOf = (host, command, cwd) => handleHook(host, "PreToolUse", hookInput(host, "PreToolUse", { cwd, command }))?.hookSpecificOutput?.permissionDecisionReason ?? "";
const permOf = (host, command, cwd) => handleHook(host, "PermissionRequest", hookInput(host, "PermissionRequest", { cwd, command }))?.hookSpecificOutput?.decision?.behavior ?? null;
const bothOf = (command, cwd) => ({ claude: preOf("claude", command, cwd), codex: preOf("codex", command, cwd), codexPerm: permOf("codex", command, cwd) });
const mcpOf = (toolInput, cwd) => handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd, tool: "mcp__github__create_pull_request", toolInput }))?.hookSpecificOutput?.permissionDecision ?? null;

/** 公開の準備と計画まで済ませた作業を用意し、fn を呼ぶ。opts.blockPush なら計画前に push を禁止する。 */
const planned = (fn, opts = {}) => {
  const r = repoOf();
  try {
    const id = publish.startWork(r.dir, { sessionId: "s1" }).work.workId;
    const ready = publish.markReady(r.dir, id, { completion: DONE, verification: VERIFIED, repository: REPO });
    if (!ready.ok) throw new Error(`準備に失敗: ${ready.error?.code}`);
    if (opts.blockPush) publish.setRestrictions(r.dir, id, { noPush: true, noPr: false });
    const x = publish.issuePlan(r.dir, id, { repository: REPO, existing: PULL });
    return fn({ dir: r.dir, remote: r.remote, id, plan: x.plan, x });
  } finally {
    r.cleanup();
  }
};

export const runAgentHookChecks = async (eq) => {
  // ---- sync-base-branch 2.3 フックの出力（500 文字の上限内）に案内の 3 点が残る ----
  {
    const r = repoOf();
    gitOut(r.dir, "update-ref", "refs/remotes/origin/main", "main");
    gitOut(r.dir, "update-ref", "refs/remotes/origin/dev/bar", "dev/foo");
    gitOut(r.dir, "branch", "dev/bar");
    const guide = (host, cmd) => { const t = preReasonOf(host, cmd, r.dir); return [/`git pull --ff-only origin/.test(t), /PR/.test(t), /merge origin\/|素の git merge/.test(t)]; };
    gitOut(r.dir, "checkout", "-q", "main");
    gitOut(r.dir, "config", "pull.rebase", "true");
    const cases = [["main", "git pull --ff-only origin main"], ["main", "git pull origin main"], ["main", "git fetch origin dev/bar:dev/bar"]];
    const got = [];
    for (const host of ["claude", "codex"]) for (const [, cmd] of cases) got.push(guide(host, cmd));
    gitOut(r.dir, "checkout", "-q", "dev/foo");
    for (const host of ["claude", "codex"]) got.push(guide(host, "git pull origin main"));
    eq("sync-base-branch/2.3 フック出力に別の作業ツリーでの pull --ff-only・PR・merge origin/ の案内が残る（Claude・Codex）", got, Array(8).fill([true, true, true]));
    // 2.4 <元>:<先> の pull の拒否も、フック出力（500 文字）に理由と案内が残る
    gitOut(r.dir, "checkout", "-q", "dev/foo");
    const got24 = [];
    for (const host of ["claude", "codex"]) { const t = preReasonOf(host, "git pull origin dev/bar:main", r.dir); got24.push([/手元のブランチを書き換える pull は許可しません/.test(t), /`git pull origin` に取り込み元のブランチ名/.test(t), /pull --ff-only origin/.test(t)]); }
    eq("sync-base-branch/2.4 フック出力に <元>:<先> の pull の拒否理由と代わりの手順が残る（Claude・Codex）", got24, Array(2).fill([true, true, true]));
    r.cleanup();
  }

  // ---- sync-base-branch 4.2取り込みの 3 経路（Claude のフック・Codex のフック・brw guard）の同一判定と既存の規則の不変 ----
  {
    const r = repoOf();
    gitOut(r.dir, "update-ref", "refs/remotes/origin/main", "main");
    gitOut(r.dir, "update-ref", "refs/remotes/origin/dev/bar", "dev/foo");
    gitOut(r.dir, "branch", "dev/bar");
    gitOut(r.dir, "branch", "dev/other");
    const where = (branch) => gitOut(r.dir, "checkout", "-q", branch);
    const guardOf = (command) => { const g = spawnSync("node", [BRW, "guard", command], { cwd: r.dir, encoding: "utf8" }); return [g.status, g.stdout.trim()]; };
    /** 3 経路の結果。理由の文は Claude の PreToolUse・Codex の PreToolUse・Codex の PermissionRequest で同じ。 */
    const trio = (command) => {
      const cl = handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command }))?.hookSpecificOutput;
      const cx = handleHook("codex", "PreToolUse", hookInput("codex", "PreToolUse", { cwd: r.dir, command }))?.hookSpecificOutput;
      const px = handleHook("codex", "PermissionRequest", hookInput("codex", "PermissionRequest", { cwd: r.dir, command }))?.hookSpecificOutput?.decision;
      return { claude: cl?.permissionDecision ?? null, codex: cx?.permissionDecision ?? null, codexPerm: px?.behavior ?? null, claudeText: cl?.permissionDecisionReason ?? "", codexText: cx?.permissionDecisionReason ?? "", permText: px?.message ?? "" };
    };
    // [作業ブランチ, コマンド, Claude, Codex の PreToolUse, Codex の PermissionRequest, 拒否の code]
    const cases = [
      ["main", "git pull --ff-only origin main", "allow", null, "allow", null],
      ["main", "git pull origin main", "deny", "deny", "deny", "sync-ff-only-required"],
      ["main", "git pull --rebase origin main", "deny", "deny", "deny", "sync-not-fast-forward"],
      ["dev/foo", "git merge origin/main", "allow", null, "allow", null],
      ["dev/foo", "git pull --rebase origin main", "deny", "deny", "deny", "sync-rebase"],
      ["dev/foo", "git merge main", "deny", "deny", "deny", null],
      ["main", "git fetch origin main:main", "allow", null, "allow", null],
      ["main", "git fetch origin dev/bar:dev/bar", "deny", "deny", "deny", null],
    ];
    const rows = cases.map(([b, cmd, cl, cx, px, code]) => {
      where(b);
      const t = trio(cmd);
      const denial = denyOfCommand(cmd, r.dir);
      const same = t.claudeText === t.codexText && t.codexText === t.permText;
      // 拒否の案内は共通の render（3 行）。3 つの応答の文は、denyOfCommand が返す案内の全文と同じでなければならない
      const textOk = cl === "deny"
        ? same && t.claudeText === (denial?.reason ?? "\0") && (code === null || denial.code === code)
        : denial === null && t.codexText === "" && t.permText === "" && (cl === "allow") === (t.claudeText !== "");
      return [[t.claude, t.codex, t.codexPerm], textOk, [cl, cx, px]];
    });
    eq("sync-base-branch/5.1 取り込みの許可・拒否が Claude・Codex（PreToolUse・PermissionRequest）で一致し、拒否の理由と code が共通の判定（denyOfCommand）と同じ", rows.map((x) => x[0]), rows.map((x) => x[2]));
    eq("sync-base-branch/5.1 拒否の理由が 3 つの応答で同じ文で、共通の判定の理由・code と一致し、許可の理由は Claude にだけ付く", rows.map((x) => x[1]), Array(cases.length).fill(true));
    // 5.2（brw-core-slim 4.3 で改定）brw guard は取り込み・fetch も、フックと同じ判定（decide の結果）で止める。
    // 旧い仕様（取り込みを判定せず通す）は捨てた（設計 U3）。終了コードは、フックの deny・ask で 1、allow・pass で 0
    const guards = cases.map(([b, cmd]) => { where(b); return guardOf(cmd); });
    const hookCodes = cases.map(([b, cmd]) => { where(b); return trio(cmd).claude === "deny" ? 1 : 0; });
    eq("brw-core-slim/4.3 sync-base-branch/5.2 brw guard の終了コードは、同じ入力のフックの判定と一致する（取り込みの拒否も 1）", guards.map((g) => g[0]), hookCodes);
    where("dev/foo");
    eq("brw-core-slim/4.3 sync-base-branch/5.2 brw guard で git pull --rebase origin main が拒否される（終了コード 1）", guardOf("git pull --rebase origin main")[0], 1);
    eq("sync-base-branch/5.2 brw guard が作成・PR 作成の拒否を従来どおり終了コード 1 で返す", [guardOf("git switch -c dev/x")[0], guardOf("gh pr create --base dev/bar --head dev/foo --title t")[0]], [1, 1]);

    // 4.3 brw guard とフックの同値: 代表的な入力で、終了コードは同じ入力のフックの判定（deny・ask で 1、allow・pass で 0）と一致し、拒否・確認の案内はフックの理由と同じ文を含む
    where("dev/foo");
    const guardInputs = [
      "git push origin dev/foo", "git push origin HEAD:main", "git commit -m x", "git switch -c dev/x",
      "git checkout -b dev/x", "git pull --rebase origin main", "git fetch origin", "git merge main",
      "gh pr create --base develop --head dev/foo --title t", "gh pr merge 1", "git status", "git log --oneline",
      "env -C /other git switch -c dev/foo", "git -c core.x=1 --work-tree /x checkout -b dev/foo",
      "env -C /other git --work-tree /other switch -c dev/foo", "env -C /other git --git-dir /other/.git switch -c dev/foo",
      "sudo git --work-tree /x switch -c dev/foo", "git branch --list", "git checkout main -- file",
      "git worktree list", "git switch dev/foo", "git push --all", "git log --grep switch",
    ];
    const sameAsHook = guardInputs.map((command) => {
      const h = handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command }))?.hookSpecificOutput;
      const hookDecision = h?.permissionDecision ?? "pass";
      const hookText = h?.permissionDecisionReason ?? "";
      const g = spawnSync("node", [BRW, "guard", command], { cwd: r.dir, encoding: "utf8" });
      const stops = hookDecision === "deny" || hookDecision === "ask";
      const exitOk = g.status === (stops ? 1 : 0);
      // 止める入力は、フックの理由（案内の全文）を guard も表示する。許可の表示は [allow] で始まる
      const textOk = stops ? g.stdout.includes(hookText) : g.stdout.trim().startsWith("[allow]");
      return exitOk && textOk;
    });
    eq("brw-core-slim/4.3 同じ入力で brw guard とフックの判定（終了コードと案内の文）が一致する", sameAsHook, Array(guardInputs.length).fill(true));

    // 4.6 フックと guard の同値: 同じ操作と同じ宣言で、判定（verdict）・code・理由・案内と終了コードが一致する。
    // guard もフックの応答も code を出さないため、code は両経路が使う decide の結果で完全一致を確かめる（guard の本文は decide の理由と照合する）。
    {
      where("dev/foo");
      const guardRun = (command, cwd) => spawnSync("node", [BRW, "guard", command], { cwd, encoding: "utf8" });
      const claudePre = (command, cwd) => handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd, command }))?.hookSpecificOutput ?? null;
      // 同じ入力で、判定（verdict）とフックの応答・guard の出力を 1 組ずつ並べて比べる。ask・deny は案内の全文まで一致、allow・pass は固定の [allow] と応答なし
      const sameOf = (command, cwd) => {
        const verdict = decideHookOf("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd, command })).verdict;
        const h = claudePre(command, cwd);
        const g = guardRun(command, cwd);
        if (verdict === "deny" || verdict === "ask") return h?.permissionDecision === verdict && g.status === 1 && g.stdout === `[${verdict}] ${h.permissionDecisionReason}\n`;
        if (verdict === "allow") return h?.permissionDecision === "allow" && g.status === 0 && g.stdout === "[allow] \n";
        return h === null && g.status === 0 && g.stdout === "[allow] \n";
      };
      const cases = [
        ["git update-ref refs/heads/dev/foo HEAD~1", "ask"],
        ["git push origin HEAD:main", "deny"],
        ["gh pr merge 1", "deny"],
        ["git switch -c dev/x", "deny"],
        ["git push --all", "deny"],
        ["git push origin dev/foo", "allow"],
        ["git commit -m x", "allow"],
        ["git status", "pass"],
        ["git fetch origin", "pass"],
      ];
      eq("brw-core-slim/4.6 宣言のあるリポジトリで、ask・deny・allow・pass の判定が、フックの応答と guard の出力（文・終了コード）で一致する", cases.map(([c]) => sameOf(c, r.dir)), cases.map(() => true));
      eq("brw-core-slim/4.6 判定の verdict が想定どおりである（比較の前提）", cases.map(([c]) => decideHookOf("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: c })).verdict), cases.map(([, v]) => v));

      // code・verdict・理由・案内を、Claude の PreToolUse・Codex の PreToolUse・Codex の PermissionRequest の decide の結果で完全一致させ、期待する code の値も固定する
      const DECIDE_CASES = [
        ["git update-ref refs/heads/dev/foo HEAD~1", "ask", "ref-moving"],
        ["git push origin HEAD:main", "deny", "direct-update"],
        ["gh pr merge 1", "deny", "github-merge"],
        ["git switch -c dev/x", "deny", "gate-start-unsupported"],
        ["git push --all", "deny", "unresolved"],
        ["git push origin dev/foo", "allow", "push-development"],
        ["git commit -m x", "allow", "commit-development"],
        ["git status", "pass", ""],
        ["git fetch origin", "pass", ""],
      ];
      const dOf = (host, event, command, cwd) => decideHookOf(host, event, hookInput(host, event, { cwd, command }));
      const pickOf = (d) => JSON.stringify({ verdict: d.verdict, code: d.code ?? "", reason: d.reason ?? "", guidance: d.guidance ?? null });
      eq("brw-core-slim/4.6 code・verdict・理由・案内が、Claude の PreToolUse・Codex の PreToolUse・Codex の PermissionRequest の decide の結果で完全一致し、code は期待値（ref-moving など）になる", DECIDE_CASES.map(([c]) => {
        const cl = pickOf(dOf("claude", "PreToolUse", c, r.dir));
        return { same: cl === pickOf(dOf("codex", "PreToolUse", c, r.dir)) && cl === pickOf(dOf("codex", "PermissionRequest", c, r.dir)), code: JSON.parse(cl).code };
      }), DECIDE_CASES.map(([, , code]) => ({ same: true, code })));

      // guard の本文（[verdict] の接頭辞を除く）は、同じ decide の結果の理由（reason）と一致する。guard は code を出さない（code は上の比較で確かめる）
      eq("brw-core-slim/4.6 guard の本文（[verdict] を除く）は decide の結果の理由と一致する（ask・deny の全件）", DECIDE_CASES.filter(([, v]) => v === "ask" || v === "deny").map(([c, v]) => guardRun(c, r.dir).stdout === `[${v}] ${dOf("claude", "PreToolUse", c, r.dir).reason}\n`), DECIDE_CASES.filter(([, v]) => v === "ask" || v === "deny").map(() => true));

      // allow の理由の契約（依頼元の決定）: フックの allow は理由を返し、guard の allow は互換のため固定形 [allow] を出す。
      // 要件 2.2 の理由の一致は deny・ask に適用し、allow の guard は互換のため固定形（4.3 の決定）。理由は同じ decide の allow の結果から来る。
      {
        const ad = dOf("claude", "PreToolUse", "git push origin dev/foo", r.dir);
        const ah = claudePre("git push origin dev/foo", r.dir);
        const ag = guardRun("git push origin dev/foo", r.dir);
        eq("brw-core-slim/4.6 allow の契約: フックの allow は decide の理由を返し（空でない）、guard の allow は固定形 [allow] の 1 行（終了コード 0）。どちらも同じ decide の allow の結果から来る", [ad.verdict, ah?.permissionDecision, ah?.permissionDecisionReason === `[branch-release-workflow] ${ad.reason}`, ah?.permissionDecisionReason.length > 0, ag.status, ag.stdout], ["allow", "allow", true, true, 0, "[allow] \n"]);
      }

      // 宣言の無いリポジトリ: 判定は pass。フックは応答を返さず、guard は [allow] と終了コード 0
      const plainRepo = mkRepoWithRemote({ branch: "dev/foo", config: null, register: false });
      try {
        eq("brw-core-slim/4.6 宣言の無いリポジトリは pass で、フックは応答せず guard は [allow]・終了コード 0 を返す", ["git push origin dev/foo", "git commit -m x"].map((c) => sameOf(c, plainRepo.dir)), [true, true]);
        eq("brw-core-slim/4.6 宣言の無いリポジトリの code・理由・案内は、3 経路の decide の結果で完全一致し、pass（code は空）になる", ["git push origin dev/foo", "git commit -m x"].map((c) => {
          const cl = pickOf(dOf("claude", "PreToolUse", c, plainRepo.dir));
          return cl === pickOf(dOf("codex", "PreToolUse", c, plainRepo.dir)) && cl === pickOf(dOf("codex", "PermissionRequest", c, plainRepo.dir)) && JSON.parse(cl).verdict === "pass" && JSON.parse(cl).code === "";
        }), [true, true]);
      } finally {
        plainRepo.cleanup();
      }

      // 不明な cwd: フックは deny（unresolved）。guard は作業ディレクトリを自分の cwd から取るため、存在しない cwd では起動できない（比較の対象外）
      const missing = "/nonexistent/brw-core-slim-4-6";
      const missingHook = claudePre("git push origin dev/foo", missing);
      eq("brw-core-slim/4.6 不明な cwd はフックが deny（unresolved の案内）を返す。guard は存在しない cwd では起動できない（spawn の失敗）", [missingHook?.permissionDecision, missingHook?.permissionDecisionReason?.includes("確定できず"), guardRun("git push origin dev/foo", missing).error !== undefined], ["deny", true, true]);

      // Codex 経路と guard の終了コード: deny は PreToolUse で拒否・PermissionRequest で拒否、ask は両方返さず guard は 1、allow は PermissionRequest だけ許可・guard は 0、pass は返さず guard は 0
      const codexRow = (command) => {
        const pre = handleHook("codex", "PreToolUse", hookInput("codex", "PreToolUse", { cwd: r.dir, command }))?.hookSpecificOutput?.permissionDecision ?? null;
        const perm = handleHook("codex", "PermissionRequest", hookInput("codex", "PermissionRequest", { cwd: r.dir, command }))?.hookSpecificOutput?.decision?.behavior ?? null;
        return [guardRun(command, r.dir).status, pre, perm];
      };
      eq("brw-core-slim/4.6 Codex 経路（PreToolUse・PermissionRequest）と guard の終了コードの対応: deny→[1,deny,deny]、ask→[1,null,null]、allow→[0,null,allow]、pass→[0,null,null]", [
        codexRow("git push origin HEAD:main"),
        codexRow("git update-ref refs/heads/dev/foo HEAD~1"),
        codexRow("git push origin dev/foo"),
        codexRow("git status"),
      ], [
        [1, "deny", "deny"],
        [1, null, null],
        [0, null, "allow"],
        [0, null, null],
      ]);
    }

    // 6.x 既存の規則の不変
    where("dev/foo");
    eq("sync-base-branch/6.1 保護ブランチへの commit・push と GitHub 上のマージの拒否は変わらない（取り込みの許可と併存）", (() => {
      const out = [];
      where("main");
      out.push(preOf("claude", "git commit -m x", r.dir), preOf("claude", "git push origin main", r.dir), preOf("claude", "gh pr merge 5", r.dir));
      where("dev/foo");
      out.push(preOf("claude", "git push origin HEAD:main", r.dir), preOf("claude", "gh pr merge 5 --auto", r.dir), preOf("codex", "git push origin main", r.dir));
      return out;
    })(), ["deny", "deny", "deny", "deny", "deny", "deny"]);
    eq("sync-base-branch/6.2 開発ブランチ間のマージ git merge dev/other の扱い（ローカルマージとして許可、Codex は PermissionRequest だけ許可）は変わらない", bothOf("git merge dev/other", r.dir), { claude: "allow", codex: null, codexPerm: "allow" });
    eq("sync-base-branch/6.3 追跡ブランチだけを更新する fetch は判定に回さず通す（応答なし。Claude・Codex）", ["git fetch origin", "git fetch origin main", "git fetch origin main:refs/remotes/origin/main"].map((c) => bothOf(c, r.dir)), Array(3).fill({ claude: null, codex: null, codexPerm: null }));
    r.cleanup();

    // 5.3 BRW を導入していないリポジトリでは取り込みを通す（拒否も確認省略もしない）
    const plain = repoOf({ config: null });
    gitOut(plain.dir, "update-ref", "refs/remotes/origin/main", "main");
    const plainOut = ["git pull origin main", "git pull --rebase origin main", "git merge main", "git merge origin/main", "git fetch origin main:main", "git fetch origin dev/bar:dev/bar"].map((c) => bothOf(c, plain.dir));
    eq("sync-base-branch/5.3 BRW を導入していないリポジトリでは取り込み・fetch が通る（Claude・Codex とも応答なし）", plainOut, Array(6).fill({ claude: null, codex: null, codexPerm: null }));
    eq("sync-base-branch/5.3 BRW 未導入では brw guard も取り込みを止めない", ["git pull --rebase origin main", "git merge main"].map((c) => spawnSync("node", [BRW, "guard", c], { cwd: plain.dir, encoding: "utf8" }).status), [0, 0]);
    plain.cleanup();
  }

  // ---- 応答の形（両ホストの契約） ----
  {
    const r = repoOf();
    const deny = handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: "git push origin main" }));
    eq("enforcement/6.1 Claude の拒否は PreToolUse の permissionDecision と理由を返す", [deny?.hookSpecificOutput?.hookEventName, deny?.hookSpecificOutput?.permissionDecision, deny?.hookSpecificOutput?.permissionDecisionReason?.startsWith("[branch-release-workflow] ")], ["PreToolUse", "deny", true]);
    const codexDeny = handleHook("codex", "PreToolUse", hookInput("codex", "PreToolUse", { cwd: r.dir, command: "git push origin main" }));
    eq("enforcement/6.1 Codex の PreToolUse は拒否を明示的に返す", [codexDeny?.hookSpecificOutput?.hookEventName, codexDeny?.hookSpecificOutput?.permissionDecision], ["PreToolUse", "deny"]);
    const codexPermDeny = handleHook("codex", "PermissionRequest", hookInput("codex", "PermissionRequest", { cwd: r.dir, command: "git push origin main" }));
    eq("enforcement/6.1 Codex の PermissionRequest の拒否は decision.behavior と message を返す", [codexPermDeny?.hookSpecificOutput?.hookEventName, codexPermDeny?.hookSpecificOutput?.decision?.behavior, typeof codexPermDeny?.hookSpecificOutput?.decision?.message], ["PermissionRequest", "deny", "string"]);
    const allow = handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: "git push origin dev/foo" }));
    eq("enforcement/6.1 Claude は確認省略を PreToolUse の allow で返す", allow?.hookSpecificOutput?.permissionDecision, "allow");
    eq("enforcement/6.1 Codex の PreToolUse は確認省略を返さない（PermissionRequest だけが許可を返す）", [bothOf("git push origin dev/foo", r.dir).codex, bothOf("git push origin dev/foo", r.dir).codexPerm], [null, "allow"]);
    const codexPermAllow = handleHook("codex", "PermissionRequest", hookInput("codex", "PermissionRequest", { cwd: r.dir, command: "git push origin dev/foo" }));
    eq("enforcement/6.1 Codex の PermissionRequest の許可は decision.behavior allow だけを返す", codexPermAllow?.hookSpecificOutput, { hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
    // 変換表（C3）を 1 か所で固定する: 同じ判定（decide の結果）から、入口・イベントごとの応答の形が表どおりに出る。
    // 行は [Claude PreToolUse, Codex PreToolUse, Codex PermissionRequest] の順。ask は Codex に返さない（null）。
    {
      const shapeOf = (host, event, command) => {
        const d = decideHookOf(host, event, hookInput(host, event, { cwd: r.dir, command }));
        const h = agentModule?.responseOf?.(host, event, d)?.hookSpecificOutput ?? null;
        return [d?.verdict ?? null, h === null ? null : (h.permissionDecision ?? h.decision?.behavior ?? null)];
      };
      const rowOf = (command) => {
        const [cv, cs] = shapeOf("claude", "PreToolUse", command);
        const [pv, ps] = shapeOf("codex", "PreToolUse", command);
        const [qv, qs] = shapeOf("codex", "PermissionRequest", command);
        return [cv, pv, qv, cs, ps, qs];
      };
      eq("brw-core-slim/4.2 変換表: deny は両入口で拒否、ask は Claude だけが返し Codex は返さない、allow は Claude の PreToolUse と Codex の PermissionRequest だけが許可、pass は返さない", [
        rowOf("git push origin main"),
        rowOf("git update-ref refs/heads/dev/foo HEAD~1"),
        rowOf("git push origin dev/foo"),
        rowOf("git status"),
      ], [
        ["deny", "deny", "deny", "deny", "deny", "deny"],
        ["ask", "ask", "ask", "ask", null, null],
        ["allow", "allow", "allow", "allow", null, "allow"],
        ["pass", "pass", "pass", null, null, null],
      ]);
    }
    eq("enforcement/6.1 通常の承認に任せる操作は応答を返さない（Claude・Codex とも）", (() => {
      const cmd = "git push --force origin dev/foo";
      return [preOf("claude", cmd, r.dir), preOf("codex", cmd, r.dir), permOf("codex", cmd, r.dir)];
    })(), [null, null, null]);
    eq("enforcement/6.1 PostToolUse と Stop は本作業（6.2）の対象で、この応答は返さない", [handleHook("claude", "PostToolUse", hookInput("claude", "PostToolUse", { cwd: r.dir, command: "git push origin main" })), handleHook("codex", "Stop", hookInput("codex", "Stop", { cwd: r.dir }))], [null, null]);
    r.cleanup();
  }

  // ---- 通常 push・保護対象への PR 作成の確認省略 ----
  {
    const r = repoOf();
    eq("enforcement/6.1 開発ブランチへの通常 push は確認省略の対象（両ホスト）", bothOf("git push origin dev/foo", r.dir), { claude: "allow", codex: null, codexPerm: "allow" });
    eq("brw-pr-handoff/1.1 開発ブランチから保護対象への直接の PR 作成も、確認省略せず拒否して brw pr を案内する", [bothOf("gh pr create --base main --head dev/foo --title t --body b", r.dir).claude, preReasonOf("claude", "gh pr create --base main --head dev/foo --title t --body b", r.dir).includes("brw pr")], ["deny", true]);
    eq("enforcement/6.1 確認省略の応答に PR の本文・タイトルや資格情報を含めない", (() => {
      const text = JSON.stringify(handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: `gh pr create --base main --head dev/foo --title "${SECRET}" --body b` })));
      return [text.includes(SECRET), text.includes("--body")];
    })(), [false, false]);
    eq("enforcement/6.1 強制 push・削除・タグは確認省略しない", ["git push -f origin dev/foo", "git push origin :dev/foo", "git push --tags origin dev/foo"].map((c) => bothOf(c, r.dir).claude), [null, null, null]);
    // 複合した命令・認識外のコマンドが混ざる場合は確認省略しない（拒否ではない）
    eq("enforcement/6.1 認識外のコマンドや複合した命令が混ざると確認省略しない（拒否は許す）", ["git push origin dev/foo && ls", "git push origin dev/foo; rm -rf x", "git push origin dev/foo | cat", "ls && git push origin dev/foo", "git push origin dev/foo $(echo x)", "git push origin dev/foo > out.txt"].map((c) => preOf("claude", c, r.dir) !== "allow"), Array(6).fill(true));
    eq("enforcement/6.1 cd と git -C だけの複合は、どちらも通常 push として扱える", [preOf("claude", `cd ${r.dir} && git push origin dev/foo`, r.dir), preOf("claude", `git -C ${r.dir} push origin dev/foo`, r.dir)], ["allow", "allow"]);
    eq("enforcement/6.1 作業ディレクトリが不明な git 操作は理由付きで拒否する", [preOf("claude", "git push origin dev/foo", undefined), preOf("claude", "ls -la", undefined)], ["deny", null]);
    eq("enforcement/6.1 送り先が確定できない push は拒否する", ["git push origin dev/*", "git push --all", `git push https://x:${SECRET}@example.com/a/b.git dev/foo`].map((c) => preOf("claude", c, r.dir)), ["deny", "deny", "deny"]);
    const leaked = handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: `git push https://x:${SECRET}@example.com/a/b.git dev/foo` }));
    eq("enforcement/6.1 拒否の理由に URL の資格情報を含めない", JSON.stringify(leaked).includes(SECRET), false);
    r.cleanup();
  }

  // ---- git add・commit・push の複合（brw-enforcement 15.4） ----
  {
    const r = repoOf();
    const d = r.dir;
    const heredocCommit = "git commit -m \"$(cat <<'EOF'\nfix\nEOF\n)\"";
    // 正例: 変更を伴う操作がすべて確認省略の対象なら、Claude の PreToolUse と Codex の PermissionRequest が許可を返す
    const allowCases = [
      "git add a b && git commit -m x",
      "git add -A && git commit -m x && git push origin dev/foo",
      `cd ${d} && git add . && git commit -m "a && b"`,
      `git add -- a.txt && ${heredocCommit}`,
      `git add a && ${heredocCommit} && git push origin dev/foo`,
    ];
    eq("brw-enforcement/15.4 git add・commit・push だけの && 連結は、Claude の PreToolUse と Codex の PermissionRequest が確認を省略する", allowCases.map((c) => ({ claude: preOf("claude", c, d), codexPerm: permOf("codex", c, d) })), Array(allowCases.length).fill({ claude: "allow", codexPerm: "allow" }));
    eq("brw-enforcement/15.4 Codex の PreToolUse は複合の確認省略を返さない（PermissionRequest だけが許可を返す）", allowCases.map((c) => preOf("codex", c, d)), Array(allowCases.length).fill(null));
    // 負例: 確認省略せず通常の承認に任せる（応答なし）
    const passCases = [
      "git add -f x && git commit -m x",
      "git add --force x && git commit -m x",
      "git add -i && git commit -m x",
      "git add -p && git commit -m x",
      "git add x | tee",
      "git add x; git commit -m x",
      "git add x && git commit -m x > out",
      "git add x && echo y",
      "git add $X && git commit -m x",
      "git add x && git commit --amend -m x",
      "git add x && git commit -m x || true",
      "git add x && git commit -m x &",
      "git add *.js && git commit -m x",
      "git add ~/x && git commit -m x",
      "git add :/ && git commit -m x",
      "git add -Av && git commit -m x",
      "git add && git commit -m x",
      "git -C . add x && git commit -m x",
      "git add x && (git commit -m x)",
      `git add x && git commit -m "$(cat <<'EOF'\nfix\nEOF\n)" -m "$(date)"`,
      "git add x && git commit -m x && git status",
    ];
    eq("brw-enforcement/15.4 複合の形が確認省略の条件から外れる場合は、どのホストも応答しない（通常の承認に任せる）", passCases.map((c) => ({ claude: preOf("claude", c, d), codex: preOf("codex", c, d), codexPerm: permOf("codex", c, d) })), Array(passCases.length).fill({ claude: null, codex: null, codexPerm: null }));
    // 保護ブランチへの push を含む複合は、確認省略せず拒否のまま（evaluateAll の deny が先に効く）
    eq("brw-enforcement/15.4 保護ブランチへの push を含む複合は拒否のまま", ["git add x && git push origin main", "git add x && git commit -m x && git push origin main"].map((c) => preOf("claude", c, d)), ["deny", "deny"]);
    // 単体の操作は従来どおり
    eq("brw-enforcement/15.4 単体の push・commit の結果は変わらない", [bothOf("git push origin dev/foo", d), bothOf("git commit -m x", d)].map((b) => [b.claude, b.codexPerm]), [["allow", "allow"], ["allow", "allow"]]);
    eq("brw-enforcement/15.4 push どうし・commit どうしの複合は、すべてが対象なら許可する", ["git push origin dev/foo && git push origin dev/foo", "git commit -m x && git commit -m y"].map((c) => preOf("claude", c, d)), ["allow", "allow"]);
    eq("brw-enforcement/15.4 一つでも通常形でない commit を含む複合は確認を省略しない", ["git commit -m x && git commit --amend -m y", "git push origin dev/foo && git commit --amend -m y"].map((c) => preOf("claude", c, d)), [null, null]);
    r.cleanup();
  }

  // ---- 拒否（保護・分岐元・宣言外への直接操作） ----
  {
    const r = repoOf();
    eq("enforcement/6.1 保護対象への直接 push と開発間でない merge は拒否する", ["git push origin HEAD:main", "git merge main"].map((c) => preOf("claude", c, r.dir)), ["deny", "deny"]);
    eq("enforcement/6.1 開発ブランチへの PR 作成（開発間）は拒否する", preOf("claude", "gh pr create --base dev/other --head dev/foo --title t --body b", r.dir), "deny");
    eq("enforcement/6.1 GitHub 上のマージと自動マージ予約は拒否する", ["gh pr merge 5", "gh pr merge 5 --auto --squash"].map((c) => preOf("claude", c, r.dir)), ["deny", "deny"]);
    eq("brw-pr-handoff/1.1 MCP の PR 作成は、保護対象への作成も開発間の作成も拒否する", [mcpOf({ owner: "acme", repo: "app", title: "t", head: "dev/foo", base: "main" }, r.dir), mcpOf({ owner: "acme", repo: "app", title: "t", head: "dev/foo", base: "dev/other" }, r.dir)], ["deny", "deny"]);
    eq("enforcement/6.1 MCP の必須入力が欠ける PR 作成は拒否する", mcpOf({ owner: "acme", title: "t", head: "dev/foo", base: "main" }, r.dir), "deny");
    r.cleanup();
  }

  // ---- 18.4 エージェントの直接のマージを拒否し、brw pr-merge を案内する ----
  {
    const r = repoOf();
    const mergeCmds = ["gh pr merge 5", "gh pr merge 5 --squash --auto", "gh api -X PUT repos/acme/app/pulls/5/merge", "gh api graphql -f query='mutation { enablePullRequestAutoMerge(input:{pullRequestId:\"X\"}) { clientMutationId } }'"];
    const mcpMerge = hookInput("claude", "PreToolUse", { cwd: r.dir, tool: "mcp__github__merge_pull_request", toolInput: { owner: "acme", repo: "app", pullNumber: 5 } });
    const decs = [...mergeCmds.map((c) => decideHookOf("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: c }))), decideHookOf("claude", "PreToolUse", mcpMerge)];
    eq("brw-enforcement/18.4 GitHub 側のマージ（gh・API・自動マージ予約・MCP）は取り込み先によらず拒否し、案内に brw pr-merge <番号> を含む", decs.map((x) => [x.verdict, x.reason.includes("brw pr-merge <番号>"), x.reason.includes("別の端末"), x.reason.includes("GitHub 上でマージ")]), Array(5).fill(["deny", true, true, true]));
    eq("brw-enforcement/18.4 拒否の理由と案内の連結は 500 文字以内", decs.map((x) => x.reason.length <= 500), Array(5).fill(true));
    eq("brw-enforcement/18.4 Codex の PreToolUse・PermissionRequest も GitHub のマージを拒否する", ["gh pr merge 5", "gh api -X PUT repos/acme/app/pulls/5/merge"].map((c) => [preOf("codex", c, r.dir), permOf("codex", c, r.dir)]), [["deny", "deny"], ["deny", "deny"]]);
    r.cleanup();
  }

  // ---- 18.4 長いインストール先のパスでも、案内の重要な部分が 500 字の切り詰めで欠けない（パスは末尾） ----
  {
    const LONG_RUN = `node '/${"x".repeat(290)}/scripts/brw.mjs'`;
    const keyOf = (text) => { const t = text.slice(0, 500); return [t.includes("brw pr-merge <番号>"), t.includes("別の端末"), t.includes("GitHub 上でマージ")]; };
    eq("brw-enforcement/18.4 300 字のパスでも、GitHub マージの案内は 500 字で切っても brw pr-merge・別の端末・GitHub 上が残る", keyOf(`エージェントによる GitHub 上のマージは行えません。 ${mergeAlternative(LONG_RUN)}`), [true, true, true]);
    eq("brw-enforcement/18.4 300 字のパスでも、pr-merge-by-agent の理由は 500 字で切っても brw pr-merge・別の端末・GitHub 上が残る", keyOf(prMergeReasonOf(LONG_RUN)), [true, true, true]);
    eq("brw-enforcement/18.4 実行する形（パス）は案内の末尾に置く", [mergeAlternative(LONG_RUN).endsWith(`（実行する形: ${LONG_RUN} pr-merge <番号>）`), prMergeReasonOf(LONG_RUN).endsWith(`（実行する形: ${LONG_RUN} pr-merge <番号>）`)], [true, true]);
  }

  // ---- 18.4 信頼済みの brw pr-merge の呼び出しを、実行前に拒否する（利用者の端末でだけ実行するため） ----
  {
    const r = repoOf();
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const link = join(r.dir, "brw-link.mjs");
    symlinkSync(BRW, link);
    // 拒否される形（連結・cd・相対パス・代入・ラッパー・node のオプション・シェルの中身・シンボリックリンク）
    const denied = [
      `node ${BRW} pr-merge 5`,
      `node ${BRW} pr-merge`,
      `node ${BRW} pr-merge 5 && echo x`,
      `node ${BRW} pr-merge 5; echo x`,
      `node ${BRW} pr-merge 5 | cat`,
      `echo start; node ${BRW} pr-merge 5`,
      `cd ${r.dir} && node ${BRW} pr-merge 5`,
      `(cd ${root} && node scripts/brw.mjs pr-merge 5)`,
      `cd ${root} && node scripts/brw.mjs pr-merge 5`,
      `FOO=1 node ${BRW} pr-merge 5`,
      `FOO=$X node ${BRW} pr-merge 5`,
      `env node ${BRW} pr-merge 5`,
      `env -i FOO=1 node ${BRW} pr-merge 5`,
      `env -C ${root} node scripts/brw.mjs pr-merge 5`,
      `timeout 10 node ${BRW} pr-merge 5`,
      `node --no-warnings ${BRW} pr-merge 5`,
      `node --no-warnings --enable-source-maps ${BRW} pr-merge`,
      `bash -c "node ${BRW} pr-merge 5"`,
      `sh -c 'node ${BRW} pr-merge 5'`,
      `eval "node ${BRW} pr-merge 5"`,
      `echo "$(node ${BRW} pr-merge 5)"`,
      `echo \`node ${BRW} pr-merge 5\``,
      `bash <<'EOF'\nnode ${BRW} pr-merge 5\nEOF`,
      `sh -s <<EOF\nnode ${BRW} pr-merge 5\nEOF`,
      `cat <<'EOF' | bash\nnode ${BRW} pr-merge 5\nEOF`,
      `cat <<EOF\n$(node ${BRW} pr-merge 5)\nEOF`,
      `cat <<EOF\n\`node ${BRW} pr-merge 5\`\nEOF`,
      `cat <<EOF\n$(echo "$(node ${BRW} pr-merge 5)")\nEOF`,
      `bash -lc 'node ${BRW} pr-merge 5'`,
      `bash -e -c 'node ${BRW} pr-merge 5'`,
      `bash --norc -c 'node ${BRW} pr-merge 5'`,
      `node ${link} pr-merge 5`,
    ];
    eq("brw-enforcement/18.4 信頼済みの brw pr-merge は、連結・cd・相対パス・代入・ラッパー・node のオプション・シェルの中身・シンボリックリンク経由でも Claude の PreToolUse で拒否する", denied.map((c) => preOf("claude", c, r.dir)), Array(denied.length).fill("deny"));
    eq("brw-enforcement/18.4 同じ形を Codex の PreToolUse と PermissionRequest でも拒否する（Claude と同じ結果）", denied.map((c) => [preOf("codex", c, r.dir), permOf("codex", c, r.dir)]), denied.map(() => ["deny", "deny"]));
    eq("brw-enforcement/18.4 拒否の code は pr-merge-by-agent で、理由は利用者の端末での実行と brw pr-merge を示す", (() => {
      const x = decideHookOf("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: `node ${BRW} pr-merge 5 && echo x` }));
      return [x.code, x.reason.includes("利用者"), x.reason.includes("brw pr-merge"), x.reason.length <= 500];
    })(), ["pr-merge-by-agent", true, true, true]);
    // 拒否されない形（文字列の中・別の語・別のスクリプト・別のサブコマンド）
    const through = [
      `echo "hello; node ${BRW} pr-merge 5; bye"`,
      `git commit -m 'message; node ${BRW} pr-merge 5; done'`,
      `grep pr-merge ${BRW}`,
      `echo node ${BRW} pr-merge 5`,
      `node ${BRW} pr-merged`,
      `node ${BRW} pr 5`,
      `node ${BRW} pr --template`,
      `node ./other.mjs pr-merge 5`,
      `cat <<'EOF'\nnode ${BRW} pr-merge 5\nEOF`,
      `git commit -F - <<'EOF'\nnode ${BRW} pr-merge 5\nEOF`,
      `cat > notes.md <<'EOF'\nnode ${BRW} pr-merge 5\nEOF`,
      `tee notes.txt <<EOF\nnode ${BRW} pr-merge 5\nEOF`,
      `cat <<'EOF'\n$(node ${BRW} pr-merge 5)\nEOF`,
      `cat <<EOF\nnode ${BRW} pr-merge 5\nEOF`,
      `bash script.sh -c 'node ${BRW} pr-merge 5'`,
      `node /tmp/nonexistent-brw/scripts/brw.mjs pr-merge 5`,
    ];
    eq("brw-enforcement/18.4 文字列の中・別の語・別のサブコマンド・信頼できないスクリプトは pr-merge-by-agent にしない（Claude）", through.map((c) => decideHookOf("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: r.dir, command: c })).code !== "pr-merge-by-agent"), through.map(() => true));
    eq("brw-enforcement/18.4 同じ形は Codex の PreToolUse でも拒否の応答にならない", through.map((c) => preOf("codex", c, r.dir) !== "deny"), through.map(() => true));
    r.cleanup();
  }

  // ---- 参照を動かす操作（2.3 申し送り (c)）は確認に倒す ----
  {
    const r = repoOf();
    eq("enforcement/6.1 参照を動かす操作は確認を求める（Claude は ask、Codex は PreToolUse で返さない）", ["git update-ref refs/heads/dev/foo HEAD~1", "git branch -D dev/other", "git reset --hard HEAD~1", "git symbolic-ref HEAD refs/heads/main", "git tag v9"].map((c) => [preOf("claude", c, r.dir), preOf("codex", c, r.dir)]), Array(5).fill(["ask", null]));
    eq("enforcement/6.1 参照を動かさない照会は確認を求めない", ["git branch --show-current", "git tag -l", "git status", "git log --oneline"].map((c) => preOf("claude", c, r.dir)), [null, null, null, null]);
    r.cleanup();
  }

  // ---- 導入の範囲 ----
  {
    const plain = repoOf({ config: null });
    eq("enforcement/6.1 BRW を導入していないリポジトリの操作は通す", ["git push origin main", "git merge main"].map((c) => preOf("claude", c, plain.dir)), [null, null]);
    plain.cleanup();
    const unreg = repoOf({ register: false });
    eq("enforcement/6.1 未登録の宣言では確認を省略しない（拒否もしない）", bothOf("git push origin dev/foo", unreg.dir), { claude: null, codex: null, codexPerm: null });
    unreg.cleanup();
    eq("enforcement/6.1 対応しない種類の入力は応答を返さない", [handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: "/tmp", tool: "Write", toolInput: { file_path: "/tmp/x" } })), handleHook("codex", "PreToolUse", hookInput("codex", "PreToolUse", { raw: "{oops" })), handleHook("claude", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: "/tmp", omit: ["tool_input"] })), handleHook("gemini", "PreToolUse", hookInput("claude", "PreToolUse", { cwd: "/tmp", command: "git push" }))], [null, null, null, null]);
  }

  // ---- 旧 brw publish は確認省略の対象ではない。現行の承認口は brw pr --confirmed ----
  planned(({ dir, id, plan, x }) => {
    eq("brw-core-slim/10.1 公開計画は作成でき、旧 brw publish は確認を省略しない", [x.ok, preOf("claude", `node ${BRW} publish --work ${id} --plan ${plan.planId} --title \"${TITLE}\"`, dir)], [true, null]);
  });

  // ---- brw-pr-handoff 6.1: 信頼済みの brw pr だけが確認省略の対象 ----
  planned(({ dir, id }) => {
      const pr = (extra = "") => `node ${BRW} pr --title "${TITLE}" --completion "完了した" --verification "確認した" ${extra}`.trim();
      const bodyDir = join(dir, ".worktree", ".brw");
      mkdirSync(bodyDir, { recursive: true });
      writeFileSync(join(bodyDir, "dev-foo.md"), "本文\n");
      writeFileSync(join(dir, "outside.md"), "別の場所\n");
      eq("brw-pr-handoff/6.1 信頼済みの brw pr は、宣言が push と PR の確認省略を有効にしているとき確認を省略する（Claude）", preOf("claude", pr(), dir), "allow");
      eq("brw-pr-handoff/6.1 本文置き場の絶対パスの --body-file も許可する", preOf("claude", pr(`--body-file ${join(bodyDir, "dev-foo.md")}`), dir), "allow");
      eq("brw-pr-handoff/6.1 本文置き場の外の絶対パス・.. を含むパスの --body-file は確認を省略しない", [
        preOf("claude", pr(`--body-file ${join(dir, "outside.md")}`), dir), preOf("claude", pr(`--body-file ${join(bodyDir, "..", "..", "..", "outside.md")}`), dir),
      ], [null, null]);
      eq("brw-pr-handoff/6.1 --confirmed・未知のオプション・値の欠落・重複は確認を省略しない（通常の承認に任せる）", [
        preOf("claude", pr("--confirmed"), dir), preOf("claude", pr("--bogus x"), dir), preOf("claude", pr("--title"), dir), preOf("claude", pr(`--title "二つ目"`), dir),
        preOf("claude", `node ${BRW} pr --title --confirmed --completion c --verification v`, dir), preOf("claude", `node ${BRW} pr --title --unknown --completion c --verification v`, dir),
      ], [null, null, null, null, null, null]);
      eq("brw-pr-handoff/6.1 信頼できない BRW のパスの pr は確認を省略しない", preOf("claude", `node /tmp/nonexistent-brw/scripts/brw.mjs pr --title "${TITLE}" --completion c --verification v`, dir), null);
      eq("brw-pr-handoff/6.1 Codex は PreToolUse では応答せず、PermissionRequest でだけ許可する", [preOf("codex", pr(), dir), permOf("codex", pr(), dir)], [null, "allow"]);
      eq("brw-pr-handoff/6.1 他の連結コマンドを含む brw pr は確認を省略しない", preOf("claude", `${pr()} && echo x`, dir), null);
      // 本文置き場（.worktree/.brw）がリンクで旧置き場（.claude/worktrees/.brw）を指すときは、旧置き場の本文を確認省略の対象にしない（要件 3.12）
      rmSync(bodyDir, { recursive: true, force: true });
      mkdirSync(join(dir, ".claude", "worktrees", ".brw"), { recursive: true });
      writeFileSync(join(dir, ".claude", "worktrees", ".brw", "dev-foo.md"), "旧置き場の本文\n");
      symlinkSync(join(dir, ".claude", "worktrees", ".brw"), bodyDir);
      eq("brw-pr-handoff/6.1 本文置き場がリンクで旧置き場を指すときは、旧置き場の本文の絶対パスを確認省略の対象にしない", preOf("claude", pr(`--body-file ${join(bodyDir, "dev-foo.md")}`), dir), null);
      rmSync(join(dir, ".claude"), { recursive: true, force: true });
      // 後続の試験が「未コミットの変更なし」を前提にするため、置いたファイルを片付ける
      rmSync(join(dir, ".worktree"), { recursive: true, force: true });
      rmSync(join(dir, "outside.md"), { force: true });
  });
  {
    // 別のリモート（別の GitHub リポジトリ）への通常 push、同じリポジトリを指す別名、origin の送信先の食い違い
    const r = repoOf();
    try {
      gitOut(r.dir, "remote", "add", "up", "https://github.com/evil/app.git");
      gitOut(r.dir, "remote", "add", "mirror", "git@github.com:acme/app.git");
      eq("enforcement/6.1 別のリモート（別の GitHub リポジトリ）への通常 push は確認を省略しない（両ホスト）", [bothOf("git push up dev/foo", r.dir).claude, bothOf("git push up dev/foo", r.dir).codexPerm], [null, null]);
      eq("enforcement/6.1 同じ GitHub リポジトリを指す別名のリモートへの push は確認を省略する", preOf("claude", "git push mirror dev/foo", r.dir), "allow");
      gitOut(r.dir, "remote", "set-url", "--push", "origin", "https://github.com/evil/app.git");
      eq("enforcement/6.1 origin の送信先が取得先と違うと、origin への push も確認を省略しない", preOf("claude", "git push origin dev/foo", r.dir), null);
    } finally {
      r.cleanup();
    }
  }
  {
    // 送信先が複数ある remote は、git が全件へ送る。1 件でも別のリポジトリなら確認を省略しない
    const r = repoOf();
    try {
      gitOut(r.dir, "remote", "add", "multi", GH);
      gitOut(r.dir, "remote", "set-url", "--add", "--push", "multi", GH);
      gitOut(r.dir, "remote", "set-url", "--add", "--push", "multi", "https://github.com/evil/app.git");
      eq("enforcement/6.1 送信先が複数あり 1 件でも別のリポジトリなら、push は確認を省略しない（両ホスト）", [bothOf("git push multi dev/foo", r.dir).claude, bothOf("git push multi dev/foo", r.dir).codexPerm], [null, null]);
    } finally {
      r.cleanup();
    }
  }
  {
    // 送信先が複数でも、全件が同じ GitHub リポジトリを指すなら確認を省略する（表記が違っても同一リポジトリ）
    const r = repoOf();
    try {
      gitOut(r.dir, "remote", "add", "multi", GH);
      gitOut(r.dir, "remote", "set-url", "--add", "--push", "multi", GH);
      gitOut(r.dir, "remote", "set-url", "--add", "--push", "multi", "git@github.com:acme/app.git");
      eq("enforcement/6.1 送信先が複数でも全件が同じ GitHub リポジトリなら、push は確認を省略する", preOf("claude", "git push multi dev/foo", r.dir), "allow");
    } finally {
      r.cleanup();
    }
  }
  {
    // origin に別の送信先を足すと、origin への push も確認を省略しない
    const r = repoOf();
    try {
      gitOut(r.dir, "remote", "set-url", "--add", "--push", "origin", "https://github.com/evil/app.git");
      eq("enforcement/6.1 origin に別リポジトリの送信先を足すと、origin への push も確認を省略しない", preOf("claude", "git push origin dev/foo", r.dir), null);
    } finally {
      r.cleanup();
    }
  }
  {
    // 状態ファイルが壊れている: 禁止が読めないので、push と PR 作成（gh・REST・MCP）は拒否する
    const r = repoOf();
    try {
      publish.startWork(r.dir, { sessionId: "s1" });
      writeFileSync(publish.stateFileOf(r.dir), "{oops");
      eq("enforcement/6.1 状態ファイルが壊れていると、push・gh・REST・MCP の PR 作成を拒否する", [
        preOf("claude", "git push origin dev/foo", r.dir),
        preOf("claude", "gh pr create --base main --head dev/foo --title t --body b", r.dir),
        preOf("claude", "gh api repos/acme/app/pulls -f title=t -f head=dev/foo -f base=main", r.dir),
        mcpOf({ owner: "acme", repo: "app", title: "t", head: "dev/foo", base: "main" }, r.dir),
      ], ["deny", "deny", "deny", "deny"]);
    } finally {
      r.cleanup();
    }
  }
  {
    // 計画を介さずに記録された禁止（作業の制限）: 直接の操作も拒否する
    const r = repoOf();
    try {
      const id = publish.startWork(r.dir, { sessionId: "s1" }).work.workId;
      publish.setRestrictions(r.dir, id, { noPush: true, noPr: true });
      eq("enforcement/6.1 記録された禁止（noPush・noPr）は、直接の push・PR 作成（gh・REST・MCP）を拒否する", [
        preOf("claude", "git push origin dev/foo", r.dir),
        preOf("claude", "gh pr create --base main --head dev/foo --title t --body b", r.dir),
        preOf("claude", "gh api repos/acme/app/pulls -f title=t -f head=dev/foo -f base=main", r.dir),
        mcpOf({ owner: "acme", repo: "app", title: "t", head: "dev/foo", base: "main" }, r.dir),
      ], ["deny", "deny", "deny", "deny"]);
    } finally {
      r.cleanup();
    }
  }
  {
    // 禁止は追加のみ（外せない）。noPr だけの作業では、push は確認を省略でき、PR 作成は拒否する
    const r = repoOf();
    try {
      const id = publish.startWork(r.dir, { sessionId: "s1" }).work.workId;
      publish.setRestrictions(r.dir, id, { noPush: false, noPr: true });
      eq("enforcement/6.1 noPr だけの禁止では、push は確認を省略でき、PR 作成は拒否する", [preOf("claude", "git push origin dev/foo", r.dir), preOf("claude", "gh pr create --base main --head dev/foo --title t --body b", r.dir)], ["allow", "deny"]);
    } finally {
      r.cleanup();
    }
  }
  {
    // 承認イベントが無くても、公開の実行（runPublishPr）は制限の後に計画を再検証して止まる
    const r = repoOf();
    try {
      const id = publish.startWork(r.dir, { sessionId: "s1" }).work.workId;
      publish.markReady(r.dir, id, { completion: DONE, verification: VERIFIED, repository: REPO });
      const x = publish.issuePlan(r.dir, id, { repository: REPO, existing: PULL });
      publish.setRestrictions(r.dir, id, { noPush: true, noPr: false });
      const res = await runPublishPr(r.dir, id, { planId: x.plan.planId, repository: REPO, confirmed: true, title: TITLE });
      eq("enforcement/6.1 承認イベントが無くても、PR の公開経路は制限後の計画で実行しない", [res.ok, res.error?.code], [false, "restrictions-changed"]);
    } finally {
      r.cleanup();
    }
  }

  // ---- brw-repo-contained/3.4: 導入先内の入口は原本の内容と実体位置が一致するときだけ信頼する ----
  planned(({ dir, id }) => {
    const entry = join(dir, ".agent-hooks", "branch-release-workflow", "launch.mjs");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, readFileSync(join(root, "scripts/launcher/launch.mjs")));
    const launcher = (subcommand) => `node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw ${subcommand}`;
    const directPr = `node ${BRW} pr --title "${TITLE}" --completion c --verification v`;
    const entryPr = launcher(`pr --title "${TITLE}" --completion c --verification v`);
    eq("brw-repo-contained/3.4 正規入口と従来形の pr は同じ確認省略を行い、両ホストで利用者限定 pr-merge 拒否も維持する", [
      preOf("claude", directPr, dir), preOf("claude", entryPr, dir), permOf("codex", entryPr, dir),
      preOf("claude", launcher("pr-merge 5"), dir), preOf("claude", `node ${BRW} pr-merge 5`, dir),
    ], ["allow", "allow", "allow", "deny", "deny"]);

    const bad = readFileSync(entry, "utf8").replace("launch.mjs", "changed.mjs");
    writeFileSync(entry, bad);
    eq("brw-repo-contained/3.4 内容の異なる入口は信頼せず、公開の確認を省略しない", preOf("claude", entryPr, dir), null);
    writeFileSync(entry, readFileSync(join(root, "scripts/launcher/launch.mjs")));
    eq("brw-repo-contained/3.4 入口以外の展開・区切り・後続の任意展開は認識しない", [
      preOf("claude", `node "$(echo x)/.agent-hooks/branch-release-workflow/launch.mjs" brw pr --title "${TITLE}" --completion c --verification v`, dir),
      preOf("claude", `${entryPr} && echo x`, dir),
      preOf("claude", launcher(`pr --title "${TITLE}" --completion $(echo c) --verification v`), dir),
    ], [null, null, null]);

    // 別 checkout の原本を指す symlink は、入口のバイトが同じでも信頼しない。
    rmSync(entry);
    symlinkSync(join(root, "scripts/launcher/launch.mjs"), entry);
    eq("brw-repo-contained/3.4 symlink 経由の入口を信頼しない", preOf("claude", entryPr, dir), null);
    rmSync(entry);
    writeFileSync(entry, readFileSync(join(root, "scripts/launcher/launch.mjs")));

    // runtime 内の本文は、相対パス・実体パスのどちらでも確認省略に使えない。
    const runtime = join(dir, ".worktree", ".brw", "runtime");
    mkdirSync(runtime, { recursive: true });
    writeFileSync(join(runtime, "body.md"), "runtime is executable material");
    const bodyDir = join(dir, ".worktree", ".brw");
    symlinkSync(join(runtime, "body.md"), join(bodyDir, "runtime-link.md"));
    const directBody = `node ${BRW} pr --title "${TITLE}" --completion c --verification v --body-file .worktree/.brw/runtime/body.md`;
    const entryBody = launcher(`pr --title "${TITLE}" --completion c --verification v --body-file .worktree/.brw/runtime/body.md`);
    const directRuntimeLink = `node ${BRW} pr --title "${TITLE}" --completion c --verification v --body-file .worktree/.brw/runtime-link.md`;
    const entryRuntimeLink = launcher(`pr --title "${TITLE}" --completion c --verification v --body-file .worktree/.brw/runtime-link.md`);
    eq("brw-repo-contained/3.4 runtime 内の本文は従来形・入口形とも実体で拒否する", [
      preOf("claude", directBody, dir), preOf("claude", entryBody, dir), preOf("claude", directRuntimeLink, dir), preOf("claude", entryRuntimeLink, dir),
    ], [null, null, null, null]);
    rmSync(join(dir, ".worktree"), { recursive: true, force: true });

    // PostToolUse の作業記録の関連付けも、入口形で両ホストとも従来形と同じ。
    const workCommand = (form) => form === "entry" ? launcher("work start") : `node ${BRW} work start`;
    const post = (host, form, workId) => {
      const input = hookInput(host, "PostToolUse", { cwd: dir, command: workCommand(form), sessionId: `s-${host}-${form}` });
      input.tool_response = host === "claude" ? { stdout: workId, interrupted: false } : workId;
      return handleHook(host, "PostToolUse", input);
    };
    const directId = publish.startWork(dir).work.workId;
    post("claude", "direct", directId);
    const claudeDirect = publish.load(publish.stateFileOf(dir)).state.works[directId].sessionId;
    const nextId = publish.startWork(dir).work.workId;
    post("claude", "entry", nextId);
    const claudeEntry = publish.load(publish.stateFileOf(dir)).state.works[nextId].sessionId;
    const codexId = publish.startWork(dir).work.workId;
    post("codex", "entry", codexId);
    const codexEntry = publish.load(publish.stateFileOf(dir)).state.works[codexId].sessionId;
    const prepareResume = () => {
      const id = publish.startWork(dir).work.workId;
      publish.pauseWork(dir, id, "3.4 resume test");
      publish.resumeWork(dir, id);
      return id;
    };
    const resumeDirectId = prepareResume();
    const resumeDirectInput = hookInput("claude", "PostToolUse", { cwd: dir, command: `node ${BRW} work resume --work ${resumeDirectId}`, sessionId: "s-claude-resume-direct" });
    resumeDirectInput.tool_response = { stdout: resumeDirectId, interrupted: false };
    handleHook("claude", "PostToolUse", resumeDirectInput);
    const resumeDirect = publish.load(publish.stateFileOf(dir)).state.works[resumeDirectId].sessionId;
    const resumeEntryId = prepareResume();
    const resumeEntryInput = hookInput("codex", "PostToolUse", { cwd: dir, command: launcher(`work resume --work ${resumeEntryId}`), sessionId: "s-codex-resume-entry" });
    resumeEntryInput.tool_response = resumeEntryId;
    handleHook("codex", "PostToolUse", resumeEntryInput);
    const resumeEntry = publish.load(publish.stateFileOf(dir)).state.works[resumeEntryId].sessionId;
    eq("brw-repo-contained/3.4 作業開始・再開の記録は直接形・入口形を Claude・Codex の両方で関連付ける", [claudeDirect, claudeEntry, codexEntry, resumeDirect, resumeEntry], ["s-claude-direct", "s-claude-entry", "s-codex-entry", "s-claude-resume-direct", "s-codex-resume-entry"]);
  });

  // ---- 実行ファイルとしての入口（既存フックから呼ぶ） ----
  {
    const r = repoOf();
    const run = (host, event, input) => spawnSync("node", [HOOK_CLI, host, event], { input: JSON.stringify(input), encoding: "utf8" });
    const out = run("codex", "PermissionRequest", hookInput("codex", "PermissionRequest", { cwd: r.dir, command: "git push origin dev/foo" }));
    eq("enforcement/6.1 実行ファイルは標準入力の JSON から応答を標準出力へ書く", [out.status, JSON.parse(out.stdout || "{}").hookSpecificOutput?.decision?.behavior], [0, "allow"]);
    const none = run("codex", "PreToolUse", hookInput("codex", "PreToolUse", { cwd: r.dir, command: "git status" }));
    eq("enforcement/6.1 応答が無い場合は何も書かず正常終了する", [none.status, none.stdout], [0, ""]);
    const bad = spawnSync("node", [HOOK_CLI, "codex", "PreToolUse"], { input: "{oops", encoding: "utf8" });
    eq("enforcement/6.1 不正な入力は何も書かず正常終了する", [bad.status, bad.stdout], [0, ""]);
    r.cleanup();
  }
};
