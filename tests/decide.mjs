// 判定器 decide.mjs（brw-core-slim 3.1）の試験。selftest.mjs から呼ばれる。
// 移動の前に採った既存のフックの判定（golden）と、decide が同じ 4 項目（verdict・code・reason・guidance）を返すことを確かめる。
// 作業場所（リポジトリのパス・一時ディレクトリ）は正規化して比べる。実際の git の一時リポジトリだけを使う。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../scripts/guidance.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";

// 判定器は未実装の間も失敗として数えられるよう、名前が無くても落ちない形にする（RED の確認用）
const decideModule = await import("../scripts/decide.mjs").catch(() => null);
const decide = decideModule?.decide ?? (() => ({ verdict: "missing", code: "未実装", reason: "未実装", guidance: null }));
// brw guard の経路（拒否の判定を返す。拒否でなければ null）
const denyOfCommand = decideModule?.denyOfCommand ?? (() => ({ verdict: "missing" }));

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
const GH = "https://github.com/acme/app.git";

// 作業場所の正規化（リポジトリのパスと、一時ディレクトリの brw-fx-* を伏せる）
const norm = (s) => s.split(root).join("<BRW_DIR>").replace(/\/[^\s']*\/brw-fx-[A-Za-z0-9]+/g, "<TMP>");

/** 一時リポジトリ。origin を GitHub の形にし、恒常的な分岐元（develop）を置く（確認省略の送り先の検証に使う）。 */
const repoOf = ({ branch = "dev/foo", config = CONFIG } = {}) => {
  const r = mkRepoWithRemote({ branch, config, register: true });
  gitOut(r.dir, "push", "-q", "origin", "main:refs/heads/develop");
  gitOut(r.dir, "remote", "set-url", "origin", GH);
  return r;
};

// 代表入力（移動の前の判定と同じ入力）。config が null なら宣言の無いリポジトリ
const CASES = [
  ["main-commit", "main", CONFIG, "git commit -m x"],
  ["main-push", "main", CONFIG, "git push origin main"],
  ["work-push-autoApprove", "dev/foo", { ...CONFIG, autoApprove: { push: true } }, "git push origin dev/foo"],
  ["work-push-autoApproveFalse", "dev/foo", { ...CONFIG, autoApprove: { push: false } }, "git push origin dev/foo"],
  ["work-commit", "dev/foo", CONFIG, "git commit -m x"],
  ["switch-c-valid", "dev/foo", CONFIG, "git switch -c dev/new"],
  ["checkout-b-invalid", "dev/foo", CONFIG, "git checkout -b Feature_X"],
  ["pull-rebase-main", "dev/foo", CONFIG, "git pull --rebase origin main"],
  ["push-HEAD-main", "dev/foo", CONFIG, "git push origin HEAD:main"],
  ["pr-merge-agent", "dev/foo", CONFIG, "node BRW_PLACEHOLDER pr-merge 7"],
  ["gh-pr-merge", "dev/foo", CONFIG, "gh pr merge 3"],
  ["read-status", "dev/foo", CONFIG, "git status"],
  ["no-declaration-commit", "dev/foo", null, "git commit -m x"],
];

// 移動の前に採った判定（decide-golden の採取と同じ形）。reason は正規化済み
const GOLDEN = {
  "main-commit": {
    "verdict": "deny",
    "code": "direct-update",
    "reason": "[branch-release-workflow] 保護ブランチ 'main' へ直接 commit はできません。開発ブランチ（dev/*）で作業してください。\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' check\n理由: ブランチや worktree は `node '<BRW_DIR>/scripts/brw.mjs' create <名前>` で作成してください（既存のブランチは `node '<BRW_DIR>/scripts/brw.mjs' resume <名前>`）。",
    "guided": true
  },
  "main-push": {
    "verdict": "deny",
    "code": "direct-update",
    "reason": "[branch-release-workflow] 保護ブランチ 'main' へ直接 push はできません。開発ブランチ（dev/*）だけが対象です。\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' check\n理由: 保護対象への反映は、開発ブランチを push して PR を作成してください。",
    "guided": true
  },
  "work-push-autoApprove": {
    "verdict": "allow",
    "code": "push-development",
    "reason": "登録済みの宣言に従う開発ブランチへの通常の push です。確認を省略できます。",
    "guided": false
  },
  "work-push-autoApproveFalse": {
    "verdict": "pass",
    "code": "",
    "reason": "",
    "guided": false
  },
  "work-commit": {
    "verdict": "allow",
    "code": "commit-development",
    "reason": "'dev/foo' は開発ブランチで、登録済みの宣言に従う通常の commit です。確認を省略できます。",
    "guided": false
  },
  "switch-c-valid": {
    "verdict": "deny",
    "code": "gate-start-unsupported",
    "reason": "[branch-release-workflow] 現在のブランチ（dev/foo）から分岐する操作のため、置き換えられません\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' create 'dev/new' --base 'dev/foo'\n理由: brw create は分岐元（develop）から作ります。結果が変わるため、置き換えません。",
    "guided": true
  },
  "checkout-b-invalid": {
    "verdict": "deny",
    "code": "gate-name-invalid",
    "reason": "[branch-release-workflow] ブランチ名 'Feature_X' は作業ブランチの命名規則に合わないため、置き換えられません\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' check\n理由: 'Feature_X' は workBranches（dev/*）に一致しません。",
    "guided": true
  },
  "pull-rebase-main": {
    "verdict": "deny",
    "code": "sync-rebase",
    "reason": "[branch-release-workflow] 開発ブランチ 'dev/foo' への 取り込み元 'origin/main'（保護ブランチ） の取り込みはリベースになるため拒否します。マージで取り込んでください。\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' check\n理由: fast-forward で更新してください: `git pull --ff-only origin main`（main を別の作業ツリーで確認中なら `git -C <その作業ツリー> pull --ff-only origin main`）。分岐する反映は PR で、開発ブランチへの取り込みは `git merge origin/main` で行ってください。",
    "guided": true
  },
  "push-HEAD-main": {
    "verdict": "deny",
    "code": "direct-update",
    "reason": "[branch-release-workflow] 保護ブランチ 'main' へ直接 push はできません。開発ブランチ（dev/*）だけが対象です。\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' check\n理由: 保護対象への反映は、開発ブランチを push して PR を作成してください。",
    "guided": true
  },
  "pr-merge-agent": {
    "verdict": "deny",
    "code": "pr-merge-by-agent",
    "reason": "[branch-release-workflow] brw pr-merge は利用者が自分の端末で実行するコマンドです。エージェントは実行できません。\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' pr-merge 7\n理由: 分岐元向けの PR のマージは、利用者に別の端末で brw pr-merge <番号> の実行を依頼してください（保護ブランチ向けは GitHub 上でマージします）。",
    "guided": true
  },
  "gh-pr-merge": {
    "verdict": "deny",
    "code": "github-merge",
    "reason": "[branch-release-workflow] エージェントによる GitHub 上のマージは行えません。\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' check\n理由: 分岐元向けの PR は、利用者が別の端末で brw pr-merge <番号> を実行してマージしてください。保護ブランチ向けは GitHub 上でマージしてください。（実行する形: node '<BRW_DIR>/scripts/brw.mjs' pr-merge <番号>）",
    "guided": true
  },
  "read-status": {
    "verdict": "pass",
    "code": "",
    "reason": "",
    "guided": false
  },
  "no-declaration-commit": {
    "verdict": "pass",
    "code": "",
    "reason": "",
    "guided": false
  },
  "enter-worktree-new": {
    "verdict": "deny",
    "code": "gate-enter-name",
    "reason": "[branch-release-workflow] EnterWorktree による worktree の作成は、BRW の命名規則と分岐元を通らないため、止めます\n次に実行: node '<BRW_DIR>/scripts/brw.mjs' check\n理由: 作業ブランチの名前は、宣言の作業ブランチ（dev/*）と命名規則に合う名前にしてください。",
    "guided": true
  }
};

export const runDecideChecks = async (eq) => {
  for (const [name, branch, config, command] of CASES) {
    // config が null のときは宣言の無いリポジトリ
    const r = config === null ? mkRepoWithRemote({ branch, config: null, register: true }) : repoOf({ branch, config });
    try {
      // BRW_PLACEHOLDER は、この作業ツリーの brw.mjs の絶対パスに置き換える
      const cmd = command.replace("BRW_PLACEHOLDER", join(root, "scripts/brw.mjs"));
      const d = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: cmd }, cwd: r.dir });
      const g = GOLDEN[name];
      // 1. verdict・code・reason が移動の前と同じ
      eq(`decide ${name}: verdict・code・reason が移動の前の判定と同じ`, [d.verdict, d.code, norm(d.reason ?? "")], [g.verdict, g.code, g.reason]);
      // 2. guidance は、案内のある判定（guided）のときは reason と同じ描画になり、無いときは null
      const ok = g.guided ? d.guidance !== null && d.guidance !== undefined && norm(render(d.guidance)) === g.reason : d.guidance === null;
      eq(`decide ${name}: guidance（結論・コマンド・補足）が reason と一致する`, ok, true);
    } finally {
      r.cleanup();
    }
  }
  // EnterWorktree（新規の作成）も同じ 4 項目で判定する
  {
    const r = repoOf();
    try {
      const d = decide("claude", "PreToolUse", { tool_name: "EnterWorktree", tool_input: { name: "x" }, cwd: r.dir });
      const g = GOLDEN["enter-worktree-new"];
      eq("decide enter-worktree-new: verdict・code・reason が移動の前の判定と同じ", [d.verdict, d.code, norm(d.reason ?? "")], [g.verdict, g.code, g.reason]);
      // 案内のある判定は、guidance を描画した文字列が reason と同じになる
      const gok = g.guided ? d.guidance !== null && norm(render(d.guidance)) === g.reason : d.guidance === null;
      eq("decide enter-worktree-new: guidance（結論・コマンド・補足）が reason と一致する", gok, true);
    } finally {
      r.cleanup();
    }
  }
  // 素の作成（switch -c・checkout -b）は書き換えず拒否し、2 行目に実行できる 1 件を示す（brw-core-slim 3.2・U5）
  {
    const r = repoOf({ branch: "develop" });
    try {
      const run = (command) => decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: r.dir });
      // 正規化（norm）の後の BRW の実行形。リポジトリのパスは <BRW_DIR> に置き換わる
      const brwRun = "node '<BRW_DIR>/scripts/brw.mjs'";
      const matched = run("git switch -c dev/new");
      eq("decide 3.2 実在する名前の素の作成: deny（gate-plain-create）で、書き換えの項目を持たない", [matched.verdict, matched.code, "command" in matched], ["deny", "gate-plain-create", false]);
      eq("decide 3.2 実在する名前の素の作成: 2 行目は brw create <名前>（プレースホルダなし）", norm(matched.reason ?? "").split("\n")[1], `次に実行: ${brwRun} create dev/new`);
      eq("decide 3.2 実在する名前の素の作成: guidance が reason と一致する", matched.guidance ? norm(render(matched.guidance)) === norm(matched.reason) : false, true);
      const nameless = run("git switch -c");
      eq("decide 3.2 名前を取り出せない git switch -c: deny で、2 行目は brw check", [nameless.verdict, norm(nameless.reason ?? "").split("\n")[1]], ["deny", `次に実行: ${brwRun} check`]);
      const expanded = run("git checkout -b $X");
      eq("decide 3.2 名前を取り出せない git checkout -b $X: deny で、2 行目は brw check", [expanded.verdict, norm(expanded.reason ?? "").split("\n")[1]], ["deny", `次に実行: ${brwRun} check`]);
      eq("decide 3.2 素の作成の判定は、規則に合わない名前でも書き換えの項目を持たない", "command" in run("git checkout -b Feature_X"), false);
    } finally {
      r.cleanup();
    }
  }
  // 3.2 追記: 案内の 2 行目（create）は、単独の git 操作で今いる場所と対象が同じときだけ cd なしで示す。それ以外は brw check の 1 件。
  // Claude Code と Codex の両入口で同じ（フックの cwd が今いる場所）
  {
    const r = repoOf({ branch: "develop" });
    try {
      const sub = join(r.dir, "sub");
      mkdirSync(sub);
      const brwRun = "node '<BRW_DIR>/scripts/brw.mjs'";
      const checkLine = `次に実行: ${brwRun} check`;
      const createLine = `次に実行: ${brwRun} create dev/new`;
      for (const host of ["claude", "codex"]) {
        const at = (command, cwd = r.dir) => decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd });
        const line2 = (d) => norm(d.reason ?? "").split("\n")[1];
        eq(`decide 3.2 追記 ${host}: 同じ場所の git switch -c は cd なしの create の 1 件`, line2(at("git switch -c dev/new")), createLine);
        eq(`decide 3.2 追記 ${host}: 同じ場所の git checkout -b は cd なしの create の 1 件`, line2(at("git checkout -b dev/new")), createLine);
        eq(`decide 3.2 追記 ${host}: 今いる場所が sub で対象も sub なら、cd なしの create の 1 件`, line2(at("git switch -c dev/new", sub)), createLine);
        eq(`decide 3.2 追記 ${host}: cd sub && の形は brw check の 1 件`, [at("cd sub && git switch -c dev/new").verdict, line2(at("cd sub && git switch -c dev/new"))], ["deny", checkLine]);
        eq(`decide 3.2 追記 ${host}: git -C sub の形は brw check の 1 件`, [at("git -C sub switch -c dev/new").verdict, line2(at("git -C sub switch -c dev/new"))], ["deny", checkLine]);
        eq(`decide 3.2 追記 ${host}: git -C sub -C . の形（複数の -C）は brw check の 1 件`, line2(at("git -C sub -C . switch -c dev/new")), checkLine);
        eq(`decide 3.2 追記 ${host}: 複合コマンドは brw check の 1 件`, line2(at("git switch -c dev/new && git push")), checkLine);
        eq(`decide 3.2 追記 ${host}: 解析できない形（閉じていない引用）は、拒否して brw check の 1 件`, [at("git switch -c 'dev/new").verdict, line2(at("git switch -c 'dev/new"))], ["deny", checkLine]);
        const prevCdpath = process.env.CDPATH;
        process.env.CDPATH = r.dir;
        const cdpath = line2(at("cd sub && git switch -c dev/new"));
        if (prevCdpath === undefined) delete process.env.CDPATH;
        else process.env.CDPATH = prevCdpath;
        eq(`decide 3.2 追記 ${host}: CDPATH を設定した cd sub の形も brw check の 1 件`, cdpath, checkLine);
      }
    } finally {
      r.cleanup();
    }
  }
  // 3.2 追記（4 回目のレビュー）: 旧置き場の worktree を指す既存ブランチの再開と、EnterWorktree の旧置き場の拒否。
  // 別のリポジトリを cd・git -C で指すときは、移す手順（git worktree move）を示さず brw check の 1 件（対象を確認していないと理由に書く）。同じ場所では従来どおり移す手順
  {
    const a = repoOf({ branch: "develop" });
    const b = repoOf({ branch: "develop" });
    try {
      for (const repo of [a, b]) {
        gitOut(repo.dir, "branch", "dev/leg");
        mkdirSync(join(repo.dir, ".claude", "worktrees"), { recursive: true });
        gitOut(repo.dir, "worktree", "add", join(repo.dir, ".claude", "worktrees", "dev-leg"), "dev/leg");
      }
      const brwRun = "node '<BRW_DIR>/scripts/brw.mjs'";
      const checkLine = `次に実行: ${brwRun} check`;
      const line2 = (d) => norm(d.reason ?? "").split("\n")[1] ?? "";
      const unconfirmed = "元の操作の対象は確認していないため、brw check で確かめてください";
      const at = (host, command, cwd) => decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd });
      for (const host of ["claude", "codex"]) {
        for (const command of [`cd ${b.dir} && git switch dev/leg`, `git -C ${b.dir} switch dev/leg`, `cd ${b.dir} && git checkout dev/leg`]) {
          const d = at(host, command, a.dir);
          eq(`decide 3.2 追記 ${host}: 別のリポジトリを指す旧置き場の再開は 2 行目が check（${command}）`, [d.verdict, line2(d), norm(d.reason ?? "").includes("git worktree move"), norm(d.reason ?? "").includes(unconfirmed)], ["deny", checkLine, false, true]);
        }
        const same = at(host, "git switch dev/leg", a.dir);
        eq(`decide 3.2 追記 ${host}: 同じ場所の旧置き場の再開は、従来どおり git worktree move の案内`, [same.verdict, line2(same).startsWith("次に実行: git worktree move "), line2(same).includes(".claude/worktrees/dev-leg")], ["deny", true, true]);
      }
      // EnterWorktree（Claude Code）: 旧置き場の拒否も、作業場所（cwd）が repo の根と同じときだけ移す手順を示す
      const legacy = join(a.dir, ".claude", "worktrees", "dev-leg");
      const enterSame = decide("claude", "PreToolUse", { tool_name: "EnterWorktree", tool_input: { path: legacy }, cwd: a.dir });
      eq("decide 3.2 追記 claude: EnterWorktree の旧置き場は、今いる場所が repo の根なら移す手順を 2 行目に示す", [enterSame.verdict, line2(enterSame).startsWith("次に実行: git worktree move ")], ["deny", true]);
      mkdirSync(join(a.dir, "sub"));
      const enterSub = decide("claude", "PreToolUse", { tool_name: "EnterWorktree", tool_input: { path: legacy }, cwd: join(a.dir, "sub") });
      eq("decide 3.2 追記 claude: EnterWorktree の旧置き場は、repo の根でない場所からなら brw check の 1 件", [enterSub.verdict, line2(enterSub), norm(enterSub.reason ?? "").includes("git worktree move")], ["deny", checkLine, false]);
    } finally {
      a.cleanup();
      b.cleanup();
    }
  }
  // 3.2 追記（5 回目のレビュー）: 対象を確定できない作成（環境変数・--git-dir・--work-tree）は、理由に未確認の文を添え、2 行目は brw check
  {
    const r = repoOf({ branch: "develop" });
    try {
      const brwRun = "node '<BRW_DIR>/scripts/brw.mjs'";
      const checkLine = `次に実行: ${brwRun} check`;
      for (const host of ["claude", "codex"]) {
        for (const command of ["GIT_DIR=/other/.git git switch -c dev/foo", "GIT_WORK_TREE=/other git switch -c dev/foo", "git --git-dir=/other/.git switch -c dev/foo", "git --work-tree=/other switch -c dev/foo"]) {
          const d = decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: r.dir });
          const lines = norm(d.reason ?? "").split("\n");
          eq(`decide 3.2 追記 ${host}: 対象を確定できない作成（${command}）は、2 行目 check・理由に未確認の文`, [d.verdict, lines[1], lines.length <= 3, lines[2]?.includes("元の操作の対象は確認していないため、brw check で確かめてください") === true], ["deny", checkLine, true, true]);
        }
      }
    } finally {
      r.cleanup();
    }
  }
  // 3.2 追記（6 回目のレビュー）: 実行可能な対象移動の構文（env -C・command など）は unparseable と分類されるが、理由に未確認の文を添え、2 行目は brw check
  {
    const r = repoOf({ branch: "develop" });
    try {
      const brwRun = "node '<BRW_DIR>/scripts/brw.mjs'";
      const checkLine = `次に実行: ${brwRun} check`;
      const unconfirmed = "元の操作の対象は確認していないため、brw check で確かめてください";
      for (const host of ["claude", "codex"]) {
        for (const command of ["env -C /other git switch -c dev/foo", "env GIT_DIR=/x git switch -c dev/foo", "command git switch -c dev/foo"]) {
          const d = decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: r.dir });
          const lines = norm(d.reason ?? "").split("\n");
          eq(`decide 3.2 追記 ${host}: 対象移動の構文（${command}）は、拒否・2 行目 check・理由に未確認の文・3 行以内`, [d.verdict, lines[1], lines.length <= 3, lines[2]?.includes(unconfirmed) === true], ["deny", checkLine, true, true]);
        }
        // 対象移動ではない git の push（保護ブランチへの送り先）には、未確認の文を付けない
        const push = decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command: "env GIT_DIR=/x git push origin HEAD:main" }, cwd: r.dir });
        eq(`decide 3.2 追記 ${host}: 未確認とは関係のない git push の拒否には、未確認の文を付けない`, norm(push.reason ?? "").includes(unconfirmed), false);
      }
    } finally {
      r.cleanup();
    }
  }
  // 3.2 追記（7 回目のレビュー）: 値を空白で続けるグローバルオプション（--work-tree など）と wrapper の後ろの git のブランチ操作も、未確認の文つきの brw check の 1 件
  {
    const r = repoOf({ branch: "develop" });
    try {
      const brwRun = "node '<BRW_DIR>/scripts/brw.mjs'";
      const checkLine = `次に実行: ${brwRun} check`;
      const unconfirmed = "元の操作の対象は確認していないため、brw check で確かめてください";
      const blocked = ["env -C /other git --work-tree /other switch -c dev/foo","env -C /other git --git-dir /other/.git switch -c dev/foo","git -c core.x=1 --work-tree /x checkout -b dev/foo","env -i git --git-dir /x switch -c dev/foo","sudo git --work-tree /x switch -c dev/foo","time git --git-dir /x checkout -b dev/foo"];
      const passed = ["git branch --list","git checkout main -- file","git worktree list","git log --oneline"];
      for (const host of ["claude", "codex"]) {
        for (const command of blocked) {
          const d = decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: r.dir });
          const lines = norm(d.reason ?? "").split("\n");
          eq(`decide 3.2 追記 ${host}: 対象移動・グローバルオプションの後ろの git ブランチ操作（${command}）は、拒否・2 行目 check・未確認の文・3 行以内`, [d.verdict, lines[1], lines.length <= 3, lines[2]?.includes(unconfirmed) === true], ["deny", checkLine, true, true]);
        }
        for (const command of passed) {
          const d = decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: r.dir });
          eq(`decide 3.2 追記 ${host}: 止めてはいけない照会（${command}）は従来どおり pass`, [d.verdict, norm(d.reason ?? "").includes("元の操作の対象は確認していない")], ["pass", false]);
        }
      }
    } finally {
      r.cleanup();
    }
  }
  // 確認省略の回帰: autoApprove が有効で宣言も登録済みでも、--no-verify や危険な複合コマンドの push は allow にしない（確認を省かない）。対照として通常の push は allow
  {
    const r = repoOf({ config: { ...CONFIG, autoApprove: { push: true } } });
    try {
      const cases = [
        ["git push --no-verify origin dev/foo", ["deny", "unresolved"]],
        ["git push --no-verify origin dev/foo && rm -rf x", ["deny", "unresolved"]],
        ["git push origin dev/foo && rm -rf x", ["pass", ""]],
        ["git push origin dev/foo; rm -rf x", ["pass", ""]],
        ["git push origin dev/foo || true", ["pass", ""]],
        ["git push origin dev/foo | sh", ["deny", "unresolved"]],
        ["git push origin dev/foo", ["allow", "push-development"]],
      ];
      const got = cases.map(([c]) => { const x = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: c }, cwd: r.dir }); return [x.verdict, x.code]; });
      eq("decide 確認省略の回帰: --no-verify・危険な複合の push は allow にならない（通常の push は allow）", got, cases.map(([, w]) => w));
    } finally {
      r.cleanup();
    }
  }
  // 拒否の案内: 取り込み元が確定できないときは山括弧のプレースホルダを出さず、確定できるときだけ具体名の git merge を示す（判定の全文で確かめる）
  {
    const r = repoOf({ config: CONFIG });
    try {
      gitOut(r.dir, "branch", "other/z");
      gitOut(r.dir, "branch", "dev/other");
      const unknown = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git merge other/z" }, cwd: r.dir });
      eq("decide 拒否の案内（取り込み元が確定できない）: 拒否の全文に山括弧を含まず、取り込み元を確かめる旨の素の git merge の案内を示す", [unknown.verdict, unknown.code, /[<>]/.test(JSON.stringify(unknown)), JSON.stringify(unknown).includes("取り込み元のブランチを確かめてから素の git merge")], ["deny", "merge-non-development", false, true]);
      const known = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "gh pr create --base dev/other --title t --body b" }, cwd: r.dir });
      eq("decide 拒否の案内（開発ブランチ間の PR・取り込み元が確定できる）: 拒否の全文に山括弧を含まず、具体名の git merge dev/foo を示す", [known.verdict, known.code, /[<>]/.test(JSON.stringify(known)), JSON.stringify(known).includes("git merge dev/foo")], ["deny", "pr-create-development", false, true]);
    } finally {
      r.cleanup();
    }
  }
  // 確認省略: 宣言の autoApprove.push が有効なら allow、無効なら pass（既定は有効）
  {
    const on = repoOf({ config: { ...CONFIG, autoApprove: { push: true } } });
    const off = repoOf({ config: { ...CONFIG, autoApprove: { push: false } } });
    try {
      const a = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git push origin dev/foo" }, cwd: on.dir });
      const b = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git push origin dev/foo" }, cwd: off.dir });
      eq("decide autoApprove: 有効なら allow、無効なら pass", [a.verdict, b.verdict], ["allow", "pass"]);
    } finally {
      on.cleanup();
      off.cleanup();
    }
  }
  // 確認省略: autoApprove が未指定なら既定で有効（登録済みなら allow）
  {
    const r = repoOf({ config: CONFIG });
    try {
      const d = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git push origin dev/foo" }, cwd: r.dir });
      eq("decide autoApprove 未指定: 既定で有効のため登録済みなら allow", [d.verdict, d.code], ["allow", "push-development"]);
    } finally {
      r.cleanup();
    }
  }
  // 確認省略: 未登録の宣言（コミットされていない）は、autoApprove が有効でも確認を省略しない（pass）
  {
    const r = mkRepoWithRemote({ branch: "dev/foo", config: { ...CONFIG, autoApprove: { push: true } }, register: false });
    gitOut(r.dir, "push", "-q", "origin", "main:refs/heads/develop");
    gitOut(r.dir, "remote", "set-url", "origin", GH);
    try {
      const d = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git push origin dev/foo" }, cwd: r.dir });
      eq("decide 未登録の宣言: autoApprove が有効でも pass（確認を省略しない）", [d.verdict, d.code], ["pass", ""]);
    } finally {
      r.cleanup();
    }
  }
  // 確認省略: 登録後に作業ツリーの宣言を編集した（HEAD と一致しない）場合は、編集で確認省略を得られず pass
  {
    const r = repoOf({ config: CONFIG });
    try {
      writeFileSync(join(r.dir, ".branch-release-workflow.json"), JSON.stringify({ ...CONFIG, autoApprove: { push: true } }));
      const d = decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git push origin dev/foo" }, cwd: r.dir });
      eq("decide 編集中の宣言: HEAD と一致しないため pass（編集で確認省略を得られない）", [d.verdict, d.code], ["pass", ""]);
    } finally {
      r.cleanup();
    }
  }
  // 例外: 判定の途中で例外が起きたとき。Git・gh・GitHub の MCP は止め、許可形（無関係なコマンドの少数）だけを通す
  {
    const r = repoOf();
    try {
      // tool_input の読み取りを例外にし、JSON 化した内容（toJSON）から判定させる
      const throwingOf = (ev) => ({
        get tool_input() { throw new Error("試験用の例外"); },
        toJSON() { return { cwd: r.dir, ...ev }; },
      });
      const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
      // JSON 化の結果をそのまま返す（配列・null・文字列の入力の試験用）
      const raw = (v) => ({ get tool_input() { throw new Error("試験用の例外"); }, toJSON() { return v; } });
      const denyCases = [
        // Git・gh の操作（読み取りも含めて止める）
        ["git status", bash("git status")],
        ["git status -s", bash("git status -s")],
        ["git diff --stat", bash("git diff --stat")],
        ["git log --oneline", bash("git log --oneline")],
        ["git show", bash("git show")],
        ["git ls-remote foo::bar（リモートヘルパー）", bash("git ls-remote foo::bar")],
        ["git remote show origin", bash("git remote show origin")],
        ["git branch --list", bash("git branch --list")],
        ["git commit -m x", bash("git commit -m x")],
        ["git co（別名）", bash("git co main")],
        ["g'i't push（引用符で隠す）", bash("g'i't push")],
        ["git log --output=.git/config", bash("git log --output=.git/config")],
        ["gh pr view 1", bash("gh pr view 1")],
        ["gh pr merge", bash("gh pr merge")],
        ["cd x && git status", bash("cd x && git status")],
        ["GitHub の MCP の呼び出し", { tool_name: "mcp__github__create_pull_request", tool_input: {} }],
        ["MCP mcp__git__git_push", { tool_name: "mcp__git__git_push", tool_input: {} }],
        ["MCP mcp__gh__merge_pull_request", { tool_name: "mcp__gh__merge_pull_request", tool_input: {} }],
        ["MCP mcp__other__create_pull_request（サーバー名に依らない GitHub の操作）", { tool_name: "mcp__other__create_pull_request", tool_input: {} }],
        ["MCP mcp__github__create_issue", { tool_name: "mcp__github__create_issue", tool_input: {} }],
        ["MCP mcp__plugin_github_github__create_pull_request", { tool_name: "mcp__plugin_github_github__create_pull_request", tool_input: {} }],
        // 間接の起動・任意のコード
        ["make push", bash("make push")],
        ["find -exec", bash("find . -exec ./deploy.sh +")],
        ["xargs git push", bash("xargs git push")],
        ["awk の system", bash("awk 'BEGIN{system(\"git push\")}'")],
        ["perl -e", bash("perl -e 'x'")],
        ["./deploy.sh", bash("./deploy.sh")],
        ["npm run push", bash("npm run push")],
        ["bash script.sh", bash("bash script.sh")],
        ["python x.py", bash("python x.py")],
        ["node script.js", bash("node script.js")],
        ["node -e x", bash("node -e x")],
        ["/usr/bin/git status（パスの末尾で判定しない）", bash("/usr/bin/git status")],
        ["env git push", bash("env git push")],
        ["time git push", bash("time git push")],
        // 書き込み・区切り・展開・リダイレクト
        ["echo x > .git/config", bash("echo x > .git/config")],
        ["ls; git push（区切り）", bash("ls; git push")],
        ["ls | tee f（パイプ）", bash("ls | tee f")],
        ["$(echo git) push（展開）", bash("$(echo git) push")],
        ["eval x", bash("eval x")],
        ["cat /dev/stdin（特別な場所）", bash("cat /dev/stdin")],
        ["tail -f x（追跡）", bash("tail -f x")],
        // 許可リスト外のツール（MCP は分類によらず deny・委任系・書き込み系・未知のツール）
        ["mcp__http__request（GitHub の URL への POST）", { tool_name: "mcp__http__request", tool_input: { method: "POST", url: "https://api.github.com/repos/acme/app/pulls" } }],
        ["mcp__slack__post_message（分類によらず deny）", { tool_name: "mcp__slack__post_message", tool_input: {} }],
        ["mcp__github__create_issue", { tool_name: "mcp__github__create_issue", tool_input: {} }],
        ["mcp__git__git_push", { tool_name: "mcp__git__git_push", tool_input: {} }],
        ["Agent（prompt に git push）", { tool_name: "Agent", tool_input: { prompt: "git push origin main" } }],
        ["Task", { tool_name: "Task", tool_input: { prompt: "x" } }],
        ["Skill", { tool_name: "Skill", tool_input: { skill: "x" } }],
        ["Write", { tool_name: "Write", tool_input: { file_path: "x", content: "x" } }],
        ["Edit", { tool_name: "Edit", tool_input: { file_path: "x", old_string: "a", new_string: "b" } }],
        ["NotebookEdit", { tool_name: "NotebookEdit", tool_input: { notebook_path: "x" } }],
        ["WebFetch", { tool_name: "WebFetch", tool_input: { url: "https://example.com" } }],
        ["SomethingUnknown（未知のツール名）", { tool_name: "SomethingUnknown", tool_input: {} }],
      ];
      const passCases = [
        ["ls", bash("ls")],
        ["ls -la", bash("ls -la")],
        ["pwd", bash("pwd")],
        ["cat README.md", bash("cat README.md")],
        ["head -n 5 file", bash("head -n 5 file")],
        ["wc -l file", bash("wc -l file")],
        ["echo hi", bash("echo hi")],
        ["node -v", bash("node -v")],
        ["cd x && ls（先頭の cd と許可形）", bash("cd x && ls")],
        ["Glob（読み取り専用）", { tool_name: "Glob", tool_input: { pattern: "*.md" } }],
        ["Grep（読み取り専用）", { tool_name: "Grep", tool_input: { pattern: "x" } }],
        ["LS（読み取り専用）", { tool_name: "LS", tool_input: { path: "." } }],
        ["TodoWrite（読み取り専用）", { tool_name: "TodoWrite", tool_input: { todos: [] } }],
        ["Read（既知のツール）", { tool_name: "Read", tool_input: { file_path: "README.md" } }],
      ];
      // 形を確定できない入力は deny（tool_name の欠落・非文字列・空、入力がオブジェクトでない）
      const malformed = [
        ["tool_name の欠落", throwingOf({ tool_input: { command: "ls" } })],
        ["tool_name が数値", throwingOf({ tool_name: 1, tool_input: {} })],
        ["tool_name が空文字", throwingOf({ tool_name: "", tool_input: {} })],
        ["tool_name が null", throwingOf({ tool_name: null, tool_input: {} })],
        ["入力が配列", raw([1, 2])],
        ["入力が null", raw(null)],
        ["入力が文字列", raw("ls")],
      ];
      for (const [label, input] of malformed) {
        const d = decide("claude", "PreToolUse", input);
        eq(`decide 例外（deny・形が不明）: ${label}`, [d.verdict, d.code], ["deny", "internal-error"]);
      }
      for (const [label, ev] of denyCases) {
        const d = decide("claude", "PreToolUse", throwingOf(ev));
        eq(`decide 例外（deny）: ${label}`, [d.verdict, d.code], ["deny", "internal-error"]);
      }
      for (const [label, ev] of passCases) {
        const d = decide("claude", "PreToolUse", throwingOf(ev));
        eq(`decide 例外（pass）: ${label}`, [d.verdict, d.code], ["pass", ""]);
      }
    } finally {
      r.cleanup();
    }
  }
  // 通常の経路（例外なし）: リポジトリを特定できない不正な入力は従来どおり pass（enforcement 6.1）。
  // 宣言のあるリポジトリの Bash で command を確定できないときは deny（brw-core-slim 3.4）
  {
    const r = repoOf();
    const plain = mkRepoWithRemote({ branch: "dev/foo", config: null, register: true });
    const broken = mkRepoWithRemote({ branch: "dev/foo", config: null, register: true });
    writeFileSync(join(broken.dir, ".branch-release-workflow.json"), "{ broken");
    try {
      const unidentified = [
        ["入力が JSON として不正", "{"], ["入力が空文字", ""], ["入力が null", "null"], ["入力が配列", [1, 2]], ["入力が数値", 5],
        ["tool_name の欠落（宣言の無いリポジトリ）", { tool_input: { command: "git push origin dev/foo" }, cwd: plain.dir }],
        ["cwd が無い Bash の tool_input 欠落", { tool_name: "Bash" }],
        ["宣言の無いリポジトリの Bash の tool_input 欠落", { tool_name: "Bash", cwd: plain.dir }],
      ];
      const undecidable = [
        ["宣言のあるリポジトリの tool_name の欠落", { tool_input: { command: "git push origin main" }, cwd: r.dir }],
        ["宣言のあるリポジトリの tool_name が数値", { tool_name: 1, tool_input: {}, cwd: r.dir }],
        ["宣言が壊れたリポジトリの Bash の tool_input が無い", { tool_name: "Bash", cwd: broken.dir }],
        ["宣言のあるリポジトリの Bash の tool_input が無い", { tool_name: "Bash", cwd: r.dir }],
        ["宣言のあるリポジトリの Bash の command が文字列でない", { tool_name: "Bash", tool_input: { command: 5 }, cwd: r.dir }],
      ];
      for (const host of ["claude", "codex"]) {
        for (const [label, input] of unidentified) eq(`decide 通常の経路 ${host}: ${label}は pass`, [decide(host, "PreToolUse", input).verdict], ["pass"]);
        for (const [label, input] of undecidable) {
          const d = decide(host, "PreToolUse", input);
          eq(`decide 通常の経路 ${host}: ${label}は deny`, [d.verdict, d.code], ["deny", "internal-error"]);
        }
      }
      // 既知の形ではない（形は確定している）ツール名は、従来どおり pass（宣言の無い操作として扱わない）
      const unknown = decide("claude", "PreToolUse", { tool_name: "SomethingUnknown", tool_input: {}, cwd: r.dir });
      eq("decide 通常の経路: 形が確定した未知のツール名は従来どおり pass", [unknown.verdict], ["pass"]);
    } finally {
      r.cleanup();
      plain.cleanup();
      broken.cleanup();
    }
  }
  // 宣言の無いリポジトリ・非 Git ディレクトリ（brw-core-slim 3.5）: commit・push・作成は pass（理由・案内なし）。
  // brw guard の経路（denyOfCommand）も拒否を返さない。cwd が無い入力は、git・gh を含まないコマンドだけ pass とする
  {
    const plainMain = mkRepoWithRemote({ branch: "main", config: null, register: true });
    const plainDev = mkRepoWithRemote({ branch: "dev/foo", config: null, register: true });
    const nongit = mkdtempSync(join(tmpdir(), "brw-fx-nongit-"));
    try {
      const undeclared = [
        ["宣言の無いリポジトリ（開発ブランチ）の commit", plainDev.dir, "git commit -m x"],
        ["宣言の無いリポジトリ（開発ブランチ）の push", plainDev.dir, "git push origin dev/foo"],
        ["宣言の無いリポジトリ（main）の commit", plainMain.dir, "git commit -m x"],
        ["宣言の無いリポジトリ（main 宛）の push", plainMain.dir, "git push origin main"],
        ["宣言の無いリポジトリの素のブランチ作成", plainDev.dir, "git switch -c dev/new"],
        ["宣言の無いリポジトリの gh pr create", plainDev.dir, "gh pr create --base main"],
        ["非 Git ディレクトリの commit", nongit, "git commit -m x"],
        ["非 Git ディレクトリの push", nongit, "git push origin dev/foo"],
      ];
      for (const host of ["claude", "codex"]) {
        for (const event of ["PreToolUse", "PermissionRequest"]) {
          for (const [label, cwd, command] of undeclared) {
            const d = decide(host, event, { tool_name: "Bash", tool_input: { command }, cwd });
            eq(`decide 宣言の無い ${host} ${event}: ${label}は pass（出力なし）`, [d.verdict, d.reason, d.guidance], ["pass", "", null]);
          }
        }
      }
      for (const [label, cwd, command] of undeclared) {
        eq(`brw guard 相当（denyOfCommand）: ${label}は拒否なし`, denyOfCommand(command, cwd), null);
      }
      for (const host of ["claude", "codex"]) {
        const d = decide(host, "PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" } });
        eq(`decide cwd 無し ${host}: git・gh を含まない ls は pass`, [d.verdict, d.reason], ["pass", ""]);
      }
    } finally {
      for (const f of [() => plainMain.cleanup(), () => plainDev.cleanup(), () => rmSync(nongit, { recursive: true, force: true })]) { try { f(); } catch { /* 後始末の失敗は試験の結果にしない */ } }
    }
  }
};

// 単独実行: `node tests/decide.mjs`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runDecideChecks(eq);
  console.log(failed ? `\n${failed} 件の失敗` : "\nすべて成功");
  process.exit(failed ? 1 : 0);
}
