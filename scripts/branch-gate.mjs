#!/usr/bin/env node
// ブランチ作成・再開のゲート（brw-branch-gate）。案内の書式（guidance）と、作成の置き換えの計画（planGate）を置く。
// planGate は git を呼ばない純粋な関数。git の状態は gatherFacts（呼び出し側が作る）から受け取る。
// 外部依存なし（Node 標準ライブラリと内部モジュールのみ）。
import { BRW_RUN } from "./brw-cmd.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkName, classifyBranch, configRel, currentBranch, enabledInRepo, git, loadConfig, redactSecrets, sanitize, worktrees } from "./lib.mjs";
import { render } from "./guidance.mjs";
import { hasParentSegment, legacyMoveGuidance, placementOf, placementPrefix, placementRoot, placementZone } from "./placement.mjs";

/**
 * 案内の文面を作る（brw-core-slim 2.2）。書式は共通の render（guidance.mjs）に任せ、3 行以内にする。
 * 次に実行する 1 件は commands の先頭、補足の 1 行は reason（無ければ行を出さない）。
 * 作業場所の行は持たない（置き換えのコマンドに cd が入り、移動先は次に実行の行で伝わる）。
 *
 * @param {object} input
 * @param {string} input.conclusion 結論の 1 行
 * @param {string[]|string} input.commands 次に実行するコマンド（先頭の 1 件を使う）
 * @param {string} [input.reason] 補足の 1 行
 * @returns {string} 案内の文面（3 行以内）
 */
export function guidance(input) {
  return render(guidanceOf(input));
}

/**
 * 案内の入力（C2 の形: 結論・次に実行する 1 件・補足）を作る。描画（guidance）と同じ規則で、判定の結果に持たせる。
 * @returns {{line: string, command: string|null, reason: string|undefined}}
 */
export function guidanceOf({ conclusion, commands, reason }) {
  const command = Array.isArray(commands) ? commands[0] : commands;
  return { line: conclusion, command, reason };
}

// ---- 作成の置き換え（planGate） -----------------------------------------------

// BRW の CLI（brw.mjs）の絶対パス。このファイルと同じ scripts/ にある
const BRW_CLI = join(dirname(fileURLToPath(import.meta.url)), "brw.mjs");
// 置き換えの組み立てに使ってよいブランチ名・パスの文字。これ以外は組み立てず、拒否の案内にする
const SAFE_VALUE = /^[A-Za-z0-9._/-]+$/;
// 案内の次に実行を直接の形にできないときに、理由の 1 行へ添える文（元の対象を確認していないことを示す）
export const UNCONFIRMED = "元の操作の対象は確認していないため、brw check で確かめてください";
// 作成の入口ごとに許す指定。ここに無い指定は、BRW の作成と同じ結果にならないため置き換えない
const VIA_OPTIONS = {
  switch: { value: "-c", allowed: ["-c", "--no-track", "-q", "--quiet"] },
  checkout: { value: "-b", allowed: ["-b", "--no-track", "-q", "--quiet"] },
  branch: { value: null, allowed: ["--no-track"] },
  worktree: { value: "-b", allowed: ["-b", "-q", "--quiet"] },
};

/** 値を 1 つのシェルの単語にする。単一引用符で囲み、中の単一引用符は '\'' にする（シェルに解釈させると元の値に戻る）。 */
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/**
 * 1 行のコマンドを、`&&` で区切られた語の列に分ける。引用の外の記号（; & | ( ) < > $ ` \ * ? [ ] ~ { } # と改行）があれば null。
 * 二重引用符の中の $ ` \ も展開されるため null にする。確定できないコマンドは null（安全側）。
 * @returns {string[][] | null} 区切りごとの語の列
 */
export function splitWords(command) {
  const segments = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) {
      words.push(word);
      word = null;
    }
  };
  const endSegment = () => {
    endWord();
    segments.push(words);
    words = [];
  };
  let i = 0;
  while (i < command.length) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      word = (word ?? "") + command.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      let end = i + 1;
      while (end < command.length && command[end] !== '"') {
        if (/[$`\\]/.test(command[end])) return null;
        end++;
      }
      if (end >= command.length) return null;
      word = (word ?? "") + command.slice(i + 1, end);
      i = end + 1;
    } else if (c === " " || c === "\t") {
      endWord();
      i++;
    } else if (c === "&" && command[i + 1] === "&") {
      endSegment();
      i += 2;
    } else if (/[;&|()<>$`\\*?[\]~{}#\r\n]/.test(c)) {
      return null;
    } else {
      word = (word ?? "") + c;
      i++;
    }
  }
  endSegment();
  return segments.some((s) => s.length === 0) ? null : segments;
}

/**
 * 作業ツリーの git の状態を集める（planGate の入力）。本体の作業ツリーや状態を読めないときは null（確定できない）。
 * @param {string} cwd 操作の作業ディレクトリ
 */
export function gatherFacts(cwd) {
  const list = worktrees(cwd);
  const mainRoot = list[0]?.path ?? null;
  const status = git(cwd, "status", "--porcelain");
  if (mainRoot === null || status === null) return null;
  const lines = status.split("\n").filter((l) => l !== "");
  const isUntracked = (l) => l.startsWith("??");
  // 未追跡のうち、配置先（.worktree/）の配下は件数に含めない（要件 7.8）。porcelain の行は「?? <パス>」。
  // ただし、除くのは操作の作業ディレクトリが本体の作業ツリーのときだけ。連携 worktree の中の同名のディレクトリは
  // 本体の配置先ではなく、ただの未追跡なので数える
  const top = git(cwd, "rev-parse", "--show-toplevel");
  const isMainTree = top !== null && sameDirectory(top, mainRoot);
  const inPlacement = (l) => isMainTree && l.slice(3).startsWith(placementPrefix());
  const untracked = lines.filter((l) => isUntracked(l) && !inPlacement(l)).length;
  const exists = (ref) => git(cwd, "show-ref", "--verify", "--quiet", ref) !== null;
  return {
    cwd,
    mainRoot,
    currentBranch: currentBranch(cwd),
    mainBranch: list[0]?.branch ?? null,
    // ブランチを使用中の worktree（本体を除く）のパス。無ければ null
    worktreeOf: (name) => list.slice(1).find((w) => w.branch === name)?.path ?? null,
    trackedChanges: lines.filter((l) => !isUntracked(l)).length,
    untrackedChanges: untracked,
    branchExists: (name) => ({ local: exists(`refs/heads/${name}`), origin: exists(`refs/remotes/origin/${name}`) }),
    declaredAt: (ref) => git(cwd, "cat-file", "-e", `${ref}:${configRel(mainRoot)}`) !== null,
  };
}

// 置き換えの成功の表示（brw-core-slim 2.2・決定「成功・進捗は変えない」）。create・resume は実行済みのため、
// 次に実行の行は出さず、見出しと結論・作業場所の 1 行だけにする（資格情報の伏せ字は sanitize が行う）
const HEADING = "[branch-release-workflow]";
const successText = (conclusion, reason) => [`${HEADING} ${sanitize(conclusion)}`, sanitize(reason ?? "")].filter((l) => l.trim() !== "").join("\n");

// 拒否の結果。案内は共通の render の 3 行の形（補足は先頭の 1 行）。作業場所は案内に出さない
const denied = (code, conclusion, commands, notes) => {
  const g = guidanceOf({ conclusion, commands, reason: notes[0] });
  return { verdict: "deny", code, reason: render(g), guidance: g };
};

/**
 * 旧置き場（`<本体>/.claude/` の下の既定の置き場）の worktree を指す操作の拒否（要件 1.5・2.6）。
 * 旧パス・新しい配置先・移動の手順を、placement の案内（legacyMoveGuidance）から本文に載せる。BRW は自動で移さない。
 * @param {string} main 本体の作業ツリー
 * @param {string} branch 対象のブランチ
 * @param {string} oldPath 旧置き場の worktree のパス
 * @param {string} command 次に実行するコマンド（1 件）
 */
const legacyDeny = (dn, direct, main, branch, oldPath, command) => {
  const g = legacyMoveGuidance(main, branch, oldPath);
  // 移す手順（git worktree move など）は、操作の対象を確かめられるとき（直接の形）だけ示す
  const note = direct ? `ロックされているときは先に ${g.next[0]}、移したあとは ${command} を実行してください。` : "移す手順は、操作の対象を確かめてから示します。";
  return dn("gate-legacy-placement", `作業場所（${oldPath}）は旧置き場のため、BRW の配置先として扱えず、置き換えられません`, [g.next[1]], [note]);
};

/**
 * 拒否・置き換えの結果の種類（code）。主な値は次のとおり。
 * - gate-unresolved: 作業場所（配置先・パス）を確定できない、または判定できない
 * - gate-legacy-placement: 旧置き場の worktree を指す（専用の拒否。要件 1.5）
 * - gate-outside-placement: 配置先（`.worktree/<別名>`）以外を指す
 * - gate-plain-create: 素の作成（switch -c・checkout -b）を書き換えず拒否する（brw-core-slim 3.2）
 * @typedef {string} GateDenyCode
 */

// 作成の置き換え（rewrite）か拒否を決める本体。git は呼ばない
function planCore({ command, op, config, facts, hasLeadingCd, unresolved, here }) {
  const branch = op.branch ?? null;
  const safe = (v) => typeof v === "string" && v !== "" && SAFE_VALUE.test(v);
  const name = safe(branch) ? branch : "<名前>";
  const main = facts?.mainRoot ?? "<本体>";
  const flags = op.branchOnly === true ? " --branch-only" : "";
  // 操作の作業ディレクトリ（移動元の作業ツリー）。--carry の移動元と一致させるため、本体ではなくここへ移動してから実行する
  const dir = facts?.cwd ?? main;
  // 案内の 2 行目に出してよい形か（brw-core-slim 3.2 追記）。
  // 単独の git 操作（先頭が git で、cd・git -C・複合・展開のない 1 件）で、今いる場所（here）と操作の対象（facts.cwd）が同じ実体のときだけ直接の形になる。
  // 対象を移す形（cd・-C）は、シェルでの意味を再現して確かめない。直接の形でなければ、案内は brw check の 1 件にする（要件 3.4）。
  const segments = splitWords(command);
  const direct = Boolean(
    facts?.cwd && !hasLeadingCd && segments !== null && segments.length === 1 &&
    segments[0][0] === "git" && segments[0][1] !== "-C" && typeof here === "string" && sameDirectory(here, facts.cwd),
  );
  // 名前が規則に合う作業ブランチか（規則に合わない名前・保護ブランチは、作成の形を作らない）
  const creatable = safe(branch) && classifyBranch(config, branch) === "development";
  // 直接の形でないときは、理由の 1 行に、元の対象を確認していないことを添える
  // 2 行目の実行形の唯一の出口（brw-core-slim 3.2 追記）。直接の形でないときは、create・resume・git worktree move などの種類によらず brw check に落とす
  const deny = (code, conclusion, commands, notes) => (direct
    ? denied(code, conclusion, commands, notes)
    : denied(code, conclusion, [`${BRW_RUN} check`], [`${notes[0]}（${UNCONFIRMED}）`]));
  // 案内用の brw create の 1 件。名前が規則に合い、直接の形のときだけ、今いる場所で実行する形を示す
  const cmd = (extra = "") => (creatable && direct ? `${BRW_RUN} create ${shellQuote(name)}${extra}${flags}` : `${BRW_RUN} check`);
  // 案内用の既存ブランチの再開（brw resume）の 1 件。直接の形のときだけ
  const guideResume = direct && safe(branch) ? `${BRW_RUN} resume ${shellQuote(branch)}` : `${BRW_RUN} check`;
  // 実行用の置き換え（rewrite の command）。操作の対象へ移してから実行する（案内の文面には使わない）
  const execCreate = `cd ${shellQuote(dir)} && node ${shellQuote(BRW_CLI)} create ${shellQuote(name)}${flags}`;
  const execResume = `cd ${shellQuote(dir)} && node ${shellQuote(BRW_CLI)} resume ${shellQuote(branch)}`;

  if (!facts || !facts.mainRoot) return deny("gate-unresolved", "作業場所を確定できないため、置き換えられません", [cmd()], ["git の状態（本体の作業ツリー）を読めません。git リポジトリの中で実行してください。"]);
  if (unresolved.length > 0) return deny("gate-unresolved", "対象を確定できないため、置き換えられません", [cmd()], [`対象を確定できません: ${unresolved.join(" ")}`]);

  // 単独の git 操作か（先頭の cd を除く）
  const compound = () => deny("gate-compound", "単独の git 操作として確定できないため、置き換えられません", [cmd()], [`他のコマンドと組み合わせた操作や、展開・記号を含むコマンドは置き換えません。${BRW_RUN} create を単独で実行してください。`]);
  if (segments === null) return compound();
  const lead = hasLeadingCd ? 1 : 0;
  if (segments.length !== lead + 1) return compound();
  if (hasLeadingCd && (segments[0].length !== 2 || segments[0][0] !== "cd")) return compound();
  const words = segments[lead];
  const unsupported = (conclusion, notes) => deny("gate-action-unsupported", conclusion, [cmd()], notes);

  // 既存の開発ブランチの再開（brw resume）への置き換え。保護・分岐元は通常の承認に任せ、開発ブランチ以外は拒否する
  const planResume = () => {
    const cls = branch ? classifyBranch(config, branch) : "undeclared";
    if (!safe(branch)) return deny("gate-name-invalid", "切り替え先のブランチ名を確定できないため、置き換えられません", [cmd()], [`記号や空白を含む名前は置き換えません。再開するブランチを確認して ${BRW_RUN} resume <ブランチ> を実行してください。`]);
    const existing = facts.branchExists(branch);
    if (!existing.local && !existing.origin) return deny("gate-unresolved", `切り替え先 '${branch}' が既存のブランチと確認できないため、置き換えられません`, [cmd()], [`ローカルにもリモート（origin）にも無いブランチです。新しく作るなら ${BRW_RUN} create を実行してください。`]);
    if (cls === "protected" || cls === "base")
      return { verdict: "pass", code: "gate-resume-protected", reason: `'${branch}' は${cls === "protected" ? "保護ブランチ" : "恒常的な分岐元"}への切り替えで、ブランチは増えません。通常のホスト承認に任せます。` };
    if (cls !== "development") return deny("gate-name-invalid", `'${branch}' は宣言の開発ブランチではないため、再開に置き換えられません`, [cmd()], [`${BRW_RUN} resume で再開できるのは、宣言の作業ブランチ（workBranches）に一致するブランチだけです。`, `新しく作るなら、命名規則に合う名前で brw create を実行してください。`]);
    if (facts.mainBranch === branch) return deny("gate-action-unsupported", `ブランチ '${branch}' は本体の作業ツリーで使用中のため、再開に置き換えられません`, [cmd()], ["brw resume は worktree を作るため、本体で使用中のブランチは再開できません。"]);
    // 再開先: 既にそのブランチの worktree があればそこ（旧置き場なら拒否、判定できなければ止める）。無ければ brw resume が作る配置先
    const existingWt = facts.worktreeOf(branch);
    if (existingWt !== null) {
      const zone = placementZone(main, existingWt);
      if (zone === "legacy") return legacyDeny(deny, direct, main, branch, existingWt, guideResume);
      if (zone === "unknown") return deny("gate-unresolved", `ブランチ '${branch}' の既存の worktree の所属を判定できないため、置き換えられません`, [guideResume], ["配置先（.worktree/）やその親がシンボリックリンクなどのため、worktree の所属を確定できません。"]);
    } else if (placementZone(main, placementOf(main, branch)) === "unknown") {
      return deny("gate-unresolved", "配置先の状態を判定できないため、置き換えられません", [guideResume], ["配置先（.worktree/）やその親がシンボリックリンクなどのため、作業場所を確定できません。"]);
    }
    const wt = existingWt ?? placementOf(main, branch);
    if (op.via === "worktree" && op.path !== undefined && op.path !== null) {
      // 生の `..` は手前の判定で検査済み。ここでは旧置き場と判定できない状態を止める
      const pathZone = placementZone(main, resolve(op.path));
      if (pathZone === "legacy") return legacyDeny(deny, direct, main, branch, op.path, guideResume);
      if (pathZone === "unknown") return deny("gate-unresolved", `作業場所（${op.path}）の所属を判定できないため、置き換えられません`, [guideResume], ["配置先（.worktree/）やその親がシンボリックリンクなどのため、作業場所を確定できません。"]);
    }
    if (op.via === "worktree" && (op.path === undefined || op.path === null || resolve(op.path) !== resolve(wt)))
      return deny("gate-outside-placement", `作業場所（${op.path ?? "不明"}）は BRW の再開先（${wt}）ではないため、置き換えられません`, [guideResume], [`${BRW_RUN} resume は本体の .worktree/ の配下か、そのブランチの既存の worktree を使います。`]);
    const notes = [
      "既存の開発ブランチの再開として brw resume を実行します。リモートに更新があれば取り込みます。",
      `作業場所をブランチの worktree（${wt}）に移しました。続けて、この worktree で作業してください。`,
    ];
    if (facts.trackedChanges > 0 || facts.untrackedChanges > 0) notes.push(`未コミットの変更（追跡済み ${facts.trackedChanges} 件・未追跡 ${facts.untrackedChanges} 件）は元の作業ツリー（${dir}）に残ります。`);
    const conclusion = `ブランチ '${branch}' への切り替えを BRW の再開に置き換えました`;
    const text = successText(conclusion, notes[1]);
    return { verdict: "rewrite", command: `${execResume} && cd ${shellQuote(wt)} && printf '%s\\n' ${shellQuote(text)}`, reason: conclusion, notice: notes, createCommand: execResume, guideCommand: guideResume, direct, worktree: wt, branchOnly: false };
  };

  // 指定の形（switch -c・checkout -b・branch・worktree add -b の各形だけを扱う）
  if (words[0] !== "git") return unsupported("git の操作ではないため、置き換えられません", ["BRW の作成に置き換えられるのは git の操作だけです。"]);
  const k = words[1] === "-C" ? 3 : 1; // -C の作業ディレクトリは op.cwd に反映済み
  const sub = words[k];
  if (sub === undefined || !Object.hasOwn(VIA_OPTIONS, sub)) return unsupported(`この git の操作（${sub ?? "なし"}）は BRW の作成に置き換えられません`, ["ブランチを作る形（switch -c・checkout -b・branch・worktree add -b）だけを置き換えます。"]);
  const spec = VIA_OPTIONS[sub];
  const operands = [];
  let flagSeen = false;
  let flagValue = null;
  let rest = words.slice(k + 1);
  if (sub === "worktree") {
    // worktree の形は「worktree add ...」だけを扱う（分類と同じ）
    if (rest[0] !== "add") return unsupported("worktree の操作は add だけを置き換えます", ["worktree add の形で作ってください。"]);
    rest = rest.slice(1);
  }
  for (let j = 0; j < rest.length; j++) {
    const w = rest[j];
    if (!w.startsWith("-")) {
      operands.push(w);
      continue;
    }
    if (!spec.allowed.includes(w)) return unsupported(`オプション ${w} は BRW の作成と同じ結果にならないため、置き換えられません`, [`このオプションを外すか、${BRW_RUN} create を使ってください。`]);
    if (w === spec.value) {
      flagSeen = true;
      flagValue = rest[j + 1] ?? null;
      j++;
    }
  }

  // 配置先のパスの生の入力に `..` があれば、正規化（resolve）の前に判定できないとして止める（2026-11-28 の更新。要件 5.1）
  if (op.via === "worktree" && typeof operands[0] === "string" && hasParentSegment(operands[0]))
    return deny("gate-unresolved", "配置先のパスに `..` を含むため、作業場所を確定できず、置き換えられません", [cmd()], ["`..` を含まない形で、配置先（`.worktree/<名前>`）のパスを指定してください。"]);

  // 開始点と、ブランチ名の位置
  let start = null;
  if (sub === "switch" || sub === "checkout") {
    if (!flagSeen) {
      // 既存のブランチへの切り替え（リモートにだけあるブランチの切り替えを含む）は、再開として扱う
      if (operands.length !== 1) return unsupported("切り替え先を確定できません", ["切り替え先のブランチを 1 つだけ書いた形で指定してください。"]);
      return planResume();
    }
    if (operands.length > 1 || flagValue !== branch) return unsupported("ブランチ名または開始点を確定できません", ["ブランチ名と開始点を 1 つずつ書いた形で作ってください。"]);
    start = operands[0] ?? null;
  } else if (sub === "branch") {
    if (operands.length < 1 || operands.length > 2 || operands[0] !== branch) return unsupported("ブランチ名または開始点を確定できません", ["ブランチ名と開始点を 1 つずつ書いた形で作ってください。"]);
    start = operands[1] ?? null;
  } else if (op.action === "resume") {
    // worktree add <配置先> <既存のブランチ> は再開として扱う
    if (operands.length !== 2 || operands[1] !== branch) return unsupported("配置先またはブランチを確定できません", ["配置先と既存のブランチを 1 つずつ書いた形で指定してください。"]);
    return planResume();
  } else if (flagSeen) {
    if (operands.length < 1 || operands.length > 2 || flagValue !== branch) return unsupported("ブランチ名または配置先を確定できません", ["配置先とブランチ名を 1 つずつ書いた形で作ってください。"]);
    start = operands[1] ?? null;
  } else if (operands.length !== 1) {
    return unsupported("配置先を確定できません", [`配置先だけを書いた形は、${BRW_RUN} create で作ってください。`]);
  }
  if ((op.start ?? null) !== start) return unsupported("開始点を確定できません", ["開始点を 1 つに確定できる形で作ってください。"]);

  // 操作の種類（作成と、既存ブランチの再開だけを置き換える）
  if (op.action === "resume") return planResume();
  if (op.action !== "create") return unsupported(`この操作（${op.action}）は BRW の作成に置き換えられません`, [op.action === "rename" || op.action === "copy" ? "ブランチの名前変更・複製は置き換えません。" : "BRW の作成は分岐元からの新規作成だけを扱います。"]);

  // ブランチ名は宣言の開発ブランチとして有効なものだけ（接頭辞は補わない）
  const cls = branch ? classifyBranch(config, branch) : "undeclared";
  if (!safe(branch) || cls !== "development") {
    if (cls === "protected" || cls === "base") return deny("gate-name-invalid", `'${branch}' は${cls === "protected" ? "保護ブランチ" : "恒常的な分岐元"}のため、作業ブランチとして作れません`, [cmd()], ["保護ブランチと分岐元は作業ブランチの名前にできません。"]);
    const why = safe(branch) ? checkName(config, branch) ?? `'${branch}' は workBranches（${config.workBranches.join(", ")}）に一致しません。` : "記号や空白を含む名前は置き換えません。";
    return deny("gate-name-invalid", `ブランチ名 '${branch ?? ""}' は作業ブランチの命名規則に合わないため、置き換えられません`, [cmd()], [why, `接頭辞（dev/ など）は補いません。宣言の作業ブランチと命名規則に合う名前で、${BRW_RUN} create を実行してください。`]);
  }
  const existing = facts.branchExists(branch);
  if (existing.local || existing.origin) return deny("gate-action-unsupported", `ブランチ '${branch}' は既に存在するため、作成ではなく再開です`, [guideResume], [`既存のブランチの再開は ${BRW_RUN} resume で行ってください。`]);

  // 配置先（本体の .worktree/ の配下。brw create が作る場所と一致すること）
  const base = config.baseBranch;
  const wt = placementOf(main, branch);
  // 配置先そのものを判定できない（シンボリックリンクなど）ときは、worktree を作る前に止める（要件 5.1）
  if (placementZone(main, wt) === "unknown")
    return deny("gate-unresolved", "配置先の状態を判定できないため、置き換えられません", [cmd()], ["配置先（.worktree/）やその親がシンボリックリンクなどのため、作業場所を確定できません。"]);
  if (op.via === "worktree" && op.path !== undefined && op.path !== null) {
    const pathZone = placementZone(main, resolve(op.path));
    if (pathZone === "legacy") return legacyDeny(deny, direct, main, branch, op.path, cmd());
    if (pathZone === "unknown") return deny("gate-unresolved", `作業場所（${op.path}）の所属を判定できないため、置き換えられません`, [cmd()], ["配置先（.worktree/）やその親がシンボリックリンクなどのため、作業場所を確定できません。"]);
  }
  if (op.via === "worktree" && (op.path === undefined || op.path === null || resolve(op.path) !== resolve(wt)))
    return deny("gate-outside-placement", `作業場所（${op.path ?? "不明"}）は BRW の配置先（${wt}）ではないため、置き換えられません`, [cmd()], [`BRW は本体の .worktree/ の配下にだけ worktree を作ります。${BRW_RUN} create で作ってください。`]);

  // 開始点は分岐元（baseBranch か origin/baseBranch）に限る。現在のブランチから作る操作は分岐元からの作成と結果が違う
  if (start === null) {
    if (facts.currentBranch !== base) {
      const cur = facts.currentBranch;
      return deny("gate-start-unsupported", `現在のブランチ（${cur ?? "なし"}）から分岐する操作のため、置き換えられません`, [safe(cur) ? cmd(` --base ${shellQuote(cur)}`) : cmd()], [`brw create は分岐元（${base}）から作ります。結果が変わるため、置き換えません。`, safe(cur) ? `分岐元を ${cur} にするなら --base で指定してください。` : `分岐元を指定しない作成は、${BRW_RUN} create の既定（分岐元）だけです。`]);
    }
  } else if (start !== base && start !== `origin/${base}`) {
    const b = start.replace(/^origin\//, "");
    const e = safe(b) ? facts.branchExists(b) : { local: false, origin: false };
    const isBranch = e.local || e.origin;
    return deny("gate-start-unsupported", `開始点 '${start}' は分岐元（${base}）ではないため、置き換えられません`, [isBranch ? cmd(` --base ${shellQuote(b)}`) : cmd()], [isBranch ? `--base で ${b} を指定すると、同じ開始点から作れます。` : "開始点がコミットなどの場合、brw create では指定できません。分岐元から作ってください。"]);
  }

  // 追跡済みの未コミットの変更は、ブランチを切り替える作成だけ移さず拒否する（git branch は作業ツリーに触れないので置き換える）
  if (facts.trackedChanges > 0 && op.branchOnly !== true) {
    return deny("gate-dirty", "追跡済みのファイルに未コミットの変更があるため、置き換えられません", [cmd()], [
      "変更を新しい worktree へ持ち越すなら、同じ作成に --carry を足してください（変更は元の作業ツリーから取り除かれます）。",
    ]);
  }

  // 素の作成（switch -c・checkout -b）は書き換えず拒否し、実行できる 1 件を案内する（brw-core-slim 3.2・U5）。
  // 名前は上で宣言の開発ブランチとして確認済み（SAFE_VALUE の文字だけ）なので、引用せずに示す
  if (sub === "switch" || sub === "checkout") {
    // 対象の作業ディレクトリ（cd や -C で指した先）が、今いる場所と違うときは、その場所へ移す 1 件にする（対象を落とすと別のリポジトリで作られる）
    // 対象を確定できないときは、対象を書かない brw check の 1 件にする（deny の判定は変えない）
    return deny("gate-plain-create", `ブランチ '${branch}' の素の作成（git ${sub}）は、BRW の作成に置き換えず止めます`, [creatable && direct ? `${BRW_RUN} create ${branch}` : `${BRW_RUN} check`], ["作業場所と分岐元は BRW の作成が決めるため、次の 1 件で作ってください（書き換えは行いません）。"]);
  }

  // 置き換え: brw create の実行、作業場所の移動、案内の表示をつないだコマンド（branch・worktree add -b の作成だけ）
  const branchOnly = op.branchOnly === true;
  const createCommand = execCreate;
  const notes = [
    // brw create は fetch 後の最新の origin/<分岐元> から作る。ローカルの分岐元が古くても、この点は元の git switch -c と違うので案内する
    `分岐元は、brw create が選ぶ開始点（取得できた最新の origin/${base} の先端。取得できないときは、手元に残っている origin/${base}、無ければ手元の ${base}）から作ります。`,
    branchOnly ? "ブランチだけを作りました。作業場所は移していません。" : `作業場所を新しい worktree（${wt}）に移しました。続けて、この worktree で作業してください。`,
  ];
  if (facts.untrackedChanges > 0) notes.push(`未追跡のファイル ${facts.untrackedChanges} 件は元の作業ツリー（${facts.cwd}）に残ります。`);
  const startRef = facts.branchExists(base).origin ? `origin/${base}` : base;
  if (!facts.declaredAt(startRef)) notes.push(branchOnly ? "宣言ファイルは分岐元に未登録です。この作業ブランチで commit して登録してください。" : "宣言ファイルは分岐元に未登録のため、brw create は未追跡の宣言ファイルを新しい worktree へ移します。この作業ブランチで commit して登録してください。");
  // 開始点（brw create が選ぶ分岐元の先端）は、補足の 1 行に入らないため結論に畳む（要件 3.6）
  const conclusion = `ブランチ '${branch}' の作成を BRW の作成に置き換えました（開始点は origin/${base} の先端。取得できないときは手元の ${base}）`;
  const workdir = branchOnly ? null : wt;
  const text = successText(conclusion, notes[1]);
  const print = `printf '%s\\n' ${shellQuote(text)}`;
  // branchOnly は作業場所を変えないようサブシェルで実行する（cd が呼び出し側に残らない）。それ以外は worktree へ移動してから案内を表示する
  const replaced = branchOnly ? `( ${createCommand} && ${print} )` : `${createCommand} && cd ${shellQuote(wt)} && ${print}`;
  return { verdict: "rewrite", command: replaced, reason: conclusion, notice: notes, createCommand, guideCommand: cmd(), direct, worktree: workdir, branchOnly };
}

/**
 * 作成（kind: create の操作）を、置き換えか拒否に決める。副作用なし・git を呼ばない。
 * @param {object} input
 * @param {"claude"|"codex"} input.host 入口のホスト。置き換え（書き換え）は claude だけ
 * @param {string} input.command 元の Bash コマンド
 * @param {object} input.op operation-policy の分類結果（action・via・branch・path・start・branchOnly・cwd）
 * @param {object} input.config 正規化済みの宣言
 * @param {object|null} input.facts gatherFacts の結果（null は確定できない）
 * @param {boolean} [input.hasLeadingCd] 先頭が `cd <dir> &&` か
 * @param {string[]} [input.unresolved] 分類で確定できなかった理由
 * @param {string} [input.here] 今いる作業ディレクトリ（フックの cwd・guard の cwd）。操作の対象と違うときは、案内に対象の cd を含める
 * @returns {{verdict: "rewrite", command: string, reason: string, notice: string[]} | {verdict: "deny", code: string, reason: string}}
 */
export function planGate(input) {
  const { host, op, facts } = input;
  if (!op || op.kind !== "create") throw new Error("ゲートの計画には作成の操作（kind: create）が必要です");
  const plan = planCore({ ...input, unresolved: input.unresolved ?? op.unresolved ?? [], facts: facts ?? null, hasLeadingCd: input.hasLeadingCd === true });
  if (plan.verdict !== "rewrite" || host === "claude") return plan;
  // 直接の形でないときは、対象を移す形を案内に出さず brw check の 1 件にする（要件 3.4・brw-core-slim 3.2 追記）
  if (!plan.direct) return denied("gate-host-no-rewrite", `この環境（${host}）では操作を書き換えられないため、置き換えず拒否します`, [`${BRW_RUN} check`], [
    `元の操作の対象は確認していないため、brw check で確かめてください。`,
  ]);
  // Claude Code 以外は入力を書き換えられない。同じ作成と作業場所の移動を、次のコマンドとして示す拒否にする（今いる場所で実行する形）
  // branchOnly は作業場所を移さないので、案内を実行しても作業ディレクトリが変わらないようサブシェルで囲む（Claude の置き換えと同じ形）
  const cmdText = plan.worktree
    ? `${plan.guideCommand} && cd ${shellQuote(plan.worktree)}`
    : plan.branchOnly ? `( ${plan.guideCommand} )` : plan.guideCommand;
  return denied("gate-host-no-rewrite", `この環境（${host}）では操作を書き換えられないため、置き換えず拒否します`, [cmdText], [
    "この環境では元の操作を BRW の手順に書き換えられません。次のコマンドを実行してください。",
    "次のコマンドは、Claude Code で置き換えた場合と同じ作成と作業場所の移動を行います。",
  ], plan.worktree);
}

// ---- EnterWorktree の判定（judgeEnterWorktree） ---------------------------------

const enterDenied = (code, conclusion, commands, notes) => {
  const g = guidanceOf({ conclusion, commands, reason: notes[0] });
  return { verdict: "deny", code, reason: render(g), guidance: g };
};
// 移れない環境の代替の次のコマンド（brw create・brw resume の後に cd で同じ worktree へ移る）。worktree のパスが確定しないときの書式
const ENTER_CD_ALT = "cd <brw create または brw resume が作った worktree の絶対パス>（代替: Bash で cd して作業場所を移す）";
// 実在するパスは実体へ解決し、無ければ絶対パスへ正規化する
const realOf = (p) => {
  try { return existsSync(p) ? realpathSync(p) : resolve(p); } catch { return resolve(p); }
};

// 2 つのパスが同じディレクトリ（実体）を指すか。どちらかを解決できないときは同じとは見なさない
function sameDirectory(a, b) {
  // realpathSync.native は、`..` をシンボリックリンクの先から解決する（JS 版は字句的に解決して Git と違う結果になる）
  try { return realpathSync.native(a) === realpathSync.native(b); } catch { return false; }
}

// 作業ディレクトリのリポジトリの状態。git が「リポジトリではない」と答えたときだけ outside。実行の失敗・権限などは unresolved（確定できない）
function repoOf(cwd) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", env: { ...process.env, LC_ALL: "C", LANG: "C" } });
  if (r.error) return { state: "unresolved" };
  if (r.status === 0 && r.stdout.trim() !== "") return { state: "inside", root: r.stdout.trim() };
  return /not a git repository/i.test(r.stderr ?? "") ? { state: "outside" } : { state: "unresolved" };
}

/**
 * EnterWorktree の入力を判定する。副作用なし。
 * BRW を導入していないリポジトリ（または git の外）は通過。導入済みでは、`path` が BRW の開発ブランチの worktree
 * （本体の .worktree/ の配下で、worktree 一覧に載り、宣言の開発ブランチを使用中）のときだけ通過し、それ以外は案内つきで拒否する。
 * 例外が出たときも拒否（安全側）。
 * @param {{name?: unknown, path?: unknown}|null|undefined} input EnterWorktree の tool_input
 * @param {string|null} cwd フックの作業ディレクトリ
 * @returns {{verdict: "pass"} | {verdict: "deny", code: "gate-enter-name"|"gate-enter-path"|"gate-enter-legacy"|"gate-enter-unresolved", reason: string}}
 */
export function judgeEnterWorktree(input, cwd) {
  // 2 行目の直接の形は、repo の根が分かってから決まる。根が分からないまま例外になったときは直接の形にしない。
  // catch も同じ出口を使うため、enterDeny は try の外（関数の先頭）で宣言する
  let direct = false;
  const enterDeny = (code, conclusion, commands, notes) => enterDenied(code, conclusion, direct ? commands : [`${BRW_RUN} check`], direct ? notes : [`${notes[0]}（${UNCONFIRMED}）`]);
  try {
    if (typeof cwd !== "string" || cwd === "" || !isAbsolute(cwd) || !existsSync(cwd))
      return enterDenied("gate-enter-unresolved", "作業場所を確定できないため、EnterWorktree を止めます", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`], ["作業ディレクトリを確定できません。git リポジトリの中で、brw create または brw resume で作業場所を用意してください。"]);
    const repo = repoOf(cwd);
    if (repo.state === "outside") return { verdict: "pass" }; // リポジトリの外
    if (repo.state !== "inside") return enterDenied("gate-enter-unresolved", "git の状態を確認できないため、EnterWorktree を止めます", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`], ["git を実行できない、またはリポジトリの状態を読めません。git の状態を確認してから、brw create または brw resume で作業場所を用意してください。"]);
    const root = repo.root;
    // 案内の 2 行目（実行形）は、今いる場所（cwd）と repo の根が同じ実体のときだけ直接の形にする（brw-core-slim 3.2 追記）
    direct = sameDirectory(cwd, root);
    const { config, error } = loadConfig(root);
    if (error) return enterDeny("gate-enter-unresolved", "宣言ファイルが不正で規則を確認できないため、EnterWorktree を止めます", [`node ${shellQuote(BRW_CLI)} check`], [error.split("\n")[0], "宣言ファイルを修正してから再実行してください。"]);
    if (!config) return enabledInRepo(root)
      ? enterDeny("gate-enter-unresolved", "BRW の導入設定はありますが宣言ファイルがなく、規則を確認できないため、EnterWorktree を止めます", [`node ${shellQuote(BRW_CLI)} check`], ["宣言ファイルを作成するか、導入設定を復旧してください。"])
      : { verdict: "pass" }; // 未導入のリポジトリ
    const list = worktrees(root);
    const main = list[0]?.path ?? null;
    if (main === null) return enterDeny("gate-enter-unresolved", "本体の作業ツリーを確定できないため、EnterWorktree を止めます", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`], ["git の状態を読めません。git リポジトリの中で実行してください。"]);

    // 入力の無い呼び出し（名前なしの作成）は空として扱う。オブジェクト以外は対象を確定できない
    const obj = input === undefined || input === null ? {} : input;
    if (typeof obj !== "object" || Array.isArray(obj))
      return enterDeny("gate-enter-unresolved", "EnterWorktree の入力から対象を確定できないため、止めます", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`], ["入力はオブジェクト（name または path）で指定してください。"]);
    const name = obj.name;
    const path = obj.path;
    // 明示された null は指定とみなし、型の検査で拒否する（未指定の undefined だけが「無い」）
    const hasName = name !== undefined;
    const hasPath = path !== undefined;
    const valid = (v) => typeof v === "string" && v.trim() !== "" && !/[\0\r\n]/.test(v);
    if ((hasName && !valid(name)) || (hasPath && !valid(path)))
      return enterDeny("gate-enter-unresolved", "EnterWorktree の入力から対象を確定できないため、止めます", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`], ["name と path は空でない文字列で指定してください。BRW の worktree へは、path にそのパスを指定します。"]);
    if (hasName && hasPath)
      return enterDeny("gate-enter-unresolved", "EnterWorktree に name と path の両方が指定されているため、対象を確定できません", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`], ["name（新規作成）と path（既存の worktree へ移動）は同時に指定できません。BRW の worktree へ入るには path だけを指定してください。"]);

    if (!hasPath) {
      // 新しい worktree の作成（name 指定、または名前なし）。brw create の後に path 指定で入る 2 手を案内する
      const branch = valid(name) && SAFE_VALUE.test(name) && classifyBranch(config, name) === "development" && checkName(config, name) === null ? name : "<名前>";
      const wt = placementOf(main, branch);
      // 補足は 1 行。作業ブランチの名前が決まらないときは命名の条件を示し、決まったときは作成後の移動を示す
      const reasonLine = branch === "<名前>"
        ? `作業ブランチの名前は、宣言の作業ブランチ（${config.workBranches.join(", ")}）と命名規則${config.namePattern ? `（${config.namePattern}）` : ""}に合う名前にしてください。`
        : `作成された worktree（${wt}）へは、続けて cd で移れます。`;
      return enterDeny("gate-enter-name", "EnterWorktree による worktree の作成は、BRW の命名規則と分岐元を通らないため、止めます", [
        branch === "<名前>" ? `${BRW_RUN} check` : `cd ${shellQuote(root)} && node ${shellQuote(BRW_CLI)} create ${shellQuote(branch)}`,
      ], [reasonLine]);
    }

    // path 指定: 生の入力の `..` は正規化（resolve）の前に検査し、判定できないとして止める（要件 2.4）
    if (hasParentSegment(path))
      return enterDeny("gate-enter-unresolved", "EnterWorktree の path に `..` を含むため、対象を確定できないため止めます", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`, ENTER_CD_ALT], ["path は `..` を含まない形で、配置先（.worktree/<名前>）の worktree を指定してください。"]);
    const abs = isAbsolute(path) ? path : resolve(cwd, path);
    const target = realOf(abs);
    const entry = list.slice(1).find((w) => realOf(w.path) === target);
    const pathDenied = (cause) => enterDeny("gate-enter-path", `指定された場所（${sanitize(String(path))}）は BRW の作業ブランチの worktree ではないため、EnterWorktree を止めます`, [
      `cd ${shellQuote(root)} && node ${shellQuote(BRW_CLI)} resume <ブランチ>`,
      "EnterWorktree を path に、brw resume が示した worktree を指定して呼ぶ",
    ], [
      `${cause}。`,
      `既存の作業ブランチへ入るときは、${BRW_RUN} resume でその worktree を用意してから、path に指定してください。新しく作るときは ${BRW_RUN} create <名前> を使います。`,
    ]);
    // 所属が判定できないときの拒否（配置先やその親がシンボリックリンクなど）。一覧に載るかどうかに関わらず同じ案内にする
    const unresolvedZone = () => enterDeny("gate-enter-unresolved", "配置先の状態を判定できないため、EnterWorktree を止めます（シンボリックリンクなど）", [`node ${shellQuote(BRW_CLI)} check`, ENTER_CD_ALT], [`配置先（.worktree/）やその親がシンボリックリンクなどのため、worktree の所属を確定できません。${BRW_RUN} check で導入の状態を確かめてから、作業場所を用意してください。`]);
    // 一覧に無い場所は、worktree ではないため原則は従来の拒否。ただし所属を判定できない構成（シンボリックリンクなど）は判定不能として止める（要件 5.1）
    if (!entry) return placementZone(main, abs) === "unknown" ? unresolvedZone() : pathDenied("git の worktree 一覧に載っていません");
    // 一覧に載る worktree の所属（4 値）で分ける。判定できないときは止め、旧置き場は専用の拒否にする
    const zone = placementZone(main, abs);
    if (zone === "unknown") return unresolvedZone();
    if (zone === "legacy") {
      // 旧パス・新しい配置先・移動の手順（placement の案内）を載せる。ブランチが無いときは場所の名前で新しい配置先を示す
      const g = legacyMoveGuidance(main, entry.branch ?? basename(entry.path), entry.path);
      return enterDeny("gate-enter-legacy", `指定された場所（${sanitize(String(path))}）は旧置き場の worktree のため、EnterWorktree を止めます`, [g.next[1]], [
        `ロックされているときは先に ${g.next[0]}、移したあとは ${g.next[2]} を実行してください。`,
      ]);
    }
    if (zone === "placement" && entry.branch && classifyBranch(config, entry.branch) === "development") return { verdict: "pass" };
    const cause = zone !== "placement" ? `配置先（${placementRoot(main)}/<名前>）の worktree ではありません`
      : !entry.branch ? "ブランチを使用していません（detached HEAD）"
      : `使用中のブランチ '${entry.branch}' は宣言の開発ブランチではありません`;
    return pathDenied(cause);
  } catch {
    return enterDeny("gate-enter-unresolved", "EnterWorktree の判定で内部エラーが起きたため、止めます", [`node ${shellQuote(BRW_CLI)} resume <ブランチ>`], [`判定を完了できませんでした。${BRW_RUN} create または ${BRW_RUN} resume で作業場所を用意してください。`]);
  }
}
