// 案内の書式（C2 guidance.mjs）の単体試験（brw-core-slim 2.1）。selftest.mjs から runGuidanceChecks(eq) で呼ばれ、
// `node tests/guidance.mjs` で単独でも実行できる（失敗があれば終了コード 1）。
// 確認する要件: 3.1（1 行目の結論）・3.2（2 行目の次に実行）・3.4（コマンドはプレースホルダを含まず、
// 使えないときは brw check の 1 件にする）・3.5（選択肢を並べない）・3.6（3 行以内）・
// 3.8（本文は日本語。見出しと記号は英語のままでよい）。加えて、移行元の guidance() が持っていた
// 資格情報の伏せ字と長さの上限を保つこと。
import { fileURLToPath } from "node:url";
import { BRW_RUN } from "../scripts/brw-cmd.mjs";

// scripts/guidance.mjs が無い間も、失敗として数えられるよう名前が無くても落ちない形にする
const mod = await import("../scripts/guidance.mjs").catch(() => ({}));
const render = mod.render;

const HEADING = "[branch-release-workflow]";
const COMMAND = "node '/opt/brw/scripts/brw.mjs' create feature-x";
const CHECK_LINE = `次に実行: ${BRW_RUN} check`;
const LINE = "保護ブランチ main へ直接の書き込みはできません。";
const REASON = "作業は作業用の場所で行います。";

/** 関数を呼び、例外の有無と結果を返す（例外になるかどうかを eq で比べるため） */
const outcomeOf = (fn) => {
  try {
    return { ok: fn() };
  } catch (error) {
    return { thrown: true, message: String(error?.message ?? error) };
  }
};

/** 案内を呼び、3 行以内かどうかを返す。呼び出し自体が失敗したときは null */
const linesOf = (text) => (typeof text === "string" ? text.split("\n") : null);

export const runGuidanceChecks = async (eq) => {
  // ---- 3.1・3.2・3.6: 通常の 3 行の形 ----
  const full = typeof render === "function" ? render({ line: LINE, command: COMMAND, reason: REASON }) : null;
  eq("guidance/3.6 補足つきの案内は、見出しの行・次に実行・理由の 3 行で出る", full, [
    `${HEADING} ${LINE}`,
    `次に実行: ${COMMAND}`,
    `理由: ${REASON}`,
  ].join("\n"));
  eq("guidance/3.6 出力は 3 行以内になる", linesOf(full) === null ? null : linesOf(full).length <= 3, true);

  // 補足が無いときは 2 行になる（次に実行の行は必ず残る）
  const noReason = typeof render === "function" ? render({ line: LINE, command: COMMAND }) : null;
  eq("guidance/3.2 補足が無いときは、見出しの行と次に実行の 2 行だけになる", noReason, [
    `${HEADING} ${LINE}`,
    `次に実行: ${COMMAND}`,
  ].join("\n"));

  // ---- 3.1・3.2: 1 行目・2 行目の形 ----
  const lines = linesOf(full) ?? [];
  eq("guidance/3.2 2 行目は `次に実行: ` で始まり、続きは入力のコマンドそのもの", lines[1] === undefined ? null : lines[1].startsWith("次に実行: ") && lines[1].slice("次に実行: ".length) === COMMAND, true);
  eq("guidance/3.1 1 行目は見出しの記号で始まり、入力の結論を含む", lines[0] === undefined ? null : lines[0].startsWith(`${HEADING} `) && lines[0].includes(LINE), true);

  // ---- 3.4・(a): 使えないコマンドは brw check の 1 件にする（例外にしない） ----
  const unusable = [
    ["null", null],
    ["undefined", undefined],
    ["空文字", ""],
    ["空白だけ", "   "],
    ["空配列", []],
    ["プレースホルダ <名前>", "node '/opt/brw/scripts/brw.mjs' create <名前>"],
    ["プレースホルダ > だけ", "node x.mjs > out"],
    ["改行を含む", `${COMMAND}\nrm -rf x`],
  ];
  for (const [label, command] of unusable) {
    const text = typeof render === "function" ? outcomeOf(() => render({ line: LINE, command })) : null;
    const got = text && text.ok !== undefined ? linesOf(text.ok) : null;
    eq(`guidance/3.4 コマンドが${label}のときは、例外にせず 2 行目を brw check の 1 件にする`, got === null ? null : got[1], CHECK_LINE);
    eq(`guidance/3.4 コマンドが${label}のときも、出力は 3 行以内で、2 行目にプレースホルダを含まない`, got === null ? null : got.length <= 3 && !/[<>]/.test(got[1]), true);
  }

  // 名前が取り出せないときの代わりの 1 件（brw check）は、そのまま渡しても 2 行目に出る
  const checkCmd = `${BRW_RUN} check`;
  const checkOut = typeof render === "function" ? render({ line: LINE, command: checkCmd }) : null;
  eq("guidance/3.4 brw check を渡したときは、そのまま 2 行目に出る", linesOf(checkOut)?.[1] ?? null, `次に実行: ${checkCmd}`);

  // ---- 3.5: 選択肢を並べない ----
  // 2 件の選択肢を渡しても、出力は 1 件のコマンドだけになる（番号つきの並びを作らない）
  const twoChoices = typeof render === "function" ? render({ line: LINE, command: [COMMAND, checkCmd] }) : null;
  eq("guidance/3.5 2 件の選択肢を渡しても、次に実行は先頭の 1 件になる", linesOf(twoChoices)?.[1] ?? null, `次に実行: ${COMMAND}`);
  eq("guidance/3.5 選択肢の番号つきの並び（1) 2)）を出力に含めない", twoChoices === null ? null : /[12]\)/.test(twoChoices), false);

  // ---- 3.6: 改行を含む入力は 1 行に畳み、行数の上限を守る ----
  const multi = typeof render === "function" ? render({ line: `${LINE}\n二行目の補足`, command: COMMAND, reason: "一行目\n二行目\n三行目" }) : null;
  eq("guidance/3.6 改行を含む入力でも、出力は 3 行以内になる", linesOf(multi) === null ? null : linesOf(multi).length <= 3, true);

  // ---- (b): 資格情報を含む入力は伏せられる（移行元の guidance() の保護を落とさない） ----
  const secretCmd = "git push https://alice:ghp_abcdefgh12345678@github.com/o/r dev/x";
  const secretOut = typeof render === "function" ? render({ line: `token ghp_ZZZZZZZZZZZZ を含む入力です。`, command: secretCmd, reason: "https://bob:pass123@example.com を使います。" }) : null;
  eq("guidance/(b) 結論の GitHub トークンは伏せられ、元の値は出ない", secretOut === null ? null : secretOut.includes("ghp_ZZZZZZZZZZZZ"), false);
  eq("guidance/(b) 補足の URL の資格情報は伏せられ、元の値は出ない", secretOut === null ? null : secretOut.includes("pass123"), false);
  eq("guidance/(b) コマンドの URL の資格情報は伏せられ、元の値は出ない（コマンドは残る）", secretOut === null ? null : [secretOut.includes("ghp_abcdefgh12345678"), secretOut.includes("alice:")], [false, false]);
  // 伏せ字で文字列が変わるコマンドは、実行できる形を保てないため案内に使わず、brw check の 1 件にする（レビュー 2 回目）
  eq("guidance/(b) 伏せ字で変わるコマンドは、2 行目を brw check の 1 件にする（*** を含む別の形にしない）", linesOf(secretOut)?.[1] ?? null, CHECK_LINE);
  eq("guidance/(b) 伏せ字で変わるコマンドの 2 行目に、*** を含まない", (linesOf(secretOut)?.[1] ?? "").includes("***"), false);
  // 伏せ字が無いコマンドは、従来どおり形を保つ（回帰）
  eq("guidance/(b) 伏せ字の無いコマンドは、そのまま 2 行目に残る（回帰）", linesOf(render({ line: LINE, command: "git push https://github.com/o/r dev/x", reason: REASON }))?.[1] ?? null, "次に実行: git push https://github.com/o/r dev/x");
  // 対象パスに資格情報らしい語（ghp_...）を含むディレクトリ名のコマンドも、check にする（*** を含む別のディレクトリを指さない）
  const tokenDirCmd = "cd '/tmp/ghp_abcdefgh12345678x' && node '/opt/brw/scripts/brw.mjs' create dev/foo";
  eq("guidance/(d) 対象パスに ghp_ トークン様の語を含むコマンドは、2 行目を brw check の 1 件にする", linesOf(render({ line: LINE, command: tokenDirCmd, reason: REASON }))?.[1] ?? null, CHECK_LINE);
  // 承認の案内も、伏せ字で変わるコマンドは「案内できません」の経路に落とす
  const approvalRedacted = typeof mod.renderApproval === "function" ? mod.renderApproval({ line: "承認が要ります", reason: "利用者が確認してください", command: "git push https://alice:ghp_abcdefgh12345678@github.com/o/r dev/x" }) : "";
  eq("guidance/(e) 承認の案内は、伏せ字で変わるコマンドを案内できないことと brw check を示す", [approvalRedacted.split("\n")[0].includes("承認用のコマンドを案内できません"), approvalRedacted.split("\n")[1] ?? null], [true, CHECK_LINE]);

  // ---- (c): 長すぎる入力は切り詰められる ----
  const longLine = "あ".repeat(600);
  const longReason = "い".repeat(600);
  const longOut = typeof render === "function" ? render({ line: longLine, command: COMMAND, reason: longReason }) : null;
  const longLines = linesOf(longOut) ?? [];
  eq("guidance/(c) 結論が長すぎるときは 500 文字までに切り詰められる", longLines[0] === undefined ? null : longLines[0].slice(`${HEADING} `.length).length, 500);
  eq("guidance/(c) 補足が長すぎるときは 500 文字までに切り詰められる", longLines[2] === undefined ? null : longLines[2].slice("理由: ".length).length, 500);
  const longCmd = `node '/opt/brw/scripts/brw.mjs' create ${"x".repeat(600)}`;
  const longCmdLines = linesOf(typeof render === "function" ? render({ line: LINE, command: longCmd }) : null) ?? [];
  eq("guidance/(c) 上限を超えるコマンドは実行できる形として扱わず、brw check の 1 件にする", longCmdLines[1] ?? null, CHECK_LINE);

  // ---- (d): 結論が空のときだけ例外 ----
  eq("guidance/(d) 結論が空のときは、案内を作らず例外にする", outcomeOf(() => render?.({ line: "  ", command: COMMAND })).thrown === true, true);
  eq("guidance/(d) 結論が無い（undefined）ときは、案内を作らず例外にする", outcomeOf(() => render?.({ command: COMMAND })).thrown === true, true);

  // ---- 3.8: 案内側が英語の文を足さない（入力の英単語は対象外。コマンド名・パスだけが英語で残る） ----
  // 日本語だけの入力では、見出し・コマンド以外に英字が出ない
  const jaOnly = typeof render === "function" ? render({ line: "保護ブランチへの直接の書き込みはできません。", command: COMMAND, reason: "作業は作業用の場所で行います。" }) : null;
  eq("guidance/3.8 日本語の入力のとき、見出しとコマンドを除いた本文に英字が残らない", jaOnly === null ? null : /[A-Za-z]/.test(jaOnly.replace(HEADING, "").replace(COMMAND, "")), false);

  // 英語の単語を混ぜた入力では、出力は入力の文字だけで、案内側が英語の文を足していない
  const mixed = typeof render === "function" ? render({ line: "main へ直接 commit はできません。", command: COMMAND, reason: "worktree を使います。" }) : null;
  eq("guidance/3.8 英語の単語を混ぜた入力でも、出力の本文は入力のとおり（案内が英語を足さない）", mixed, [
    `${HEADING} main へ直接 commit はできません。`,
    `次に実行: ${COMMAND}`,
    "理由: worktree を使います。",
  ].join("\n"));
  // 入力に含めた英単語（main・commit・worktree）をすべて取り除いてから英字を確かめる
  const mixedBody = mixed === null ? null : mixed.split(HEADING).join("").split(COMMAND).join("").split("main").join("").split("commit").join("").split("worktree").join("");
  eq("guidance/3.8 英語の単語（入力由来）を除くと、本文に英字が残らない", mixedBody === null ? null : /[A-Za-z]/.test(mixedBody), false);

  // 空の結論は、補足の有無によらず例外にする（上の (d) と同じ条件を補足つきで確認）
  eq("guidance/(d) 補足があっても結論が空なら、例外にする", outcomeOf(() => render?.({ line: "", command: COMMAND, reason: REASON })).thrown === true, true);
  // ---- (e) brw-core-slim 2.2: プレースホルダはクォートの外だけを見る（値の中の < > は通す） ----
  const QUOTED = "git commit -m \"a<b>\" && echo \x27<z>\x27";
  eq("guidance/(e) クォートの中の < > は値の一部として、そのままの次に実行にする", linesOf(typeof render === "function" ? render({ line: LINE, command: QUOTED }) : null)?.[1] ?? null, `次に実行: ${QUOTED}`);
  eq("guidance/(e) クォートの外の <名前> は、プレースホルダとして brw check の 1 件にする", linesOf(typeof render === "function" ? render({ line: LINE, command: "node x.mjs create <名前>" }) : null)?.[1] ?? null, CHECK_LINE);
  eq("guidance/(e) クォートの外の > は、リダイレクトとして brw check の 1 件にする", linesOf(typeof render === "function" ? render({ line: LINE, command: "node x.mjs > out" }) : null)?.[1] ?? null, CHECK_LINE);
  eq("guidance/(e) 閉じていない引用符を含むコマンドは、形を確定できないため brw check の 1 件にする", linesOf(typeof render === "function" ? render({ line: LINE, command: "git commit -m \x27a<b>" }) : null)?.[1] ?? null, CHECK_LINE);

  // ---- (f) brw-core-slim 2.2: 承認の案内は、実行できる形のとき通常の案内、できないときは約束しない結論にする ----
  const approval = typeof mod.renderApproval === "function" ? mod.renderApproval : null;
  const APPROVE_LINE = "PR の公開には通常の承認が必要です。承認はエージェントが代行できません。";
  const APPROVE_REASON = "利用者が自分の端末で実行します（エージェントは --confirmed を付けない）。";
  const runnable = approval ? approval({ line: APPROVE_LINE, reason: APPROVE_REASON, command: COMMAND }) : null;
  eq("guidance/(f) 実行できる承認の形は、そのまま次に実行に出る", runnable === null ? null : runnable.split("\n"), [`${HEADING} ${APPROVE_LINE}`, `次に実行: ${COMMAND}`, `理由: ${APPROVE_REASON}`]);
  const tooLong = approval ? approval({ line: APPROVE_LINE, reason: APPROVE_REASON, command: `node /opt/brw/scripts/brw.mjs pr --confirmed --work ${"x".repeat(600)}` }) : null;
  const tooLongLines = linesOf(tooLong) ?? [];
  eq("guidance/(f) 上限を超える承認の形は、約束しない結論と brw check の 1 件にする", [tooLongLines[0], tooLongLines[1]], [`${HEADING} 承認用のコマンドを案内できません。brw check で確認してください。`, CHECK_LINE]);
  eq("guidance/(f) 上限を超えたときも、承認が必要な理由は補足に残り、3 行以内", [tooLongLines.length <= 3, tooLongLines[2]?.includes(APPROVE_LINE) === true], [true, true]);
  const titleStep = typeof render === "function" ? render({ line: "新規の PR を作るにはタイトルが必要です。", command: null, reason: "利用者にタイトルを尋ね、--title を付けて再実行してください。" }) : null;
  eq("guidance/(f) プレースホルダを含む手順は、結論と理由に書き、2 行目は brw check にする", linesOf(titleStep)?.[1] ?? null, CHECK_LINE);

};

// 単独実行: `node tests/guidance.mjs`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runGuidanceChecks(eq);
  console.log(failed ? `\n${failed} 件の失敗` : "\nすべて成功");
  process.exit(failed ? 1 : 0);
}
