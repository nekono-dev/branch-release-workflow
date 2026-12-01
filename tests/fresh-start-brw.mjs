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

      const usage = run(["create", "x", "--branch-only"]);
      eq("6.3 使い方の検査（削除したオプション --branch-only）: 最新化の確認より前に返り、配布元を止めていても使い方のエラーが出る", [usage.status, text(usage).includes("引数が不正です"), text(usage).includes("[fresh-start]"), snapshotOf(project) === before], [2, true, false, true]);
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
    // 素の作成の拒否の案内から、次に実行する 1 件を取り出す。配布 clone の agent-hooks（その配布 clone の brw を指す）から得る。
    // 書き換えの項目（updatedInput）を持つ応答は null にする（brw-core-slim 3.2・U5: 書き換えない）
    const replacementOf = async (d, f, command) => {
      const hooks = await import(pathToFileURL(join(d.clone, "scripts", "agent-hooks.mjs")).href);
      const decision = hooks.decideHook("claude", "PreToolUse", { tool_name: "Bash", tool_input: { command }, cwd: f.clone });
      const resp = hooks.responseOf("claude", "PreToolUse", decision);
      if (!resp || decision.verdict !== "deny" || "updatedInput" in resp.hookSpecificOutput) return null;
      const next = String(resp.hookSpecificOutput.permissionDecisionReason ?? "").split("\n")[1] ?? "";
      return next.startsWith("次に実行: ") ? next.slice("次に実行: ".length) : null;
    };

    // 最新のとき: 従来どおり成功する（create・--carry・名前つきの resume）
    await withFixtures(async ({ d, f, tmp }) => {
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "x"], f.clone, tmp);
      eq("6.5 最新: create x は従来どおり成功し、ブランチと worktree を作る", [r.status, hasBranch(f.clone, "dev/x"), worktreePaths(f.clone).length], [0, true, 2]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "y", "--branch-only"], f.clone, tmp);
      eq("6.5 最新: 削除したオプション --branch-only は使い方の誤り（終了コード 2）で、ブランチを作らない", [r.status, hasBranch(f.clone, "dev/y")], [2, false]);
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
      const r = runMerged(join(d.clone, "scripts", "brw.mjs"), ["create", "x", "--carry"], f.clone, tmp);
      const text = out(r);
      const noticeAt = text.indexOf("を更新しました");
      const createdAt = text.indexOf("ブランチと worktree を作成しました");
      eq("6.5 遅れた配布元（目印つき・--carry）: 更新後の版で続き（目印）、--carry が効く（worktree を作る）、更新の知らせは作成より前", [r.status, text.includes("BRW-UPDATED-VERSION"), hasBranch(f.clone, "dev/x"), worktreePaths(f.clone).length, noticeAt >= 0 && createdAt > noticeAt, git(d.clone, ["rev-parse", "HEAD"]).out === d.originHead()], [0, true, true, 2, true, true]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      advanceWithMarker(d);
      writeFileSync(join(f.clone, "a.txt"), "変更\n");
      const r = runAt(join(d.clone, "scripts", "brw.mjs"), ["create", "w", "--carry"], f.clone, tmp);
      const wts = worktreePaths(f.clone);
      const newWt = wts.find((w) => w !== f.clone);
      eq("6.5 遅れた配布元（目印つき・--carry）: 更新後の版で続き（目印）、--carry が効いて変更が新しい worktree へ移る", [r.status, out(r).includes("BRW-UPDATED-VERSION"), wts.length, newWt ? readFileSync(join(newWt, "a.txt"), "utf8") : null, readFileSync(join(f.clone, "a.txt"), "utf8")], [0, true, 2, "変更\n", "A\n"]);
    });

    // 案内経由: 素の作成の拒否が示した次のコマンド（brw create <名前>）を、そのままシェルで実行する（brw-core-slim 3.2）
    await withFixtures(async ({ d, f, tmp }) => {
      const replaced = await replacementOf(d, f, "git switch -c dev/h");
      eq("6.5 案内経由（拒否の案内）: 次のコマンドは配布 clone の brw を指す", [typeof replaced === "string" && replaced.includes(join(d.clone, "scripts", "brw.mjs")), typeof replaced === "string" && replaced.includes(" create ")], [true, true]);
      const r = runShell(replaced, f.clone, tmp);
      eq("6.5 案内経由（最新）: 案内のコマンドを実行すると、最新化の確認を通って作業場所を作る", [r.status, hasBranch(f.clone, "dev/h"), worktreePaths(f.clone).length], [0, true, 2]);
    });
    await withFixtures(async ({ d, f, tmp }) => {
      d.stopOrigin();
      const before = snapshotOf(f.clone);
      const replaced = await replacementOf(d, f, "git switch -c dev/r");
      const r = runShell(replaced, f.clone, tmp);
      eq("6.5 案内経由（配布元に届かない）: 案内のコマンドは確認で中止し、何も作らない", [r.status, out(r).includes("[fresh-start] 中止: unknown-latest"), hasBranch(f.clone, "dev/r"), snapshotOf(f.clone) === before], [1, true, false, true]);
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

  // 要件 1.6（順序）: 最新化の確認は、ブランチの分類・命名の判定より前に行う（古い版の命名規則で拒否されて最新化に届かないのを避ける）
  {
    const newProject = () => {
      const p = mkdtempSync(join(tmpdir(), "brw-fs-brw-ord-"));
      git(p, ["init", "-q", "-b", "main"]);
      writeFileSync(join(p, ".branch-release-workflow.json"), readFileSync(join(REPO_ROOT, ".branch-release-workflow.json"), "utf8"));
      git(p, ["add", "-A"]);
      git(p, ["commit", "-q", "-m", "宣言"]);
      return p;
    };
    // 古い配布元 + 命名規則に合わない名前: まず更新され（知らせが先）、起動し直した版が命名を拒否する。何も作らない
    {
      const d = createBrwDistClone();
      const p = newProject();
      const tmp = mkdtempSync(join(tmpdir(), "brw-fs-brw-ordenv-"));
      try {
        d.advanceOrigin("order-next.txt");
        const want = d.originHead();
        const before = snapshotOf(p);
        const r = spawnSync("sh", ["-c", `node '${join(d.clone, "scripts", "brw.mjs")}' create 'Bad_Name!' 2>&1`], { cwd: p, encoding: "utf8", env: brwEnv(tmp), timeout: 120000 });
        const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
        const noticeAt = text.indexOf("を更新しました");
        const namingAt = text.indexOf("namePattern");
        eq("順序（要件 1.6）: 命名に合わない名前でも、古い版ならまず更新される（知らせが先）。その後に命名の拒否になり、何も作らない", [r.status, noticeAt >= 0, namingAt > noticeAt, git(d.clone, ["rev-parse", "HEAD"]).out === want, snapshotOf(p) === before], [1, true, true, true, true]);
      } finally {
        d.cleanup();
        rmSync(p, { recursive: true, force: true });
        rmSync(tmp, { recursive: true, force: true });
      }
    }
    // 配布元を止めた状態で、命名に合わない名前: 命名の拒否より前に、最新化の確認で中止する。何も作らない
    {
      const d = createBrwDistClone();
      const p = newProject();
      const tmp = mkdtempSync(join(tmpdir(), "brw-fs-brw-ordenv2-"));
      try {
        d.stopOrigin();
        const before = snapshotOf(p);
        const r = spawnSync("sh", ["-c", `node '${join(d.clone, "scripts", "brw.mjs")}' create 'Bad_Name!' 2>&1`], { cwd: p, encoding: "utf8", env: brwEnv(tmp), timeout: 120000 });
        const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
        eq("順序（要件 1.6）: 配布元を止めていれば、命名の拒否より前に最新化の確認で中止する（何も作らない）", [r.status, text.includes("[fresh-start] 中止: unknown-latest"), text.includes("namePattern"), snapshotOf(p) === before], [1, true, false, true]);
      } finally {
        d.cleanup();
        rmSync(p, { recursive: true, force: true });
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }

  // 7.2: resume の順序。最新化の確認は、ブランチの判定より前に行い、失敗したら作業場所を作らない。通信なし・一時の状態
  {
    const cfgText72 = readFileSync(join(REPO_ROOT, ".branch-release-workflow.json"), "utf8");
    // 作業リポジトリ（origin つき・宣言つき）。失敗したら作りかけを消す
    const project72 = () => {
      const f = createFixture();
      try {
        writeFileSync(join(f.clone, ".branch-release-workflow.json"), cfgText72);
        git(f.clone, ["add", "-A"]);
        git(f.clone, ["commit", "-q", "-m", "宣言"]);
        git(f.clone, ["push", "-q", "origin", "main"]);
        return f;
      } catch (e) {
        f.cleanup();
        throw e;
      }
    };
    const out72 = (r) => `${r.stdout ?? ""}${r.stderr ?? ""}`;
    // worktree の数（本体を含む）。作業場所が作られていないことの確認に使う
    const wtCount72 = (dir) => git(dir, ["worktree", "list", "--porcelain"]).out.split("\n").filter((l) => l.startsWith("worktree ")).length;
    const refs72 = (dir) => git(dir, ["for-each-ref", "--format=%(refname) %(objectname)"]).out;
    const run72 = (entry, args, cwd, tmp) => spawnSync(process.execPath, [entry, ...args], { cwd, encoding: "utf8", env: brwEnv(tmp), timeout: 120000 });
    // 配布元が止まっている: 最新化の確認が中止する（ブランチの判定より前）。リモートにだけある開発ブランチ・保護ブランチ・宣言外のブランチ
    {
      const d = createBrwDistClone();
      const f = project72();
      const tmp = mkdtempSync(join(tmpdir(), "brw-fs-brw-o72-"));
      try {
        // 配布元を止める前に、リモートにだけある開発ブランチを用意する
        git(f.seed, ["pull", "-q", "--ff-only", "origin", "main"]);
        git(f.seed, ["branch", "dev/s1"]);
        git(f.seed, ["push", "-q", "origin", "dev/s1"]);
        d.stopOrigin();
        const wtBefore = wtCount72(f.clone);
        const refsBefore = refs72(f.clone);
        const snapBefore = snapshotOf(f.clone);
        const entry = join(d.clone, "scripts", "brw.mjs");
        const r = run72(entry, ["resume", "dev/s1"], f.clone, tmp);
        eq("7.2 resume <開発ブランチ>（最新化に届かない）: 中止して終了コード 1、worktree・ブランチ・参照・取得の痕跡を作らない",
          [r.status, out72(r).includes("[fresh-start] 中止: unknown-latest"), wtCount72(f.clone) === wtBefore, git(f.clone, ["branch", "--list", "dev/s1"]).out === "", refs72(f.clone) === refsBefore, snapshotOf(f.clone) === snapBefore],
          [1, true, true, true, true, true]);
        // 保護ブランチ・宣言外のブランチでも、判定の拒否より前に最新化の確認で止まる（何も作らない）
        for (const b of ["main", "dev/undeclared-zz"]) {
          const rb = run72(entry, ["resume", b], f.clone, tmp);
          eq(`7.2 resume ${b}（最新化に届かない）: ブランチの判定（作業ブランチとして再開できない）より前に中止する`,
            [rb.status, out72(rb).includes("[fresh-start] 中止: unknown-latest"), out72(rb).includes("作業ブランチとして再開できません"), wtCount72(f.clone) === wtBefore, snapshotOf(f.clone) === snapBefore],
            [1, true, false, true, true]);
        }
      } finally {
        f.cleanup();
        d.cleanup();
        rmSync(tmp, { recursive: true, force: true });
      }
    }
    // 配布元が古い: まず更新され（知らせが先）、起動し直した版がブランチの判定で拒否する。何も作らない
    {
      const d = createBrwDistClone();
      const f = project72();
      const tmp = mkdtempSync(join(tmpdir(), "brw-fs-brw-o72b-"));
      try {
        d.advanceOrigin("resume-order.txt");
        const want = d.originHead();
        const wtBefore = wtCount72(f.clone);
        const refsBefore = refs72(f.clone);
        const r = run72(join(d.clone, "scripts", "brw.mjs"), ["resume", "main"], f.clone, tmp);
        const text = out72(r);
        const noticeAt = text.indexOf("を更新しました");
        const classAt = text.indexOf("作業ブランチとして再開できません");
        eq("7.2 resume main（配布元が古い）: 更新の知らせが先で、その後にブランチの判定の拒否になる。何も作らない",
          [r.status, noticeAt >= 0, classAt > noticeAt, git(d.clone, ["rev-parse", "HEAD"]).out === want, wtCount72(f.clone) === wtBefore, refs72(f.clone) === refsBefore],
          [1, true, true, true, true, true]);
      } finally {
        f.cleanup();
        d.cleanup();
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }

  // 導入候補が決まらないとき（修正 2）: 候補の scope・projectPath が、中止の表示（brw の確認の入口と同じ freshStartFor）まで届く
  {
    const base10 = mkdtempSync(join(tmpdir(), "brw-fs-brw-cand-"));
    const pdir = join(base10, "claude", "plugins");
    const root10 = join(pdir, "cache", "nekono-dev", "branch-release-workflow", "1.0.0");
    mkdirSync(root10, { recursive: true });
    writeFileSync(join(root10, "marker.txt"), "x\n");
    writeFileSync(join(pdir, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [BRW_PLUGIN]: [
      { scope: "project", projectPath: "/elsewhere/a", installPath: root10, version: "1.0.0", gitCommitSha: "a".repeat(40) },
      { scope: "project", projectPath: "/elsewhere/b", installPath: root10, version: "1.0.0", gitCommitSha: "a".repeat(40) },
    ] } }));
    const state = mkdtempSync(join(tmpdir(), "brw-fs-brw-cand-st-"));
    try {
      const out = [];
      const r = await freshStartFor(brwProfile(root10), ["create"], { base: state, stderr: (x) => out.push(x) });
      const text = out.join("");
      eq("候補の理由（修正 2）: 候補が決まらないときの中止の表示に、候補の scope と projectPath（両方）が出る",
        [r.proceed, r.exitCode, text.includes("中止: unknown-current"), text.includes("scope=project projectPath=/elsewhere/a"), text.includes("scope=project projectPath=/elsewhere/b")],
        [false, 1, true, true, true]);
    } finally {
      rmSync(base10, { recursive: true, force: true });
      rmSync(state, { recursive: true, force: true });
    }
  }

  // 8.2: 確認を省く経路が無いことの検査（要件 1.7・4.1・4.5）。許可リストと実際の挙動で確かめる（語の拒否リストではない）
  {
    // (a) 環境の読み取りの許可リスト: 対象（brw.mjs・brw-fresh.mjs・fresh-start/*.mjs）で環境（process.env・env・.env）を扱う行は、
    // 下の既知の行（ファイルと文言の一部）だけ。新しい行・分割代入・動的な名前の読み取りは、ここに入っていないので FAIL する。
    const envFiles = [join(REPO_ROOT, "scripts", "brw.mjs"), join(REPO_ROOT, "scripts", "brw-fresh.mjs"), ...readdirSync(join(REPO_ROOT, "scripts", "fresh-start")).filter((n) => n.endsWith(".mjs")).map((n) => join(REPO_ROOT, "scripts", "fresh-start", n))];
    // 許可する行（trim 後の完全一致。行に式を 1 つでも足すと一致しないので FAIL する）
    const ALLOWED_ENV = [
      ["scripts/fresh-start/core.mjs", "function defaultRunChild({ entry, args, env }) {"],
      ["scripts/fresh-start/core.mjs", "const r = spawnSync(process.execPath, [entry, ...args], { stdio: \"inherit\", env });"],
      ["scripts/fresh-start/core.mjs", "const d = { now: Date.now, env: process.env, base: join(tmpdir(), \"fresh-start-state\"), runChild: defaultRunChild, notify: () => {}, ...deps };"],
      ["scripts/fresh-start/core.mjs", "if (d.env[RESTART_ENV] === \"1\") {"],
      ["scripts/fresh-start/core.mjs", "const exitCode = await d.runChild({ entry, args: argv, env: { ...d.env, [RESTART_ENV]: \"1\" } });"],
      ["scripts/fresh-start/proc.mjs", "export function runBounded({ cmd, args = [], cwd, env = process.env, deadline }) {"],
      ["scripts/fresh-start/proc.mjs", "env: { ...env, GIT_TERMINAL_PROMPT: \"0\" },"],
      ["scripts/fresh-start/strategy-claude-plugin.mjs", "const cli = (args) => run({ cmd: claudeCmd, args, cwd: cwdDir, env: { ...process.env, CLAUDE_CONFIG_DIR: cfg }, deadline });"],
      ["scripts/fresh-start/strategy-claude-plugin.mjs", "const defaultCfg = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), \".claude\");"],
      ["scripts/fresh-start/strategy-git.mjs", "const r = spawnSync(\"git\", [\"-C\", root, \"rev-parse\", \"--show-toplevel\"], { encoding: \"utf8\", timeout: 5000, env: { ...process.env, GIT_TERMINAL_PROMPT: \"0\" } });"],
    ];
    const envLines = [];
    for (const f of envFiles) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        const t = line.trim();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("#!")) return;
        if (/\benv\b|\.env\b|process\.env|env\[/.test(t)) envLines.push({ file: f.slice(REPO_ROOT.length + 1), line: i + 1, text: t });
      });
    }
    // 完全一致（trim 後の行全体）。部分文字列の包含では判定しない
    const matchesOf = (l) => ALLOWED_ENV.filter(([f, text]) => l.file === f && l.text === text).length;
    const unknownEnvLines = envLines.filter((l) => matchesOf(l) !== 1).map((l) => `${l.file}:${l.line}: ${l.text.slice(0, 90)}`);
    eq("8.2 (a) 環境を扱う行は、許可リストの既知の行だけ（新しい行・分割代入・動的な読み取りは FAIL）", unknownEnvLines, []);
    const staleAllowed = ALLOWED_ENV.filter(([f, text]) => envLines.filter((l) => l.file === f && l.text === text).length !== 1).map(([f, text]) => `${f}: ${text}`);
    eq("8.2 (a) 許可リストの各行は、ちょうど 1 行に対応する（古い・重複の許可は無い）", staleAllowed, []);
    const readNames = envLines.flatMap((l) => [...l.text.matchAll(/\benv\.([A-Za-z_]\w*)/g)].map((m) => m[1]));
    eq("8.2 (a) 読み取る環境変数の名前は HOME・CLAUDE_CONFIG_DIR だけ", [...new Set(readNames)].sort(), ["CLAUDE_CONFIG_DIR", "HOME"].filter((n) => readNames.includes(n)).sort());

    // (b) create・resume が受け付ける `--...` の集合（解析の行から抜き出す）を、固定の集合と完全一致させる
    const bodyOf = (text, header) => {
      const i = text.indexOf(header);
      if (i < 0) return null;
      const open = text.indexOf("{", i);
      let depth = 0;
      for (let k = open; k < text.length; k++) {
        if (text[k] === "{") depth++;
        else if (text[k] === "}") { depth--; if (depth === 0) return text.slice(open, k + 1); }
      }
      return null;
    };
    const brwText = readFileSync(join(REPO_ROOT, "scripts", "brw.mjs"), "utf8");
    const acceptedOf = (header) => {
      const body = bodyOf(brwText, header) ?? "";
      // 本体の中の "--xxx" を含む文字列のすべて（' " ` のどの引用符でも。比較式の形には依存しない）
      const toks = [...body.matchAll(/--[a-z][a-z0-9-]*/g)].map((m) => m[0]);
      return [...new Set(toks)].sort();
    };
    // 固定集合: 本体にある "--xxx" の文字列の全て（brw のオプションと、本体が呼ぶ git の引数）。新しい文字列が入ると一致しなくなり FAIL する（確認の省略を足していないかを見る）
    eq("8.2 (b) create の本体の \"--xxx\" 文字列は、固定の集合と完全一致する（オプション 3 つと、本体が呼ぶ git の引数）", acceptedOf("async function create(args) {"), ["--base", "--carry", "--no-track", "--quiet", "--verify"]);
    eq("8.2 (b) resume の本体の \"--xxx\" 文字列は、固定の集合と完全一致する（オプションは --all だけ。ほかは本体が呼ぶ git の引数）", acceptedOf("async function resume(args) {"), ["--all", "--ff-only", "--is-ancestor", "--porcelain", "--quiet", "--track", "--verify"]);

    // (c) 挙動: 未知のオプションは create が使い方エラーで拒否し、何も書かない。resume は未知のオプションで確認を省かない（停止した配布元で中止）
    const probe = createBrwDistClone();
    const pj = mkdtempSync(join(tmpdir(), "brw-fs-brw-opt-"));
    const ptmp = mkdtempSync(join(tmpdir(), "brw-fs-brw-optenv-"));
    try {
      git(pj, ["init", "-q", "-b", "main"]);
      writeFileSync(join(pj, ".branch-release-workflow.json"), readFileSync(join(REPO_ROOT, ".branch-release-workflow.json"), "utf8"));
      git(pj, ["add", "-A"]);
      git(pj, ["commit", "-q", "-m", "宣言"]);
      const runB = (args) => spawnSync(process.execPath, [join(probe.clone, "scripts", "brw.mjs"), ...args], { cwd: pj, encoding: "utf8", env: brwEnv(ptmp), timeout: 120000 });
      const snap0 = snapshotOf(pj);
      const cf = runB(["create", "x", "--force"]);
      eq("8.2 (c) 未知のオプション（--force）を付けた create は使い方エラー（終了コード 2）で、何も書かない", [cf.status, `${cf.stdout}${cf.stderr}`.includes("引数が不正です"), snapshotOf(pj) === snap0], [2, true, true]);
      probe.stopOrigin();
      const rf = runB(["resume", "dev/y", "--force"]);
      eq("8.2 (c) 未知のオプション（--force）を付けた resume でも、確認は省かれず中止する（何も書かない）", [rf.status, `${rf.stdout}${rf.stderr}`.includes("[fresh-start] 中止: unknown-latest"), snapshotOf(pj) === snap0], [1, true, true]);
    } finally {
      probe.cleanup();
      rmSync(pj, { recursive: true, force: true });
      rmSync(ptmp, { recursive: true, force: true });
    }

    // (d) 許可された create のオプションは、どれも付けても確認を省かない（古い配布元は更新される）。各オプションごとに古い配布元を作る
    for (const opts of [["--base", "main"], ["--carry"]]) {
      const stale = createBrwDistClone();
      const sj = mkdtempSync(join(tmpdir(), "brw-fs-brw-allow-"));
      const stmp = mkdtempSync(join(tmpdir(), "brw-fs-brw-allowenv-"));
      try {
        git(sj, ["init", "-q", "-b", "main"]);
        writeFileSync(join(sj, ".branch-release-workflow.json"), readFileSync(join(REPO_ROOT, ".branch-release-workflow.json"), "utf8"));
        git(sj, ["add", "-A"]);
        git(sj, ["commit", "-q", "-m", "宣言"]);
        stale.advanceOrigin("allow-next.txt");
        const want = stale.originHead();
        const r = spawnSync(process.execPath, [join(stale.clone, "scripts", "brw.mjs"), "create", "y1", ...opts], { cwd: sj, encoding: "utf8", env: brwEnv(stmp), timeout: 120000 });
        const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
        eq(`8.2 (d) 許可されたオプション（${opts.join(" ")}）でも、古い配布元は更新されてから続く（確認は省かれない）`, [r.status, text.includes("を更新しました"), git(stale.clone, ["rev-parse", "HEAD"]).out === want], [0, true, true]);
      } finally {
        stale.cleanup();
        rmSync(sj, { recursive: true, force: true });
        rmSync(stmp, { recursive: true, force: true });
      }
    }
  }

  // 8.2: 手順書の記述（補助の検査）: 省く手段を指示する文が無いこと（語による補助。環境と挙動の検査が主）
  {
    const filesIn = (dir, exts) => readdirSync(dir).filter((n) => exts.some((e) => n.endsWith(e))).map((n) => join(dir, n));
    const docFiles = [join(REPO_ROOT, "SKILL.md"), join(REPO_ROOT, "README.md"), join(REPO_ROOT, "scripts", "fresh-start", "README.md"), ...filesIn(join(REPO_ROOT, "references"), [".md"])];
    const pluginFiles = [...filesIn(join(REPO_ROOT, ".claude-plugin"), [".json"]), ...filesIn(join(REPO_ROOT, "hooks"), [".json"])];
    // 最新化の文脈（最新化・更新・古い・起動し直し）と同じ文で省略を指示するもの。push・PR の確認省略（autoApprove）は別の機能のため対象にしない
    const SKIP_DOC = /--(no-update|no-fresh|no-check|skip[a-z-]*|offline)\b|BRW_SKIP|FRESH_START_SKIP|SKIP_(FRESH|UPDATE)|(最新化|更新|古い|起動し直し)[^。\n]{0,10}(省略|省く|スキップ|無効|オフ)[^。\n]{0,4}(でき|可能|する)/;
    const hits = [...docFiles, ...pluginFiles].flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => SKIP_DOC.test(l)).map((l) => `${f.slice(REPO_ROOT.length)}: ${l.trim().slice(0, 80)}`));
    eq("8.2 手順書・プラグインの定義に、最新化の確認を省く手段を指示する記述が無い", hits, []);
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
