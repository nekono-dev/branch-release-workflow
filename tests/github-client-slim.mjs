// GitHub の土台（github-client.mjs）から Ruleset の読み書きを外す単体試験（brw-prune 2.4）。
// 対象: 要件 3.1（Ruleset の読み書きを持たない）、6.3（PR の取得・作成・マージは従来どおり）。
// 単独実行: node tests/github-client-slim.mjs（selftest.mjs からは runGithubClientSlimChecks を呼ぶ。非同期なので await する）
// GitHub へは実際に接続しない。通信は偽の層（transport）で置き換え、呼び出し回数を数える。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGitHubSession } from "../scripts/github-client.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT_PATH = join(ROOT, "scripts", "github-client.mjs");
const TARGET = { host: "github.com", owner: "acme", name: "app" };

/** 対象の照合だけに応じ、呼び出しを数える偽の通信層。 */
const fakeTransport = () => {
  const calls = [];
  const transport = async (req) => {
    calls.push(req);
    if (req.method === "GET" && req.path === "/repos/acme/app") return { status: 200, body: { id: 42, full_name: "acme/app" } };
    return { status: 404, body: { message: "Not Found" } };
  };
  return { calls, transport };
};

export const runGithubClientSlimChecks = async (eq) => {
  // ---- 公開の関数: Ruleset の読み書きと squash 設定の読み取りを持たない ----
  const { transport } = fakeTransport();
  const session = createGitHubSession({ host: "github.com", token: "test-token", transport });
  const removed = ["listRulesets", "getRuleset", "getBranchRules", "createRuleset", "getRepositorySettings"];
  for (const name of removed) {
    eq(`prune/2.4 公開の関数に ${name} が無い`, typeof session[name], "undefined");
  }
  // PR の取得・作成・マージと土台の共通処理は従来どおり残る
  const kept = ["request", "confirmTarget", "findOpenPull", "getPull", "createPull", "readPull", "mergePull", "checkAuth"];
  for (const name of kept) {
    eq(`prune/2.4 公開の関数に ${name} が残る`, typeof session[name], "function");
  }

  // ---- 内部の定数・関数が残らない（ソースの確認） ----
  const src = readFileSync(CLIENT_PATH, "utf8");
  const gone = /ruleset|RULE_TYPE|rules\/branches|okBranch|strOrNull|\bcollect\(|PAGE_SIZE|MAX_PAGES|branchRules|rulesetCreate/i;
  eq("prune/2.4 github-client.mjs に Ruleset・実効ルール・削除した補助の語が無い", gone.test(src), false);
  // okRef・repoNameOf などは PR の処理で使うため残る
  eq("prune/2.4 PR の処理で使う okRef は残る", /const okRef = /.test(src), true);

  // ---- 振る舞い: Ruleset の追加の経路は公開の request から送れない（送信前に拒否） ----
  const t = fakeTransport();
  const s2 = createGitHubSession({ host: "github.com", token: "test-token", transport: t.transport });
  const confirmed = await s2.confirmTarget(TARGET);
  eq("prune/2.4 対象の照合は従来どおり通る", confirmed.ok, true);
  const before = t.calls.length;
  const body = { name: "x", target: "branch", enforcement: "active", bypass_actors: [], conditions: { ref_name: { include: ["refs/heads/main"] } }, rules: [{ type: "deletion" }] };
  const r = await s2.request(TARGET, "POST", "/repos/acme/app/rulesets", body);
  eq("prune/2.4 Ruleset の追加を公開の request から送ると拒否される", [r.ok, r.kind], [false, "refused"]);
  eq("prune/2.4 拒否された Ruleset の追加は通信しない", t.calls.length, before);

  // ---- 振る舞い: PR の作成の書き込み経路は従来どおり送れる（6.3） ----
  const r2 = await s2.request(TARGET, "POST", "/repos/acme/app/pulls", { title: "t", head: "dev/a", base: "main" });
  eq("prune/2.4 PR の作成の書き込み経路は公開の request で拒否されない", r2.kind === "refused" && r2.calledTo === undefined, false);
};

// 単独実行時は自前の eq で結果を出し、失敗があれば終了コード 1
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runGithubClientSlimChecks(eq);
  process.exit(failed ? 1 : 0);
}
