// 作業ブランチの残りの検出（brw-enforcement 16.1）。
// リポジトリの全 worktree のうち開発ブランチのものについて、未コミットの変更と未 push の commit を Git の読み取りだけで数える。
// 作業の記録（状態ファイル）・ブランチの作られ方・cwd が指す場所には依存しない。ネットワークを使わず、状態は変更しない。
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { render, usableCommand } from "./guidance.mjs";
import { classifyBranch, loadConfig } from "./lib.mjs";
import { SECRET_PATTERNS } from "./tidy.mjs";

// 対象にする worktree の上限（git worktree list の先頭から数える。本体を含む）。超えた分は走査せず、件数を案内の末尾に添える
export const MAX_WORKTREES = 100;

// 読み取り専用の git を実行する。失敗したら null を返す。
// --no-optional-locks で、状態表示のためのインデックス更新やロックを取らない（副作用を最小にする）。
// 出力は加工しない（先頭の空白は porcelain 形式の一部のため）。
const gitRaw = (cwd, args) => {
  try {
    return execFileSync("git", ["--no-optional-locks", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
};

// git のバージョンが 2.36 以降か（worktree list の -z が使えるか）
const gitSupportsZ = (cwd) => {
  const m = gitRaw(cwd, ["version"])?.match(/git version (\d+)\.(\d+)/);
  return !!m && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 36));
};

// worktree list の 1 件分の属性を作る（branchRef は "refs/heads/<名前>" の形）
const worktreeOf = (path, branchRef, flags) => ({
  path,
  branch: branchRef && branchRef.startsWith("refs/heads/") ? branchRef.slice("refs/heads/".length) : null,
  bare: flags.bare,
  prunable: flags.prunable,
});

// git worktree list --porcelain を解析する。先頭が本体。失敗したら null
// -z（2.36 以降）では NUL 区切りで読むため、改行を含むパスも正しく扱える。古い git は従来の改行区切りで読む
export const worktreeList = (cwd) => {
  if (gitSupportsZ(cwd)) {
    const out = gitRaw(cwd, ["worktree", "list", "--porcelain", "-z"]);
    if (out === null) return null;
    const list = [];
    let path = null;
    let branchRef = null;
    let flags = { bare: false, prunable: false };
    // 1 件分を確定する。path が無い（最初の worktree より前）なら捨てる
    const close = () => {
      if (path !== null) list.push(worktreeOf(path, branchRef, flags));
      path = null;
      branchRef = null;
      flags = { bare: false, prunable: false };
    };
    for (const tok of out.split("\0")) {
      // 空の要素は件の区切り（porcelain の空行に当たる）
      if (tok === "") {
        close();
        continue;
      }
      const sp = tok.indexOf(" ");
      const key = sp < 0 ? tok : tok.slice(0, sp);
      const val = sp < 0 ? "" : tok.slice(sp + 1);
      if (key === "worktree") {
        close();
        path = val;
      } else if (key === "branch") {
        branchRef = val;
      } else if (key === "bare") {
        flags.bare = true;
      } else if (key === "prunable") {
        flags.prunable = true;
      }
    }
    close();
    return list;
  }
  const out = gitRaw(cwd, ["worktree", "list", "--porcelain"]);
  if (out === null) return null;
  return out.split(/\n\n+/).filter((block) => block.trim() !== "").map((block) => worktreeOf(
    block.match(/^worktree (.+)$/m)?.[1] ?? null,
    block.match(/^branch (.+)$/m)?.[1] ?? null,
    { bare: /^bare$/m.test(block), prunable: /^prunable/m.test(block) },
  )).filter((w) => w.path !== null);
};

// 未コミットの変更のパス（追跡ファイルの変更・削除・新規の未追跡ファイルを含み、ignore されたものは含まない）。失敗したら null
const dirtyPaths = (path) => {
  // -z で、引用されない生のパスを受け取る。改名・コピーは次の要素が元のパスなので読み飛ばす
  const out = gitRaw(path, ["status", "--porcelain", "-z", "--untracked-files=normal"]);
  if (out === null) return null;
  const items = out.split("\0").filter((s) => s !== "");
  const paths = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    paths.push(item.slice(3));
    // 改名・コピーは索引側（X）でも作業ツリー側（Y）でも、次のレコードが元のパス
    if ("RC".includes(item[0]) || "RC".includes(item[1])) i++;
  }
  return paths.sort();
};

// unborn（コミットが無い）か。HEAD が解決できず、HEAD の指す先が refs/heads/ のブランチのとき。
// それ以外の失敗（HEAD が壊れている等）は unborn とみなさない
const isUnborn = (path) => {
  if (gitRaw(path, ["rev-parse", "--verify", "--quiet", "HEAD"]) !== null) return false;
  const ref = gitRaw(path, ["symbolic-ref", "-q", "HEAD"]);
  return ref !== null && ref.trim().startsWith("refs/heads/");
};

// 未 push の commit の数（要件 2.9）。リモートの同名のブランチに無く、恒常的な分岐元にも無い commit を数える。
// 除外する参照は、各リモートの「同名のブランチ」と「恒常的な分岐元」の追跡ブランチ（refs/remotes/<r>/<名前>）。
// ローカルの分岐元（refs/heads/）は使わない（push 前のローカルの commit を push 済みと見なさないため）。
// 除外する参照が 1 つも無ければ全 commit を数える（リモートが無い・分岐元の追跡ブランチが無い場合）。
// コミットの無い（unborn）ブランチは 0 とする。失敗したら null
const unpushedCount = (path, branch, bases) => {
  if (isUnborn(path)) return 0;
  const remotes = gitRaw(path, ["remote"]);
  const refsOut = gitRaw(path, ["for-each-ref", "--format=%(refname)", "refs/remotes"]);
  if (remotes === null || refsOut === null) return null;
  const have = new Set(refsOut.split("\n").filter((s) => s !== ""));
  const excluded = [];
  for (const r of remotes.split("\n").map((s) => s.trim()).filter((s) => s !== "")) {
    for (const name of [branch, ...bases]) {
      const ref = `refs/remotes/${r}/${name}`;
      if (have.has(ref) && !excluded.includes(ref)) excluded.push(ref);
    }
  }
  const args = excluded.length > 0 ? ["rev-list", "--count", "HEAD", "--not", ...excluded] : ["rev-list", "--count", "HEAD"];
  const out = gitRaw(path, args);
  if (out === null) return null;
  const n = Number(out.trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
};

// 畳まれた未追跡ディレクトリ（"dir/"）の中のファイルを全件列挙する。pathspec は文字どおりに扱う（角かっこ・* を含む名前のため）。
// ignore されたものは含めない。失敗したら null
const filesIn = (path, dir) => {
  const out = gitRaw(path, ["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", dir]);
  if (out === null) return null;
  return out.split("\0").filter((s) => s !== "");
};

const isSecretLike = (p) => SECRET_PATTERNS.some((re) => re.test(basename(p)));

// 秘密らしい名前のファイル。畳まれたディレクトリの中は、中のファイルの相対パスで判定する。失敗したら null
const secretLikeOf = (path, dirty) => {
  const found = [];
  for (const p of dirty) {
    if (!p.endsWith("/")) {
      if (isSecretLike(p)) found.push(p);
      continue;
    }
    const files = filesIn(path, p);
    if (files === null) return null;
    found.push(...files.filter(isSecretLike));
  }
  return [...new Set(found)].sort();
};

// 一覧から本体（先頭の worktree）のパスを取る。本体が bare・一覧が無いときは null
const mainPathOf = (list) => (list && list.length > 0 && !list[0].bare && list[0].path ? list[0].path : null);

/**
 * 本体（先頭の worktree）の実パス。-z の一覧から取るため、改行・引用符・空白を含むパスも正しく返す。判定できなければ null。
 */
export function mainWorktreeOf(cwd) {
  try {
    return mainPathOf(worktreeList(cwd));
  } catch {
    return null;
  }
}

/**
 * 宣言の autoApprove.push が明示的に false か（16.3）。本体の宣言から読む。宣言が無い・読めないときは false（未指定とは区別しない: 既定の確認省略の扱いを変えない）。
 */
export function declaredNoPushOf(cwd) {
  try {
    const main = mainWorktreeOf(cwd);
    if (!main) return false;
    return loadConfig(main).config?.autoApprove?.push === false;
  } catch {
    return false;
  }
}

/**
 * 全 worktree のうち開発ブランチの残りを返す。
 * 戻り値: {branch, path, dirty, dirtyCount, unpushed, secretLike, skippedWorktrees, pushTarget}[]
 * skippedWorktrees は、上限（limit。既定は MAX_WORKTREES）を超えて走査しなかった worktree の件数（全項目に同じ値）。
 * 項目の配列を作り直す呼び出し側でも残るよう、件数は各項目の列挙可能なプロパティに持たせる。
 * 残りが無い・対象外・判定不能（宣言の読み込み失敗、git の失敗を含む）は空の配列（案内しない側に倒す）。
 */
export function remaindersOf(cwd, opts = {}) {
  try {
    const list = worktreeList(cwd);
    const main = mainPathOf(list);
    if (main === null) return [];
    // 宣言は本体（先頭の worktree）から読む。cwd が指す worktree の内容に依存しないため
    const { config } = loadConfig(main);
    if (!config) return [];
    // 恒常的な分岐元（固定名。宣言から解決済み）。未 push の数の基準に使う
    const bases = config.permanentBases ?? [config.baseBranch];
    // 走査の上限（テストで差し替えるための引数。通常は既定の MAX_WORKTREES）
    const limit = Number.isInteger(opts?.limit) && opts.limit > 0 ? opts.limit : MAX_WORKTREES;
    const skippedWorktrees = Math.max(0, list.length - limit);

    const out = [];
    for (const wt of list.slice(0, limit)) {
      // detached HEAD・prunable（ディレクトリが無い）・bare は対象外
      if (wt.bare || wt.prunable || !wt.branch || !existsSync(wt.path)) continue;
      // 保護ブランチ・恒常的な分岐元・宣言外・命名規則に合わないものは対象外
      if (classifyBranch(config, wt.branch) !== "development") continue;

      const dirty = dirtyPaths(wt.path);
      const unpushed = unpushedCount(wt.path, wt.branch, bases);
      // どれかが判定できなければ、この worktree は案内しない
      if (dirty === null || unpushed === null) continue;
      if (dirty.length === 0 && unpushed === 0) continue;
      const secretLike = secretLikeOf(wt.path, dirty);
      if (secretLike === null) continue;

      // 押し先（残りがあるときに読む）。決められなければ null（案内は brw check にする）
      const pushTarget = pushTargetOf(wt.path, wt.branch);
      out.push({ branch: wt.branch, path: wt.path, dirty, dirtyCount: dirty.length, unpushed, secretLike, skippedWorktrees, pushTarget });
    }
    return out;
  } catch {
    // 想定外の失敗は、残りが無いものとして扱う（案内しない側に倒す）
    return [];
  }
}

// 案内文の名前の長さの上限（コードポイント数）
const GUIDE_VALUE_MAX = 200;

// 可視化する文字: 制御文字（C0・DEL・C1）、改行類、書式制御文字（双方向・ゼロ幅・BOM など）、行・段落の区切り、私用領域、未割り当て、代理対。
// Unicode の文字種で判定する（通常の日本語・空白 U+0020・NBSP などは残す）
const INVISIBLE_G = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}]/gu;
const escapeInvisible = (c) => {
  if (c === "\n") return "\\n";
  if (c === "\r") return "\\r";
  if (c === "\t") return "\\t";
  const cp = c.codePointAt(0);
  if (cp <= 0xff) return `\\x${cp.toString(16).padStart(2, "0")}`;
  if (cp <= 0xffff) return `\\u${cp.toString(16).padStart(4, "0")}`;
  return `\\u{${cp.toString(16)}}`;
};

// 値を 1 行のデータに直した本体（囲みなし）。200 文字で切り、バックスラッシュ（先に）・可視化対象・バッククォートの順に直す。
// 後で足す \n・\x60 などと、実際の文字を区別するため、バックスラッシュは先に二重にする
const escapeValue = (value) => {
  const chars = Array.from(String(value));
  const cut = chars.length > GUIDE_VALUE_MAX ? `${chars.slice(0, GUIDE_VALUE_MAX).join("")}…` : chars.join("");
  return cut.replace(/\\/g, "\\\\").replace(INVISIBLE_G, escapeInvisible).replace(/`/g, "\\x60");
};

// 信頼できない値（ファイル名・ブランチ名・パス）を、案内の中で 1 行のデータとして示す（バッククォートで囲む）
export const visible = (value) => "`" + escapeValue(value) + "`";

// cd の行に出せるパスか。無害化で値が変わらないものだけ（visible の比較と一致させ、判定の食い違いを作らない）
export const plainPath = (p) => escapeValue(p) === p;

// POSIX シェルの単一引用（' は '\'' にする）。cd・push の手順で使う
const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

/**
 * 作業ブランチを同名のまま push できるリモートを、手元の設定だけで判定する（brw-core-slim 9.2）。
 * 追跡先と push 先の設定が異なるか、送り先が複数ある場合は null。
 */
export function pushTargetOf(path, branch) {
  const config = (key) => gitRaw(path, ["config", "--get-all", key]);
  const upstream = config(`branch.${branch}.remote`)?.trim() ?? "";
  const merge = config(`branch.${branch}.merge`)?.trim() ?? "";
  const remotes = (gitRaw(path, ["remote"]) ?? "").trim().split("\n").filter(Boolean);
  if ((upstream !== "" || merge !== "") && (upstream === "" || merge !== `refs/heads/${branch}`)) return null;

  const defaultRemote = remotes.length === 1 ? remotes[0] : remotes.includes("origin") ? "origin" : null;
  const pushRemote = (config(`branch.${branch}.pushRemote`) ?? config("remote.pushDefault"))?.trim();
  if (upstream && pushRemote !== undefined && pushRemote !== upstream) return null;
  const remote = pushRemote ?? (upstream || defaultRemote);
  if (!remotes.includes(remote) || remote.startsWith("-")) return null;
  if (config(`remote.${remote}.push`) !== null) return null;
  const mirror = gitRaw(path, ["config", "--type=bool", "--get-all", `remote.${remote}.mirror`]);
  if (mirror !== null && mirror.trim() !== "false") return null;
  const urls = gitRaw(path, ["remote", "get-url", "--push", "--all", remote]);
  return urls && urls.trim().split("\n").length === 1 ? remote : null;
}

/**
 * 残りの案内（brw-core-slim 9.2・要件 6.1・7.1）。Stop と brw guard --finish が共用する。純粋関数（Git・ファイルに触れない）。
 * 出力は 3 行（結論・次に実行する 1 件・理由）。先頭の 1 件だけを次の手順にし、残りは件数で示す。
 * remainders は remaindersOf の戻り値、policy は {noPush}。
 * 残りごとに真偽の noPush（16.3）があればそれを優先し、無ければ policy.noPush に従う（worktree ごとに push 禁止が違う場合のため）。
 * noPush（作業の制限・確認省略の無効による push 禁止）のときは未 push を理由にせず、未 push だけの残りは外す。
 * 次に実行する 1 件が使えない形（名前が表示できない・長すぎる）のときは、render が brw check の 1 件に置き換える。
 * その場合は理由の文も「brw check で確かめる」に変え、理由と次の行が食い違わないようにする。残りが無ければ null。
 */
export function remainderGuidance(remainders, policy = {}) {
  const defaultNoPush = policy?.noPush === true;
  // 残りごとの push 禁止。残りの noPush が真偽なら優先し、無ければ policy.noPush
  const noPushOf = (r) => (typeof r?.noPush === "boolean" ? r.noPush : defaultNoPush);
  const all = Array.isArray(remainders) ? remainders : [];
  const items = all.filter((r) => !(noPushOf(r) && r.dirtyCount === 0));
  if (items.length === 0) return null;

  // 先頭の 1 件を次の手順にする（残りは件数で示す）
  const first = items[0];
  const np = noPushOf(first);
  const dirty = first.dirtyCount > 0;
  // 未コミットの変更がある・未 push の commit がある、のどちらか（push 禁止のときは未 push を数えない）
  const unpushed = np ? 0 : first.unpushed;
  const b = visible(first.branch);
  const status = dirty && unpushed > 0
    ? `ブランチ ${b} に未コミットの変更 ${first.dirtyCount} 件と未 push の commit ${unpushed} 件が残っています。`
    : dirty
      ? `ブランチ ${b} に未コミットの変更 ${first.dirtyCount} 件が残っています。`
      : `ブランチ ${b} に未 push の commit ${unpushed} 件が残っています。`;

  const head = `${status} 対象 worktree: ${visible(first.path)}。`;

  // 呼び出し元の cwd に依存せず、git -C で対象の worktree を指定する。
  const remote = typeof first.pushTarget === "string" ? first.pushTarget : null;
  let command = null;
  if (plainPath(first.path) && plainPath(first.branch)) {
    const git = `git -C ${shellQuote(first.path)}`;
    if (dirty) {
      // 未コミットの変更がある場合は、先に commit の手順（ここでは変更内容の確認）を示す。commit の後に push が必要
      command = `${git} status --short`;
    } else if (!np && remote !== null && !remote.startsWith("-") && plainPath(remote)) {
      const r = /^[\w.-]+$/.test(remote) ? remote : shellQuote(remote);
      command = `${git} push -u ${r} ${shellQuote(first.branch)}`;
    } else if (!np) {
      command = `${git} branch -vv`;
    }
  }
  const cmdOk = usableCommand(command) !== null;

  const sentences = ["別の作業の変更は報告して終了する", "秘密情報を含みうるファイル（.env・鍵・credentials など）は commit に含めない"];
  if (dirty) {
    sentences.push("この作業のパスだけを git add し、git diff --cached で確認する。無関係な変更や秘密情報は git restore --staged で外し、git commit する");
  }
  if (np) {
    sentences.push("作業の制限により commit までにとどめ、未 push であることを報告する");
  } else {
    sentences.push("この作業の変更だけを push する前に upstream の追跡先ブランチ名とリモートを確認する");
    if (remote === null) sentences.push("押し先を確定できないため追跡先と push の設定を確認する");
  }
  sentences.push("実行できない場合や失敗時は成功した処理・未完了の処理・失敗理由を報告して終了する（変更は手元に残る）");
  if (!cmdOk) sentences.push("対象を直接指定できないため brw check で状態を確認する");
  if (first.secretLike.length > 0) sentences.push(`秘密情報らしい名前の例: ${visible(first.secretLike[0])}`);
  const more = items.length - 1;
  if (more > 0) sentences.push(`ほか ${more} 件の残りがあります`);
  // 上限を超えて走査しなかった worktree の注記（残りが無ければ上の null で案内しない。上限超過だけでは止めない）
  const skipped = Math.max(0, ...items.map((r) => (Number.isInteger(r?.skippedWorktrees) ? r.skippedWorktrees : 0)));
  if (skipped > 0) sentences.push(`worktree が多いため ${skipped} 件は確認していません`);

  return render({ line: head, command, reason: sentences.join("。") });
}
