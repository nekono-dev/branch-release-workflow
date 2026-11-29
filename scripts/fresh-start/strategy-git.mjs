// git の戦略（汎用部品。配布の形が git の clone のもの）。Node 標準モジュールのみ。製品名を持たない（設計: strategy-git.mjs）。
// 4.1: matches（配布の形の判定）と check（最新の判定）。4.2: update（確かめた SHA への更新）と、失敗後の状態の判定。
//
// check の流れ（判定は、配布元の既定ブランチ b と確かめた先端 L の SHA だけで行う）:
//   1. origin が無ければ unsupported。
//   2. ls-remote --symref で b と L を得る（届かなければ unreachable、期限切れは timeout）。
//   3. fetch で b を取得し、L が手元にあることを確かめる。無ければ ls-remote からやり直すのを 1 回だけ行う（それでも無ければ unreachable）。
//   4. HEAD が L の祖先（merge-base --is-ancestor）なら fresh。HEAD の SHA は current に入れる。
//   確認結果の plan は { branch: b, sha: L }（更新に引き渡す）。
//
// update の流れ（引き渡された plan.sha だけへ進む。判定の後で配布元が進んでも、確かめた SHA 以外へは進めない）:
//   更新の前に、状態（ブランチ・HEAD・status・git diff HEAD の SHA-256・MERGE_HEAD と index.lock の有無）を記録する。
//   - 既定ブランチ上: HEAD が L の祖先なら merge --ff-only L。分岐（祖先でない）なら何も変えず failed（取り込みは利用者が行う）。
//   - 固定（detached）: ローカルの b があり、b が L の祖先なら switch b の後に merge --ff-only L。b が無ければ switch -c b L の後に上流を設定。
//   - 他のブランチ（開発）: HEAD が L の祖先なら merge --ff-only L。分岐なら何も変えず failed。
//   失敗（git の拒否を含む）では、状態を読み直して unchanged・changed-usable・unusable・unknown を決める。
//   期限切れ・強制終了（proc の timedOut・exited: false）は、時刻に関係なく unknown とし、interrupted: true を付ける。
//
// 外部コマンドは proc.mjs の runBounded で実行し、全ての呼び出しは同じ絶対時刻の期限（deadline）を共有する。
// 失敗は Probe の形 { ok: false, code, detail }（code: timeout・unreachable・unsupported・invalid）で返す。
// 更新の失敗は { ok: false, code: "failed"|"not-effective", detail, next, state, interrupted? } で返す（core.mjs の契約）。

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";

// 表示する復旧コマンドの値を、シェルの 1 つの単語にする（空白・記号を含むときだけ単一引用符で囲み、そのまま実行できる）
const sq = (v) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(String(v)) ? String(v) : `'${String(v).replace(/'/g, "'\\''")}'`);
import { resolve } from "node:path";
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
  "-c", "core.hooksPath=/dev/null",
];
const FETCH_SAFE_OPTIONS = [
  "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-auto-gc", "--no-auto-maintenance", "--no-write-fetch-head", "--refmap=",
];
// 更新（merge・switch など）でも、自動の整理を止める
// 利用者のフック（post-checkout・post-merge・reference-transaction など）は走らせない
const UPDATE_SAFE_CONFIG = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.hooksPath=/dev/null"];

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
 * options.entry は、更新後の起動スクリプトのパス（root からの相対）。状態の判定（changed-usable）に使う。省略時は、起動スクリプトを確かめられないので changed-usable にしない。
 * @returns {{id: "git", matches: (root: string) => boolean, check: (ctx) => Promise<object>, update: (ctx) => Promise<object>}}
 */
export function makeGitStrategy(run = runBounded, options = {}) {
  const g = (root, args, deadline) => run({ cmd: "git", args, cwd: root, deadline });
  // 期限切れ・強制終了（timedOut、または exited: false）は、状態を確定できない中断として扱う
  // 強制終了（signal による終了）も中断として扱う（timedOut が偽でも、終了を正常には確かめられないため）
  const broke = (r) => r.timedOut === true || r.exited === false || (r.signal !== null && r.signal !== undefined);

  async function check({ root, deadline }) {
    const origin = await g(root, ["remote", "get-url", "origin"], deadline);
    if (broke(origin)) return fail("timeout", "origin の確認が期限を過ぎました");
    if (origin.status !== 0) return fail("unsupported", "origin がありません（配布元を確かめられません）");

    let remote = null;
    for (let attempt = 1; attempt <= 2 && remote === null; attempt++) {
      const ls = await g(root, ["ls-remote", "--symref", "origin", "HEAD"], deadline);
      if (broke(ls)) return fail("timeout", "配布元の既定ブランチを取得できませんでした（期限切れ）");
      if (ls.status !== 0) return fail("unreachable", firstLine(ls.stderr) || "配布元に届きません");
      const parsed = parseLsRemote(ls.stdout);
      if (!parsed) return fail("invalid", "配布元の既定ブランチと先端を読み取れません");

      const f = await g(root, [...FETCH_SAFE_CONFIG, "fetch", ...FETCH_SAFE_OPTIONS, "origin", `+refs/heads/${parsed.branch}:refs/remotes/origin/${parsed.branch}`], deadline);
      if (broke(f)) return fail("timeout", "配布元からの取得が期限を過ぎました");
      if (f.status !== 0) return fail("unreachable", firstLine(f.stderr) || "配布元から取得できません");

      const has = await g(root, ["cat-file", "-e", `${parsed.sha}^{commit}`], deadline);
      if (broke(has)) return fail("timeout", "先端の確認が期限を過ぎました");
      // 取得の間に配布元が進んだときは、ls-remote からやり直す（この確認の中で 1 回だけ）
      if (has.status === 0) remote = parsed;
    }
    if (remote === null) return fail("unreachable", "取得した先端を手元に確かめられませんでした");

    const cur = await g(root, ["rev-parse", "HEAD"], deadline);
    if (broke(cur)) return fail("timeout", "現在の版の確認が期限を過ぎました");
    if (cur.status !== 0 || !SHA.test(cur.stdout.trim())) return fail("invalid", "現在の版（HEAD）を読み取れません");

    const anc = await g(root, ["merge-base", "--is-ancestor", remote.sha, "HEAD"], deadline);
    if (broke(anc)) return fail("timeout", "祖先の確認が期限を過ぎました");
    if (anc.status !== 0 && anc.status !== 1) return fail("invalid", "先端と現在の版の関係を判定できません");

    return {
      ok: true,
      value: {
        fresh: anc.status === 0,
        current: cur.stdout.trim(),
        latest: remote.sha,
        installRoot: root,
        plan: { branch: remote.branch, sha: remote.sha },
      },
    };
  }

  /** 更新の前後で比べる状態を読む（ブランチ・HEAD・status・git diff HEAD の SHA-256・MERGE_HEAD と index.lock の有無）。 */
  async function snapshot(root, deadline) {
    const get = (args) => g(root, args, deadline);
    const parts = [
      await get(["symbolic-ref", "-q", "--short", "HEAD"]),
      await get(["rev-parse", "--verify", "-q", "HEAD"]),
      await get(["status", "--porcelain=v1", "-z"]),
      // 外部 diff・textconv・フックを使わない（利用者の設定で走らせない）
      await get(["-c", "core.hooksPath=/dev/null", "-c", "diff.external=", "diff", "--no-ext-diff", "--no-textconv", "HEAD"]),
      await get(["rev-parse", "--git-path", "MERGE_HEAD"]),
      await get(["rev-parse", "--git-path", "index.lock"]),
    ];
    if (parts.some(broke)) return { broke: true };
    const [br, hd, st, df, mh, lk] = parts;
    // detached HEAD は symbolic-ref -q の終了コード 1・出力空（正常な結果）。それ以外の失敗は取得エラーとして扱う
    const detached = (r) => r.status === 1 && r.stdout.trim() === "" && r.stderr.trim() === "";
    if (!(br.status === 0 || detached(br))) return { error: firstLine(br.stderr) || "ブランチ名を読めません" };
    if (st.status !== 0) return { error: firstLine(st.stderr) || "作業ツリーの状態を読めません" };
    const present = (r) => r.status !== 0 || existsSync(resolve(root, r.stdout.trim()));
    return {
      snap: {
        branch: br.status === 0 ? br.stdout.trim() : "",
        head: hd.status === 0 ? hd.stdout.trim() : null,
        status: st.stdout,
        diff: df.status === 0 ? createHash("sha256").update(df.stdout).digest("hex") : null,
        mergeHead: present(mh),
        indexLock: present(lk),
      },
    };
  }

  /** 4 つの状態の判定（戦略ごとの規則）。after が無いときは unknown。 */
  function judge(root, before, after, entryName) {
    if (!after) return "unknown";
    // 比べられない項目（読めなかった・計算できなかった）があれば、unchanged とせず unknown（null 同士でも一致とはみなさない）
    const comparable = (x) => typeof x.branch === "string" && x.head !== null && typeof x.status === "string" && x.diff !== null;
    if (!comparable(before) || !comparable(after)) return "unknown";
    const sameAsBefore = after.branch === before.branch && after.head === before.head && after.status === before.status && after.diff === before.diff;
    if (sameAsBefore && !after.mergeHead && !after.indexLock) return "unchanged";
    const entryPresent = entryName !== undefined && existsSync(resolve(root, entryName));
    const usable = after.head !== null && !after.mergeHead && !after.indexLock && entryPresent;
    return usable ? "changed-usable" : "unusable";
  }

  /** 更新の失敗（git の拒否を含む）。状態を読み直して state を決め、変わっていれば現在と元の位置を示す。 */
  async function failed({ root, deadline, before, detail, next, code = "failed", expired = false, entryName }) {
    const restoreHint = (b) => (b.branch ? `git -C ${sq(root)} switch ${sq(b.branch)}` : `git -C ${sq(root)} switch --detach ${sq(b.head)}`);
    if (expired) {
      return { ok: false, code, detail: `${detail}（期限切れ・強制終了のため、状態を確定できません）`, next: [...next, `確認: git -C ${sq(root)} status`], state: "unknown", interrupted: true };
    }
    const read = await snapshot(root, deadline);
    if (read.broke) {
      return { ok: false, code, detail: `${detail}（期限切れ・強制終了のため、状態を確定できません）`, next: [...next, `確認: git -C ${sq(root)} status`], state: "unknown", interrupted: true };
    }
    if (!read.snap) {
      return { ok: false, code, detail, next: [...next, `確認: git -C ${sq(root)} status`], state: "unknown" };
    }
    const after = read.snap;
    const state = judge(root, before, after, entryName);
    let text = detail;
    const extra = [];
    if (after.branch !== before.branch || after.head !== before.head) {
      text += `。現在のブランチ: ${after.branch || "（分離した HEAD）"}、HEAD: ${after.head}。元のブランチ: ${before.branch || "（分離した HEAD）"}、元の HEAD: ${before.head}`;
      extra.push(`復旧: ${restoreHint(before)}`);
    }
    if (state !== "unchanged") extra.push(`確認: git -C ${sq(root)} status`);
    return { ok: false, code, detail: text, next: [...next, ...extra], state };
  }

  /**
   * 確かめた SHA（plan.sha）へ更新する。成功は { ok: true, restartRoot: root }。
   * @param ctx.plan check の確認結果の plan（{ branch, sha }）。更新はこの SHA だけへ進める。
   */
  async function update({ root, plan, deadline, entry }) {
    // 起動スクリプトの相対パス: 呼び出し側（core）が渡す。省略時は生成時の options.entry（後方互換）
    const entryName = entry ?? options.entry;
    const L = plan.sha;
    const b = plan.branch;
    const rec = await snapshot(root, deadline);
    if (rec.broke) return { ok: false, code: "failed", detail: "期限切れ・強制終了のため、更新前の状態を記録できません", next: [`確認: git -C ${sq(root)} status`], state: "unknown", interrupted: true };
    if (!rec.snap) return { ok: false, code: "failed", detail: rec.error ?? "更新前の状態を記録できません", next: [`確認: git -C ${sq(root)} status`], state: "unknown" };
    const before = rec.snap;
    const ctx = { root, deadline, before, entryName };
    const run1 = (args) => g(root, [...UPDATE_SAFE_CONFIG, ...args], deadline);
    const diverged = () => failed({ ...ctx, detail: "分岐しています（独自の commit があり、確かめた先端を含みません）", next: [`取り込み（利用者が行う）: git -C ${sq(root)} merge ${sq("origin/" + b)}`] });
    const refused = (r) => failed({ ...ctx, detail: firstLine(r.stderr) || "git が更新を拒否しました", next: ["変更を commit か退避してから、もう一度実行してください"] });
    const expiredNow = () => failed({ ...ctx, detail: "期限切れ・強制終了", next: [], expired: true });

    // 祖先の判定（fast-forward できるか）。分岐なら何も変えない
    const ancestorOf = async (x) => {
      const r = await run1(["merge-base", "--is-ancestor", x, L]);
      if (broke(r)) return { expired: true };
      if (r.status === 0) return { ok: true };
      if (r.status === 1) return { ok: false };
      return { error: firstLine(r.stderr) || "祖先の判定ができません" };
    };

    if (before.branch === b) {
      const a = await ancestorOf("HEAD");
      if (a.expired) return expiredNow();
      if (a.error) return failed({ ...ctx, detail: a.error, next: [] });
      if (!a.ok) return diverged();
      const m = await run1(["merge", "--ff-only", L]);
      if (broke(m)) return expiredNow();
      if (m.status !== 0) return refused(m);
    } else if (before.branch === "") {
      const local = await run1(["rev-parse", "--verify", "-q", `refs/heads/${b}`]);
      if (broke(local)) return expiredNow();
      if (local.status === 0) {
        const a = await ancestorOf(`refs/heads/${b}`);
        if (a.expired) return expiredNow();
        if (a.error) return failed({ ...ctx, detail: a.error, next: [] });
        if (!a.ok) return failed({ ...ctx, detail: `ローカルの ${b} が確かめた先端の祖先ではありません`, next: [`取り込み（利用者が行う）: git -C ${sq(root)} merge ${sq("origin/" + b)}`] });
        const sw = await run1(["switch", b]);
        if (broke(sw)) return expiredNow();
        if (sw.status !== 0) return refused(sw);
        const m = await run1(["merge", "--ff-only", L]);
        if (broke(m)) return expiredNow();
        if (m.status !== 0) return refused(m);
      } else {
        const sw = await run1(["switch", "-c", b, L]);
        if (broke(sw)) return expiredNow();
        if (sw.status !== 0) return refused(sw);
        const up = await run1(["branch", "--set-upstream-to", `origin/${b}`, b]);
        if (broke(up)) return expiredNow();
        if (up.status !== 0) return refused(up);
      }
    } else {
      const a = await ancestorOf("HEAD");
      if (a.expired) return expiredNow();
      if (a.error) return failed({ ...ctx, detail: a.error, next: [] });
      if (!a.ok) return diverged();
      const m = await run1(["merge", "--ff-only", L]);
      if (broke(m)) return expiredNow();
      if (m.status !== 0) return refused(m);
    }

    // 更新の後、HEAD が確かめた先端へ進んだかを確かめる
    const now = await run1(["rev-parse", "HEAD"]);
    if (broke(now)) return expiredNow();
    if (now.stdout.trim() !== L) return failed({ ...ctx, code: "not-effective", detail: "更新しましたが、HEAD が確かめた先端へ進んでいません", next: [] });
    return { ok: true, restartRoot: root };
  }

  return { id: "git", matches, check: (ctx) => check(ctx), update: (ctx) => update(ctx) };
}

/** 既定の戦略（実際の git と proc.mjs を使う）。 */
export const gitStrategy = makeGitStrategy();
