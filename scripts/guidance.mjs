#!/usr/bin/env node
// 案内の書式（brw-core-slim C2）。拒否・案内・確認の文面を 1 つの形（3 行以内の日本語）にする。
// 出力の形:
//   [branch-release-workflow] <結論の 1 行>
//   次に実行: <1 件のコマンド>（使えないときは BRW の実行形の `check`）
//   理由: <補足の 1 行>（無いときは出さない）
// 依存は `brw-cmd.mjs`（BRW の実行形 BRW_RUN）と `lib.mjs`（sanitize・redactSecrets）の 2 件だけ。
// 判定器・ホストの入口には依存しない。

import { BRW_RUN } from "./brw-cmd.mjs";
import { redactSecrets, sanitize } from "./lib.mjs";

const HEADING = "[branch-release-workflow]";
const NEXT_LABEL = "次に実行: ";
const REASON_LABEL = "理由: ";
// コマンドの長さの上限。sanitize と同じ 500 文字に揃える（それを超えるコマンドは実行できる形として扱わない）
const COMMAND_LIMIT = 500;

/**
 * クォートの外の `<` と `>` が有るかを調べる（プレースホルダ・リダイレクトの検出）。
 * シングル・ダブルクォートの中は値の一部なので数えない。閉じていない引用符は、形を確定できないため真にする。
 * @param {string} s
 * @returns {boolean}
 */
function hasBareAngle(s) {
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (quote === "\"") {
      if (c === "\\") i++;
      else if (c === "\"") quote = null;
      continue;
    }
    if (c === "\\") { i++; continue; }
    if (c === "'" || c === "\"") { quote = c; continue; }
    if (c === "<" || c === ">") return true;
  }
  return quote !== null;
}

/**
 * 次に実行する 1 件のコマンドを選ぶ。使えない形（無い・空・クォートの外のプレースホルダ・改行・上限超え）は null を返す。
 * 配列で 2 件以上の選択肢が渡されたときは先頭の 1 件を使う（要件 3.5）。
 * @param {unknown} command
 * @returns {string|null} 実行できる形のコマンド（伏せ字で変わるものは null）。使えないときは null
 */
export function usableCommand(command) {
  const first = Array.isArray(command) ? command[0] : command;
  if (typeof first !== "string" || first.trim() === "") return null;
  if (/[\r\n]/.test(first)) return null;
  if (hasBareAngle(first)) return null;
  // 伏せ字が入ると、実行しても別のもの（伏せた値）を指すため、案内に使わない（レビュー 2 回目）。
  // 対象パスの語（ghp_ などを含むディレクトリ名）も同じ扱いになり、`***` を含む別の場所を指す形は出さない
  const trimmed = first.trim();
  const redacted = redactSecrets(trimmed);
  if (redacted !== trimmed) return null;
  if (redacted.length > COMMAND_LIMIT) return null;
  return redacted;
}

/**
 * 案内の文面を作る。同じ入力には同じ文面を返す。
 *
 * 結論・補足・コマンドは sanitize・redactSecrets（資格情報の伏せ字・空白の整理・長さの上限）を通す。
 * 使えないコマンドのときは例外にせず、`BRW_RUN check` の 1 件を次に実行する行にする（要件 3.4）。
 * 結論が空のときだけ例外にする（案内の内容が無いため）。
 *
 * @param {object} input
 * @param {string} input.line 結論の 1 行（何が起きたか）
 * @param {string|string[]|null} [input.command] 次に実行する 1 件のコマンド（BRW の実行形を含む絶対形）
 * @param {string} [input.reason] 補足の 1 行。無いときは理由の行を出さない
 * @returns {string} 案内の文面（改行で区切る。最大 3 行）
 */
export function render({ line, command, reason } = {}) {
  const headline = sanitize(line);
  if (headline === "") throw new Error("案内の結論が空です");

  // 使えるコマンドが無いときは、名前の取り出せない場合と同じく brw check の 1 件にする
  const next = usableCommand(command) ?? `${BRW_RUN} check`;

  const lines = [`${HEADING} ${headline}`, `${NEXT_LABEL}${next}`];

  // 補足は任意。空のときは行を出さず、2 行で終わらせる
  const note = sanitize(reason);
  if (note !== "") lines.push(`${REASON_LABEL}${note}`);

  return lines.join("\n");
}

/**
 * 既存の拒否・停止の文言を、render の 3 行の形にする（brw-core-slim 2.2）。
 * message の 1 行目は結論、2 行目（空行を除いて最初の 1 行）は補足になる。残りの行は詳細として捨てる（要件 3.6）。
 * command は次に実行する 1 件。無い・使えない形のときは render と同じく brw check の 1 件にする。
 * @param {string} message 既存の文言（改行を含みうる）
 * @param {string|null} [command] 次に実行する 1 件
 * @returns {string} 案内の文面（3 行以内）
 */
export function renderMessage(message, command = null) {
  const [line, ...rest] = String(message ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return render({ line: line ?? "操作を止めました", command, reason: rest[0] });
}

/**
 * 承認の案内（brw-core-slim 2.2・決定 4）。次に実行の 1 件が実行できる形のときは通常の案内。
 * できないとき（上限超えなど）は、「次のコマンドを実行してください」と約束する結論を使わず、
 * 承認用のコマンドを案内できないことと brw check を示す。元の文は補足に移す。
 * @param {object} input
 * @param {string} input.line 結論の 1 行（承認が要る理由）
 * @param {string} [input.reason] 補足の 1 行（利用者が何をするか）
 * @param {string|string[]|null} input.command 承認用のコマンド（利用者の端末で実行する形）
 * @returns {string} 案内の文面（3 行以内）
 */
export function renderApproval({ line, reason, command }) {
  if (usableCommand(command) !== null) return render({ line, command, reason });
  return render({ line: "承認用のコマンドを案内できません。brw check で確認してください。", command: null, reason: [line, reason].filter(Boolean).join(" ") });
}
