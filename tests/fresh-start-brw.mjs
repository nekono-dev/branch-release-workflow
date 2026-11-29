// BRW 固有の差（scripts/brw-fresh.mjs）の試験。selftest.mjs から呼ばれる（runFreshStartBrwChecks）。単独でも実行できる: node tests/fresh-start-brw.mjs
// 通信なし（一時の配布元・偽の導入の記録）で確かめる。利用者の本物の ~/.claude と、状態の場所（既定の tmpdir）には触れない。
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { BRW_ENTRY, BRW_PLUGIN, brwManualUpdate, brwProfile, brwRoot, freshStartFor } from "../scripts/brw-fresh.mjs";
import { checkProfile, selectStrategy } from "../scripts/fresh-start/core.mjs";
import { commitFile, createBrwDistClone, createFixture, git } from "./support/dist-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "..");

/** 偽の Claude のプラグインの導入先（キャッシュの形）と、取得先が届かない記録を一時ディレクトリに作る。通信なし。 */
function pluginCacheSetup() {
  const base = mkdtempSync(join(tmpdir(), "brw-fs-brw-"));
  const pdir = join(base, "claude", "plugins");
  const installPath = join(pdir, "cache", "nekono-dev", "branch-release-workflow", "1.0.0");
  mkdirSync(installPath, { recursive: true });
  writeFileSync(join(installPath, "marker.txt"), "x\n");
  writeFileSync(join(pdir, "installed_plugins.json"), JSON.stringify({
    version: 2,
    plugins: { [BRW_PLUGIN]: [{ scope: "user", installPath, version: "1.0.0", gitCommitSha: "a".repeat(40) }] },
  }));
  writeFileSync(join(pdir, "known_marketplaces.json"), JSON.stringify({
    "nekono-dev": { source: { source: "git", url: join(base, "missing.git") } },
  }));
  return { base, installPath, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

/** ディレクトリの中身（.git を含む全ての項目）・参照・worktree の一覧を、比べられる文字列にする。何も作られていないことの確認に使う。 */
function snapshotOf(dir) {
  const files = [];
  const walk = (d, rel) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const r = rel ? `${rel}/${n}` : n;
      const isDir = lstatSync(p).isDirectory();
      files.push(isDir ? `${r}/` : r);
      if (isDir) walk(p, r);
    }
  };
  walk(dir, "");
  return JSON.stringify({ files, refs: git(dir, ["for-each-ref", "--format=%(refname)"]).out, worktrees: git(dir, ["worktree", "list", "--porcelain"]).out });
}

export const runFreshStartBrwChecks = async (eq) => {
  // 導入先は、実行中のスクリプト（scripts/brw-fresh.mjs）の実体から求める（scripts の親）
  eq("BRW 導入先: 実行中のスクリプトの実体（realpath）の親（リポジトリの最上位）", brwRoot(), realpathSync(REPO_ROOT));

  // プロファイルの項目: 表示名・導入先・起動スクリプト・手動更新の手順・戦略（git と Claude プラグイン）
  {
    const pr = brwProfile();
    eq("BRW プロファイル: 必須項目が揃う（表示名・導入先・起動スクリプト・手動更新の手順）", checkProfile(pr), { ok: true });
    eq("BRW プロファイル: 表示名は BRW、起動スクリプトは scripts/brw.mjs、戦略は git・claude-plugin の順", [pr.name, pr.entry, pr.strategies.map((s) => s.id)], ["BRW", BRW_ENTRY, ["git", "claude-plugin"]]);
    eq("BRW 起動スクリプト: scripts/brw.mjs が導入先にある", existsSync(join(pr.root, pr.entry)), true);
  }

  // 手動更新の手順: 導入の形ごと（プラグイン・git の clone）に BRW の手順を示す
  {
    const root = "/example/brw-root";
    const m = brwManualUpdate(root);
    eq("BRW 手動更新（Claude プラグイン）: claude plugin update branch-release-workflow@nekono-dev を示す", m("claude-plugin").some((l) => l.includes(`claude plugin update ${BRW_PLUGIN}`)), true);
    eq("BRW 手動更新（git の clone）: git -C <導入先> pull --ff-only を示す", m("git").some((l) => l.includes(`git -C ${root} pull --ff-only`)), true);
    eq("BRW 手動更新（導入の形が不明）: 両方の手順を示す", m("").length >= 2, true);
  }

  // 戦略は matches で選ばれる: git の clone と Claude プラグインの導入先の形で、それぞれ 1 つに決まる
  {
    const f = createFixture();
    const pc = pluginCacheSetup();
    try {
      eq("BRW 戦略の選択: git の clone は git 戦略、Claude プラグインの導入先は claude-plugin 戦略", [selectStrategy(brwProfile(f.clone).strategies, f.clone)?.id, selectStrategy(brwProfile(pc.installPath).strategies, pc.installPath)?.id], ["git", "claude-plugin"]);
    } finally {
      pc.cleanup();
      f.cleanup();
    }
  }

  // 中止の案内に BRW の手動更新の手順が含まれる（導入の形ごと）。状態の場所は一時ディレクトリに置く
  // git の clone: ローカルに独自の commit があり、配布元が先に進んでいる（分岐。更新は拒否される）→ update-failed の案内に手順
  {
    const f = createFixture();
    const state = mkdtempSync(join(tmpdir(), "brw-fs-brw-state-"));
    try {
      commitFile(f.clone, "local.txt", "local\n");
      f.advanceOrigin("remote.txt");
      const out = [];
      const r = await freshStartFor(brwProfile(f.clone), ["create"], { base: state, stderr: (s) => out.push(s) });
      const text = out.join("");
      eq("BRW 中止（git の clone・分岐して更新できない）: 終了コード 1、中止の案内に git -C <導入先> pull --ff-only を含む", [r.proceed, r.exitCode, text.includes("[fresh-start] 中止: update-failed"), text.includes(`git -C ${f.clone} pull --ff-only`)], [false, 1, true, true]);
    } finally {
      rmSync(state, { recursive: true, force: true });
      f.cleanup();
    }
  }
  // Claude プラグイン: 導入の記録が壊れていて現在の版を判定できない → unknown-current の案内に手順
  {
    const pc = pluginCacheSetup();
    const state = mkdtempSync(join(tmpdir(), "brw-fs-brw-state-"));
    try {
      writeFileSync(join(pc.base, "claude", "plugins", "installed_plugins.json"), "{");
      const out = [];
      const r = await freshStartFor(brwProfile(pc.installPath), ["create"], { base: state, stderr: (s) => out.push(s) });
      const text = out.join("");
      eq("BRW 中止（Claude プラグイン・現在の版を判定できない）: 終了コード 1、中止の案内に claude plugin update branch-release-workflow@nekono-dev を含む", [r.proceed, r.exitCode, text.includes("[fresh-start] 中止: unknown-current"), text.includes(`claude plugin update ${BRW_PLUGIN}`)], [false, 1, true, true]);
    } finally {
      rmSync(state, { recursive: true, force: true });
      pc.cleanup();
    }
  }

  // 戦略が合わない（導入の形を判定できない）: 案内に BRW の両方の形の手動更新の手順を含む
  {
    const dir = mkdtempSync(join(tmpdir(), "brw-fs-brw-form-"));
    const state = mkdtempSync(join(tmpdir(), "brw-fs-brw-state-"));
    try {
      const out = [];
      const r = await freshStartFor(brwProfile(dir), ["create"], { base: state, stderr: (s) => out.push(s) });
      const text = out.join("");
      eq("BRW 中止（導入の形を判定できない）: unknown-form の案内に claude plugin update と git -C <導入先> pull --ff-only の両方", [r.proceed, r.exitCode, text.includes("[fresh-start] 中止: unknown-form"), text.includes(`claude plugin update ${BRW_PLUGIN}`), text.includes(`git -C ${dir} pull --ff-only`)], [false, 1, true, true, true]);
    } finally {
      rmSync(state, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // 戦略が unsupported を返す経路（取得先に ref がある）でも、unknown-form の案内は BRW の両方の形の手順を出す
  {
    const pc = pluginCacheSetup();
    const state = mkdtempSync(join(tmpdir(), "brw-fs-brw-state-"));
    try {
      writeFileSync(join(pc.base, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({
        "nekono-dev": { source: { source: "git", url: join(pc.base, "missing.git"), ref: "main" } },
      }));
      const out = [];
      const r = await freshStartFor(brwProfile(pc.installPath), ["create"], { base: state, stderr: (s) => out.push(s) });
      const text = out.join("");
      eq("BRW 中止（unsupported・取得先に ref）: unknown-form の案内に claude plugin update と git -C <導入先> pull --ff-only の両方", [r.exitCode, text.includes("[fresh-start] 中止: unknown-form"), text.includes(`claude plugin update ${BRW_PLUGIN}`), text.includes(`git -C ${pc.installPath} pull --ff-only`)], [1, true, true, true]);
    } finally {
      rmSync(state, { recursive: true, force: true });
      pc.cleanup();
    }
  }

  // 手動更新のコマンド: 導入先のパスをシェル用に引用する（空白・単一引用符を含むパスでも、そのまま実行できる）
  {
    const base = mkdtempSync(join(tmpdir(), "brw-fs-brw-quote-"));
    const dir = join(base, "b c'd");
    try {
      mkdirSync(dir);
      git(dir, ["init", "-q"]);
      const line = brwManualUpdate(dir)("git").find((l) => l.includes(" pull --ff-only"));
      const cmd = line.slice(line.indexOf(": ") + 2).replace(" pull --ff-only", " rev-parse --show-toplevel");
      const r = spawnSync("sh", ["-c", cmd], { cwd: "/", encoding: "utf8" });
      eq("BRW 手動更新の引用: 空白・単一引用符を含む導入先でも、引用されたコマンドがそのまま実行できる（同じ場所を指す）", [r.status, r.stdout.trim()], [0, realpathSync(dir)]);
      eq("BRW 手動更新の引用: 単一引用符は '\\'' に置換して引用する", line.includes(`git -C '${dir.replace(/'/g, "'\\''")}' pull --ff-only`), true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
  // 6.3: 名前つきの create・resume の前段に最新化の確認。配布元を止めた配布 clone の brw を、通信なし・一時の状態で起動する
  {
    const d = createBrwDistClone();
    const project = mkdtempSync(join(tmpdir(), "brw-fs-brw-proj-"));
    const tmpEnv = mkdtempSync(join(tmpdir(), "brw-fs-brw-tmp-"));
    try {
      git(project, ["init", "-q", "-b", "main"]);
      writeFileSync(join(project, ".branch-release-workflow.json"), readFileSync(join(REPO_ROOT, ".branch-release-workflow.json"), "utf8"));
      git(project, ["add", "-A"]);
      git(project, ["commit", "-q", "-m", "init"]);
      d.stopOrigin();
      const run = (args) => spawnSync(process.execPath, [join(d.clone, "scripts", "brw.mjs"), ...args], { cwd: project, encoding: "utf8", env: { ...process.env, TMPDIR: tmpEnv }, timeout: 60000 });
      const text = (r) => `${r.stdout ?? ""}${r.stderr ?? ""}`;

      const before = snapshotOf(project);
      const c = run(["create", "x"]);
      eq("6.3 create（配布元に届かない）: 中止して終了コード 1、ブランチ・worktree・記録を作らない", [c.status, text(c).includes("[fresh-start] 中止: unknown-latest"), snapshotOf(project) === before], [1, true, true]);

      const r1 = run(["resume", "dev/x"]);
      eq("6.3 resume <ブランチ>（配布元に届かない）: 中止して終了コード 1、ブランチ・worktree・記録を作らない", [r1.status, text(r1).includes("[fresh-start] 中止: unknown-latest"), snapshotOf(project) === before], [1, true, true]);

      const list = run(["resume"]);
      eq("6.3 resume（引数なし・一覧）: 最新化の確認は行わず、一覧を表示できる（配布元に届かなくても終了コード 0）", [list.status, text(list).includes("[fresh-start]")], [0, false]);

      const all = run(["resume", "--all"]);
      eq("6.3 resume --all（一覧）: 最新化の確認は行わない", [all.status, text(all).includes("[fresh-start]")], [0, false]);

      const usage = run(["create", "x", "--carry", "--branch-only"]);
      eq("6.3 使い方の検査（--carry と --branch-only）: 最新化の確認より前に返り、配布元を止めていても使い方のエラーが出る", [usage.status, text(usage).includes("--carry と --branch-only は同時に使えません"), text(usage).includes("[fresh-start]"), snapshotOf(project) === before], [2, true, false, true]);
    } finally {
      d.cleanup();
      rmSync(project, { recursive: true, force: true });
      rmSync(tmpEnv, { recursive: true, force: true });
    }
  }
  // 製品名の境界: BRW の差は scripts/brw-fresh.mjs にだけ置き、他の製品の存在を前提にした記述を持たない
  {
    const src = readFileSync(join(REPO_ROOT, "scripts", "brw-fresh.mjs"), "utf8");
    eq("BRW 差の境界: 他の製品（cc-sdd・kiro・codex）の名前を持たない", /cc-sdd|kiro|codex/i.test(src), false);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runFreshStartBrwChecks(eq);
  console.log(failed ? `${failed} 件失敗` : "すべて成功");
  process.exitCode = failed ? 1 : 0;
}
