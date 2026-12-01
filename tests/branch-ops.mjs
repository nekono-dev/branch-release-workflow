// CLI のブランチ操作の契約テスト（brw-enforcement 7.1）。selftest.mjs から呼ばれる。
// 一時リポジトリと bare remote で create・resume・merge・finish を実行する。GitHub には接続しない。
import { brwEntry } from "./support/brw-entry.mjs";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decide } from "../scripts/decide.mjs";
import { installCodexHooks } from "../scripts/hook-install.mjs";
import { diagnoseHooks } from "../scripts/hook-diagnose.mjs";
import { realpathSync } from "node:fs";
import { gitOut, mkRepoWithRemote, mkWorktree } from "./support/git-fixture.mjs";

const BRW = brwEntry();
// 開発ブランチ dev/*、保護 main、分岐元 develop
const CFG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", namePattern: "^dev/[a-z0-9]+(-[a-z0-9]+)*$" };
// 開発の名前のまま恒常的な分岐元に指定したブランチ
const CFG_LEGACY = { ...CFG, baseBranches: ["dev/legacy"] };
// マージ commit の作成に必要な作者情報（利用者の Git 設定に左右されないため）
const ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

const brw = (cwd, args, env = {}) => spawnSync("node", [BRW, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...ID, ...env } });
const head = (cwd) => gitOut(cwd, "rev-parse", "HEAD");
// 第 2 親（マージの取り込み元）。マージ commit でなければ空文字
const secondParent = (cwd) => spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^2"], { cwd, encoding: "utf8" }).stdout.trim();
const hasRef = (cwd, ref) => spawnSync("git", ["show-ref", "--verify", "--quiet", ref], { cwd }).status === 0;
const remoteRefs = (remote) => gitOut(remote, "for-each-ref", "--format=%(refname) %(objectname)");
const commitFile = (cwd, file, text) => {
  writeFileSync(join(cwd, file), text);
  gitOut(cwd, "add", file);
  gitOut(cwd, "commit", "-q", "-m", `add ${file}`);
};
// 分岐元 develop を持つリポジトリ。develop は遠隔へ push 済み、作業は develop 上から始まる
const mkTeam = (cfg = CFG) => {
  const r = mkRepoWithRemote({ branch: "main", config: cfg });
  gitOut(r.dir, "checkout", "-q", "-b", "develop");
  gitOut(r.dir, "push", "-q", "origin", "develop");
  return r;
};
// gh の呼び出しを記録するだけの偽の gh を PATH の先頭に置く。呼ばれれば記録ファイルが残る
const fakeGh = () => {
  const dir = mkdtempSync(join(tmpdir(), "brw-fakegh-"));
  const log = join(dir, "calls.log");
  writeFileSync(join(dir, "gh"), `#!/bin/sh\necho "$@" >> '${log}'\nexit 0\n`);
  chmodSync(join(dir, "gh"), 0o755);
  // 状態の場所（freshStart の既定）も、この試験の一時ディレクトリの中に置く（後片付けで消える）
  return { dir, log, env: { PATH: `${dir}:${process.env.PATH}`, TMPDIR: dir } };
};
// 切り出し元へ取り込んだ状態を作る（ローカルのマージと push）
const landed = (t, branch) => {
  gitOut(t.dir, "merge", "-q", "--no-ff", "-m", `取り込み ${branch}`, branch);
  gitOut(t.dir, "push", "-q", "origin", "develop");
};

export const runBranchOpsChecks = async (eq) => {
  // ---- create: 共通判定（classifyBranch）で作れるブランチを決める ----
  {
    const t = mkTeam();
    eq("branch-ops/7.1 既存の create は開発ブランチを作る", [brw(t.dir, ["create", "fresh", "--branch-only"]).status, hasRef(t.dir, "refs/heads/dev/fresh")], [0, true]);
    t.cleanup();
    const l = mkTeam(CFG_LEGACY);
    const r = brw(l.dir, ["create", "legacy", "--branch-only"]);
    eq("branch-ops/7.1 恒常的な分岐元に指定された dev/ 名は作業ブランチとして作らない", [r.status, hasRef(l.dir, "refs/heads/dev/legacy")], [1, false]);
    l.cleanup();
  }

  // ---- create: 配置先（<本体>/.worktree/<別名>）・入れ子の回避・判定不能での停止・無視の警告（brw-branch-gate 7.1・7.3・7.9・7.10・5.1） ----
  // 無視の警告は、最終成功後に標準出力へ 1 回だけ出る（この文言の出現回数で数える）
  const WARN = "`.worktree/` が導入先で無視されていません";
  const warnCount = (out) => out.split(WARN).length - 1;
  {
    const t = mkTeam();
    const r = brw(t.dir, ["create", "place"]);
    eq("brw-branch-gate/7.1 create は本体の .worktree/<別名> に worktree を作り、旧置き場には作らない", [r.status, existsSync(join(t.dir, ".worktree/dev-place")), existsSync(join(t.dir, ".claude/worktrees/dev-place"))], [0, true, false]);
    t.cleanup();
  }
  {
    // 連携 worktree の中から実行しても、本体の .worktree/ に作り、連携 worktree の下に入れ子を作らない
    const t = mkTeam();
    const w = mkWorktree(t.dir, "dev/outer");
    const r = brw(w, ["create", "nest"]);
    eq("brw-branch-gate/7.3 連携 worktree から create しても本体の .worktree/ に作り、入れ子を作らない", [r.status, existsSync(join(t.dir, ".worktree/dev-nest")), existsSync(join(w, ".worktree"))], [0, true, false]);
    t.cleanup();
  }
  {
    // 配置先がシンボリックリンクなら、worktree もブランチも作らず、判定できない理由を示して終了コード 1 で止まる
    const t = mkTeam();
    const elsewhere = mkdtempSync(join(tmpdir(), "brw-elsewhere-"));
    symlinkSync(elsewhere, join(t.dir, ".worktree"));
    const r = brw(t.dir, ["create", "linked"]);
    eq("brw-branch-gate/5.1 配置先がシンボリックリンクなら worktree もブランチも作らず、理由を示して止まる", [r.status, r.stderr.includes("配置先の状態を判定できません"), readdirSync(elsewhere).length, hasRef(t.dir, "refs/heads/dev/linked")], [1, true, 0, false]);
    rmSync(elsewhere, { recursive: true, force: true });
    t.cleanup();
  }
  {
    // 無視されていない配置先: 最終成功の後に警告が 1 回だけ出る
    const t = mkTeam();
    const r = brw(t.dir, ["create", "warn"]);
    eq("brw-branch-gate/7.9 配置先が無視されていなければ、create の最終成功の後に警告が 1 回出る", [r.status, warnCount(r.stdout)], [0, 1]);
    t.cleanup();
  }
  {
    // 無視されている配置先: 警告は出ない
    const t = mkTeam();
    writeFileSync(join(t.dir, ".gitignore"), "/.worktree/\n");
    const r = brw(t.dir, ["create", "quiet"]);
    eq("brw-branch-gate/7.9 配置先が無視されていれば警告は出ない", [r.status, warnCount(r.stdout), existsSync(join(t.dir, ".worktree/dev-quiet"))], [0, 0, true]);
    t.cleanup();
  }
  {
    // --branch-only は worktree を作らないので、警告は出ない
    const t = mkTeam();
    const r = brw(t.dir, ["create", "bo", "--branch-only"]);
    eq("brw-branch-gate/7.9 --branch-only では警告を出さない", [r.status, warnCount(r.stdout)], [0, 0]);
    t.cleanup();
  }
  {
    // --carry の成功後は、最終成功として警告が 1 回出る
    const t = mkTeam();
    writeFileSync(join(t.dir, "README.md"), "x\n");
    gitOut(t.dir, "add", "README.md");
    gitOut(t.dir, "commit", "-q", "-m", "readme");
    gitOut(t.dir, "push", "-q", "origin", "develop");
    writeFileSync(join(t.dir, "README.md"), "y\n");
    const r = brw(t.dir, ["create", "carried", "--carry"]);
    eq("brw-branch-gate/7.9 --carry の成功の後も警告は 1 回出る", [r.status, warnCount(r.stdout)], [0, 1]);
    t.cleanup();
  }
  {
    // --carry の失敗で巻き戻したときは、警告を出さない（最終成功ではない）。decl が分岐元に無い構成で、開始点が HEAD と異なる
    const d = realpathSync(mkdtempSync(join(tmpdir(), "brw-warn-rb-")));
    gitOut(d, "init", "-q", "-b", "develop");
    writeFileSync(join(d, ".branch-release-workflow.json"), JSON.stringify(CFG));
    writeFileSync(join(d, "a.txt"), "a\n");
    gitOut(d, "add", "a.txt");
    gitOut(d, "commit", "-q", "-m", "i");
    gitOut(d, "checkout", "-q", "-b", "side");
    writeFileSync(join(d, "a.txt"), "side\n");
    gitOut(d, "commit", "-q", "-am", "side");
    writeFileSync(join(d, "a.txt"), "dirty\n");
    const r = brw(d, ["create", "rb", "--carry"]);
    eq("brw-branch-gate/7.9 --carry の失敗で巻き戻したときは警告を出さない", [r.status !== 0, warnCount(r.stdout), existsSync(join(d, ".worktree/dev-rb"))], [true, 0, false]);
    rmSync(d, { recursive: true, force: true });
  }
  {
    // create の前後で .gitignore・info/exclude に .worktree/ の行は増えない（既存の .codex/ の追記は対象外）
    const t = mkTeam();
    const snap = () => [".gitignore", ".git/info/exclude"].map((p) => (existsSync(join(t.dir, p)) ? readFileSync(join(t.dir, p), "utf8") : null));
    const before = snap();
    const r = brw(t.dir, ["create", "noedit"]);
    const after = snap();
    eq("brw-branch-gate/7.10 create は .gitignore・info/exclude に .worktree/ の行を追加しない", [r.status, after, after.some((x) => x !== null && x.includes(".worktree"))], [0, before, false]);
    t.cleanup();
  }

  // ---- worktree ごとの Codex フック登録（8.4: Codex は worktree で親の .codex を読まない）----
  {
    const launcher = realpathSync(join(dirname(BRW), "agent-hooks.mjs"));
    const codexHome = mkdtempSync(join(tmpdir(), "brw-codexhome-"));
    const env = { CODEX_HOME: codexHome };
    const t = mkTeam();
    try {
      // 親に登録が無いときは何もしない
      const plain = brw(t.dir, ["create", "plain"], env);
      eq("branch-ops/8.4 親に Codex の登録が無ければ、create は worktree に .codex/ を作らない", [plain.status, existsSync(join(t.dir, ".worktree/dev-plain/.codex"))], [0, false]);
      installCodexHooks({ repoDir: t.dir, launcherPath: launcher });
      const made = brw(t.dir, ["create", "hooked"], env);
      const wt = join(t.dir, ".worktree/dev-hooked");
      const wtd = (trust) => diagnoseHooks({ pluginRoot: dirname(dirname(BRW)), codexRepoDir: wt, host: "codex", codexTrust: trust, env: {} }).routes.filter((x) => x.environment === "local").map((x) => x.status);
      eq("branch-ops/8.4 親に登録があれば create は worktree の .codex/ を有効化して案内する（hooks.json は作らない。診断は信頼済みで active・未信頼で untrusted）",
        [made.status, existsSync(join(wt, ".codex")), existsSync(join(wt, ".codex/hooks.json")), /有効にしました/.test(made.stdout), wtd("trusted"), wtd("untrusted")], [0, true, false, true, Array(5).fill("active"), Array(5).fill("untrusted")]);
      gitOut(t.dir, "branch", "dev/loc2", "develop");
      const res = brw(t.dir, ["resume", "dev/loc2"], env);
      eq("branch-ops/8.4 resume が作る worktree も有効化される", [res.status, existsSync(join(t.dir, ".worktree/dev-loc2/.codex"))], [0, true]);
    } finally {
      t.cleanup();
      rmSync(codexHome, { recursive: true, force: true });
    }
  }

  // ---- resume: ローカルにだけあるブランチから worktree を作る ----
  {
    const t = mkTeam();
    gitOut(t.dir, "branch", "dev/loc", "develop");
    const r = brw(t.dir, ["resume", "dev/loc"]);
    const wt = join(t.dir, ".worktree/dev-loc");
    eq("branch-ops/7.1 リモートに無いローカルの開発ブランチから worktree を作れる", [r.status, existsSync(wt) && gitOut(wt, "branch", "--show-current")], [0, "dev/loc"]);
    t.cleanup();
  }
  {
    // リモートと分岐したローカルのブランチは、worktree を作らずに止める
    const t = mkTeam();
    gitOut(t.dir, "checkout", "-q", "-b", "dev/div", "develop");
    gitOut(t.dir, "commit", "-q", "--allow-empty", "-m", "remote-side");
    gitOut(t.dir, "push", "-q", "origin", "dev/div");
    gitOut(t.dir, "reset", "-q", "--hard", "HEAD~1");
    gitOut(t.dir, "commit", "-q", "--allow-empty", "-m", "local-side");
    gitOut(t.dir, "checkout", "-q", "develop");
    const r = brw(t.dir, ["resume", "dev/div"]);
    eq("branch-ops/7.1 リモートと分岐したローカルのブランチは worktree を作らず止める", [r.status, existsSync(join(t.dir, ".worktree/dev-div"))], [1, false]);
    t.cleanup();
  }
  {
    // 本体の作業ツリーで使用中のブランチは worktree を二重に作らない
    const t = mkTeam();
    gitOut(t.dir, "checkout", "-q", "-b", "dev/cur", "develop");
    const r = brw(t.dir, ["resume", "dev/cur"]);
    eq("branch-ops/7.1 本体の作業ツリーで使用中のブランチは resume で止める", [r.status, existsSync(join(t.dir, ".worktree/dev-cur"))], [1, false]);
    t.cleanup();
  }
  {
    // 遠隔にだけある恒常的な分岐元の名前は、resume で worktree にしない
    const t = mkTeam(CFG_LEGACY);
    gitOut(t.dir, "branch", "dev/legacy", "develop");
    gitOut(t.dir, "push", "-q", "origin", "dev/legacy");
    gitOut(t.dir, "branch", "-D", "dev/legacy"); // 遠隔にだけ残す
    const r = brw(t.dir, ["resume", "dev/legacy"]);
    eq("branch-ops/7.1 恒常的な分岐元の名前は resume で作業ブランチにしない", [r.status, existsSync(join(t.dir, ".worktree/dev-legacy"))], [1, false]);
    t.cleanup();
  }
  {
    const t = mkTeam();
    eq("branch-ops/7.1 保護・分岐元・宣言外の名前は resume で拒否する", ["main", "develop", "other/x"].map((b) => brw(t.dir, ["resume", b]).status), [1, 1, 1]);
    t.cleanup();
  }

  // ---- resume: 配置先・旧置き場の拒否・判定不能での停止・無視の警告（brw-branch-gate 7.2・7.4・7.5・7.7・7.10・5.1） ----
  {
    // リモートにだけあるブランチから resume すると、配置先の .worktree/<別名> に作る。作成の後に無視の警告が 1 回出る
    const t = mkTeam();
    gitOut(t.dir, "branch", "dev/rem", "develop");
    gitOut(t.dir, "push", "-q", "origin", "dev/rem");
    gitOut(t.dir, "branch", "-D", "dev/rem"); // 遠隔にだけ残す
    const r = brw(t.dir, ["resume", "dev/rem"]);
    const wt = join(t.dir, ".worktree/dev-rem");
    eq("brw-branch-gate/7.2 リモートのブランチから resume は .worktree/<別名> に作り、旧置き場には作らない", [r.status, existsSync(wt) && gitOut(wt, "branch", "--show-current"), existsSync(join(t.dir, ".claude/worktrees/dev-rem")), warnCount(r.stdout)], [0, "dev/rem", false, 1]);
    t.cleanup();
  }
  {
    // 旧置き場の worktree で使用中のブランチは、worktree もブランチも変えず、旧パス・新しい配置先・移動の手順を示して終了コード 1 で拒否する。
    // 同じ旧置き場に別の worktree があっても、他のブランチの resume は通る
    const t = mkTeam();
    const oldWt = join(t.dir, ".claude/worktrees/dev-old");
    gitOut(t.dir, "worktree", "add", "-q", oldWt, "-b", "dev/old", "develop");
    const before = gitOut(t.dir, "rev-parse", "refs/heads/dev/old");
    const r = brw(t.dir, ["resume", "dev/old"]);
    const out = `${r.stdout}${r.stderr}`;
    eq("brw-branch-gate/7.5 旧置き場で使用中のブランチの resume は拒否し、旧パス・新しい配置先・移動の手順を示す", [r.status, out.includes(oldWt), out.includes(join(t.dir, ".worktree/dev-old")), out.includes("git worktree move"), existsSync(join(t.dir, ".worktree/dev-old"))], [1, true, true, true, false]);
    eq("brw-branch-gate/7.5 旧置き場の拒否は worktree もブランチも変えない", [gitOut(t.dir, "rev-parse", "refs/heads/dev/old") === before, gitOut(oldWt, "branch", "--show-current")], [true, "dev/old"]);
    gitOut(t.dir, "branch", "dev/other", "develop");
    const other = brw(t.dir, ["resume", "dev/other"]);
    eq("brw-branch-gate/7.7 旧置き場に別の worktree があっても、他のブランチの resume は通る", [other.status, existsSync(join(t.dir, ".worktree/dev-other"))], [0, true]);
    t.cleanup();
  }
  {
    // 配置先（.worktree）がシンボリックリンクなら、ローカルのブランチからの作成は worktree もブランチも作らず、理由を示して止まる
    const t = mkTeam();
    gitOut(t.dir, "branch", "dev/sym", "develop");
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "brw-elsewhere-")));
    symlinkSync(elsewhere, join(t.dir, ".worktree"));
    const r = brw(t.dir, ["resume", "dev/sym"]);
    eq("brw-branch-gate/5.1 配置先がシンボリックリンクなら resume は作らず、判定できない理由で止まる", [r.status, `${r.stdout}${r.stderr}`.includes("配置先の状態を判定できません"), readdirSync(elsewhere).length, hasRef(t.dir, "refs/heads/dev/sym")], [1, true, 0, true]);
    rmSync(elsewhere, { recursive: true, force: true });
    t.cleanup();
  }
  {
    // 既存の worktree（配置先にあったもの）も、配置先がシンボリックリンクに変わったら再利用せず、理由を示して止まる
    const t = mkTeam();
    const made = brw(t.dir, ["create", "reuse"]);
    renameSync(join(t.dir, ".worktree"), join(t.dir, ".worktree-moved"));
    symlinkSync(join(t.dir, ".worktree-moved"), join(t.dir, ".worktree"));
    const r = brw(t.dir, ["resume", "dev/reuse"]);
    eq("brw-branch-gate/5.1 既存の worktree も、配置先がシンボリックリンクなら再利用せず止まる", [made.status, r.status, `${r.stdout}${r.stderr}`.includes("配置先の状態を判定できません")], [0, 1, true]);
    t.cleanup();
  }
  {
    // 無視されていない配置先で作成した後は警告が 1 回出る。既存の worktree の再利用では出ない
    const t = mkTeam();
    gitOut(t.dir, "branch", "dev/warn", "develop");
    const made = brw(t.dir, ["resume", "dev/warn"]);
    const reused = brw(t.dir, ["resume", "dev/warn"]);
    eq("brw-branch-gate/7.10 resume は作成の後に警告を 1 回出し、既存の worktree の再利用では出さない", [made.status, warnCount(made.stdout), reused.status, warnCount(reused.stdout)], [0, 1, 0, 0]);
    t.cleanup();
  }
  {
    // 無視されている配置先では、resume の作成でも警告を出さない
    const t = mkTeam();
    writeFileSync(join(t.dir, ".gitignore"), "/.worktree/\n");
    gitOut(t.dir, "branch", "dev/quiet2", "develop");
    const r = brw(t.dir, ["resume", "dev/quiet2"]);
    eq("brw-branch-gate/7.10 配置先が無視されていれば resume は警告を出さない", [r.status, warnCount(r.stdout), existsSync(join(t.dir, ".worktree/dev-quiet2"))], [0, 0, true]);
    t.cleanup();
  }

  // ---- merge: 開発ブランチ同士のローカル取り込み（PR も GitHub 通信もなし） ----
  // 分岐元から dev/a と dev/b を作り、それぞれ別のファイルを commit しておく
  const mm = () => {
    const t = mkTeam();
    const a = mkWorktree(t.dir, "dev/a");
    const b = mkWorktree(t.dir, "dev/b");
    commitFile(a, "a.txt", "a");
    commitFile(b, "b.txt", "b");
    return { ...t, a, b };
  };
  // 取り込みは素の git merge で行い、判定だけを decide で見る（brw merge は廃止した）
  const judge = (cwd, cmd) => decide("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: cmd }, cwd }).verdict;
  const gitMerge = (cwd, src, env = {}) => spawnSync("git", ["merge", "--no-ff", "--no-edit", src], { cwd, encoding: "utf8", env: { ...process.env, ...ID, ...env } });
  {
    const m = mm();
    const before = remoteRefs(m.remote);
    const bOid = gitOut(m.dir, "rev-parse", "refs/heads/dev/b");
    const v = judge(m.a, "git merge dev/b");
    const r = gitMerge(m.a, "dev/b");
    eq("branch-ops/7.1 開発ブランチ同士の取り込みは判定で allow になり、取り込める", [v, r.status, existsSync(join(m.a, "b.txt"))], ["allow", 0, true]);
    eq("branch-ops/7.1 取り込みは確定した元コミットを親に持つマージ commit になる", secondParent(m.a), bOid);
    eq("branch-ops/7.1 取り込みで遠隔の ref は変わらない", remoteRefs(m.remote), before);
    m.cleanup();
  }
  {
    // 開発間の取り込みで gh（GitHub）を呼ばない＝PR は作られない
    const m = mm();
    const gh = fakeGh();
    const v = judge(m.a, "git merge dev/b");
    const r = gitMerge(m.a, "dev/b", gh.env);
    eq("branch-ops/7.1 開発間の取り込みは判定で allow になり、PR を作らず gh も呼ばない", [v, r.status, existsSync(gh.log)], ["allow", 0, false]);
    rmSync(gh.dir, { recursive: true, force: true });
    m.cleanup();
  }
  {
    // 競合は git が報告して中断状態にし、自動解決しない
    const m = mm();
    const d = mkWorktree(m.dir, "dev/d");
    const e = mkWorktree(m.dir, "dev/e");
    commitFile(d, "x.txt", "d-side");
    commitFile(e, "x.txt", "e-side");
    const v = judge(d, "git merge dev/e");
    const r = gitMerge(d, "dev/e");
    const inProgress = spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: d }).status === 0;
    eq("branch-ops/7.1 競合は競合ファイルを示して中断状態にし、自動解決しない", [v, r.status !== 0, inProgress, readFileSync(join(d, "x.txt"), "utf8").includes("<<<<<<<"), `${r.stdout}${r.stderr}`.includes("x.txt")], ["allow", true, true, true, true]);
    spawnSync("git", ["merge", "--abort"], { cwd: d }); // 競合が無くても後始末は失敗させない
    m.cleanup();
  }
  {
    // 保護・分岐元・宣言外・未解決・引数なしの取り込みは、判定で拒否される（取り込み先と取り込み元の組で判定する）
    const m = mm();
    const other = mkWorktree(m.dir, "feature/z");
    const det = mkWorktree(m.dir, "dev/det");
    gitOut(det, "checkout", "-q", "--detach");
    gitOut(m.dir, "branch", "other/x", "develop");
    const cases = [
      ["取り込み先が分岐元（develop 上の本体）", m.dir, "git merge dev/b"],
      ["取り込み先が保護ブランチ（main）", m.dir, "git merge dev/b", () => gitOut(m.dir, "checkout", "-q", "main"), () => gitOut(m.dir, "checkout", "-q", "develop")],
      ["取り込み先が宣言外のブランチ", other, "git merge dev/b"],
      ["取り込み先が detached HEAD", det, "git merge dev/b"],
      ["取り込み元が保護ブランチ", m.a, "git merge main"],
      ["取り込み元が分岐元", m.a, "git merge develop"],
      ["取り込み元が宣言外", m.a, "git merge other/x"],
      ["取り込み元が存在しない", m.a, "git merge dev/none"],
      ["取り込み元が取り込み先と同じ", m.a, "git merge dev/a"],
      ["取り込み元が引数にない", m.a, "git merge"],
    ];
    const results = cases.map(([, cwd, cmd, pre, post]) => {
      pre?.();
      const v = judge(cwd, cmd);
      post?.();
      return v;
    });
    // 同名（dev/a へ dev/a）の取り込みは git の no-op で、判定器は allow を返す（旧 brw merge の同名拒否は引き継がれない。判定器は変更しない）
    eq("branch-ops/7.1 保護・分岐元・宣言外・存在しない・detached の取り込みは判定で deny になる（同名の no-op は allow）", results, cases.map(([name]) => (name === "取り込み元が取り込み先と同じ" ? "allow" : "deny")));
    m.cleanup();
  }

  // ---- finish: 片付けの条件（遠隔の状態が不明、未 push の commit は残す） ----
  {
    const t = mkTeam();
    const w = mkWorktree(t.dir, "dev/fa");
    commitFile(w, "fa.txt", "fa");
    gitOut(w, "push", "-q", "origin", "dev/fa");
    landed(t, "dev/fa");
    gitOut(t.dir, "remote", "set-url", "origin", join(t.dir, "no-such-remote.git"));
    const r = brw(w, ["finish"]);
    eq("branch-ops/7.1 遠隔の状態を確認できないときは worktree を残す", [r.status, existsSync(w)], [1, true]);
    t.cleanup();
  }
  {
    // 取り込み後に積んだ、遠隔へ未 push の commit がある worktree は残す
    const t = mkTeam();
    const w = mkWorktree(t.dir, "dev/fb");
    commitFile(w, "fb.txt", "fb");
    gitOut(w, "push", "-q", "origin", "dev/fb");
    landed(t, "dev/fb");
    commitFile(w, "fb2.txt", "fb2");
    const r = brw(w, ["finish"]);
    eq("branch-ops/7.1 取り込み後に積んだ未 push の commit があれば残す", [r.status, existsSync(w)], [1, true]);
    t.cleanup();
  }
  {
    // squash マージ後に遠隔のブランチが削除された（GitHub の既定動作）ものは、旧版どおり片付ける
    const t = mkTeam();
    const w = mkWorktree(t.dir, "dev/sq");
    commitFile(w, "sq.txt", "squash-body");
    gitOut(w, "push", "-q", "origin", "dev/sq");
    // squash 相当: 同じ内容を別のメッセージの commit で入れる（元の commit と OID を一致させない）
    writeFileSync(join(t.dir, "sq.txt"), "squash-body");
    gitOut(t.dir, "add", "sq.txt");
    gitOut(t.dir, "commit", "-q", "-m", "squash sq.txt");
    gitOut(t.dir, "push", "-q", "origin", "develop");
    gitOut(t.dir, "push", "-q", "origin", "--delete", "dev/sq");
    const r = brw(w, ["finish"]);
    eq("branch-ops/7.1 squash 取り込み後に遠隔のブランチが削除されていれば片付ける", [r.status, existsSync(w)], [0, false]);
    t.cleanup();
  }
  {
    // squash 取り込み後、遠隔に無いまま手元にだけ commit を積んだものは残す
    const t = mkTeam();
    const w = mkWorktree(t.dir, "dev/sq2");
    commitFile(w, "sq2.txt", "squash-body");
    gitOut(w, "push", "-q", "origin", "dev/sq2");
    // squash 相当: 同じ内容を別のメッセージの commit で入れる（元の commit と OID を一致させない）
    writeFileSync(join(t.dir, "sq2.txt"), "squash-body");
    gitOut(t.dir, "add", "sq2.txt");
    gitOut(t.dir, "commit", "-q", "-m", "squash sq2.txt");
    gitOut(t.dir, "push", "-q", "origin", "develop");
    gitOut(t.dir, "push", "-q", "origin", "--delete", "dev/sq2");
    commitFile(w, "sq2-extra.txt", "local-only");
    const r = brw(w, ["finish"]);
    eq("branch-ops/7.1 squash 取り込み後に手元だけで積んだ commit があれば残す", [r.status, existsSync(w)], [1, true]);
    t.cleanup();
  }
  {
    // 遠隔に無く、内容も切り出し元に取り込まれていないブランチは残す（切り出し元には別の内容が入っている）
    const t = mkTeam();
    const w = mkWorktree(t.dir, "dev/fc");
    commitFile(w, "fc.txt", "branch-body");
    commitFile(t.dir, "fc.txt", "other-body");
    gitOut(t.dir, "push", "-q", "origin", "develop");
    const r = brw(w, ["finish"]);
    eq("branch-ops/7.1 遠隔に無く内容も切り出し元に取り込まれていないブランチは残す", [r.status, existsSync(w)], [1, true]);
    t.cleanup();
  }
  {
    // 遠隔に無くても、commit が切り出し元に取り込まれていれば片付ける
    const t = mkTeam();
    const w = mkWorktree(t.dir, "dev/fd");
    commitFile(w, "fd.txt", "fd");
    landed(t, "dev/fd");
    const r = brw(w, ["finish"]);
    eq("branch-ops/7.1 遠隔に無くても commit が取り込まれていれば片付ける", [r.status, existsSync(w)], [0, false]);
    t.cleanup();
  }
};
