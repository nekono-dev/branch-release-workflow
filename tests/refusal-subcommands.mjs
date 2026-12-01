// サブコマンドの代表的な拒否の出力（brw-core-slim 2.2）。selftest.mjs から runRefusalChecks(eq) で呼ばれる。
// 一時リポジトリ（mkRepoWithRemote）の上で brw を子プロセスとして動かし、各サブコマンドの拒否が
// 共通の案内の形（見出し・次に実行・理由の最大 3 行）になり、次に実行の 1 件を持つことを確かめる。
// 保護ブランチ名の作成（brw create main）は使わない（作業ブランチ dev/main を作ってしまうため）。
// 確かめる要件: 3.1（結論）・3.2（次に実行の 1 件）・3.4（使えない次の手順は brw check）・3.6（3 行以内）。
import { brwEntry } from "./support/brw-entry.mjs";
import { spawnSync } from "node:child_process";
import { mkRepoWithRemote, gitOut } from "./support/git-fixture.mjs";
import { decideHook, internalErrorDecision } from "../scripts/agent-hooks.mjs";
import { BRW_RUN } from "../scripts/brw-cmd.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 信頼済みの BRW の実行ファイル（フックの pr-merge の判定は、この形の呼び出しだけを対象にする）
const BRW_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "brw.mjs");

const BRW = brwEntry();
const CFG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", namePattern: "^dev/[a-z0-9]+(-[a-z0-9]+)*$" };
// 利用者の Git 設定に左右されないための作者情報
const ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

/** brw を実行し、終了コードと標準出力・標準エラーを返す（端末ではない入力で動かす） */
const brw = (cwd, args) => {
  const r = spawnSync("node", [BRW, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...ID }, stdio: ["ignore", "pipe", "pipe"] });
  return { status: r.status, text: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

/**
 * 2 行目の「次に実行」が、実在するコマンドで始まるか。BRW の実行形（BRW_RUN）か、git・gh・claude の実行形。
 * 素の `brw …` や `<名前>` を含む形は、利用者がそのまま実行できないため認めない（要件 3.2・3.4）。
 */
const isRunnableNext = (line) => {
  const rest = line.startsWith("次に実行: ") ? line.slice("次に実行: ".length) : null;
  // BRW の実行形は「node <brw.mjs のパス>」。spawn した CLI の入口のパスは試験の BRW_RUN と違いうるため、形だけを見る
  return rest !== null && (/^node (?:'[^']*brw\.mjs'|\S*brw\.mjs) /.test(rest) || /^(git|gh|claude) /.test(rest));
};

/** 案内の形: 3 行以内で、2 行目が次に実行の 1 件。見出しは案内の見出し（[branch-release-workflow]）か、guard の [deny] の後ろ */
const shapeOf = (text) => {
  const lines = text.trimEnd().split("\n");
  const head = lines[0] ?? "";
  const headOk = head.startsWith("[branch-release-workflow] ") || /^\[deny\] \[branch-release-workflow\] /.test(head);
  return { lines: lines.length, headOk, nextOk: isRunnableNext(lines[1] ?? ""), noPlaceholder: !/次に実行: .*[<>]/.test(lines[1] ?? "") };
};

export const runRefusalChecks = async (eq) => {
  const repos = [];
  try {
    // 宣言を commit した一時リポジトリ（main が保護、分岐元 develop）
    const decl = mkRepoWithRemote({ branch: "main", config: CFG });
    repos.push(decl);
    // 宣言が無いリポジトリ
    const bare = mkRepoWithRemote({ branch: "main", config: null });
    repos.push(bare);
    // 宣言を作ったが commit していないリポジトリ
    const uncommitted = mkRepoWithRemote({ branch: "main", config: CFG, register: false });
    repos.push(uncommitted);

    // ---- pr: 保護ブランチでは PR を作らない（事前確認で止まる） ----
    const pr = brw(decl.dir, ["pr"]);
    const prShape = shapeOf(pr.text);
    eq("brw-core-slim/2.2 pr の拒否は終了コード 1 で、3 行以内・次に実行の 1 件を持つ", [pr.status, prShape.lines <= 3, prShape.headOk, prShape.nextOk, prShape.noPlaceholder], [1, true, true, true, true]);

    // ---- work: 保護ブランチでは作業を始めない・記録の無い作業は再開・公開できない ----
    const ws = brw(decl.dir, ["work", "start"]);
    const wsShape = shapeOf(ws.text);
    eq("brw-core-slim/2.2 work start の拒否は 3 行以内で、次に実行の 1 件を持つ", [ws.status, wsShape.lines <= 3, wsShape.headOk, wsShape.nextOk], [1, true, true, true]);
    const wr = brw(decl.dir, ["work", "resume", "--work", "w-x-00000000"]);
    const wrShape = shapeOf(wr.text);
    eq("brw-core-slim/2.2 work resume（記録の無い作業）の拒否は 3 行以内で、次に実行の 1 件を持つ", [wr.status, wrShape.lines <= 3, wrShape.headOk, wrShape.nextOk], [1, true, true, true]);

    // ---- setup: 宣言が無いときは止め、宣言を commit する 1 件を示す（hook は書かない） ----
    const su = brw(bare.dir, ["setup"]);
    const suShape = shapeOf(su.text);
    eq("brw-core-slim/2.2 setup の拒否（宣言が無い）は 3 行以内で、次に実行の 1 件（git add）を持つ", [su.status, suShape.lines <= 3, suShape.headOk, suShape.nextOk, su.text.includes("次に実行: git add .branch-release-workflow.json")], [1, true, true, true, true]);

    // ---- pr-merge: 利用者の端末でだけ実行する（この試験は端末ではない入力） ----
    const pm = brw(decl.dir, ["pr-merge", "1"]);
    const pmShape = shapeOf(pm.text);
    eq("brw-core-slim/2.2 pr-merge の拒否（端末ではない）は 3 行以内で、次に実行の 1 件を持つ", [pm.status, pmShape.lines <= 3, pmShape.headOk, pmShape.nextOk], [1, true, true, true]);

    // ---- check: 宣言が commit されていないときは、結論と次に実行（git add）の 1 件を示す（報告の前に出る） ----
    const ck = brw(uncommitted.dir, ["check"]);
    const ckHead = ck.text.split("\n").slice(0, 2);
    eq("brw-core-slim/2.2 check の宣言の誤りは、結論と次に実行（git add）の 1 件の案内で示す", [ck.status, ckHead[0]?.startsWith("[branch-release-workflow] ") === true, ckHead[1] === "次に実行: git add .branch-release-workflow.json"], [1, true, true]);

    // ---- create: 命名規則に合わない名前は、作業場所とブランチを作る前に止める ----
    const cr = brw(decl.dir, ["create", "Foo"]);
    const crShape = shapeOf(cr.text);
    const branches = gitOut(decl.dir, "branch", "--list", "Foo", "dev/Foo");
    eq("brw-core-slim/2.2 create の拒否（命名規則に合わない）は 3 行以内で、ブランチを作らない", [cr.status, crShape.lines <= 3, crShape.headOk, crShape.nextOk, branches === ""], [1, true, true, true, true]);

    // ---- resume・finish: 保護ブランチ・作業ブランチでないものは止める ----
    const rs = brw(decl.dir, ["resume", "main"]);
    const rsShape = shapeOf(rs.text);
    eq("brw-core-slim/2.2 resume の拒否（保護ブランチ）は 3 行以内で、次に実行の 1 件を持つ", [rs.status, rsShape.lines <= 3, rsShape.headOk, rsShape.nextOk], [1, true, true, true]);
    const fi = brw(decl.dir, ["finish", "main"]);
    const fiShape = shapeOf(fi.text);
    eq("brw-core-slim/2.2 finish の拒否（作業ブランチでない）は 3 行以内で、次に実行の 1 件を持つ", [fi.status, fiShape.lines <= 3, fiShape.headOk, fiShape.nextOk], [1, true, true, true]);

    // ---- guard: 保護ブランチへの push は [deny] と案内の 3 行 ----
    const gd = brw(decl.dir, ["guard", "git push origin main"]);
    const gdShape = shapeOf(gd.text);
    eq("brw-core-slim/2.2 guard の拒否（保護ブランチへの push）は [deny] の後ろに 3 行以内の案内を出す", [gd.status, gdShape.lines <= 3, gdShape.headOk, gdShape.nextOk], [1, true, true, true]);
    // ---- エージェントの経路（フック）: pr-merge の依頼・参照を動かす操作の確認・内部エラー ----
    const pmHook = decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: `node ${BRW_SCRIPT} pr-merge 5 && echo x` }, cwd: decl.dir });
    const pmLines = String(pmHook.reason).split("\n");
    eq("brw-core-slim/2.2 pr-merge-by-agent は、利用者の端末での実行を結論に残し、次に実行は実在の pr-merge の 1 件", [pmHook.verdict, pmHook.code, pmLines.length <= 3, pmLines[0].includes("利用者が自分の端末で実行するコマンド"), pmLines[1] === `次に実行: ${BRW_RUN} pr-merge 5`], ["deny", "pr-merge-by-agent", true, true, true]);
    const refHook = decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git update-ref refs/heads/dev/x HEAD" }, cwd: decl.dir });
    const refLines = String(refHook.reason).split("\n");
    eq("brw-core-slim/2.2 ref-moving は、確認を求める結論と brw check の 1 件を示す（3 行以内）", [refHook.verdict, refHook.code, refLines.length <= 3, refLines[1] === `次に実行: ${BRW_RUN} check`], ["ask", "ref-moving", true, true]);
    const ie = internalErrorDecision();
    const ieLines = ie.reason.split("\n");
    eq("brw-core-slim/2.2 internal-error は、結論 1 行と brw check の 1 件を示す", [ie.verdict, ie.code, ieLines.length, ieLines[1] === `次に実行: ${BRW_RUN} check`], ["deny", "internal-error", 2, true]);
  } finally {
    for (const r of repos) r.cleanup();
  }
};
