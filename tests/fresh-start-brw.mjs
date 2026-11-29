// BRW 固有の差（scripts/brw-fresh.mjs）の試験。selftest.mjs から呼ばれる（runFreshStartBrwChecks）。単独でも実行できる: node tests/fresh-start-brw.mjs
// 通信なし（一時の配布元・偽の導入の記録）で確かめる。利用者の本物の ~/.claude と、状態の場所（既定の tmpdir）には触れない。
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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

/** 子プロセス（brw）の環境: 利用者の設定・環境変数に左右されないよう最小限にする（HOME・TMPDIR は一時の場所）。 */
const brwEnv = (tmp) => ({
  PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
  HOME: tmp,
  TMPDIR: tmp,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@invalid.example",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@invalid.example",
});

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
      const run = (args) => spawnSync(process.execPath, [join(d.clone, "scripts", "brw.mjs"), ...args], { cwd: project, encoding: "utf8", env: brwEnv(tmpEnv), timeout: 60000 });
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
  // 6.5: create・resume の前段の試験。通信なし・一時の状態。子プロセスの環境は最小限（brwEnv）
  {
    const cfgText = readFileSync(join(REPO_ROOT, ".branch-release-workflow.json"), "utf8");
    // 作業リポジトリ（origin つき・宣言つき）。失敗したら作りかけを消す
    const projectRepo = () => {
      const f = createFixture();
      try {
        writeFileSync(join(f.clone, ".branch-release-workflow.json"), cfgText);
        git(f.clone, ["add", "-A"]);
        git(f.clone, ["commit", "-q", "-m", "宣言"]);
        git(f.clone, ["push", "-q", "origin", "main"]);
        return f;
      } catch (e) {
        f.cleanup();
        throw e;
      }
    };
    // 配布 clone と作業リポジトリと一時の状態を、try の内側で作り、必ず片付ける
    const withFixtures = async (fn) => {
      let d = null;
      let f = null;
      const tmp = mkdtempSync(join(tmpdir(), "brw-fs-brw-env-"));
      try {
        d = createBrwDistClone();
        f = projectRepo();
        return await fn({ d, f, tmp });
      } finally {
        if (f) f.cleanup();
        if (d) d.cleanup();
        rmSync(tmp, { recursive: true, force: true });
      }
    };
    const runAt = (entry, args, cwd, tmp) => spawnSync(process.execPath, [entry, ...args], { cwd, encoding: "utf8", env: brwEnv(tmp), timeout: 120000 });
    const runMerged = (entry, args, cwd, tmp) => spawnSync("sh", ["-c", `node '${entry}' ${args.map((a) => `'${a}'`).join(" ")} 2>&1`], { cwd, encoding: "utf8", env: brwEnv(tmp), timeout: 120000 });
    const runShell = (cmd, cwd, tmp) => spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8", env: brwEnv(tmp), timeout: 120000 });
    const out = (r) => `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const worktreePaths = (dir) => git(dir, ["worktree", "list", "--porcelain"]).out.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
    const hasBranch = (dir, b) => git(dir, ["branch", "--list", b]).out.length > 0;
    const refsOf = (dir) => git(dir, ["for-each-ref", "--format=%(refname) %(objectname)"]).out;
    const fileHash = (path) => (existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null);
    // 遅れた配布元: 目印（更新後の版でだけ出す行）を含む commit を配布元に足す
    const advanceWithMarker = (d) => {
      const src = readFileSync(join(d.seed, "scripts", "brw.mjs"), "utf8");
      commitFile(d.seed, "scripts/brw.mjs", `${src}\nconsole.log("BRW-UPDATED-VERSION");\n`);
      git(d.seed, ["push", "-q", "origin", d.branch]);
    };
    // フックが生成する置き換えのコマンドを、配布 clone の agent-hooks（その配布 clone の brw を指す）から取り出す
    const replacementOf = async (d, f, command) => {
      const hooks = await import(pathToFileURL(join(d.clone, "scripts", "agent-hooks.mjs")).href);
      const decision = hooks.decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: f.clone });
      const resp = hooks.responseOf("claude", "PreToolUse", decision);
      return resp?.hookSpecificOutput?.updatedInput?.command ?? null;
    };

    // 最新のとき: 従来どおり成功する（create・--branch-only・--carry・名前つきの resume）
    await withFixtures(async ({ d, f, tmp }) => {
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "x"], f.clone, tmp);
      eq("6.5 最新: create x は従来どおり成功し、ブランチと worktree を作る", [r.status, hasBranch(f.clone, "dev/x"), worktreePaths(f.clone).length], [0, true, 2]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "y", "--branch-only"], f.clone, tmp);
      eq("6.5 最新: create --branch-only は従来どおり、ブランチだけを作り worktree は作らない", [r.status, hasBranch(f.clone, "dev/y"), worktreePaths(f.clone).length], [0, true, 1]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      writeFileSync(join(f.clone, "a.txt"), "変更\n");
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "z", "--carry"], f.clone, tmp);
      const wts = worktreePaths(f.clone);
      const newWt = wts.find((w) => w !== f.clone);
      eq("6.5 最新: create --carry は従来どおり成功し、変更が新しい worktree へ移る（元の作業ツリーは元に戻る）", [r.status, hasBranch(f.clone, "dev/z"), wts.length, newWt ? readFileSync(join(newWt, "a.txt"), "utf8") : null, readFileSync(join(f.clone, "a.txt"), "utf8")], [0, true, 2, "変更\n", "A\n"]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      git(f.clone, ["branch", "dev/w"]);
      git(f.clone, ["push", "-q", "origin", "dev/w"]);
      git(f.clone, ["branch", "-D", "dev/w"]);
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["resume", "dev/w"], f.clone, tmp);
      eq("6.5 最新: 名前つきの resume（リモートにあるブランチ）は従来どおり成功し、worktree を作る", [r.status, worktreePaths(f.clone).length], [0, 2]);
    });

    // 遅れた配布元（目印つき）: 更新 → 起動し直し。更新後の版の目印が出る（旧い版では出ない）。元の引数（オプション）は保たれる
    await withFixtures(async ({ d, f, tmp }) => {
      advanceWithMarker(d);
      const r = runMerged(join(d.clone, "scripts", "brw.mjs"), ["create", "x", "--branch-only"], f.clone, tmp);
      const text = out(r);
      const noticeAt = text.indexOf("を更新しました");
      const createdAt = text.indexOf("ブランチを作成しました");
      eq("6.5 遅れた配布元（目印つき・--branch-only）: 更新後の版で続き（目印）、--branch-only が効く（worktree は作らない）、更新の知らせは作成より前", [r.status, text.includes("BRW-UPDATED-VERSION"), hasBranch(f.clone, "dev/x"), worktreePaths(f.clone).length, noticeAt >= 0 && createdAt > noticeAt, git(d.clone, ["rev-parse", "HEAD"]).out === d.originHead()], [0, true, true, 1, true, true]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      advanceWithMarker(d);
      writeFileSync(join(f.clone, "a.txt"), "変更\n");
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "w", "--carry"], f.clone, tmp);
      const wts = worktreePaths(f.clone);
      const newWt = wts.find((w) => w !== f.clone);
      eq("6.5 遅れた配布元（目印つき・--carry）: 更新後の版で続き（目印）、--carry が効いて変更が新しい worktree へ移る", [r.status, out(r).includes("BRW-UPDATED-VERSION"), wts.length, newWt ? readFileSync(join(newWt, "a.txt"), "utf8") : null, readFileSync(join(f.clone, "a.txt"), "utf8")], [0, true, 2, "変更\n", "A\n"]);
    });

    // 置き換え経由: フックが生成した置き換えのコマンドを、そのままシェルで実行する
    await withFixtures(async ({ d, f, tmp }) => {
      const replaced = await replacementOf(d, f, "git switch -c dev/h");
      eq("6.5 置き換え経由（フックの生成）: 置き換えのコマンドは配布 clone の brw を指す", [typeof replaced === "string" && replaced.includes(join(d.clone, "scripts", "brw.mjs")), typeof replaced === "string" && replaced.includes(" create ")], [true, true]);
      const r = runShell(replaced, f.clone, tmp);
      eq("6.5 置き換え経由（最新）: 生成されたコマンドを実行すると、最新化の確認を通って作業場所を作る", [r.status, hasBranch(f.clone, "dev/h"), worktreePaths(f.clone).length], [0, true, 2]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      d.stopOrigin();
      const before = snapshotOf(f.clone);
      const replaced = await replacementOf(d, f, "git switch -c dev/r");
      const r = runShell(replaced, f.clone, tmp);
      eq("6.5 置き換え経由（配布元に届かない）: 生成されたコマンドは確認で中止し、何も作らない", [r.status, out(r).includes("[fresh-start] 中止: unknown-latest"), hasBranch(f.clone, "dev/r"), snapshotOf(f.clone) === before], [1, true, false, true]);
    });

    // resume: 最新化の確認は、作業リポジトリの origin からの取得（fetch）より前に行われ、取得の副作用が起きない
    await withFixtures(async ({ d, f, tmp }) => {
      git(f.seed, ["pull", "-q", "--ff-only", "origin", "main"]);
      git(f.seed, ["branch", "dev/r2"]);
      git(f.seed, ["push", "-q", "origin", "dev/r2"]);
      f.advanceOrigin("remote-new.txt");
      d.stopOrigin();
      const refsBefore = refsOf(f.clone);
      const fetchHeadBefore = fileHash(join(f.clone, ".git", "FETCH_HEAD"));
      const originRefsBefore = refsOf(f.origin);
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["resume", "dev/r2"], f.clone, tmp);
      eq("6.5 resume（配布元に届かない）: 取得より前に中止し、作業リポジトリの参照（SHA）・FETCH_HEAD・配布元の参照が変わらない", [r.status, out(r).includes("[fresh-start] 中止: unknown-latest"), refsOf(f.clone) === refsBefore, fileHash(join(f.clone, ".git", "FETCH_HEAD")) === fetchHeadBefore, refsOf(f.origin) === originRefsBefore, hasBranch(f.clone, "dev/r2")], [1, true, true, true, true, false]);
    });

    // 開発中の作業ツリー（導入先が開発ブランチ）の 3 つ
    await withFixtures(async ({ d, f, tmp }) => {
      git(d.clone, ["checkout", "-q", "-b", "dev/inst"]);
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "p"], f.clone, tmp);
      eq("6.5 開発中（先端を含む）: 最新と判定され、そのまま作業場所を作る", [r.status, hasBranch(f.clone, "dev/p")], [0, true]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      git(d.clone, ["checkout", "-q", "-b", "dev/inst", d.firstCommit]);
      d.advanceOrigin("next.txt");
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "q"], f.clone, tmp);
      eq("6.5 開発中（独自の commit が無い遅れ）: fast-forward で更新して起動し直し、作業場所を作る", [r.status, hasBranch(f.clone, "dev/q"), git(d.clone, ["rev-parse", "HEAD"]).out === d.originHead()], [0, true, true]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      git(d.clone, ["checkout", "-q", "-b", "dev/inst", d.firstCommit]);
      commitFile(d.clone, "own.txt", "own\n");
      d.advanceOrigin("next.txt");
      const before = snapshotOf(f.clone);
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "s"], f.clone, tmp);
      eq("6.5 開発中（分岐）: 中止し、git merge origin/main の取り込みの手順を示す。何も作らない", [r.status, out(r).includes("[fresh-start] 中止:"), out(r).includes(`git -C ${d.clone} merge origin/main`), snapshotOf(f.clone) === before], [1, true, true, true]);
    });
  }

  // 7.1: 手順書（SKILL.md・references/setup.md）に、開始時の最新化・中止の語 7 種と次の手順・手動更新・版の上げ方・確認を省く手段が無いことが書かれている
  {
    const skill = readFileSync(join(REPO_ROOT, "SKILL.md"), "utf8");
    const setup = readFileSync(join(REPO_ROOT, "references", "setup.md"), "utf8");
    const codes = ["invalid-profile", "unknown-form", "unknown-current", "unknown-latest", "update-failed", "update-not-effective", "restart-unavailable"];
    const rowOf = (code) => skill.split("\n").find((l) => l.startsWith(`| \`${code}\``)) ?? "";
    eq("7.1 手順書: 中止の語 7 種のそれぞれに、次の手順を示す表の行がある", codes.map((c) => rowOf(c).includes("|") && rowOf(c).split("|").length >= 4 && rowOf(c).split("|")[3].trim().length > 0), codes.map(() => true));
    eq("7.1 手順書: 手動更新の手順（Claude プラグインと git の clone の両方）を書く", [skill.includes(`claude plugin update ${BRW_PLUGIN}`), skill.includes("git -C <導入先> pull --ff-only"), setup.includes(`claude plugin update ${BRW_PLUGIN}`), setup.includes("git -C <導入先> pull --ff-only")], [true, true, true, true]);
    eq("7.1 手順書: 版の上げ方（plugin.json の version）と、確認を省く手段が無いことを書く", [setup.includes(".claude-plugin/plugin.json") && setup.includes("version"), skill.includes("確認を省く手段は無い"), setup.includes("確認を省く手段（環境変数・オプション・設定）は無い")], [true, true, true]);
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
