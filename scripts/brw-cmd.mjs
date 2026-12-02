// BRW の CLI を実際に実行できる形で返す。入口から転送された場合は環境変数の実行形を案内に使う。
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 値を 1 つのシェルの単語にする（単一引用符で囲み、中の単一引用符は '\'' にする） */
function quote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/** brw.mjs の絶対パス（このファイルと同じ scripts/ にある） */
export const BRW_CLI_PATH = join(dirname(fileURLToPath(import.meta.url)), "brw.mjs");

/** 案内の文面に埋め込む、`brw` の実行形。`${BRW_RUN} create <名前>` のように使う */
export const BRW_RUN = process.env.BRW_RUN || `node ${quote(BRW_CLI_PATH)}`;
