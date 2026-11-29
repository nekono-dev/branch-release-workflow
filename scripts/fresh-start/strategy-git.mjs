// git の戦略（汎用部品。配布の形が git の clone のもの）。Node 標準モジュールのみ。製品名を持たない（設計: strategy-git.mjs）。
// 4.1 の範囲: matches（配布の形の判定）と check（最新の判定）。update と状態の判定は 4.2 で、この戦略に足す。
//
// check の流れ（判定は、配布元の既定ブランチ b と確かめた先端 L の SHA だけで行う）:
//   1. origin が無ければ unsupported。
//   2. ls-remote --symref で b と L を得る（届かなければ unreachable、期限切れは timeout）。
//   3. fetch で b を取得し、L が手元にあることを確かめる。無ければ ls-remote からやり直すのを 1 回だけ行う（それでも無ければ unreachable）。
//   4. HEAD が L の祖先（merge-base --is-ancestor）なら fresh。HEAD の SHA は current に入れる。
//   確認結果の plan は { branch: b, sha: L }（更新に引き渡す）。
// 外部コマンドは proc.mjs の runBounded で実行し、全ての呼び出しは同じ絶対時刻の期限（deadline）を共有する。
// 失敗は Probe の形 { ok: false, code, detail }（code: timeout・unreachable・unsupported・invalid）で返す。

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { runBounded } from "./proc.mjs";

const SHA = /^[0-9a-f]{40}$/;

// 取得（fetch）の副作用を、許されるもの（refs/remotes/origin/<既定ブランチ> の更新）だけに制限する。
// 利用者の git 設定（prune・タグ・サブモジュール・自動の整理・FETCH_HEAD）を、-c と明示のオプションの両方で抑止する。
// refspec は引数で明示するが、git は対応先の決定に設定済みの remote.<name>.fetch（refmap）も使う。
// そのため --refmap= で、設定済みの refmap を取得の対応付けに使わないようにする（許可された参照だけを更新する）。
const FETCH_SAFE_CONFIG = [
  "-c", "fetch.prune=false",
  "-c", "fetch.pruneTags=false",
  "-c", "fetch.recurseSubmodules=false",
  "-c", "submodule.recurse=false",
  "-c", "gc.auto=0",
  "-c", "maintenance.auto=false",
];
const FETCH_SAFE_OPTIONS = [
  "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-auto-gc", "--no-auto-maintenance", "--no-write-fetch-head", "--refmap=",
];

const fail = (code, detail) => ({ ok: false, code, detail });
const firstLine = (s) => (s ?? "").split("\n").find((l) => l.trim() !== "") ?? "";

/** git ls-remote --symref の出力から、既定ブランチ名と先端の SHA を読む。読めなければ null。 */
export function parseLsRemote(out) {
  let branch = null;
  let sha = null;
  for (const line of (out ?? "").split("\n")) {
    const sym = /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(line);
    if (sym) branch = sym[1];
    const head = /^([0-9a-f]{40})\tHEAD$/.exec(line);
    if (head) sha = head[1];
  }
  return branch && sha && SHA.test(sha) ? { branch, sha } : null;
}

/** root が git の作業ツリーの最上位か（配布の形の判定）。同期の判定（matches の契約）。ローカルのみ。 */
export function matches(root) {
  const r = spawnSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 5000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (r.status !== 0) return false;
  try {
    return realpathSync(r.stdout.trim()) === realpathSync(root);
  } catch {
    return false;
  }
}

/**
 * 戦略を作る。run は runBounded と同じ形の関数（試験で差し替えられる）。
 * @returns {{id: "git", matches: (root: string) => boolean, check: (ctx: {root: string, deadline: number}) => Promise<object>}}
 */
export function makeGitStrategy(run = runBounded) {
  const g = (root, args, deadline) => run({ cmd: "git", args, cwd: root, deadline });
  const timedOut = (r) => r.timedOut === true;

  async function check({ root, deadline }) {
    const origin = await g(root, ["remote", "get-url", "origin"], deadline);
    if (timedOut(origin)) return fail("timeout", "origin の確認が期限を過ぎました");
    if (origin.status !== 0) return fail("unsupported", "origin がありません（配布元を確かめられません）");

    let remote = null;
    for (let attempt = 1; attempt <= 2 && remote === null; attempt++) {
      const ls = await g(root, ["ls-remote", "--symref", "origin", "HEAD"], deadline);
      if (timedOut(ls)) return fail("timeout", "配布元の既定ブランチを取得できませんでした（期限切れ）");
      if (ls.status !== 0) return fail("unreachable", firstLine(ls.stderr) || "配布元に届きません");
      const parsed = parseLsRemote(ls.stdout);
      if (!parsed) return fail("invalid", "配布元の既定ブランチと先端を読み取れません");

      const f = await g(root, [...FETCH_SAFE_CONFIG, "fetch", ...FETCH_SAFE_OPTIONS, "origin", `+refs/heads/${parsed.branch}:refs/remotes/origin/${parsed.branch}`], deadline);
      if (timedOut(f)) return fail("timeout", "配布元からの取得が期限を過ぎました");
      if (f.status !== 0) return fail("unreachable", firstLine(f.stderr) || "配布元から取得できません");

      const has = await g(root, ["cat-file", "-e", `${parsed.sha}^{commit}`], deadline);
      if (timedOut(has)) return fail("timeout", "先端の確認が期限を過ぎました");
      // 取得の間に配布元が進んだときは、ls-remote からやり直す（この確認の中で 1 回だけ）
      if (has.status === 0) remote = parsed;
    }
    if (remote === null) return fail("unreachable", "取得した先端を手元に確かめられませんでした");

    const cur = await g(root, ["rev-parse", "HEAD"], deadline);
    if (timedOut(cur)) return fail("timeout", "現在の版の確認が期限を過ぎました");
    if (cur.status !== 0 || !SHA.test(cur.stdout.trim())) return fail("invalid", "現在の版（HEAD）を読み取れません");

    const anc = await g(root, ["merge-base", "--is-ancestor", remote.sha, "HEAD"], deadline);
    if (timedOut(anc)) return fail("timeout", "祖先の確認が期限を過ぎました");
    if (anc.status !== 0 && anc.status !== 1) return fail("invalid", "先端と現在の版の関係を判定できません");

    return {
      ok: true,
      value: {
        fresh: anc.status === 0,
        current: cur.stdout.trim(),
        latest: remote.sha,
        plan: { branch: remote.branch, sha: remote.sha },
      },
    };
  }

  return { id: "git", matches, check: (ctx) => check(ctx) };
}

/** 既定の戦略（実際の git と proc.mjs を使う）。 */
export const gitStrategy = makeGitStrategy();
