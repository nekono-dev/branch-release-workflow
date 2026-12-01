// 宣言の読み込み（lib.mjs）の単体試験（brw-prune 2.1）。preview・deploy の読み捨てと、aliasOf の残存を確かめる。
// 単独実行: node tests/lib-declaration.mjs（selftest.mjs からは runLibDeclarationChecks を呼ぶ）
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as lib from "../scripts/lib.mjs";

const BASE = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
// 削除済みの項目を含む宣言（値の型は不正でもよい。読み捨てるだけでエラーにしない）
const WITH_DROPPED = {
  ...BASE,
  preview: { provider: "url-template", urlTemplate: "https://{alias}.example.com" },
  deploy: { provider: "cloudflare-workers", template: "wrangler.jsonc", targets: { develop: { branches: ["develop"] } } },
};
const WITH_BAD_DROPPED = { ...BASE, preview: "文字列", deploy: [1, 2] };

// 宣言ファイルだけを置く一時ディレクトリ（loadConfig は Git を使わない）
const writeDecl = (decl) => {
  const dir = mkdtempSync(join(tmpdir(), "brw-lib-decl-"));
  writeFileSync(join(dir, ".branch-release-workflow.json"), JSON.stringify(decl));
  return dir;
};

export const runLibDeclarationChecks = (eq) => {
  // ---- 検証: preview・deploy は検証しない（空配列を返す） ----
  eq("prune/2.1 preview・deploy を含む宣言は検証で誤りにならない", lib.validateConfig(WITH_DROPPED), []);
  eq("prune/2.1 型が不正な preview・deploy も誤りにしない", lib.validateConfig(WITH_BAD_DROPPED), []);
  eq("prune/2.1 削除済みの項目が無い宣言の検証は従来どおり（不正な workBranches を誤りにする）", lib.validateConfig({ ...BASE, workBranches: [] }).length > 0, true);

  // ---- 正規化: 結果に preview・deploy が残らない ----
  const n = lib.normalizeConfig(WITH_DROPPED);
  eq("prune/5.1 normalizeConfig の結果に preview が残らない", "preview" in n, false);
  eq("prune/5.1 normalizeConfig の結果に deploy が残らない", "deploy" in n, false);
  eq("prune/5.2 削除しない項目（workBranches・protectedBranches・baseBranch）は従来どおり残る", [n.workBranches, n.protectedBranches, n.baseBranch], [["dev/*"], ["main"], "develop"]);
  eq("prune/5.2 恒常的な分岐元は従来どおり決まる", n.permanentBases, ["develop"]);
  eq("prune/5.1 preview・deploy が無い宣言の正規化結果は従来と同じ項目を持つ", Object.keys(lib.normalizeConfig(BASE)).sort().includes("preview"), false);

  // ---- 読み込み: ignored に生の宣言の削除済みの項目名を出現順で返す ----
  const withDir = writeDecl(WITH_DROPPED);
  const withLoaded = lib.loadConfig(withDir);
  eq("prune/5.3 preview・deploy を含む宣言は ignored に両項目名を返す", withLoaded.ignored, ["preview", "deploy"]);
  eq("prune/5.1 読み込みはエラーにせず config を返す", [withLoaded.error, withLoaded.config?.workBranches], [undefined, ["dev/*"]]);
  eq("prune/5.1 読み込んだ config に preview・deploy が残らない", ["preview" in withLoaded.config, "deploy" in withLoaded.config], [false, false]);

  const badDir = writeDecl(WITH_BAD_DROPPED);
  const badLoaded = lib.loadConfig(badDir);
  eq("prune/5.1 型が不正な削除済みの項目でも読み込みはエラーにならない", [badLoaded.error, badLoaded.ignored], [undefined, ["preview", "deploy"]]);

  const plainDir = writeDecl(BASE);
  eq("prune/5.4 削除済みの項目を含まない宣言は ignored が空配列", lib.loadConfig(plainDir).ignored, []);
  eq("prune/5.4 宣言ファイルが無ければ ignored は空配列", lib.loadConfig(mkdtempSync(join(tmpdir(), "brw-lib-none-"))).ignored, []);

  // 読み込み時の JSON 文法の誤りは従来どおりエラー（ignored の追加で変わらない）
  const brokenDir = mkdtempSync(join(tmpdir(), "brw-lib-broken-"));
  writeFileSync(join(brokenDir, ".branch-release-workflow.json"), '{ "workBranches": [');
  eq("prune/5.1 JSON の文法が誤りなら従来どおりエラーを返す", typeof lib.loadConfig(brokenDir).error, "string");

  // ---- aliasOf は残る ----
  eq("prune/2.1 aliasOf は残り、従来どおり / を - に置き換える", [typeof lib.aliasOf, lib.aliasOf("dev/foo/bar")], ["function", "dev-foo-bar"]);

  // ---- 配備専用の定数は外れる ----
  eq("prune/2.1 配備の既定の取得元（DEFAULT_BRW_SOURCE）は lib から外れる", "DEFAULT_BRW_SOURCE" in lib, false);

  for (const d of [withDir, badDir, plainDir]) rmSync(d, { recursive: true, force: true });
  rmSync(brokenDir, { recursive: true, force: true });
};

// 単独実行時は自前の eq で結果を出し、失敗があれば終了コード 1
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  runLibDeclarationChecks(eq);
  process.exit(failed ? 1 : 0);
}
