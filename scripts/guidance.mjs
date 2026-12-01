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
 * 次に実行する 1 件のコマンドを選ぶ。使えない形（無い・空・プレースホルダ・改行・上限超え）は null を返す。
 * 配列で 2 件以上の選択肢が渡されたときは先頭の 1 件を使う（要件 3.5）。
 * @param {unknown} command
 * @returns {string|null} 資格情報を伏せたコマンド。使えないときは null
 */
function usableCommand(command) {
  const first = Array.isArray(command) ? command[0] : command;
  if (typeof first !== "string" || first.trim() === "") return null;
  if (/[\r\n]/.test(first)) return null;
  if (/[<>]/.test(first)) return null;
  // コマンドは空白を変えずに伏せ字だけを入れる（そのまま実行できる形を保つ）
  const redacted = redactSecrets(first.trim());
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
