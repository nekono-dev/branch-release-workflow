// 実機の更新の観察（brw-fresh-start 1.2）。Claude プラグインの更新の 5 つの挙動を、分離環境で実際の Claude Code に対して観察し、設計の前提（poc/design_01.md）と照合する。
// 使い方: BRW_REAL_ENV=1 node tests/real-env/plugin-update-observe.mjs
// 食い違いがあれば、その観察を失敗として表示し、終了コード 1 で終わる。
// 配布元のコミットを進める操作は、一時の bare 複製（分離環境の中）に対してだけ行う。このリポジトリと利用者の環境は変えない。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createLab, MARKETPLACE, parseInstallRecord, PLUGIN, teardownLab } from "./plugin-lab.mjs";
import { requireRealEnv } from "./common.mjs";

const PLUGIN_ID = `${PLUGIN}@${MARKETPLACE}`;

/** 更新後の版を、配布元の元の版から導出する（patch を 1 上げる）。x.y.z の形でなければ例外。 */
export function bumpPatch(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version ?? ""));
  if (!m) throw new Error(`版の形式が想定と違う（x.y.z の形ではない）: ${version}`);
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

// 値の型・形の検査（欠落や形式違反を成功にしないため）
const isSha = (x) => typeof x === "string" && /^[0-9a-f]{40}$/.test(x);
const isStr = (x) => typeof x === "string" && x.length > 0;
const isInt = (x) => Number.isInteger(x);

/** 導入の記録（plugins/installed_plugins.json）から導入の一覧を読む。形が違えば例外（判定しない）。 */
export function recordEntries(cfg) {
  const file = join(cfg, "plugins", "installed_plugins.json");
  if (!existsSync(file)) return [];
  const entries = parseInstallRecord(JSON.parse(readFileSync(file, "utf8")));
  if (!entries) throw new Error("導入の記録の形式が想定と違う（版・コミットを判定できない）");
  return entries;
}

/** `claude plugin update --json` の出力から結果（updateOutcome）を読む。JSON でなければ null。 */
export function parseUpdateJson(out) {
  const text = String(out ?? "").trim();
  let obj = null;
  try { obj = JSON.parse(text); } catch {
    // 前後に別の表示が混じる場合に備え、最後の `{` の行を読む
    const line = text.split("\n").reverse().find((l) => l.trim().startsWith("{"));
    try { obj = line ? JSON.parse(line) : null; } catch { obj = null; }
  }
  if (!obj || typeof obj.updateOutcome !== "string") return null;
  return { outcome: obj.updateOutcome, oldVersion: obj.oldVersion ?? null, newVersion: obj.newVersion ?? null };
}

/**
 * 観察結果（facts）を設計の前提と照合する（純粋関数）。値が欠けている観察は成功にしない。
 * 5 件の観察: 1 版を変えずにコミットだけ進めた更新 / 2 版を上げた更新 / 3 同じ版の入れ直し / 4 配布元に届かない更新 / 5 プロジェクト単位の操作。
 */
export function judgeUpdateObservations(f) {
  const checks = [];
  const add = (id, poc, req, name, ok) => checks.push({ id, poc, req, name, ok: ok === true });
  const expected = f.expectedVersion;
  const c = f.commitOnly ?? {};
  add("commit-only", "3", "2.2", "版を変えずにコミットだけ進めると、更新は「すでに最新」と答え、導入は古いまま",
    isStr(c.outcome) && c.outcome === "up_to_date" && c.updateCode === 0
      && isSha(c.commitBefore) && isSha(c.commitAfter) && isSha(c.originHead)
      && c.commitAfter === c.commitBefore && c.commitBefore !== c.originHead);
  const v = f.versionBump ?? {};
  add("version-bump", "4", "2.1・2.2", "版を上げると新しい版のキャッシュができ、古い版のキャッシュは残る",
    isStr(v.outcome) && v.outcome === "updated" && v.updateCode === 0 && isStr(expected) && v.versionAfter === expected
      && isSha(v.commitAfter) && isSha(v.originHead) && v.commitAfter === v.originHead
      && isStr(v.installPathBefore) && isStr(v.installPathAfter) && v.installPathAfter !== v.installPathBefore
      && v.installPathAfter.endsWith(`/${expected}`) && v.oldCacheKept === true);
  const r = f.reinstall ?? {};
  add("reinstall", "6", "2.1", "同じ版でも入れ直しで最新のコミットが入る",
    isSha(r.commitBefore) && isSha(r.commitAfter) && isSha(r.originHead)
      && r.commitAfter === r.originHead && r.commitBefore !== r.originHead && isStr(expected) && r.versionAfter === expected);
  const u = f.unreachable ?? {};
  add("unreachable", "5", "3.1・3.3", "配布元に届かないとき、更新コマンドは成功（終了コード 0）と答え、導入は変わらない",
    isInt(u.marketplaceUpdateCode) && isInt(u.lsRemoteCode) && isInt(u.pluginUpdateCode)
      && u.marketplaceUpdateCode !== 0 && u.lsRemoteCode !== 0 && u.pluginUpdateCode === 0 && u.pluginUpdateOutcome === "up_to_date"
      && isSha(u.installedCommitBefore) && isSha(u.installedCommitAfter) && isSha(u.originHead)
      && u.installedCommitAfter === u.installedCommitBefore && u.originHead !== u.installedCommitBefore);
  const p = f.project ?? {};
  add("project-scope", "7", "2.2", "プロジェクト単位の操作は実行したディレクトリのプロジェクトだけに作用する（更新・導入・uninstall）",
    isInt(p.installCode) && p.installCode === 0 && isInt(p.updateCode) && p.updateCode === 0 && p.updateOutcome === "updated"
      && isSha(p.p1CommitBefore) && isSha(p.p1CommitAfter) && isSha(p.originHead)
      && p.p1CommitBefore !== p.originHead && p.p1CommitAfter === p.originHead
      && isStr(p.p2Path) && p.p2RecordedPath === p.p2Path && p.p1Unchanged === true
      && isInt(p.uninstallCode) && p.uninstallCode === 0
      && p.p1RecordedBefore === true && p.p1RecordedAfter === false && p.p2RecordedBefore === true && p.p2RecordedAfter === true);
  return { ok: checks.length === 5 && checks.every((x) => x.ok), checks };
}

/** 食い違いがあれば非ゼロ（終了コード 1）、すべて設計どおりなら 0。 */
export function exitCodeFor(report) {
  return report.ok ? 0 : 1;
}

// ---- 実機の操作（分離環境の中だけ） ----
const GIT_ENV = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };

/** 配布元（一時の bare 複製）にコミットを 1 つ進める。bumpTo があれば plugin.json の版を上げる。戻り値は進んだ後の HEAD。 */
export function advanceOrigin(lab, label, { bumpTo = null } = {}) {
  const work = join(lab.base, `work-${label}`);
  const git = (args, cwd) => {
    const r = spawnSync("git", ["-c", "user.name=brw-observe", "-c", "user.email=observe@invalid.example", "-c", "commit.gpgsign=false", ...args], { cwd, env: GIT_ENV, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args[0]} が失敗: ${r.stderr.trim().split("\n")[0]}`);
    return r.stdout.trim();
  };
  git(["clone", "-q", lab.origin, work], lab.base);
  if (bumpTo) {
    const f = join(work, ".claude-plugin", "plugin.json");
    const j = JSON.parse(readFileSync(f, "utf8"));
    j.version = bumpTo;
    writeFileSync(f, `${JSON.stringify(j, null, 2)}\n`);
  } else {
    writeFileSync(join(work, `observe-${label}.txt`), `${label}\n`);
  }
  git(["add", "-A"], work);
  git(["commit", "-q", "-m", `観察: ${label}`], work);
  git(["push", "-q", "origin", "HEAD"], work);
  return lab.originHead();
}

/** 配布元の HTTP サーバーだけを止める（一時ディレクトリは残す。teardown で片付ける）。 */
async function closeServer(lab) {
  if (!lab.server?.listening) return;
  const closed = new Promise((r) => lab.server.close(() => r()));
  lab.server.closeAllConnections?.();
  await closed;
}

/** 配布元（bare 複製）の HEAD の plugin.json から、現在の版を読む。 */
export function originVersion(lab) {
  const r = spawnSync("git", ["--git-dir", lab.origin, "show", "HEAD:.claude-plugin/plugin.json"], { env: GIT_ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`配布元の plugin.json を読めません: ${r.stderr.trim().split("\n")[0]}`);
  const version = JSON.parse(r.stdout).version;
  if (typeof version !== "string") throw new Error("配布元の plugin.json に版がありません");
  return version;
}

export const entryOf = (lab, scope, projectPath) =>
  recordEntries(lab.cfg).find((e) => e.plugin === PLUGIN_ID && e.scope === scope && (scope !== "project" || e.projectPath === projectPath)) ?? null;

/** 5 つの観察を順に行い、設計と照合して結果を表示する。 */
async function observe(lab) {
  const facts = {};
  const claude = (args, cwd = lab.base) => lab.claude(args, { cwd });
  const must = (r, what) => {
    if (r.code !== 0) throw new Error(`${what} が失敗（終了コード ${r.code}）: ${(r.err || r.out).trim().split("\n")[0]}`);
    return r;
  };
  const refresh = async () => must(await claude(["plugin", "marketplace", "update", MARKETPLACE]), "marketplace update");
  const updateUser = async () => {
    const r = await claude(["plugin", "update", PLUGIN_ID, "--scope", "user", "--json"]);
    return { code: r.code, outcome: parseUpdateJson(r.out)?.outcome ?? null };
  };
  const P1 = realpathSync(lab.project);

  // 配備: 分離環境にマーケットプレイスを追加し、user と project で導入する（配布元の現在のコミット X0）
  must(await claude(["plugin", "marketplace", "add", lab.url]), "marketplace add");
  must(await claude(["plugin", "install", PLUGIN_ID, "--scope", "user"]), "install user");
  must(await claude(["plugin", "install", PLUGIN_ID, "--scope", "project"], lab.project), "install project");

  // 観察 1: 版を変えずにコミットだけ進める → 更新は「すでに最新」、導入のコミットは変わらない
  const h1 = advanceOrigin(lab, "commit-only");
  await refresh();
  const b1 = entryOf(lab, "user");
  const u1 = await updateUser();
  facts.commitOnly = { outcome: u1.outcome, updateCode: u1.code, commitBefore: b1.gitCommitSha, commitAfter: entryOf(lab, "user").gitCommitSha, originHead: h1 };

  // 観察 2: 版を上げる → 新しい版のキャッシュができ、古い版のキャッシュは残る
  // 期待する版は、配布元の元の版から導出する（配布元の版が進んでも再現できるように 1.5.1 に固定しない）
  const expectedVersion = bumpPatch(originVersion(lab));
  facts.expectedVersion = expectedVersion;
  const h2 = advanceOrigin(lab, "version-bump", { bumpTo: expectedVersion });
  await refresh();
  const b2 = entryOf(lab, "user");
  const u2 = await updateUser();
  const a2 = entryOf(lab, "user");
  facts.versionBump = {
    outcome: u2.outcome, updateCode: u2.code, versionAfter: a2.version, commitAfter: a2.gitCommitSha, originHead: h2,
    installPathBefore: b2.installPath, installPathAfter: a2.installPath, oldCacheKept: existsSync(b2.installPath),
  };

  // 観察 3: 版を変えずにコミットを進め、入れ直す → 最新のコミットが入る
  const h3 = advanceOrigin(lab, "reinstall");
  await refresh();
  const b3 = entryOf(lab, "user");
  must(await claude(["plugin", "uninstall", PLUGIN_ID, "--scope", "user"]), "uninstall user");
  must(await claude(["plugin", "install", PLUGIN_ID, "--scope", "user"]), "install user（入れ直し）");
  const a3 = entryOf(lab, "user");
  facts.reinstall = { commitBefore: b3.gitCommitSha, commitAfter: a3.gitCommitSha, originHead: h3, versionAfter: a3.version };

  // 観察 5（プロジェクト単位）: P1 から更新すると P1 の導入だけが変わり、P2 から導入すると P2 が記録され P1 は変わらない
  const p1b = entryOf(lab, "project", P1);
  const u5 = await claude(["plugin", "update", PLUGIN_ID, "--scope", "project", "--json"], lab.project);
  const p1a = entryOf(lab, "project", P1);
  const p2dir = join(lab.base, "project2");
  mkdirSync(p2dir);
  spawnSync("git", ["init", "-q", p2dir], { env: GIT_ENV });
  const P2 = realpathSync(p2dir);
  const i5 = await claude(["plugin", "install", PLUGIN_ID, "--scope", "project"], p2dir);
  const p1c = entryOf(lab, "project", P1);
  const p2 = entryOf(lab, "project", P2);
  // uninstall は P1 から実行する: P1 の導入だけが消え、別のプロジェクト P2 の導入は残ること
  const un = await claude(["plugin", "uninstall", PLUGIN_ID, "--scope", "project"], lab.project);
  const p1d = entryOf(lab, "project", P1);
  const p2d = entryOf(lab, "project", P2);
  facts.project = {
    p1CommitBefore: p1b?.gitCommitSha ?? null, p1CommitAfter: p1a?.gitCommitSha ?? null, originHead: h3,
    updateCode: u5.code, updateOutcome: parseUpdateJson(u5.out)?.outcome ?? null,
    p2Path: P2, p2RecordedPath: p2?.projectPath ?? null,
    p1Unchanged: Boolean(p1c && p1a && p1c.gitCommitSha === p1a.gitCommitSha && p1c.version === p1a.version),
    installCode: i5.code,
    uninstallCode: un.code, p1RecordedBefore: Boolean(p1c), p1RecordedAfter: Boolean(p1d),
    p2RecordedBefore: Boolean(p2), p2RecordedAfter: Boolean(p2d),
  };

  // 観察 4（配布元に届かない）: 配布元がさらに進んだ状態で配布元を止める → 更新は成功と答え、導入は古いまま
  const h4 = advanceOrigin(lab, "stale-unreachable");
  const before4 = entryOf(lab, "user").gitCommitSha;
  await closeServer(lab);
  const mu = await claude(["plugin", "marketplace", "update", MARKETPLACE]);
  const ls = spawnSync("git", ["ls-remote", lab.url, "HEAD"], { env: GIT_ENV, encoding: "utf8", timeout: 20000 });
  const u4 = await updateUser();
  facts.unreachable = {
    marketplaceUpdateCode: mu.code, lsRemoteCode: ls.status, pluginUpdateCode: u4.code, pluginUpdateOutcome: u4.outcome,
    installedCommitBefore: before4, installedCommitAfter: entryOf(lab, "user").gitCommitSha, originHead: h4,
  };

  const report = judgeUpdateObservations(facts);
  for (const x of report.checks) {
    console.log(`${x.ok ? "設計どおり" : "食い違い"} [${x.id}] ${x.name}（poc/design_01.md の ${x.poc}・要件 ${x.req}）`);
  }
  console.log(`観察結果（機械可読）: ${JSON.stringify({ ok: report.ok, checks: report.checks.map(({ id, ok, poc, req }) => ({ id, ok, poc, req })), facts })}`);
  return report;
}

async function main() {
  requireRealEnv("plugin-update-observe.mjs");
  let lab = null;
  let code = 1;
  try {
    lab = await createLab();
    console.log(`分離環境: 設定 ${lab.cfg}（CLAUDE_CONFIG_DIR）、配布元 ${lab.url}（一時の bare 複製）`);
    code = exitCodeFor(await observe(lab));
  } catch (e) {
    console.error(`中止: ${e.message}`);
  } finally {
    if (lab) {
      const t = await teardownLab(lab);
      console.log(`後片付け: サーバー停止=${t.serverClosed} 一時ディレクトリ削除=${t.dirsRemoved} 状態ファイル削除=${t.stateRemoved}`);
      if (!(t.serverClosed && t.dirsRemoved && t.stateRemoved)) code = 1;
    }
  }
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
