// 既存の試験が起動する brw の場所（試験用の配布 clone の scripts/brw.mjs）。
// このリポジトリ自身の scripts/brw.mjs を直接起動すると、最新化の確認（create・名前つきの resume の前段）が、この作業ツリーの origin に届くかを見る。
// 通信のない環境では、それで中止してしまうため、既存の試験は配布 clone の brw を起動する（確認を省く手段は作らず、起動先だけを差し替える）。
// 配布 clone は、この試験プロセスの中で 1 つだけ作る（最初に使ったとき）。プロセスの終了時に後片付けする。
import { join } from "node:path";
import { createBrwDistClone } from "./dist-fixture.mjs";

let dist = null;

/** この試験プロセスの配布 clone（1 つだけ作る）。 */
export function brwDist() {
  if (dist === null) {
    dist = createBrwDistClone();
    process.once("exit", () => dist.cleanup());
  }
  return dist;
}

/** 既存の試験が起動する brw（配布 clone の scripts/brw.mjs の絶対パス）。 */
export function brwEntry() {
  return join(brwDist().clone, "scripts", "brw.mjs");
}
