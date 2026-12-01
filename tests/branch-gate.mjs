// ゲート（brw-branch-gate）の契約試験。selftest.mjs から呼ばれる。後続のタスクも、この関数に試験を追記する。
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gatherFacts, guidance, judgeEnterWorktree, planGate, shellQuote } from "../scripts/branch-gate.mjs";
import { decideHook, responseOf } from "../scripts/agent-hooks.mjs";
import { classifyCommand } from "../scripts/operation-policy.mjs";
import { normalizeConfig } from "../scripts/lib.mjs";
import { gitOut, mkRepoWithRemote } from "./support/git-fixture.mjs";
import { brwEntry } from "./support/brw-entry.mjs";

const BASE = {
  conclusion: "ブランチ作成を BRW の作成に置き換えました",
  commands: ["cd '/repo' && node 'brw.mjs' create 'dev/foo'"],
  reason: "作業場所を新しい worktree（/repo/.worktree/dev-foo）に移しました。",
};

// 特定の呼び出し側の語。案内の文面に入ってはならない
const CALLER_WORDS = /cc-sdd|kiro|\.kiro/i;

export const runBranchGateChecks = async (eq) => {
  // brw-core-slim 2.2: 案内は共通の render（見出し・次に実行・理由の最大 3 行）
  const text = guidance(BASE);
  const lines = text.split("\n");

  // ---- 書式の各行（作業場所・BRW 案内の行は持たない） ----
  eq("brw-branch-gate/3.1 案内は見出し（結論）・次に実行・理由の 3 行で出る", lines, [
    "[branch-release-workflow] ブランチ作成を BRW の作成に置き換えました",
    "次に実行: cd '/repo' && node 'brw.mjs' create 'dev/foo'",
    "理由: 作業場所を新しい worktree（/repo/.worktree/dev-foo）に移しました。",
  ]);
  eq("brw-branch-gate/3.6 理由が無いときは 2 行で終わる", guidance({ ...BASE, reason: undefined }).split("\n").length, 2);
  eq("brw-branch-gate/3.4 次に実行の行は、コマンドを変えずに出す（連続空白を保つ）", guidance({ ...BASE, commands: ["cd '/repo  name' && node 'brw.mjs' create 'dev/foo'"] }).split("\n")[1], "次に実行: cd '/repo  name' && node 'brw.mjs' create 'dev/foo'");

  // ---- 1 件の次の手順。先頭の 1 件を使い、選択肢を並べない（要件 3.5） ----
  eq("brw-branch-gate/3.5 コマンドが複数あるときは先頭の 1 件だけを次に実行に出す", guidance({ ...BASE, commands: ["brw create 'my-task'", "EnterWorktree で入る"] }).split("\n")[1], "次に実行: brw create 'my-task'");

  // ---- 使えないコマンドは例外にせず、brw check の 1 件にする（要件 3.4） ----
  const checkLine = "次に実行: node 'brw.mjs' check";
  const CHECK = guidance({ ...BASE, commands: [] }).split("\n")[1];
  eq("brw-branch-gate/3.4 コマンドが無いときは brw check の 1 件にする", CHECK.startsWith("次に実行: ") && CHECK.endsWith(" check"), true);
  eq("brw-branch-gate/3.4 プレースホルダ（<名前>）を含むコマンドは brw check の 1 件にする", guidance({ ...BASE, commands: ["node 'brw.mjs' create <名前>"] }).split("\n")[1].endsWith(" check"), true);
  eq("brw-branch-gate/3.4 500 文字を超えるコマンドは brw check の 1 件にする", guidance({ ...BASE, commands: [`echo '${"x".repeat(600)}'`] }).split("\n")[1].endsWith(" check"), true);
  eq("brw-branch-gate/3.4 改行を含むコマンドは brw check の 1 件にする", guidance({ ...BASE, commands: ["cd '/repo' &&\nnode 'brw.mjs' create 'dev/foo'"] }).split("\n")[1].endsWith(" check"), true);

  // ---- 結論が空のときは組み立てない ----
  eq("brw-branch-gate/3.1 結論が空の案内は組み立てない", (() => { try { guidance({ ...BASE, conclusion: "  " }); return "no-throw"; } catch { return "throw"; } })(), "throw");

  // ---- 同じ入力は同じ文面 ----
  eq("brw-branch-gate/4.5 同じ入力には毎回同じ文面を返す", [guidance(BASE) === guidance({ ...BASE }), guidance(BASE) === text], [true, true]);

  // ---- 特定の呼び出し側の語を含まない ----
  const kinds = [BASE, { ...BASE, reason: undefined }, { ...BASE, commands: ["brw create 'x'", "EnterWorktree で入る"] }];
  eq("brw-branch-gate/4.4 どの案内にも特定の呼び出し側の語を含まない", kinds.map((k) => CALLER_WORDS.test(guidance(k))), [false, false, false]);

  // ---- 資格情報らしい値は伏せる（結論・理由・コマンド） ----
  const secret = guidance({
    ...BASE,
    conclusion: "https://user:topsecret@example.com/x を使う",
    reason: "token は ghp_abcdefgh12345678 です。",
  });
  eq("brw-branch-gate/4.1 資格情報らしい値を伏せ、3 行以内を保つ", [
    secret.includes("topsecret"), secret.includes("ghp_abcdefgh12345678"),
    secret.includes("https://***@example.com/x"), secret.split("\n").length <= 3,
  ], [false, false, true, true]);
  const cmdSecret = guidance({ ...BASE, commands: ["git clone 'https://user:topsecret@example.com/a.git' && echo ghp_abcdefgh12345678"] }).split("\n")[1];
  eq("brw-branch-gate/4.1 コマンドの資格情報らしい値を伏せる", [cmdSecret.includes("topsecret"), cmdSecret.includes("ghp_abcdefgh12345678")], [false, false]);

  await runPlanGateChecks(eq);
};

// ---- 置き換えの計画（planGate）・引用（shellQuote）・git の状態（gatherFacts）の試験 ----
const BRW = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "brw.mjs");
const ROOT = mkdtempSync(join(tmpdir(), "brw-gate-plan-"));
// 操作の作業ディレクトリが本体と違う場合（サブディレクトリ）の試験用
const SUB = join(ROOT, "sub");
mkdirSync(SUB);
const CONFIG = normalizeConfig({ workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", namePattern: "^dev/[a-z0-9-]+$" });
// 試験の期待値は、実装とは別に書いた引用で作る（引用の実装の誤りを見逃さないため）
const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
const wtOf = (root, branch) => join(root, ".worktree", branch.replace(/\//g, "-"));
const factsOf = (over = {}) => ({
  mainRoot: ROOT,
  cwd: ROOT,
  currentBranch: "develop",
  mainBranch: "develop",
  worktreeOf: () => null,
  trackedChanges: 0,
  untrackedChanges: 0,
  branchExists: () => ({ local: false, origin: false }),
  declaredAt: () => true,
  ...over,
});
// 1 つのコマンドを分類し、その作成の操作を計画にかける（実際の分類結果を使う）
const planOf = (command, { host = "claude", facts = factsOf(), hasLeadingCd = false, cwd = ROOT, here = ROOT } = {}) => {
  const op = classifyCommand(command, cwd).operations.find((o) => o.kind === "create");
  // here: 今いる場所（フックの cwd）。既定は本体。操作の対象（facts.cwd）と違うときや不明のときは、案内は brw check の 1 件になる
  return planGate({ host, command, toolInput: { command }, op, config: CONFIG, facts, hasLeadingCd, unresolved: op.unresolved, here });
};

const runPlanGateChecks = async (eq) => {
  // ---- 素の作成（switch -c・checkout -b）は置き換えず拒否し、実行できる 1 件を案内する（brw-core-slim 3.2・U5） ----
  const wt = wtOf(ROOT, "dev/foo");
  const plain = planOf("git switch -c dev/foo");
  eq("brw-core-slim/3.2 適格な switch -c は deny になり、書き換えの項目（command）を持たない", [plain.verdict, plain.code, "command" in plain], ["deny", "gate-plain-create", false]);
  eq("brw-core-slim/3.2 案内の 2 行目は、実在する名前の brw create（プレースホルダを含まない）", plain.reason.split("\n")[1], `次に実行: node ${q(BRW)} create dev/foo`);
  eq("brw-core-slim/3.2 案内は 3 行以内で、見出し・次に実行・理由の順", [plain.reason.split("\n").length <= 3, plain.reason.split("\n")[0].startsWith("[branch-release-workflow] ")], [true, true]);
  eq("brw-core-slim/3.2 規則に合わない名前（Feature_X）の素の作成は、brw check の 1 件を案内する", planOf("git switch -c Feature_X").reason.split("\n")[1], `次に実行: node ${q(BRW)} check`);
  eq("brw-core-slim/3.2 規則に合わない名前（Feature_X）の checkout -b も、brw check の 1 件を案内する", planOf("git checkout -b Feature_X").reason.split("\n")[1], `次に実行: node ${q(BRW)} check`);
  eq("brw-core-slim/3.2 名前を取り出せない git switch -c は、brw check の 1 件を案内する", [planOf("git switch -c").verdict, planOf("git switch -c").reason.split("\n")[1]], ["deny", `次に実行: node ${q(BRW)} check`]);
  eq("brw-core-slim/3.2 名前を取り出せない git checkout -b $X は、brw check の 1 件を案内する", [planOf("git checkout -b $X").verdict, planOf("git checkout -b $X").reason.split("\n")[1]], ["deny", `次に実行: node ${q(BRW)} check`]);
  eq("brw-core-slim/3.2 案内の 2 行目に、プレースホルダ（<名前>）を含まない", [planOf("git switch -c").reason.includes("<名前>"), plain.reason.includes("<名前>")], [false, false]);
  // 開始点や作業ディレクトリに関係なく、素の作成は書き換えず拒否する（brw-core-slim 3.2）
  eq("brw-core-slim/3.2 開始点 origin/develop・develop の素の作成も deny（書き換えない）", [planOf("git switch -c dev/foo origin/develop").verdict, planOf("git switch -c dev/foo develop").verdict], ["deny", "deny"]);
  eq("brw-core-slim/3.2 cd で始まる素の作成も deny（書き換えない）", planOf(`cd ${q(ROOT)} && git switch -c dev/foo`, { hasLeadingCd: true }).verdict, "deny");
  eq("brw-core-slim/3.2 未追跡だけの素の作成も deny（案内の件数は出さない）", planOf("git switch -c dev/foo", { facts: factsOf({ untrackedChanges: 3 }) }).verdict, "deny");
  eq("brw-core-slim/3.2 素の作成の拒否は、作業場所（worktree）を作らない（案内に cd・worktree の移動を含まない）", planOf("git switch -c dev/foo").reason.includes("worktree へ移"), false);

  const special = join(ROOT, "a b'c");
  // 配置先の判定は本体の実体を要るため、本体のディレクトリを実在させる（2026-11-28 の更新）
  mkdirSync(special, { recursive: true });
  // cd の先は操作の作業ディレクトリ（ここでは本体と同じ）。仕様の更新で、引用の試験でも作業ディレクトリを合わせる
  const specialPlan = planOf(`cd ${q(special)} && git switch -c dev/foo`, { facts: factsOf({ mainRoot: special, cwd: special }), hasLeadingCd: true });
  // 単引用符を含む対象のパスは、コマンドを語に分けられない（'\'' の形）ため、案内に cd を組み立てず brw check の 1 件にする
  eq("brw-core-slim/3.2 単引用符を含む対象のパスは、対象を組み立てず brw check の 1 件にする", [specialPlan.verdict, specialPlan.reason.split("\n")[1]], ["deny", `次に実行: node ${q(BRW)} check`]);
  const spaced = join(ROOT, "a b");
  mkdirSync(spaced, { recursive: true });
  const spacedPlan = planOf(`cd ${q(spaced)} && git switch -c dev/foo`, { facts: factsOf({ mainRoot: spaced, cwd: spaced }), hasLeadingCd: true });
  eq("brw-core-slim/3.2 空白を含む対象のパスも、対象を移す形を作らず brw check の 1 件", [spacedPlan.verdict, spacedPlan.reason.split("\n")[1]], ["deny", `次に実行: node ${q(BRW)} check`]);
  // brw-core-slim 4.1: worktree add -b も書き換えず deny と brw create の 1 件（旧: rewrite）
  const wtAddPlan = planOf(`git worktree add -b dev/foo ${q(wt)} develop`);
  eq("brw-core-slim/4.1 worktree add -b で配置先の一致するパスは、書き換えず deny（brw create の 1 件）", [wtAddPlan.verdict, wtAddPlan.code, wtAddPlan.reason.split("\n")[1]], ["deny", "gate-branch-create", `次に実行: node ${q(BRW)} create dev/foo`]);

  // ---- 配置先の決まり（2026-11-28）: 旧置き場・生の `..`・判定できない配置先 ----
  const legacyWt = join(ROOT, ".claude", "worktrees", "dev-foo");
  const legacyAdd = planOf(`git worktree add -b dev/foo ${q(legacyWt)} develop`);
  eq("brw-branch-gate/1.5 旧置き場を指す git worktree add は gate-legacy-placement で拒否し、旧パス・新パス・移動の手順を示す", [
    legacyAdd.verdict, legacyAdd.code, legacyAdd.reason.includes(legacyWt), legacyAdd.reason.includes(wt), legacyAdd.reason.split("\n").length <= 3,
  ], ["deny", "gate-legacy-placement", true, true, true]);
  const dotdot = planOf(`git worktree add -b dev/foo ${q(`${ROOT}/.worktree/../dev-foo`)} develop`);
  eq("brw-branch-gate/1.5 配置先のパスに生の .. を含むときは、正規化の前に判定できないとして止める", [dotdot.verdict, dotdot.code, dotdot.reason.includes("..")], ["deny", "gate-unresolved", true]);
  const symRoot = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-symplace-")));
  symlinkSync(SUB, join(symRoot, ".worktree"));
  const symPlan = planOf("git switch -c dev/foo", { facts: factsOf({ mainRoot: symRoot, cwd: symRoot }) });
  eq("brw-branch-gate/5.1 配置先（.worktree）がシンボリックリンクのときは判定できないため、作らずに止める", [symPlan.verdict, symPlan.code], ["deny", "gate-unresolved"]);

  // brw-core-slim 4.1: git branch（--branch-only の作成）も書き換えず deny。案内は brw create <名前> の 1 件（作業場所は移さない形の案内は出さない）
  const branchOnly = planOf("git branch dev/foo");
  eq("brw-core-slim/4.1 git branch は書き換えず deny になり、2 行目は brw create <名前> の 1 件", [
    branchOnly.verdict, branchOnly.code, branchOnly.reason.split("\n")[1],
  ], ["deny", "gate-branch-create", `次に実行: node ${q(BRW)} create dev/foo`]);
  eq("brw-core-slim/4.1 git branch の案内は、作業場所の移動（cd）や --branch-only の形を含まない", [branchOnly.reason.includes(" cd "), branchOnly.reason.includes("--branch-only")], [false, false]);

  // 対象が今いる場所と違う git branch（cd 付き）は、対象を移す形を作らず brw check の 1 件（旧: サブシェルの branchOnly の書き換え）
  const subBranchOnly = planOf(`cd ${q(SUB)} && git branch dev/foo`, { facts: factsOf({ cwd: SUB }), hasLeadingCd: true });
  eq("brw-core-slim/4.1 cd 付きの git branch は対象を移す形を作らず、deny と brw check の 1 件", [subBranchOnly.verdict, subBranchOnly.reason.split("\n")[1]], ["deny", `次に実行: node ${q(BRW)} check`]);
  // Codex の案内は Claude と同じ（書き換えの有無で案内を変えない）
  const codexBranchOnly = planOf("git branch dev/foo", { host: "codex" });
  eq("brw-core-slim/4.1 Codex の git branch の拒否は、Claude と同じ理由・同じ 2 行目", [codexBranchOnly.verdict, codexBranchOnly.reason === branchOnly.reason], ["deny", true]);
  // 対象が今いる場所と違う branchOnly（cd 付き）の Codex の拒否は、対象を移す形を作らず brw check の 1 件
  const codexSubBranchOnly = planOf(`cd ${q(SUB)} && git branch dev/foo`, { host: "codex", facts: factsOf({ cwd: SUB }), hasLeadingCd: true });
  eq("brw-branch-gate/1.5 Codex の cd 付き branchOnly 拒否は brw check の 1 件", codexSubBranchOnly.reason.split("\n")[1], `次に実行: node ${q(BRW)} check`);
  // Codex でも素の作成は同じ 2 行目の案内（書き換えない・3.2 と U5 の同値）
  const codexSwitch = planOf("git switch -c dev/foo", { host: "codex" });
  eq("brw-core-slim/3.2 Codex の素の作成も Claude と同じ deny・同じ 2 行目（create dev/foo）", [codexSwitch.verdict, codexSwitch.code, codexSwitch.reason.split("\n")[1]], ["deny", "gate-plain-create", `次に実行: node ${q(BRW)} create dev/foo`]);
  // 作業ディレクトリが本体でない場合も、素の作成の案内は同じ 1 件（cd の手順を含まない）
  const subPlan = planOf(`cd ${q(SUB)} && git switch -c dev/foo`, { facts: factsOf({ cwd: SUB }), hasLeadingCd: true });
  eq("brw-core-slim/3.2 操作の対象が今いる場所と違うときは、対象を移す形を作らず brw check の 1 件", [subPlan.verdict, subPlan.reason.split("\n")[1]], ["deny", `次に実行: node ${q(BRW)} check`]);
  // branchOnly は追跡済みの変更があっても作業ツリーに触れないので置き換える
  eq("brw-core-slim/4.1 git branch は追跡済みの変更があっても、書き換えず deny（作業ツリーには触れないが、作成は brw create の 1 件）", planOf("git branch dev/foo", { facts: factsOf({ trackedChanges: 2 }) }).verdict, "deny");
  // 追跡済みの変更の拒否の案内は、操作の作業ディレクトリでの --carry の形
  const dirtySub = planOf("git switch -c dev/foo", { facts: factsOf({ cwd: SUB, trackedChanges: 2 }) });
  eq("brw-branch-gate/1.8 追跡済みの変更の拒否の案内は、同じ作業ディレクトリでの --carry を示す", dirtySub.reason.split("\n")[1].includes("--carry"), false);

  // ---- 拒否（deny）: 理由と次のコマンドを含む ----
  const denyCases = [
    ["規則外の名前（接頭辞は補わない）", "git switch -c foo", {}, "gate-name-invalid"],
    ["開始点が分岐元以外", "git switch -c dev/foo some-other", { facts: factsOf({ branchExists: (n) => ({ local: n === "some-other", origin: false }) }) }, "gate-start-unsupported"],
    ["開始点なしで現在のブランチが分岐元以外", "git switch -c dev/foo", { facts: factsOf({ currentBranch: "dev/x" }) }, "gate-start-unsupported"],
    ["配置先の外の worktree", "git worktree add -b dev/foo /elsewhere/dev-foo develop", {}, "gate-outside-placement"],
    ["他の操作と組み合わされた複合コマンド", "git switch -c dev/foo && git push", {}, "gate-compound"],
    ["記号を含むコマンド", "git switch -c dev/foo; echo x", {}, "gate-compound"],
    ["追跡済みの未コミットの変更がある", "git switch -c dev/foo", { facts: factsOf({ trackedChanges: 2 }) }, "gate-dirty"],
    ["既に存在するブランチ（再開は別の手順）", "git switch -c dev/foo", { facts: factsOf({ branchExists: () => ({ local: true, origin: false }) }) }, "gate-action-unsupported"],
    ["名前変更は置き換えない", "git branch -m dev/a dev/b", {}, "gate-action-unsupported"],
    ["強制作成（-C）は置き換えない", "git switch -C dev/foo", {}, "gate-action-unsupported"],
    ["孤立ブランチ（--orphan）は置き換えない", "git switch --orphan dev/foo", {}, "gate-action-unsupported"],
    ["強制更新（branch -f）は置き換えない", "git branch -f dev/foo", {}, "gate-action-unsupported"],
    ["追跡の指定は置き換えない", "git switch -c dev/foo --track origin/develop", {}, "gate-action-unsupported"],
    ["素の作成（switch -c）は Codex でも書き換えず拒否する", "git switch -c dev/foo", { host: "codex" }, "gate-plain-create"],
  ];
  for (const [label, command, opts, code] of denyCases) {
    const p = planOf(command, opts);
    eq(`brw-branch-gate/1.4〜1.8 ${label} は ${code} の拒否で、次のコマンドを含む`, [p.verdict, p.code, p.reason?.includes("次に実行: ")], ["deny", code, true]);
  }
  eq("brw-branch-gate/5.1 変数展開を含む作成先は、確定できないため拒否する", planOf('git switch -c "$X"').verdict, "deny");
  eq("brw-branch-gate/1.8 追跡済みの変更の拒否は 1 件（--carry なし）を次に実行にし、--carry は理由の 1 行で触れる", (() => {
    const p = planOf("git switch -c dev/foo", { facts: factsOf({ trackedChanges: 2 }) });
    const l = p.reason.split("\n");
    return [l.length <= 3, l[1].includes("create 'dev/foo'"), l[1].includes("--carry"), l[2]?.includes("--carry") === true];
  })(), [true, true, false, true]);

  // ---- 引用の往復（シェルに解釈させると元の値に戻る） ----
  const samples = ["plain", "a b", "it's", "$HOME `x` \"y\"", "a\\b", "line1\nline2", "日本語 ö", "--weird", ""];
  const back = execFileSync("bash", ["-c", `printf '%s\\0' ${samples.map(shellQuote).join(" ")}`], { encoding: "utf8" }).split("\0").slice(0, -1);
  eq("brw-branch-gate/1.1 shellQuote の値はシェルで元の値に戻る", back, samples);

  // ---- git の状態（gatherFacts）: 一時リポジトリで実際の値を確かめる ----
  const repo = mkdtempSync(join(tmpdir(), "brw-gate-facts-"));
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-C", repo, ...a], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "develop", repo], { stdio: "ignore" });
  g("commit", "-q", "--allow-empty", "-m", "初期");
  execFileSync("bash", ["-c", `printf 'a\\n' > ${q(join(repo, "a.txt"))}`]);
  g("add", "a.txt");
  g("commit", "-q", "-m", "a");
  execFileSync("bash", ["-c", `printf 'b\\n' >> ${q(join(repo, "a.txt"))}; printf 'u\\n' > ${q(join(repo, "u.txt"))}`]);
  const f = gatherFacts(repo);
  eq("brw-branch-gate/5.1 gatherFacts は本体・現在のブランチ・変更の件数を実際の値で返す", [
    f.mainRoot, f.currentBranch, f.trackedChanges, f.untrackedChanges, f.branchExists("develop").local, f.branchExists("develop").origin,
  ], [repo, "develop", 1, 1, true, false]);
  eq("brw-branch-gate/5.1 git の状態を読めないときは facts を作らない（確定できない）", gatherFacts(ROOT), null);

  // 未追跡の件数は、配置先（.worktree/）の配下を含めない（2026-11-28 の更新。要件 7.8）
  const pr = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-untracked-")));
  const pg = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-C", pr, ...a], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "develop", pr], { stdio: "ignore" });
  pg("commit", "-q", "--allow-empty", "-m", "初期");
  mkdirSync(join(pr, ".worktree", "keep"), { recursive: true });
  writeFileSync(join(pr, ".worktree", "keep", "x.txt"), "x\n");
  writeFileSync(join(pr, "u.txt"), "u\n");
  const pf = gatherFacts(pr);
  eq("brw-branch-gate/7.8 gatherFacts の未追跡の件数は、配置先の配下を除き、配置先の外の未追跡は数える", [pf.untrackedChanges, pf.trackedChanges], [1, 0]);
  const pNotice = planGate({ host: "claude", command: "git switch -c dev/foo", toolInput: {}, op: classifyCommand("git switch -c dev/foo", pr).operations.find((o) => o.kind === "create"), config: CONFIG, facts: pf, hasLeadingCd: false, unresolved: [], here: pr });
  eq("brw-core-slim/3.2 素の作成は未追跡の件数に関係なく deny（案内は 2 行目の create だけ）", [pNotice.verdict, pNotice.reason.split("\n")[1]], ["deny", `次に実行: node ${q(BRW)} create dev/foo`]);
  // 連携 worktree の中の同名の .worktree/ は、本体の配置先ではないため未追跡として数える（要件 1.9・7.8）
  const prl = join(mkdtempSync(join(tmpdir(), "brw-gate-untracked-linked-")), "wt");
  pg("worktree", "add", "-q", "-b", "dev/untracked-linked", prl);
  mkdirSync(join(prl, ".worktree", "keep"), { recursive: true });
  writeFileSync(join(prl, ".worktree", "keep", "y.txt"), "y\n");
  writeFileSync(join(prl, "v.txt"), "v\n");
  eq("brw-branch-gate/1.9 連携 worktree の中の .worktree/ は数え、本体の配置先の配下だけを除く（要件 7.8）", [gatherFacts(prl).untrackedChanges, gatherFacts(pr).untrackedChanges], [2, 1]);

  // 連携 worktree から操作するとき、置き換えは連携 worktree を作業ディレクトリにする（本体の状態は本体の値）
  const linked = join(mkdtempSync(join(tmpdir(), "brw-gate-linked-")), "wt");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "dev/linked", linked], { stdio: "ignore" });
  const fl = gatherFacts(linked);
  const linkedPlan = planGate({ host: "claude", command: "git switch -c dev/foo develop", toolInput: {}, op: classifyCommand("git switch -c dev/foo develop", linked).operations.find((o) => o.kind === "create"), config: CONFIG, facts: fl, hasLeadingCd: false, unresolved: [], here: linked });
  eq("brw-core-slim/3.2 連携 worktree からの素の作成も deny（書き換えない）", [linkedPlan.verdict, linkedPlan.code], ["deny", "gate-plain-create"]);
  eq("brw-branch-gate/5.1 連携 worktree の facts は、作業ディレクトリに連携 worktree・本体に本体を持つ", [fl.cwd === linked, fl.mainRoot === repo], [true, true]);
  eq("brw-branch-gate/3.1 gatherFacts は本体のブランチと、ブランチを使用中の worktree（本体を除く）を返す", [fl.mainBranch, fl.worktreeOf("dev/linked") === linked, fl.worktreeOf("develop"), fl.worktreeOf("dev/none")], ["develop", true, null, null]);
  eq("brw-branch-gate/3.4 detached HEAD への移動は作成の操作として分類されない", [
    classifyCommand("git switch --detach HEAD", repo).operations.some((o) => o.kind === "create"),
    classifyCommand("git checkout --detach HEAD", repo).operations.some((o) => o.kind === "create"),
  ], [false, false]);
  eq("brw-core-slim/3.2 連携 worktree から操作する素の作成の案内も、同じ 2 行目（create dev/foo）で、作業場所の移動を含まない", [linkedPlan.reason.split("\n")[1], linkedPlan.reason.includes("worktree へ移")], [`次に実行: node ${q(BRW)} create dev/foo`, false]);

  // ---- 既存の開発ブランチの再開（brw-core-slim 4.1: 書き換えず deny と brw resume の 1 件。旧: brw resume への置き換え） ----
  const resumeOp = (branch, over = {}) => ({ kind: "create", action: "resume", via: "switch", branch, start: null, branchOnly: false, cwd: ROOT, unresolved: [], ...over });
  const resumePlan = (command, op, { host = "claude", facts = factsOf({ branchExists: () => ({ local: true, origin: false }) }) } = {}) =>
    planGate({ host, command, toolInput: { command }, op, config: CONFIG, facts, hasLeadingCd: false, unresolved: op.unresolved, here: facts.cwd });
  const rwt = wtOf(ROOT, "dev/bar");
  const RESUME_LINE = `次に実行: node ${q(BRW)} resume 'dev/bar'`;
  const rp = resumePlan("git switch dev/bar", resumeOp("dev/bar"));
  eq("brw-core-slim/4.1 既存の開発ブランチへの切り替えは書き換えず deny になり、2 行目は brw resume の 1 件", [rp.verdict, rp.code, rp.reason.split("\n")[1]], ["deny", "gate-resume", RESUME_LINE]);
  eq("brw-core-slim/4.1 リモートにだけあるブランチの切り替えも、書き換えず deny（brw resume の 1 件）", (() => {
    const d = resumePlan("git switch dev/bar", { ...resumeOp("dev/bar"), action: "create" }, { facts: factsOf({ branchExists: () => ({ local: false, origin: true }) }) });
    return [d.verdict, d.reason.split("\n")[1]];
  })(), ["deny", RESUME_LINE]);
  eq("brw-core-slim/4.1 checkout の切り替えも、書き換えず deny（brw resume の 1 件）", resumePlan("git checkout dev/bar", resumeOp("dev/bar", { via: "checkout" })).verdict, "deny");
  const used = resumePlan("git switch dev/bar", resumeOp("dev/bar"), { facts: factsOf({ branchExists: () => ({ local: true, origin: false }), worktreeOf: () => "/elsewhere/dev-bar" }) });
  eq("brw-core-slim/4.1 既にそのブランチの worktree があっても、その場所へ移さず deny（brw resume の 1 件）", [used.verdict, used.code, used.reason.split("\n")[1]], ["deny", "gate-resume", RESUME_LINE]);
  eq("brw-core-slim/4.1 再開の拒否は固定の書式（3 行以内・特定の呼び出し側の語を含まない）で出る", (() => {
    const d = resumePlan("git switch dev/bar", resumeOp("dev/bar"), { facts: factsOf({ branchExists: () => ({ local: true, origin: false }), trackedChanges: 2, untrackedChanges: 1 }) });
    return [d.reason.split("\n").length <= 3, d.reason.split("\n")[0].startsWith("[branch-release-workflow] "), CALLER_WORDS.test(d.reason)];
  })(), [true, true, false]);
  eq("brw-branch-gate/1.5 worktree add <配置先> <既存ブランチ> は、書き換えず deny（再開先と一致しても brw resume の 1 件）。配置先が外なら gate-outside-placement", [
    resumePlan(`git worktree add ${rwt} dev/bar`, resumeOp("dev/bar", { via: "worktree", path: rwt })).verdict,
    resumePlan("git worktree add /elsewhere/x dev/bar", resumeOp("dev/bar", { via: "worktree", path: "/elsewhere/x" })).code,
  ], ["deny", "gate-outside-placement"]);
  // 旧置き場の worktree は、再開の再利用・path のどちらでも専用の拒否にする（2026-11-28 の更新）
  const legacyRes = join(ROOT, ".claude", "worktrees", "dev-bar");
  eq("brw-branch-gate/1.5 再開先の既存 worktree が旧置き場なら gate-legacy-placement で拒否する", (() => {
    const d = resumePlan("git switch dev/bar", resumeOp("dev/bar"), { facts: factsOf({ branchExists: () => ({ local: true, origin: false }), worktreeOf: () => legacyRes }) });
    return [d.verdict, d.code, d.reason.includes(legacyRes), d.reason.includes(rwt), d.reason.split("\n").length <= 3];
  })(), ["deny", "gate-legacy-placement", true, true, true]);
  eq("brw-branch-gate/1.5 worktree add の path が旧置き場の再開も gate-legacy-placement で拒否する", resumePlan(`git worktree add ${q(legacyRes)} dev/bar`, resumeOp("dev/bar", { via: "worktree", path: legacyRes })).code, "gate-legacy-placement");
  eq("brw-branch-gate/3.2 保護・分岐元への切り替えは置き換えず、通常の承認に任せる（ブランチを作らない）", [
    resumePlan("git switch main", resumeOp("main")).verdict,
    resumePlan("git switch develop", resumeOp("develop")).verdict,
    resumePlan("git switch main", resumeOp("main")).code,
  ], ["pass", "pass", "gate-resume-protected"]);
  eq("brw-branch-gate/3.3 存在を確認できない保護・分岐元ブランチへの切り替えも通さず止める", [
    resumePlan("git switch main", resumeOp("main"), { facts: factsOf({ branchExists: () => ({ local: false, origin: false }) }) }).code,
    resumePlan("git switch main", resumeOp("main"), { facts: factsOf({ branchExists: () => ({ local: false, origin: true }) }) }).verdict,
  ], ["gate-unresolved", "pass"]);
  eq("brw-branch-gate/3.1 宣言の開発ブランチでない切り替え先は、再開に置き換えず拒否する", (() => {
    const d = resumePlan("git switch feature/x", resumeOp("feature/x"));
    return [d.verdict, d.code, d.reason.includes("次に実行: ")];
  })(), ["deny", "gate-name-invalid", true]);
  eq("brw-branch-gate/3.3 切り替え先が既存のブランチと確認できないときは止める", [
    resumePlan("git switch dev/bar", resumeOp("dev/bar"), { facts: factsOf({ branchExists: () => ({ local: false, origin: false }) }) }).code,
    resumePlan("git switch dev/bar", resumeOp("dev/bar", { unresolved: ["切り替え先 'dev/bar' が既存のブランチと確認できません。"] })).code,
  ], ["gate-unresolved", "gate-unresolved"]);
  eq("brw-branch-gate/3.1 本体で使用中のブランチは再開に置き換えず拒否する", resumePlan("git switch dev/bar", resumeOp("dev/bar"), { facts: factsOf({ branchExists: () => ({ local: true, origin: false }), mainBranch: "dev/bar" }) }).code, "gate-action-unsupported");
  eq("brw-core-slim/4.1 codex の再開も Claude と同じ deny（gate-resume）で、2 行目は brw resume の 1 件", (() => {
    const d = resumePlan("git switch dev/bar", resumeOp("dev/bar"), { host: "codex" });
    return [d.verdict, d.code, d.reason.split("\n")[1]];
  })(), ["deny", "gate-resume", RESUME_LINE]);
  eq("brw-branch-gate/3.2 codex でも保護ブランチへの切り替えは通常の承認に任せる", resumePlan("git switch main", resumeOp("main"), { host: "codex" }).verdict, "pass");
  eq("brw-branch-gate/3.1 記号を含む切り替え先と、他のコマンドとの組み合わせは置き換えない", [
    resumePlan("git switch dev/bar", resumeOp("dev/$x")).code,
    planGate({ host: "claude", command: "git switch dev/bar && git push", toolInput: {}, op: resumeOp("dev/bar"), config: CONFIG, facts: factsOf({ branchExists: () => ({ local: true, origin: false }) }), hasLeadingCd: false, unresolved: [] }).code,
  ], ["gate-name-invalid", "gate-compound"]);


  // ---- EnterWorktree の判定（judgeEnterWorktree）: 実際の一時リポジトリで確かめる ----
  const er = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-enter-")));
  const eg = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-C", er, ...a], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "develop", er], { stdio: "ignore" });
  writeFileSync(join(er, ".branch-release-workflow.json"), JSON.stringify({ workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", namePattern: "^dev/[a-z0-9-]+$" }));
  eg("add", ".branch-release-workflow.json");
  eg("commit", "-q", "-m", "init");
  const inWt = join(er, ".worktree", "dev-foo");
  const outWt = join(realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-enter-out-"))), "out");
  const undeclWt = join(er, ".worktree", "feature-x");
  const detachedWt = join(er, ".worktree", "detached");
  eg("worktree", "add", "-q", "-b", "dev/foo", inWt);
  eg("worktree", "add", "-q", "-b", "dev/out", outWt);
  eg("worktree", "add", "-q", "-b", "feature/x", undeclWt);
  eg("worktree", "add", "-q", "--detach", detachedWt);
  // 旧置き場（.claude/worktrees/）に残った BRW の開発ブランチの worktree（2026-11-28 の更新で配置先として認めない）
  const oldWt = join(er, ".claude", "worktrees", "dev-old");
  eg("worktree", "add", "-q", "-b", "dev/old", oldWt);
  const enter = (input, cwd = er) => judgeEnterWorktree(input, cwd);
  // 配置先そのものが本体の外へのシンボリックリンクのリポジトリ（外にある開発ブランチの worktree を、配下と誤認しない）
  const sr = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-enter-sym-")));
  const sg = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-C", sr, ...a], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "develop", sr], { stdio: "ignore" });
  writeFileSync(join(sr, ".branch-release-workflow.json"), JSON.stringify({ workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" }));
  sg("add", ".branch-release-workflow.json");
  sg("commit", "-q", "-m", "init");
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-enter-sym-out-")));
  symlinkSync(elsewhere, join(sr, ".worktree"));
  sg("worktree", "add", "-q", "-b", "dev/sym", join(elsewhere, "dev-sym"));
  eq("brw-branch-gate/2.4 配置先が本体の外を指すシンボリックリンクのとき、その先の worktree は判定できないため通さない", enter({ path: join(sr, ".worktree", "dev-sym") }, sr).code, "gate-enter-unresolved");
  // 一覧に無い path でも、配置先がシンボリックリンクなら所属を判定できないため、一般の拒否ではなく判定不能として案内する（要件 5.1・2.4）
  eq("brw-branch-gate/5.1 配置先がシンボリックリンクで一覧に無い path は、判定できない旨を添えて gate-enter-unresolved で止める", (() => {
    const d = enter({ path: join(sr, ".worktree", "not-listed") }, sr);
    return [d.code, d.reason.includes("判定できない"), d.reason.includes("シンボリックリンク")];
  })(), ["gate-enter-unresolved", true, true]);
  eq("brw-branch-gate/2.2 BRW の開発ブランチの worktree への path 指定は通過する", enter({ path: inWt }).verdict, "pass");
  eq("brw-branch-gate/2.2 相対パス・末尾の区切り付きでも、同じ worktree なら通過する", [enter({ path: ".worktree/dev-foo" }).verdict, enter({ path: `${inWt}/` }).verdict], ["pass", "pass"]);
  eq("brw-branch-gate/2.2 worktree の中を作業場所にしていても通過する", enter({ path: inWt }, inWt).verdict, "pass");
  const byName = enter({ name: "dev/bar" });
  eq("brw-branch-gate/2.1 name 指定は拒否し、次に実行は brw create の 1 件、作成される worktree を理由の 1 行で示す", [
    byName.verdict, byName.code,
    byName.reason.split("\n")[1] === `次に実行: cd ${q(er)} && node ${q(BRW)} create 'dev/bar'`,
    byName.reason.split("\n")[2]?.includes(join(er, ".worktree", "dev-bar")) === true,
  ], ["deny", "gate-enter-name", true, true]);
  const badName = enter({ name: "My_Task" });
  eq("brw-branch-gate/2.1 命名規則に合わない name は、合う名前の付け方も案内する", [badName.code, badName.reason.includes("^dev/[a-z0-9-]+$"), badName.reason.split("\n")[1].endsWith(" check")], ["gate-enter-name", true, true]);
  eq("brw-branch-gate/2.1 name も path も無い（ランダム名の作成）は拒否する", [enter({}).code, enter(undefined).code, enter(null).code], ["gate-enter-name", "gate-enter-name", "gate-enter-name"]);
  eq("brw-branch-gate/2.3 BRW の配置先の外の worktree への path は拒否し、次に実行は brw check の 1 件にする（resume はプレースホルダのため）", (() => {
    const d = enter({ path: outWt });
    return [d.verdict, d.code, d.reason.includes("worktree ではありません"), d.reason.split("\n")[1]?.endsWith(" check")];
  })(), ["deny", "gate-enter-path", true, true]);
  eq("brw-branch-gate/2.3 宣言の開発ブランチでない worktree・detached HEAD・一覧に無い場所・本体への path は拒否する", [
    enter({ path: undeclWt }).code, enter({ path: detachedWt }).code, enter({ path: join(er, ".worktree", "nothing") }).code, enter({ path: er }).code,
  ], ["gate-enter-path", "gate-enter-path", "gate-enter-path", "gate-enter-path"]);
  // brw-core-slim 3.3: 検証できない移動（宣言外のブランチ・detached HEAD・一覧に無い場所・本体への path）は、どれも deny で、2 行目は brw check の 1 件（resume のプレースホルダにしない）
  eq("brw-core-slim/3.3 (d) 検証できない移動は deny で、次に実行は brw check の 1 件", [enter({ path: undeclWt }), enter({ path: detachedWt }), enter({ path: join(er, ".worktree", "nothing") }), enter({ path: er })].map((d) => [
    d.verdict, d.code, d.reason.split("\n")[1] === `次に実行: node ${q(BRW)} check`,
  ]), [
    ["deny", "gate-enter-path", true], ["deny", "gate-enter-path", true], ["deny", "gate-enter-path", true], ["deny", "gate-enter-path", true],
  ]);
  eq("brw-core-slim/3.3 (a)(c) 新規の作成（name）は deny、次に実行は brw create の 1 件、配置先の外（本体の外）への path は deny で brw check の 1 件", [
    enter({ name: "dev/bar" }).verdict, enter({ name: "dev/bar" }).code, /^次に実行: .*\bcreate 'dev\/bar'$/.test(enter({ name: "dev/bar" }).reason.split("\n")[1] ?? ""),
    enter({ path: outWt }).verdict, enter({ path: outWt }).code, enter({ path: outWt }).reason.split("\n")[1] === `次に実行: node ${q(BRW)} check`,
  ], ["deny", "gate-enter-name", true, "deny", "gate-enter-path", true]);
  eq("brw-branch-gate/2.4 name と path の両方・型の不正・空文字は、対象を確定できず止める", [
    enter({ name: "dev/a", path: inWt }).code, enter({ path: 5 }).code, enter({ name: ["x"] }).code, enter({ path: "" }).code, enter({ name: "a\nb" }).code,
  ], ["gate-enter-unresolved", "gate-enter-unresolved", "gate-enter-unresolved", "gate-enter-unresolved", "gate-enter-unresolved"]);
  eq("brw-branch-gate/2.4 明示された null・配列・文字列の入力は、path が許可対象でも通さない", [
    enter({ name: null, path: inWt }).code, enter({ name: "dev/a", path: null }).code, enter([inWt]).code, enter(inWt).code,
  ], ["gate-enter-unresolved", "gate-enter-unresolved", "gate-enter-unresolved", "gate-enter-unresolved"]);
  eq("brw-branch-gate/5.1 作業ディレクトリを確定できないときは止める", [enter({ path: inWt }, null).code, enter({ path: inWt }, "relative/dir").code, enter({ path: inWt }, join(er, "missing")).code], ["gate-enter-unresolved", "gate-enter-unresolved", "gate-enter-unresolved"]);
  eq("brw-branch-gate/5.1 git の実行に失敗するときは、リポジトリの外とは見なさず止める", (() => {
    const old = process.env.PATH;
    process.env.PATH = "/nonexistent-brw-test";
    try { return enter({ path: inWt }).code; } finally { process.env.PATH = old; }
  })(), "gate-enter-unresolved");
  eq("brw-branch-gate/5.3 BRW を導入していないリポジトリと、git の外は通す", (() => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-enter-plain-")));
    execFileSync("git", ["init", "-q", "-b", "develop", plain], { stdio: "ignore" });
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-enter-nogit-")));
    return [enter({ name: "x" }, plain).verdict, enter({ path: "/anywhere" }, outside).verdict];
  })(), ["pass", "pass"]);
  eq("brw-branch-gate/2.6 EnterWorktree の path が旧置き場の worktree は gate-enter-legacy で拒否し、旧パス・新パス・移動の手順を示す", (() => {
    const d = enter({ path: oldWt });
    return [d.verdict, d.code, d.reason.includes(oldWt), d.reason.includes(join(er, ".worktree", "dev-old")), d.reason.split("\n").length <= 3];
  })(), ["deny", "gate-enter-legacy", true, true, true]);
  eq("brw-branch-gate/2.4 EnterWorktree の path に生の .. を含むときは、正規化の前に判定できないとして止める", [
    enter({ path: `${er}/.worktree/../.worktree/dev-foo` }).code, enter({ path: ".worktree/../.worktree/dev-foo" }).code,
  ], ["gate-enter-unresolved", "gate-enter-unresolved"]);
  eq("brw-branch-gate/2.1 name 指定の案内は 3 行以内で、2 手の並び（1) 2)）を出さない", (() => {
    const l = byName.reason.split("\n");
    return [l.length <= 3, byName.reason.includes("1) "), byName.reason.includes("2) "), byName.reason.includes("2') ")];
  })(), [true, false, false, false]);
  eq("brw-branch-gate/2.3 gate-enter-path の拒否の案内は 3 行以内で、次に実行の行を持つ", (() => {
    const d = enter({ path: outWt });
    return [d.reason.split("\n").length <= 3, d.reason.split("\n")[1]?.startsWith("次に実行: ")];
  })(), [true, true]);
  // 2.1・2.3・5.1: `..` を含む path の拒否と、配置先のシンボリックリンクによる判定不能の拒否（一覧にある・無い）も、
  // 承認の注意・移れない旨・cd の代替の 3 点を含む（タスク 6.7 のレビュー指摘）
  const threePoints = (r) => [r.split("\n").length <= 3, r.split("\n")[1]?.startsWith("次に実行: ") === true];
  eq("brw-branch-gate/2.1 EnterWorktree の path に .. を含む拒否も、承認・移れない旨・cd の代替の 3 点を含む", (() => {
    const d = enter({ path: `${er}/.worktree/../.worktree/dev-foo` });
    return [d.code, ...threePoints(d.reason)];
  })(), ["gate-enter-unresolved", true, true]);
  eq("brw-branch-gate/5.1 配置先のシンボリックリンクによる判定不能の拒否（一覧にある・無い）も、承認・移れない旨・cd の代替の 3 点を含む", (() => {
    const listed = enter({ path: join(sr, ".worktree", "dev-sym") }, sr);
    const unlisted = enter({ path: join(sr, ".worktree", "not-listed") }, sr);
    return [listed.code, ...threePoints(listed.reason), unlisted.code, ...threePoints(unlisted.reason)];
  })(), ["gate-enter-unresolved", true, true, "gate-enter-unresolved", true, true]);
  writeFileSync(join(er, ".branch-release-workflow.json"), "{ broken");
  eq("brw-branch-gate/5.1 宣言ファイルが不正なときは規則を確認できず止める", enter({ path: inWt }).code, "gate-enter-unresolved");
  eq("brw-branch-gate/2.5 拒否の案内は他の入口と同じ固定の書式で、特定の呼び出し側の語を含まない", [
    byName.reason.split("\n")[1]?.startsWith("次に実行: "), byName.reason.split("\n")[0].startsWith("[branch-release-workflow] "), CALLER_WORDS.test(byName.reason),
    enter({ path: outWt }, er).reason === enter({ path: outWt }, er).reason,
  ], [true, true, false, true]);


  // ---- フックへの接続（decideHook・responseOf）: 実際の一時リポジトリで確かめる ----
  const hr = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-hook-")));
  const hg = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-C", hr, ...a], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "develop", hr], { stdio: "ignore" });
  writeFileSync(join(hr, ".branch-release-workflow.json"), JSON.stringify({ workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", namePattern: "^dev/[a-z0-9-]+$" }));
  hg("add", "."); hg("commit", "-q", "-m", "init");
  hg("branch", "dev/existing"); hg("branch", "main");
  const hook = (host, tool, input) => decideHook(host, "PreToolUse", { tool_name: tool, tool_input: input, cwd: hr });
  const bash = (host, command) => hook(host, "Bash", { command });
  const hwt = join(hr, ".worktree", "dev-foo");
  const rw = bash("claude", "git switch -c dev/foo");
  const rwResp = responseOf("claude", "PreToolUse", rw);
  eq("brw-core-slim/3.2 Claude Code は素の作成を deny にし、応答に書き換えの項目（updatedInput）を含めない", [rw.verdict, rwResp.hookSpecificOutput.permissionDecision, "updatedInput" in rwResp.hookSpecificOutput], ["deny", "deny", false]);
  eq("brw-core-slim/3.2 Claude Code の案内の 2 行目は、実在する名前の brw create", rwResp.hookSpecificOutput.permissionDecisionReason.split("\n")[1], `次に実行: node ${q(BRW)} create dev/foo`);
  // 既存の開発ブランチへの切り替えは、説明・タイムアウトを含む入力でも書き換えず deny（brw-core-slim 4.1。旧: updatedInput で書き換え）
  const keep = decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git switch dev/existing", description: "作る", timeout: 5000 }, cwd: hr });
  eq("brw-core-slim/4.1 既存の開発ブランチへの切り替えは、説明・タイムアウトを含む入力でも deny で、書き換えの項目を持たない", [keep.verdict, responseOf("claude", "PreToolUse", keep).hookSpecificOutput.permissionDecision, "updatedInput" in responseOf("claude", "PreToolUse", keep).hookSpecificOutput], ["deny", "deny", false]);
  const cx = bash("codex", "git switch -c dev/foo");
  const cxResp = responseOf("codex", "PreToolUse", cx);
  eq("brw-core-slim/3.2 Codex も同じ入力を deny にし、応答に書き換えの項目を含めない（Codex の応答は PreToolUse の deny）", [cx.verdict, cx.code, cxResp.hookSpecificOutput.permissionDecision, cxResp.hookSpecificOutput.permissionDecisionReason.includes("次に実行: "), "updatedInput" in cxResp.hookSpecificOutput], ["deny", "gate-plain-create", "deny", true, false]);
  eq("brw-branch-gate/4.2 拒否の応答は、案内の 3 行の書式（見出し・次に実行・理由）を改行ごと保つ", cxResp.hookSpecificOutput.permissionDecisionReason.split("\n").slice(0, 3).map((l) => l.split(" ")[0]), ["[branch-release-workflow]", "次に実行:", "理由:"]);
  eq("brw-branch-gate/1.6 Codex の PermissionRequest でも、書き換えず拒否を返す", responseOf("codex", "PermissionRequest", cx).hookSpecificOutput.decision.behavior, "deny");
  // ---- brw-core-slim 4.1: 素の作成以外の書き換え（再開・git branch・worktree add -b）は廃止し、deny と 1 件の案内にする ----
  // 応答に書き換えの項目（updatedInput）が無いことを、Claude と Codex の両方で確かめる
  const noUpdated = (resp) => !("updatedInput" in resp.hookSpecificOutput);
  const rsClaude = bash("claude", "git switch dev/existing");
  const rsClaudeResp = responseOf("claude", "PreToolUse", rsClaude);
  eq("brw-core-slim/4.1 既存の開発ブランチへの git switch は deny になり、応答に updatedInput を含めない", [rsClaude.verdict, rsClaudeResp.hookSpecificOutput.permissionDecision, noUpdated(rsClaudeResp)], ["deny", "deny", true]);
  eq("brw-core-slim/4.1 再開の案内の 2 行目は、実在するブランチの brw resume の 1 件", rsClaudeResp.hookSpecificOutput.permissionDecisionReason.split("\n")[1], `次に実行: node ${q(BRW)} resume 'dev/existing'`);
  const gbClaude = bash("claude", "git branch dev/foo");
  const gbClaudeResp = responseOf("claude", "PreToolUse", gbClaude);
  eq("brw-core-slim/4.1 git branch は deny になり、応答に updatedInput を含めない", [gbClaude.verdict, gbClaudeResp.hookSpecificOutput.permissionDecision, noUpdated(gbClaudeResp)], ["deny", "deny", true]);
  eq("brw-core-slim/4.1 git branch の案内の 2 行目は brw create <名前> の 1 件", gbClaudeResp.hookSpecificOutput.permissionDecisionReason.split("\n")[1], `次に実行: node ${q(BRW)} create dev/foo`);
  const wbClaude = bash("claude", `git worktree add -b dev/foo ${q(hwt)} develop`);
  const wbClaudeResp = responseOf("claude", "PreToolUse", wbClaude);
  eq("brw-core-slim/4.1 worktree add -b は deny になり、応答に updatedInput を含めない", [wbClaude.verdict, wbClaudeResp.hookSpecificOutput.permissionDecision, noUpdated(wbClaudeResp)], ["deny", "deny", true]);
  eq("brw-core-slim/4.1 worktree add -b の案内の 2 行目は brw create <名前> の 1 件", wbClaudeResp.hookSpecificOutput.permissionDecisionReason.split("\n")[1], `次に実行: node ${q(BRW)} create dev/foo`);
  const rsCodex = responseOf("codex", "PreToolUse", bash("codex", "git switch dev/existing"));
  const gbCodex = responseOf("codex", "PreToolUse", bash("codex", "git branch dev/foo"));
  eq("brw-core-slim/4.1 Codex の再開と git branch も deny で、応答に updatedInput を含めない", [rsCodex.hookSpecificOutput.permissionDecision, noUpdated(rsCodex), gbCodex.hookSpecificOutput.permissionDecision, noUpdated(gbCodex)], ["deny", true, "deny", true]);
  eq("brw-core-slim/4.1 Codex の再開の案内の 2 行目は brw resume の 1 件", rsCodex.hookSpecificOutput.permissionDecisionReason.split("\n")[1], `次に実行: node ${q(BRW)} resume 'dev/existing'`);
  // 書き換えの判定を応答に変換する経路が無い（responseOf は rewrite を応答にしない）
  eq("brw-core-slim/4.1 rewrite の判定は応答にしない（updatedInput を出す経路が無い）", responseOf("claude", "PreToolUse", { verdict: "rewrite", command: "node x", reason: "r", toolInput: {} }), null);

  const rs = bash("claude", "git switch dev/existing");
  eq("brw-core-slim/4.1 既存の開発ブランチへの切り替えは、brw resume の 1 件の deny になる（書き換えない）", [rs.verdict, rs.code], ["deny", "gate-resume"]);
  eq("brw-branch-gate/3.2 保護ブランチへの切り替えは、書き換えも拒否もせず通常の承認に任せる", [bash("claude", "git switch main").verdict, responseOf("claude", "PreToolUse", bash("claude", "git switch main"))], ["pass", null]);
  const un = bash("claude", 'git switch -c "$X"');
  eq("brw-branch-gate/4.2 対象を確定できない拒否にも、案内の見出しと次のコマンドの行を付ける", [un.verdict, responseOf("claude", "PreToolUse", un).hookSpecificOutput.permissionDecisionReason.split("\n")[1]?.startsWith("次に実行: "), responseOf("claude", "PreToolUse", un).hookSpecificOutput.permissionDecisionReason.includes("次に実行: ")], ["deny", true, true]);
  eq("brw-branch-gate/1.4 規則外の名前は書き換えず拒否し、2 行目に brw check の 1 件を示す", [bash("claude", "git switch -c Foo").code, responseOf("claude", "PreToolUse", bash("claude", "git switch -c Foo")).hookSpecificOutput.permissionDecisionReason.split("\n")[1]], ["gate-name-invalid", `次に実行: node ${q(BRW)} check`]);
  // ---- 操作の対象が今いる場所と違うとき（brw-core-slim 3.2・レビューの指摘）: 案内の 2 行目は対象で実行される形にする ----
  const OTHER_CFG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", namePattern: "^dev/[a-z0-9-]+$" };
  // 分岐元（develop）の上に作る（素の作成の開始点が分岐元のときの、通常の案内の形を見る）
  const other = mkRepoWithRemote({ branch: "develop", config: OTHER_CFG, register: true });
  gitOut(other.dir, "push", "-q", "origin", "develop");
  const OTHER = realpathSync(other.dir);
  const line2 = (d) => String(d.reason ?? "").split("\n")[1] ?? "";
  const hasBranchIn = (dir, b) => execFileSync("git", ["-C", dir, "branch", "--list", b], { encoding: "utf8" }).trim() !== "";
  // (a) cd で別のリポジトリを指した素の作成は、その対象へ移してから作る形（引用つき）
  const viaCd = hook("claude", "Bash", { command: `cd ${q(OTHER)} && git switch -c dev/foo` });
  eq("brw-core-slim/3.2 (a) cd で別のリポジトリを指した素の作成: 2 行目は対象へ移す形を作らず brw check の 1 件", line2(viaCd), `次に実行: node ${q(BRW)} check`);
  // (b) git -C で別のリポジトリを指した素の作成も同じ（対象の cd を含む）
  const viaC = hook("claude", "Bash", { command: `git -C ${q(OTHER)} switch -c dev/foo` });
  eq("brw-core-slim/3.2 (b) git -C で別のリポジトリを指した素の作成: 2 行目は対象へ移す形を作らず brw check の 1 件", line2(viaC), `次に実行: node ${q(BRW)} check`);
  // (c) フックの cwd が別のリポジトリ（対象 = 今いる場所）のときは、短い形（cd なし）のまま
  const inOther = decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git switch -c dev/foo" }, cwd: OTHER });
  eq("brw-core-slim/3.2 (c) cwd が対象（別のリポジトリ）と同じときは、短い形（cd なし）のまま", line2(inOther), `次に実行: node ${q(BRW)} create dev/foo`);
  // (d) 対象が今いる場所と同じ（cd も -C も無い）の素の作成は、短い形のまま
  eq("brw-core-slim/3.2 (d) 対象が今いる場所と同じなら、短い形（cd なし）のまま", line2(bash("claude", "git switch -c dev/foo")), `次に実行: node ${q(BRW)} create dev/foo`);
  // 実行の確認: (a)(b) の 2 行目を、今いる場所（hr）から実行すると、対象（OTHER）にだけブランチができる（案内の brw は配布 clone の brw に差し替える）
  const runGuided = (d) => {
    const cmd = line2(d).replace(/^次に実行: /, "").split(q(BRW)).join(q(brwEntry()));
    return spawnSync("sh", ["-c", cmd], { cwd: hr, encoding: "utf8", env: { PATH: process.env.PATH, HOME: hr, TMPDIR: hr, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, timeout: 120000 });
  };
  const exA = runGuided(viaCd);
  eq("brw-core-slim/3.2 (a) 案内の brw check を実行しても、どの作業ツリーにもブランチは作られない", [hasBranchIn(OTHER, "dev/foo"), hasBranchIn(hr, "dev/foo")], [false, false]);
  // ---- 対象パスの解決（レビュー 2 回目）: `..` はシンボリックリンク越しに Git と食い違う。案内の対象は、実際の Git の対象だけにする ----
  mkdirSync(join(OTHER, "sub"));
  mkdirSync(join(hr, "sub"));
  symlinkSync(join(OTHER, "sub"), join(hr, "link"));
  const CHECK_NEXT = `次に実行: node ${q(BRW)} check`;
  const gitTop = (dirArg) => execFileSync("git", ["-C", dirArg, "rev-parse", "--show-toplevel"], { encoding: "utf8", cwd: hr }).trim();
  eq("brw-core-slim/3.2 前提: git -C link/.. の実際の対象は OTHER（字句的な解決の hr とは違う）", [realpathSync(gitTop("link/..")), realpathSync.native(`${hr}/link/..`)], [OTHER, OTHER]);
  eq("brw-core-slim/3.2 (a) シンボリックリンク越しの git -C link/.. は、対象が食い違うため check", line2(hook("claude", "Bash", { command: "git -C link/.. switch -c dev/ln" })), CHECK_NEXT);
  eq("brw-core-slim/3.2 (a) 一致する git -C sub/.. も、-C を含むため対象を移す形を作らず check", line2(hook("claude", "Bash", { command: "git -C sub/.. switch -c dev/ln" })), CHECK_NEXT);
  eq("brw-core-slim/3.2 (b) 存在しない対象（git -C /no/such/dir）は check", line2(hook("claude", "Bash", { command: "git -C /no/such/dir switch -c dev/ln" })), CHECK_NEXT);
  eq("brw-core-slim/3.2 (c) cd と相対の -C の連鎖も、対象を移す形なので check", line2(hook("claude", "Bash", { command: `cd ${q(OTHER)} && git -C sub/.. switch -c dev/ln` })), CHECK_NEXT);
  eq("brw-core-slim/3.2 (c) cd の先から見て存在しない相対の -C は、連鎖を解決できないため check", line2(hook("claude", "Bash", { command: `cd ${q(OTHER)} && git -C nosuch/.. switch -c dev/ln` })), CHECK_NEXT);
  eq("brw-core-slim/3.2 (c) -C が複数の形（相対の連鎖を含む）は、対象を確定できないため check", line2(hook("claude", "Bash", { command: `git -C sub -C ${q(OTHER)} switch -c dev/ln` })), CHECK_NEXT);
  // (d) 対象パスに ghp_ で始まるトークン様の語を含むディレクトリ名は、伏せ字で変わるため check（*** を含む別の場所を指さない）
  const tokenRoot = mkdtempSync(join(tmpdir(), "brw-gate-tok-"));
  const tokenDir = join(tokenRoot, "ghp_abcdefgh12345678x");
  execFileSync("git", ["clone", "-q", OTHER, tokenDir], { stdio: "ignore" });
  eq("brw-core-slim/3.2 (d) 対象パスに ghp_ トークン様の語を含むときは check（*** を含む別の形にしない）", line2(hook("claude", "Bash", { command: `git -C ${q(tokenDir)} switch -c dev/ln` })), CHECK_NEXT);
  rmSync(tokenRoot, { recursive: true, force: true });
  other.cleanup();
  eq("brw-branch-gate/5.5 照会だけの git コマンドは妨げない", [bash("claude", "git status").verdict, bash("claude", "git branch --list").verdict, bash("claude", "git worktree list").verdict], ["pass", "pass", "pass"]);
  const eh = hook("claude", "EnterWorktree", { name: "dev/bar" });
  eq("brw-branch-gate/2.1 EnterWorktree の name 指定は、2 手の案内つきで拒否する", [eh.verdict, eh.code, responseOf("claude", "PreToolUse", eh).hookSpecificOutput.permissionDecisionReason.includes("次に実行: cd ")], ["deny", "gate-enter-name", true]);
  const pre = join(hr, ".worktree", "dev-pre");
  hg("worktree", "add", "-q", "-b", "dev/pre", pre);
  eq("brw-branch-gate/2.2 BRW の worktree への path 指定は、応答なしで通す", [hook("claude", "EnterWorktree", { path: pre }).verdict], ["pass"]);
  eq("brw-branch-gate/5.3 宣言の無いリポジトリでは、作成も EnterWorktree も何も返さない", (() => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-hook-plain-")));
    execFileSync("git", ["init", "-q", "-b", "develop", plain], { stdio: "ignore" });
    const h = (tool, input) => decideHook("claude", "PreToolUse", { tool_name: tool, tool_input: input, cwd: plain });
    return [h("Bash", { command: "git switch -c foo" }).verdict, h("EnterWorktree", { name: "x" }).verdict];
  })(), ["pass", "pass"]);
  eq("brw-branch-gate/1.7 BRW を導入していないリポジトリでは、ブランチ・worktree の作成を拒否も置き換えもしない", (() => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-hook-nodecl-")));
    execFileSync("git", ["init", "-q", "-b", "develop", plain], { stdio: "ignore" });
    const h = (command) => decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: plain });
    return ["git switch -c foo", "git checkout -b foo", "git branch foo", "git worktree add -b foo ../foo"].map((c) => h(c).verdict);
  })(), ["pass", "pass", "pass", "pass"]);
  eq("brw-branch-gate/5.4 同じ入力の判定結果（置き換え可否を除く）は、Claude Code と Codex で同じ", [
    bash("claude", "git switch -c Foo").code === bash("codex", "git switch -c Foo").code,
    bash("claude", "git switch -c dev/a && git push").code === bash("codex", "git switch -c dev/a && git push").code,
  ], [true, true]);

  // ---- brw-core-slim 2.2: 案内は共通の render（見出し・次に実行・理由の 3 行）を通る ----
  // 旧い行（BRW 案内・作業場所）を持たず、2 行目が次に実行の 1 件、全体は 3 行以内
  const threeLineShape = (t) => {
    const l = String(t).split("\n");
    return [l.length <= 3, l[1]?.startsWith("次に実行: ") === true, /BRW 案内|作業場所:/.test(t)];
  };
  // 例外で止まらないよう、呼び出しの結果（例外の文言を含む）を比べる
  const safeGuidance = (input) => { try { return guidance(input); } catch (e) { return `throw: ${e.message}`; } };
  eq("brw-core-slim/2.2 guidance は結論・次に実行・理由の 3 行で出る（作業場所の行を持たない）", safeGuidance({
    conclusion: "結論です", commands: ["node 'b' create 'dev/foo'"], reason: "理由です",
  }), "[branch-release-workflow] 結論です\n次に実行: node 'b' create 'dev/foo'\n理由: 理由です");
  eq("brw-core-slim/2.2 規則外の名前の拒否は 3 行以内で、2 行目が次に実行、旧い行を含まない", threeLineShape(planOf("git switch -c Foo").reason), [true, true, false]);
  eq("brw-core-slim/2.2 保護ブランチの作成の拒否も 3 行以内で、次に実行の 1 件を持つ", threeLineShape(planOf("git switch -c main").reason), [true, true, false]);
  eq("brw-core-slim/2.2 追跡済みの変更の拒否は、次に実行が --carry なしの brw create の 1 件", (() => {
    const p = planOf("git switch -c dev/foo", { facts: factsOf({ trackedChanges: 2 }) });
    const l = p.reason.split("\n");
    return [l.length <= 3, l[1]?.startsWith("次に実行: ") === true, l[1]?.includes("--carry") === false, l[1]?.includes("create 'dev/foo'") === true];
  })(), [true, true, true, true]);
  eq("brw-core-slim/2.2 追跡済みの変更の拒否の理由は --carry に触れる（1 行）", (() => {
    const p = planOf("git switch -c dev/foo", { facts: factsOf({ trackedChanges: 2 }) });
    return p.reason.split("\n")[2]?.includes("--carry") === true;
  })(), true);

  // ---- brw-core-slim 3.2 追記: 案内の create・resume は、単独の git 操作で今いる場所と対象が同じときだけ示す（対象を移す形は再現しない） ----
  const CHECK_LINE = `次に実行: node ${q(BRW)} check`;
  const second = (p) => p.reason.split("\n")[1];
  const CREATE_LINE = `次に実行: node ${q(BRW)} create dev/foo`;
  // 同じ場所・単独の作成は、cd を付けない create の 1 件（git switch -c と git checkout -b の両方）
  eq("brw-core-slim/3.2 追記 同じ場所の git switch -c は、cd を付けない create の 1 件", second(planOf("git switch -c dev/foo")), CREATE_LINE);
  eq("brw-core-slim/3.2 追記 同じ場所の git checkout -b は、cd を付けない create の 1 件", second(planOf("git checkout -b dev/foo")), CREATE_LINE);
  eq("brw-core-slim/3.2 追記 Codex の同じ場所の素の作成も、cd を付けない create の 1 件", second(planOf("git switch -c dev/foo", { host: "codex" })), CREATE_LINE);
  // 対象を移す・確定できない形は、すべて brw check の 1 件（元の対象は確認していないと理由に書く）
  const symLink = join(ROOT, "lnk-up");
  symlinkSync(SUB, symLink);
  const uncertain = [
    ["cd sub && の形", "cd sub && git switch -c dev/foo", { hasLeadingCd: true, facts: factsOf({ cwd: SUB }) }],
    ["cd ./sub && の形", "cd ./sub && git switch -c dev/foo", { hasLeadingCd: true, facts: factsOf({ cwd: SUB }) }],
    ["git -C sub の形", "git -C sub switch -c dev/foo", { facts: factsOf({ cwd: SUB }) }],
    ["git -C の複数", `git -C ${q(SUB)} -C ${q(ROOT)} switch -c dev/foo`, {}],
    ["シンボリックリンクと .. の形", "cd lnk-up/.. && git switch -c dev/foo", { hasLeadingCd: true }],
    ["複合コマンド", "git switch -c dev/foo && git push", {}],
    ["展開を含む作成", 'git switch -c "$X"', {}],
    ["今いる場所が不明", "git switch -c dev/foo", { here: null }],
    ["今いる場所が存在しない", "git switch -c dev/foo", { here: join(ROOT, "nope") }],
    ["対象が今いる場所と違う（cd なし）", "git switch -c dev/foo", { facts: factsOf({ cwd: SUB }) }],
  ];
  for (const [label, command, opts] of uncertain) {
    const p = planOf(command, opts);
    eq(`brw-core-slim/3.2 追記 ${label} は brw check の 1 件（対象を移す形を作らない）`, [p.verdict, second(p)], ["deny", CHECK_LINE]);
  }
  // CDPATH が設定されていても、cd の形は再現せず brw check の 1 件にする
  const prevCdpath = process.env.CDPATH;
  process.env.CDPATH = ROOT;
  const cdpathPlan = planOf("cd sub && git switch -c dev/foo", { hasLeadingCd: true, facts: factsOf({ cwd: SUB }) });
  if (prevCdpath === undefined) delete process.env.CDPATH;
  else process.env.CDPATH = prevCdpath;
  eq("brw-core-slim/3.2 追記 CDPATH を設定した cd sub の形も brw check の 1 件", [cdpathPlan.verdict, second(cdpathPlan)], ["deny", CHECK_LINE]);
  // 既存のブランチ（再開の案内）も、同じ規則（同じ場所だけ cd なしの resume）
  const existsLocal = factsOf({ branchExists: () => ({ local: true, origin: false }) });
  eq("brw-core-slim/3.2 追記 既存のブランチへの切り替えは、同じ場所なら cd なしの resume の 1 件", second(planOf("git switch -c dev/foo", { facts: existsLocal })), `次に実行: node ${q(BRW)} resume 'dev/foo'`);
  const existsCd = planOf("cd sub && git switch -c dev/foo", { hasLeadingCd: true, facts: factsOf({ cwd: SUB, branchExists: () => ({ local: true, origin: false }) }) });
  eq("brw-core-slim/3.2 追記 既存のブランチへの cd 付きの切り替えは brw check の 1 件", [existsCd.verdict, second(existsCd)], ["deny", CHECK_LINE]);
  // 配置先を判定できない再開の拒否も、同じ規則（cd 付きは brw check、同じ場所は cd なしの resume）
  const symFacts = factsOf({ mainRoot: symRoot, cwd: symRoot, branchExists: () => ({ local: true, origin: false }) });
  const symCd = planOf(`cd ${q(symRoot)} && git switch dev/foo`, { hasLeadingCd: true, facts: symFacts });
  eq("brw-core-slim/3.2 追記 配置先を判定できない再開の拒否は、cd 付きなら brw check の 1 件", [symCd.verdict, symCd.code, second(symCd)], ["deny", "gate-unresolved", CHECK_LINE]);
  // 分類（operation-policy）は既存のブランチの有無を見ないため、再開の操作を直接渡して確かめる
  const symOp = { kind: "create", action: "resume", via: "switch", branch: "dev/foo", start: null, branchOnly: false, cwd: symRoot, unresolved: [] };
  const symSame = planGate({ host: "claude", command: "git switch dev/foo", toolInput: {}, op: symOp, config: CONFIG, facts: symFacts, hasLeadingCd: false, unresolved: [], here: symRoot });
  eq("brw-core-slim/3.2 追記 配置先を判定できない再開の拒否は、同じ場所なら cd なしの resume の 1 件", [symSame.code, second(symSame)], ["gate-unresolved", `次に実行: node ${q(BRW)} resume 'dev/foo'`]);
  // 同じ場所の実行は、対象へ移す cd を持たない（案内の文面に cd が出ない）
  eq("brw-core-slim/3.2 追記 同じ場所の案内には cd が出ない", [planOf("git switch -c dev/foo").reason.includes("cd "), planOf("git checkout -b dev/foo").reason.includes("cd ")], [false, false]);
  // ---- brw-core-slim 3.2 追記（5 回目のレビュー）: EnterWorktree の判定の途中で例外が起きても、拒否は brw check の 1 件（ReferenceError にしない） ----
  {
    const eDir = realpathSync(mkdtempSync(join(tmpdir(), "brw-gate-enter-exc-")));
    execFileSync("git", ["init", "-q", "-b", "develop", eDir], { stdio: "ignore" });
    // repo の根を求める前（git の出力の trim）で例外を起こす。テストの都合で、この呼び出しの間だけ trim を例外にする
    const origTrim = String.prototype.trim;
    // 最初の 1 回（repo の根を求める git の出力）だけ例外にし、catch の描画では通常の trim に戻す
    let thrown = false;
    String.prototype.trim = function () {
      if (!thrown) { thrown = true; throw new Error("テスト用の例外"); }
      return origTrim.call(this);
    };
    let r;
    try { r = judgeEnterWorktree({ name: "dev/x" }, eDir); }
    catch (e) { r = { threw: e.name }; }
    finally { String.prototype.trim = origTrim; }
    eq("brw-core-slim/3.2 追記 EnterWorktree の判定の例外は ReferenceError にせず、brw check の拒否（理由に未確認の文）になる", [
      r.threw ?? "no-throw", r.verdict, r.code, r.reason?.split("\n")[1], r.reason?.includes("元の操作の対象は確認していないため、brw check で確かめてください"),
    ], ["no-throw", "deny", "gate-enter-unresolved", `次に実行: node ${q(BRW)} check`, true]);
  }

};
