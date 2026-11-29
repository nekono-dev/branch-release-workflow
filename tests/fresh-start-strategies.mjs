// 戦略の試験（scripts/fresh-start/strategy-git.mjs）。4.1 の範囲は matches と check（最新の判定）。
// selftest.mjs から呼ばれる（runFreshStartStrategiesChecks）。単独でも実行できる: node tests/fresh-start-strategies.mjs
// 通信なし（ローカルの一時の配布元）で確かめる。期限切れは、応答しない loopback の TCP 相手（外へは出ない）で確かめる。
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { makeGitStrategy } from "../scripts/fresh-start/strategy-git.mjs";
import { makeClaudePluginStrategy } from "../scripts/fresh-start/strategy-claude-plugin.mjs";
import { runBounded } from "../scripts/fresh-start/proc.mjs";
import { commitFile, createFixture, git } from "./support/dist-fixture.mjs";

const SLACK_MS = 3000;
const deadlineIn = (ms = 20000) => Date.now() + ms;

/** 応答しない TCP 相手（接続は受けるが何も返さない）。loopback のみ。 */
function startSilentServer() {
  const sockets = new Set();
  const server = createServer((sock) => { sockets.add(sock); sock.on("close", () => sockets.delete(sock)); });
  return new Promise((resolveStart) => {
    server.listen(0, "127.0.0.1", () => resolveStart({
      port: server.address().port,
      close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
    }));
  });
}

/** 副作用の確認用の状態（参照の一覧・HEAD・index・作業ツリーの状態）を読む。 */
function snapshotState(dir) {
  const refs = git(dir, ["for-each-ref", "--format=%(refname) %(objectname)"]).out.split("\n").filter((l) => l.length > 0);
  return {
    refs,
    head: git(dir, ["rev-parse", "HEAD"]).out,
    index: git(dir, ["ls-files", "-s"]).out,
    status: git(dir, ["status", "--porcelain=v1", "-z"]).out,
  };
}

/** サブモジュールを持つ配布の形（superDir）と、そのサブモジュールの clone（subClone）を作る。サブモジュールの配布元は後から進める。 */
function submoduleFixture() {
  const top = mkdtempSync(join(tmpdir(), "brw-fs-sub-"));
  const subOrigin = join(top, "sub-origin.git");
  const subSeed = join(top, "sub-seed");
  const superOrigin = join(top, "super-origin.git");
  const superSeed = join(top, "super-seed");
  const superDir = join(top, "super");
  git(top, ["init", "-q", "--bare", "-b", "main", subOrigin]);
  git(top, ["init", "-q", "-b", "main", subSeed]);
  const subFirst = commitFile(subSeed, "s.txt", "S1\n");
  git(subSeed, ["push", "-q", subOrigin, "main"]);
  git(top, ["init", "-q", "--bare", "-b", "main", superOrigin]);
  git(top, ["init", "-q", "-b", "main", superSeed]);
  commitFile(superSeed, "a.txt", "A\n");
  git(superSeed, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", subOrigin, "sub"]);
  git(superSeed, ["commit", "-q", "-m", "add sub"]);
  git(superSeed, ["remote", "add", "origin", superOrigin]);
  git(superSeed, ["push", "-q", "origin", "main"]);
  git(top, ["-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", superOrigin, superDir]);
  git(superDir, ["config", "fetch.recurseSubmodules", "true"]);
  // 配布元のサブモジュールを進める（取得されていないこと・参照が変わらないことを確かめる）
  const subTip = commitFile(subSeed, "s2.txt", "S2\n");
  git(subSeed, ["push", "-q", subOrigin, "main"]);
  return { superDir, subClone: join(superDir, "sub"), subTip, subFirst, cleanup: () => rmSync(top, { recursive: true, force: true }) };
}

/** 偽の Claude 設定の一時ディレクトリ（導入の記録・取得先の一覧を書く）。キャッシュの形の導入先を作る。通信なし。利用者の ~/.claude は読まない。 */
function pluginSetup() {
  const base = mkdtempSync(join(tmpdir(), "brw-fs-plugin-"));
  const pdir = join(base, "claude", "plugins");
  const installPath = join(pdir, "cache", "nekono-dev", "brw-test", "1.0.0");
  mkdirSync(installPath, { recursive: true });
  writeFileSync(join(installPath, "marker.txt"), "x\n");
  const recordPath = join(pdir, "installed_plugins.json");
  return {
    base, installPath, recordPath,
    record: (v) => writeFileSync(recordPath, typeof v === "string" ? v : JSON.stringify(v)),
    markets: (v) => writeFileSync(join(pdir, "known_marketplaces.json"), JSON.stringify(v)),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}
const PLUGIN_KEY = "brw-test@nekono-dev";
const recordOf = (entries) => ({ version: 2, plugins: { [PLUGIN_KEY]: entries } });

/** 偽の claude（試験用のシェルスクリプト）。動詞ごとに、呼び出しと実行場所を記録し、準備された結果（終了コード・導入の記録への書き換え）を返す。 */
const FAKE_CLAUDE_SH = [
  "#!/bin/sh",
  'D="$FAKE_CLAUDE_DIR"',
  'if [ "$1" = "plugin" ] && [ "$2" = "marketplace" ]; then key=marketplace; else key="$2"; fi',
  'echo "$key $*" >> "$D/calls.log"',
  'pwd -P > "$D/cwd-$key.log"',
  'echo "$CLAUDE_CONFIG_DIR" > "$D/env-$key.log"',
  'if [ -n "$FAKE_CLAUDE_CHMOD" ]; then chmod 000 "$FAKE_CLAUDE_CHMOD"; fi',
  'if [ -f "$D/$key.record" ]; then cp "$D/$key.record" "$FAKE_CLAUDE_RECORD"; fi',
  'if [ -n "$FAKE_CLAUDE_HANG" ] && [ "$key" = "$FAKE_CLAUDE_HANG" ]; then sleep 31.25; fi',
  'if [ -n "$FAKE_CLAUDE_TOUCH" ]; then echo x >> "$FAKE_CLAUDE_TOUCH/touched.txt"; fi',
  "code=0",
  'if [ -f "$D/$key.exit" ]; then code=$(cat "$D/$key.exit"); fi',
  "echo done",
  "exit $code",
  "",
].join("\n");

/** 偽の claude を PATH の先頭に置いて fn を実行する（後片付けと環境の復元つき）。scripts は { 動詞: { exit, record } }。 */
async function withFakeClaude(recordPath, scripts, fn) {
  const d = mkdtempSync(join(tmpdir(), "brw-fs-claude-"));
  const bin = join(d, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), FAKE_CLAUDE_SH);
  chmodSync(join(bin, "claude"), 0o755);
  for (const [k, v] of Object.entries(scripts)) {
    if (v.exit !== undefined) writeFileSync(join(d, `${k}.exit`), String(v.exit));
    if (v.record !== undefined) writeFileSync(join(d, `${k}.record`), v.record);
  }
  const saved = { PATH: process.env.PATH, D: process.env.FAKE_CLAUDE_DIR, R: process.env.FAKE_CLAUDE_RECORD };
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.FAKE_CLAUDE_DIR = d;
  process.env.FAKE_CLAUDE_RECORD = recordPath;
  try {
    return await fn(d);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.D === undefined) delete process.env.FAKE_CLAUDE_DIR; else process.env.FAKE_CLAUDE_DIR = saved.D;
    if (saved.R === undefined) delete process.env.FAKE_CLAUDE_RECORD; else process.env.FAKE_CLAUDE_RECORD = saved.R;
    rmSync(d, { recursive: true, force: true });
  }
}
/** ps の (pid, 完全なコマンドライン) の一覧。 */
function psPairs() {
  return spawnSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).stdout.split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => {
      const i = l.indexOf(" ");
      return { pid: Number(l.slice(0, i)), args: l.slice(i + 1).trim() };
    });
}
/** コマンドラインが完全に一致するプロセスの pid（before に無いもの＝試験が起動したもの）。 */
const pidsNew = (args, before) => psPairs().filter((x) => x.args === args && !before.includes(x.pid)).map((x) => x.pid);
/** 試験の前から存在する、コマンドラインが一致するプロセスの pid。 */
const pidsAll = (args) => psPairs().filter((x) => x.args === args).map((x) => x.pid);
/** 試験が起動したプロセスが消えるまで少し待つ。残った pid を返す（空なら残っていない）。 */
async function waitNewPids(args, before) {
  let left = [];
  for (let i = 0; i < 20; i++) {
    left = pidsNew(args, before);
    if (left.length === 0) return [];
    await new Promise((r) => setTimeout(r, 100));
  }
  return left;
}
/** 試験が起動したプロセス（before に無いもの・完全一致）だけを終了させる。他のプロセスには触れない。 */
function killNew(args, before) {
  for (const pid of pidsNew(args, before)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* 既に終わっている */
    }
  }
}
const callsOf = (d) => readFileSync(join(d, "calls.log"), "utf8").trim().split("\n").map((l) => l.split(" ")[0]);
const cwdOf = (d, key) => readFileSync(join(d, `cwd-${key}.log`), "utf8").trim();

export const runFreshStartStrategiesChecks = async (eq) => {
  const s = makeGitStrategy();

  // matches: 配布の形（作業ツリーの最上位がその root）で判定する
  {
    const f = createFixture();
    try {
      const sub = join(f.clone, "sub");
      mkdirSync(sub);
      eq("git matches: clone の最上位は git の形に合う", s.matches(f.clone), true);
      eq("git matches: clone の中の下位のディレクトリは合わない（最上位ではない）", s.matches(sub), false);
      eq("git matches: git でないディレクトリは合わない", s.matches(f.root), false);
      eq("git strategy.id は git", s.id, "git");
    } finally {
      f.cleanup();
    }
  }

  // 最新: 手元の位置が配布元の先端と同じ（祖先関係が成り立つ）
  {
    const f = createFixture();
    try {
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git 最新: 先端と同じ位置は fresh", [r.ok, r.value?.fresh], [true, true]);
      eq("git 最新: 確認結果の plan に既定ブランチ名と確かめた SHA を入れる", r.value?.plan, { branch: "main", sha: f.firstCommit });
      eq("git 最新: current と latest は同じ SHA", [r.value?.current, r.value?.latest], [f.firstCommit, f.firstCommit]);
    } finally {
      f.cleanup();
    }
  }

  // 遅れ: 配布元が進んだ（手元は古い位置）。先端は手元に無いので取得して、祖先でないと判定する
  {
    const f = createFixture();
    try {
      const b = f.advanceOrigin();
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git 遅れ: 手元の位置は古い（fresh でない）", [r.ok, r.value?.fresh], [true, false]);
      eq("git 遅れ: latest は取得した先端（配布元の進んだ SHA）、current は手元の古い SHA", [r.value?.latest, r.value?.current], [b, f.firstCommit]);
    } finally {
      f.cleanup();
    }
  }

  // 固定（detached HEAD）: 古い commit に固定されていれば古い。先端と同じに固定されていれば最新
  {
    const f = createFixture();
    try {
      f.advanceOrigin();
      git(f.clone, ["checkout", "-q", "--detach", f.firstCommit]);
      const old = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git 固定（古い）: 古い commit に固定されていれば fresh でない", [old.ok, old.value?.fresh], [true, false]);
      const tip = git(f.origin, ["rev-parse", "main"]).out;
      git(f.clone, ["checkout", "-q", "--detach", tip]);
      const now = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git 固定（先端）: 先端と同じ commit に固定されていれば fresh", [now.ok, now.value?.fresh], [true, true]);
    } finally {
      f.cleanup();
    }
  }

  // 開発ブランチ: 先端を含む（独自の commit があっても、先端が祖先なら最新）
  {
    const f = createFixture();
    try {
      const b = f.advanceOrigin();
      git(f.clone, ["fetch", "-q", "origin"]);
      git(f.clone, ["switch", "-q", "-c", "dev/includes", b]);
      git(f.clone, ["commit", "-q", "--allow-empty", "-m", "own"]);
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git 開発ブランチ（先端を含む）: 先端が祖先なら fresh", [r.ok, r.value?.fresh], [true, true]);
    } finally {
      f.cleanup();
    }
  }

  // 開発ブランチ: 先端を含まない（古い位置から独自の commit を積んだ分岐）
  {
    const f = createFixture();
    try {
      f.advanceOrigin();
      git(f.clone, ["switch", "-q", "-c", "dev/diverged", f.firstCommit]);
      git(f.clone, ["commit", "-q", "--allow-empty", "-m", "own"]);
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git 開発ブランチ（先端を含まない）: 先端が祖先でなければ fresh でない（判定は失敗ではない）", [r.ok, r.value?.fresh], [true, false]);
    } finally {
      f.cleanup();
    }
  }

  // 配布元に届かない（オフライン）: 配布元の場所が無い → unreachable
  {
    const f = createFixture();
    try {
      rmSync(f.origin, { recursive: true, force: true });
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git オフライン: 配布元に届かないと unreachable（timeout ではない）", [r.ok, r.code], [false, "unreachable"]);
    } finally {
      f.cleanup();
    }
  }

  // origin が無い: unsupported
  {
    const f = createFixture();
    try {
      git(f.clone, ["remote", "remove", "origin"]);
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      eq("git origin なし: unsupported", [r.ok, r.code], [false, "unsupported"]);
    } finally {
      f.cleanup();
    }
  }

  // 期限切れ（応答しない配布元）: 期限で打ち切られ、timeout として返る（応答を待ち続けない）
  {
    const f = createFixture();
    const silent = await startSilentServer();
    try {
      git(f.clone, ["remote", "set-url", "origin", `http://127.0.0.1:${silent.port}/x.git`]);
      const start = Date.now();
      const r = await s.check({ root: f.clone, deadline: Date.now() + 800 });
      const elapsed = Date.now() - start;
      eq("git 期限切れ: 応答しない配布元は timeout で返る", [r.ok, r.code], [false, "timeout"]);
      eq("git 期限切れ: 期限の時間どおりに戻る", elapsed >= 700 && elapsed < 800 + SLACK_MS, true);
    } finally {
      await silent.close();
      f.cleanup();
    }
  }

  // 取得した先端が手元に無いとき、ls-remote からやり直すのは 1 回だけ（取り直して見つかれば続行）
  {
    const f = createFixture();
    try {
      const b = f.advanceOrigin();
      let lsCalls = 0;
      let mutated = null;
      const run = async (opts) => {
        const r = await runBounded(opts);
        if (opts.args[0] === "ls-remote") {
          lsCalls++;
          if (lsCalls === 1) {
            // 1 回目の確認の後、配布元の既定ブランチを先端の無い別の commit に進める（強制的に書き換える）
            git(f.seed, ["reset", "-q", "--hard", f.firstCommit]);
            writeFileSync(join(f.seed, "d.txt"), "D\n");
            git(f.seed, ["add", "-A"]);
            git(f.seed, ["commit", "-q", "-m", "d"]);
            mutated = git(f.seed, ["rev-parse", "HEAD"]).out;
            git(f.seed, ["push", "-q", "--force", "origin", "main"]);
          }
        }
        return r;
      };
      const retry = makeGitStrategy(run);
      const r = await retry.check({ root: f.clone, deadline: deadlineIn() });
      eq("git 取り直し: 先端が手元に無ければ ls-remote を 1 回だけやり直し、見つかれば続行する", [r.ok, lsCalls, r.value?.latest === mutated, r.value?.latest !== b], [true, 2, true, true]);
    } finally {
      f.cleanup();
    }
  }
  {
    const f = createFixture();
    try {
      f.advanceOrigin();
      let lsCalls = 0;
      // 取得（fetch）を行わせない: 先端は手元に来ないので、2 回目の確認の後で unreachable にする（3 回目の確認はしない）
      const run = async (opts) => {
        if (opts.args[0] === "ls-remote") lsCalls++;
        if (opts.args.includes("fetch")) return { status: 0, stdout: "", stderr: "", timedOut: false, signal: null, error: null, exited: true };
        return runBounded(opts);
      };
      const r = await makeGitStrategy(run).check({ root: f.clone, deadline: deadlineIn() });
      eq("git 取り直しの上限: 2 回の確認でも先端が手元に無ければ unreachable（3 回目はしない）", [r.ok, r.code, lsCalls], [false, "unreachable", 2]);
    } finally {
      f.cleanup();
    }
  }

  // 副作用の制限: 利用者の git 設定（prune・tagOpt・サブモジュール・自動整理）があっても、check が変えてよいのは
  // refs/remotes/origin/<既定ブランチ> だけ。他の参照・HEAD・index・作業ツリー・FETCH_HEAD は変えない
  {
    const f = createFixture();
    try {
      git(f.clone, ["config", "fetch.prune", "true"]);
      git(f.clone, ["config", "fetch.pruneTags", "true"]);
      git(f.clone, ["config", "remote.origin.tagOpt", "--tags"]);
      git(f.clone, ["config", "remote.origin.prune", "true"]);
      git(f.clone, ["config", "remote.origin.pruneTags", "true"]);
      git(f.clone, ["config", "fetch.recurseSubmodules", "true"]);
      git(f.clone, ["config", "submodule.recurse", "true"]);
      git(f.clone, ["config", "gc.auto", "1"]);
      git(f.clone, ["tag", "localtag"]);
      git(f.clone, ["branch", "other", f.firstCommit]);
      git(f.clone, ["update-ref", "refs/remotes/origin/stale", f.firstCommit]);
      git(f.clone, ["update-ref", "refs/remotes/origin/other", f.firstCommit]);
      const tip = f.advanceOrigin();
      const before = snapshotState(f.clone);
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      const after = snapshotState(f.clone);
      // refs/remotes/origin/HEAD は既定ブランチを指す記号参照（先端と一緒に進むのは許される）。比較からは外し、向きを別に確かめる
      const others = (snap) => snap.refs.filter((x) => !x.startsWith("refs/remotes/origin/main ") && !x.startsWith("refs/remotes/origin/HEAD "));
      eq("git 副作用: check は refs/remotes/origin/<既定ブランチ> 以外の参照（タグ・他の追跡参照・ローカルブランチ）を変えない", [r.ok, others(after)], [true, others(before)]);
      eq("git 副作用: 既定ブランチの追跡参照だけは先端へ進む（許される副作用）", after.refs.find((x) => x.startsWith("refs/remotes/origin/main ")), `refs/remotes/origin/main ${tip}`);
      eq("git 副作用: refs/remotes/origin/HEAD の向き（既定ブランチ）は変わらない", git(f.clone, ["symbolic-ref", "refs/remotes/origin/HEAD"]).out, "refs/remotes/origin/main");
      eq("git 副作用: HEAD・index・作業ツリーの状態を変えない", [after.head, after.index, after.status], [before.head, before.index, before.status]);
      eq("git 副作用: FETCH_HEAD を書かない（作られていない）", existsSync(join(f.clone, ".git", "FETCH_HEAD")), false);
    } finally {
      f.cleanup();
    }
  }

  // 副作用の制限（サブモジュール）: fetch.recurseSubmodules の設定があっても、サブモジュールの参照を変えない
  {
    const { superDir, subClone, subTip, subFirst, cleanup } = submoduleFixture();
    const prev = { count: process.env.GIT_CONFIG_COUNT, k: process.env.GIT_CONFIG_KEY_0, v: process.env.GIT_CONFIG_VALUE_0 };
    try {
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = "protocol.file.allow";
      process.env.GIT_CONFIG_VALUE_0 = "always";
      const r = await s.check({ root: superDir, deadline: deadlineIn() });
      const subMain = git(subClone, ["rev-parse", "refs/remotes/origin/main"]).out;
      eq("git 副作用（サブモジュール）: 設定で再帰的に取得しても、サブモジュールの追跡参照は変わらない", [r.ok, subMain], [true, subFirst]);
      eq("git 副作用（サブモジュール）: サブモジュールの配布元の先端は、ここでは取得されていない", subTip !== subFirst, true);
    } finally {
      for (const [key, val] of [["GIT_CONFIG_COUNT", prev.count], ["GIT_CONFIG_KEY_0", prev.k], ["GIT_CONFIG_VALUE_0", prev.v]]) {
        if (val === undefined) delete process.env[key]; else process.env[key] = val;
      }
      cleanup();
    }
  }

  // 副作用の制限（refmap）: 利用者の remote.origin.fetch が同じリモートブランチを別のローカル参照へ対応付けていても、
  // check が変えてよいのは refs/remotes/origin/<既定ブランチ> だけ（別の参照 refs/remotes/mirror/<既定> は変えない）
  {
    const f = createFixture();
    try {
      git(f.clone, ["config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/remotes/mirror/main"]);
      const mirrorBefore = git(f.clone, ["rev-parse", "--verify", "-q", "refs/remotes/mirror/main"], { ok: false }).out;
      const tip = f.advanceOrigin();
      const r = await s.check({ root: f.clone, deadline: deadlineIn() });
      const mirrorAfter = git(f.clone, ["rev-parse", "--verify", "-q", "refs/remotes/mirror/main"], { ok: false }).out;
      eq("git 副作用（refmap）: 設定の対応付けで別の参照（refs/remotes/mirror/<既定>）を変えない", [r.ok, mirrorAfter], [true, mirrorBefore]);
      eq("git 副作用（refmap）: 許可された refs/remotes/origin/<既定ブランチ> は先端へ進む", git(f.clone, ["rev-parse", "refs/remotes/origin/main"]).out, tip);
    } finally {
      f.cleanup();
    }
  }

  // ---- 4.2 更新（fast-forward・固定からの切り替え・分岐の案内・状態の判定・interrupted）----
  {
    // 既定ブランチ上の fast-forward: 確かめた SHA へ進み、衝突しない未コミットの変更は残る
    const f = createFixture();
    try {
      commitFile(f.seed, "keep.txt", "K1\n");
      git(f.seed, ["push", "-q", "origin", "main"]);
      git(f.clone, ["pull", "-q", "origin", "main"]);
      writeFileSync(join(f.clone, "keep.txt"), "K2 local\n");
      const b = f.advanceOrigin("other.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（既定ブランチ・fast-forward）: 確かめた先端へ進み、restartRoot は root", [u.ok, git(f.clone, ["rev-parse", "HEAD"]).out === b, u.restartRoot === f.clone], [true, true, true]);
      eq("git 更新（既定ブランチ・fast-forward）: 衝突しない未コミットの変更は残ったまま", readFileSync(join(f.clone, "keep.txt"), "utf8"), "K2 local\n");
    } finally {
      f.cleanup();
    }
  }
  {
    // 未コミットの変更が衝突する: 更新は拒否され、何も変わらず「更新前のまま」（state: unchanged）
    const f = createFixture();
    try {
      const head0 = git(f.clone, ["rev-parse", "HEAD"]).out;
      writeFileSync(join(f.clone, "a.txt"), "local change\n");
      f.advanceOrigin("a.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（衝突）: 更新は拒否され ok false（failed）、HEAD は動かない", [u.ok, u.code, git(f.clone, ["rev-parse", "HEAD"]).out === head0], [false, "failed", true]);
      eq("git 更新（衝突）: 何も変わらないので状態は unchanged（更新前のまま）", u.state, "unchanged");
      eq("git 更新（衝突）: 案内は退避・commit してから再実行を示す", u.next.some((n) => n.includes("commit か退避")), true);
      eq("git 更新（衝突）: 未コミットの変更は残る", readFileSync(join(f.clone, "a.txt"), "utf8"), "local change\n");
    } finally {
      f.cleanup();
    }
  }
  {
    // 固定（detached HEAD）: 既定ブランチへ切り替えてから fast-forward する
    const f = createFixture();
    try {
      git(f.clone, ["checkout", "-q", "--detach", f.firstCommit]);
      const b = f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（固定）: 既定ブランチへ切り替えて先端へ進む", [u.ok, git(f.clone, ["symbolic-ref", "-q", "--short", "HEAD"]).out, git(f.clone, ["rev-parse", "HEAD"]).out], [true, "main", b]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 遅れた開発ブランチ（独自の commit が無い）: fast-forward で先端へ進む
    const f = createFixture();
    try {
      git(f.clone, ["switch", "-q", "-c", "dev/behind"]);
      const b = f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（遅れた開発ブランチ）: 独自の commit が無ければ fast-forward で先端へ進む", [u.ok, git(f.clone, ["rev-parse", "HEAD"]).out === b, git(f.clone, ["symbolic-ref", "-q", "--short", "HEAD"]).out], [true, true, "dev/behind"]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 分岐した開発ブランチ（独自の commit があり先端を含まない）: 更新せず、取り込みの手順を案内する（マージしない）
    const f = createFixture();
    try {
      git(f.clone, ["switch", "-q", "-c", "dev/diverged"]);
      const own = commitFile(f.clone, "own.txt", "own\n");
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（分岐）: 更新せず failed、HEAD は独自の commit のまま、状態は unchanged", [u.ok, u.code, git(f.clone, ["rev-parse", "HEAD"]).out === own, u.state], [false, "failed", true, "unchanged"]);
      eq("git 更新（分岐）: 取り込みの手順（利用者が行う merge）を案内する", u.next.some((n) => n.includes("merge origin/main")), true);
    } finally {
      f.cleanup();
    }
  }
  {
    // 空白・単一引用符を含む導入先: 表示する復旧コマンドは、シェルにそのまま渡して実行できる（要件 2.7）
    const f = createFixture();
    try {
      const odd = join(mkdtempSync(join(tmpdir(), "fs-odd-")), "a b'c $x");
      renameSync(f.clone, odd);
      git(odd, ["switch", "-q", "-c", "dev/diverged"]);
      commitFile(odd, "own.txt", "own\n");
      f.advanceOrigin();
      const c = await s.check({ root: odd, deadline: deadlineIn() });
      const u = await s.update({ root: odd, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      const merge = (u.next ?? []).find((n) => n.includes("merge"));
      eq("git 復旧コマンド（特殊文字の導入先）: 取り込みの手順が表示される", Boolean(merge), true);
      const cmd = merge ? merge.replace(/^[^:]*: /, "") : "false";
      const r = spawnSync("sh", ["-c", cmd.replace(" merge ", " merge --no-edit ")], { encoding: "utf8" });
      eq("git 復旧コマンド（特殊文字の導入先）: 表示されたコマンドを sh に渡すと実行でき、取り込める", [r.status, git(odd, ["log", "--oneline", "-1", "--merges"]).out !== ""], [0, true]);
      rmSync(resolve(odd, ".."), { recursive: true, force: true });
    } finally {
      f.cleanup();
    }
  }
  {
    // 既定ブランチ上の分岐（独自の commit があり先端を含まない）: 更新せず、取り込みの手順を案内する（マージしない）
    const f = createFixture();
    try {
      const own = commitFile(f.clone, "own.txt", "own\n");
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（既定ブランチ上の分岐）: 更新せず failed、HEAD は独自の commit のまま、状態は unchanged", [u.ok, u.code, git(f.clone, ["rev-parse", "HEAD"]).out === own, u.state], [false, "failed", true, "unchanged"]);
      eq("git 更新（既定ブランチ上の分岐）: 取り込みの手順（利用者が行う merge）を案内する", u.next.some((n) => n.includes("merge origin/main")), true);
    } finally {
      f.cleanup();
    }
  }
  {
    // 期限切れ・強制終了（interrupted）: 時刻に関係なく unknown とし、interrupted: true を付ける
    const f = createFixture();
    try {
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const timeoutRun = async (opts) => {
        if (opts.args.includes("merge")) return { status: null, stdout: "", stderr: "", timedOut: true, signal: "SIGKILL", error: null, exited: false };
        return runBounded(opts);
      };
      const u = await makeGitStrategy(timeoutRun).update({ root: f.clone, latest: c.value.latest, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（期限切れ・強制終了）: interrupted: true・state は unknown（時刻に関係なく）", [u.ok, u.interrupted, u.state, u.code], [false, true, "unknown", "failed"]);
    } finally {
      f.cleanup();
    }
  }

  // ---- 4.2 レビュー指摘の試験 ----
  {
    // (1) signal だけの終了（timedOut: false・exited: true・signal: SIGKILL）も強制終了として中断扱い
    const f = createFixture();
    try {
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const sigRun = async (opts) => (opts.args.includes("merge") ? { status: null, stdout: "", stderr: "", timedOut: false, signal: "SIGKILL", error: null, exited: true } : runBounded(opts));
      const u = await makeGitStrategy(sigRun).update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（signal のみの終了）: 強制終了として interrupted: true・state は unknown", [u.ok, u.interrupted, u.state], [false, true, "unknown"]);
    } finally {
      f.cleanup();
    }
  }
  {
    // (2) 比較できない項目（diff の読み取り失敗）がある: 前後が同じ null でも unchanged とせず unknown
    const f = createFixture();
    try {
      writeFileSync(join(f.clone, "a.txt"), "local change\n");
      f.advanceOrigin("a.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const diffRun = async (opts) => (opts.args.includes("diff") ? { status: 1, stdout: "", stderr: "diff failed", timedOut: false, signal: null, error: null, exited: true } : runBounded(opts));
      const u = await makeGitStrategy(diffRun).update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（比較できない項目）: 読めない項目があれば unchanged とせず unknown", [u.ok, u.state], [false, "unknown"]);
    } finally {
      f.cleanup();
    }
  }
  {
    // (3) 起動スクリプトの有無（entry）で changed-usable と unusable を分ける（update の引数で渡す）
    const f = createFixture();
    try {
      git(f.clone, ["checkout", "-q", "--detach", f.firstCommit]);
      writeFileSync(join(f.clone, "a.txt"), "local\n");
      f.advanceOrigin("a.txt");
      writeFileSync(join(f.clone, "launch.mjs"), "");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn(), entry: "launch.mjs" });
      eq("git 更新（切り替え後の失敗・起動スクリプトあり）: changed-usable", [u.ok, u.state], [false, "changed-usable"]);
      eq("git 更新（切り替え後の失敗）: 現在のブランチ・HEAD と元の位置、復旧の switch を示す", [u.detail.includes("現在のブランチ: main"), u.detail.includes("元のブランチ: （分離した HEAD）"), u.next.some((n) => n.includes(`switch --detach ${f.firstCommit}`))], [true, true, true]);
    } finally {
      f.cleanup();
    }
    const g2 = createFixture();
    try {
      git(g2.clone, ["checkout", "-q", "--detach", g2.firstCommit]);
      writeFileSync(join(g2.clone, "a.txt"), "local\n");
      g2.advanceOrigin("a.txt");
      const c = await s.check({ root: g2.clone, deadline: deadlineIn() });
      const u = await s.update({ root: g2.clone, plan: c.value.plan, deadline: deadlineIn(), entry: "nope.mjs" });
      eq("git 更新（切り替え後の失敗・起動スクリプトなし）: unusable", [u.ok, u.state], [false, "unusable"]);
    } finally {
      g2.cleanup();
    }
  }
  {
    // (4) 利用者の設定によるフック・外部 diff・textconv を走らせない
    const f = createFixture();
    try {
      const marker = (name) => join(f.root, `marker-${name}`);
      for (const name of ["post-merge", "post-checkout", "reference-transaction"]) {
        writeFileSync(join(f.clone, ".git", "hooks", name), `#!/bin/sh\ntouch "${marker(name)}"\n`, { mode: 0o755 });
      }
      git(f.clone, ["config", "diff.external", `sh -c 'touch "${marker("diff-external")}"'`]);
      git(f.clone, ["config", "diff.evil.textconv", `sh -c 'touch "${marker("textconv")}"'; cat`]);
      writeFileSync(join(f.clone, ".git", "info", "attributes"), "a.txt diff=evil\n");
      writeFileSync(join(f.clone, "a.txt"), "local\n");
      f.advanceOrigin("other.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      const ran = ["post-merge", "post-checkout", "reference-transaction", "diff-external", "textconv"].filter((n) => existsSync(marker(n)));
      eq("git 副作用（フック・外部 diff）: 更新・状態取得で利用者のフック・外部 diff・textconv が走らない", [u.ok, ran], [true, []]);
    } finally {
      f.cleanup();
    }
  }
  {
    // (5a) 判定の後で配布元がさらに進んでも、更新は確かめた SHA（plan.sha）以外へは進まない
    const f = createFixture();
    try {
      const b = f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const later = f.advanceOrigin("later.txt");
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 統合（判定の後に配布元が進む）: 確かめた SHA へだけ進み、後から進んだ先端へは進まない", [u.ok, git(f.clone, ["rev-parse", "HEAD"]).out === b, git(f.origin, ["rev-parse", "main"]).out === later], [true, true, true]);
    } finally {
      f.cleanup();
    }
  }
  {
    // (5b) ローカルの既定ブランチが無い detached: switch -c で作り、上流（origin/<既定>）を設定する
    const f = createFixture();
    try {
      git(f.clone, ["checkout", "-q", "--detach", f.firstCommit]);
      git(f.clone, ["branch", "-D", "main"]);
      const b = f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 更新（ローカルの既定ブランチが無い）: main を作って先端へ進み、上流を origin/main にする", [u.ok, git(f.clone, ["rev-parse", "HEAD"]).out === b, git(f.clone, ["symbolic-ref", "-q", "--short", "HEAD"]).out, git(f.clone, ["rev-parse", "--abbrev-ref", "main@{upstream}"]).out], [true, true, "main", "origin/main"]);
    } finally {
      f.cleanup();
    }
  }

  // ---- 4.2 再レビュー指摘: ブランチ名の取得エラーを detached と誤認しない ----
  {
    // (a) 更新前のブランチ名の取得エラー: 何も変更せず state は unknown（switch などを試みない）
    const f = createFixture();
    try {
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const head0 = git(f.clone, ["rev-parse", "HEAD"]).out;
      const brErr = async (opts) => (opts.args.includes("symbolic-ref") ? { status: 128, stdout: "", stderr: "fatal: boom", timedOut: false, signal: null, error: null, exited: true } : runBounded(opts));
      const u = await makeGitStrategy(brErr).update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 取得エラー（更新前）: 何も変更せず、state は unknown", [u.ok, u.state, git(f.clone, ["rev-parse", "HEAD"]).out === head0, git(f.clone, ["symbolic-ref", "-q", "--short", "HEAD"]).out], [false, "unknown", true, "main"]);
    } finally {
      f.cleanup();
    }
  }
  {
    // (b) 更新後（失敗後の読み直し）のブランチ名の取得エラー: state は unknown
    const f = createFixture();
    try {
      commitFile(f.seed, "a.txt", "seed\n");
      git(f.seed, ["push", "-q", "origin", "main"]);
      git(f.clone, ["pull", "-q", "origin", "main"]);
      writeFileSync(join(f.clone, "a.txt"), "local change\n");
      f.advanceOrigin("a.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      let calls = 0;
      const afterErr = async (opts) => {
        if (opts.args.includes("symbolic-ref")) {
          calls++;
          if (calls >= 2) return { status: 128, stdout: "", stderr: "fatal: boom", timedOut: false, signal: null, error: null, exited: true };
        }
        return runBounded(opts);
      };
      const u = await makeGitStrategy(afterErr).update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 取得エラー（失敗後の読み直し）: 読み直せないなら state は unknown", [u.ok, u.state], [false, "unknown"]);
    } finally {
      f.cleanup();
    }
  }

  // ---- 4.3 追加（既存の試験に無い項目）----
  {
    // 状態 5b: 固定の clone で、切り替え（switch）が未コミットの変更の衝突で拒否される。HEAD は動かず、状態は unchanged
    const f = createFixture();
    try {
      git(f.clone, ["checkout", "-q", "--detach", f.firstCommit]);
      const x = commitFile(f.clone, "x.txt", "X\n");
      writeFileSync(join(f.clone, "x.txt"), "local\n");
      f.advanceOrigin("a.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 状態 5b（切り替えが拒否）: HEAD は動かず、状態は unchanged、衝突の理由を示す", [u.ok, u.code, git(f.clone, ["rev-parse", "HEAD"]).out === x, u.state, u.detail.includes("overwritten")], [false, "failed", true, "unchanged", true]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 状態 3（追加）: 未追跡ファイルは fast-forward の後も残る（更新は未追跡のファイルを消さない）
    const f = createFixture();
    try {
      f.advanceOrigin();
      writeFileSync(join(f.clone, "untracked.txt"), "u\n");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn() });
      eq("git 状態 3（未追跡ファイル）: fast-forward の後も未追跡ファイルは残り、内容も変わらない", [u.ok, existsSync(join(f.clone, "untracked.txt")), existsSync(join(f.clone, "untracked.txt")) ? readFileSync(join(f.clone, "untracked.txt"), "utf8") : null], [true, true, "u\n"]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 「更新前のまま」の条件（git status の出力）: 失敗の前後で git status が異なれば unchanged とせず changed-usable
    const f = createFixture();
    try {
      writeFileSync(join(f.clone, "a.txt"), "local change\n");
      f.advanceOrigin("a.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const wrap = async (opts) => {
        if (opts.args.includes("merge")) {
          writeFileSync(join(f.clone, "new.txt"), "n\n");
          return { status: 1, stdout: "", stderr: "refused", timedOut: false, signal: null, error: null, exited: true };
        }
        return runBounded(opts);
      };
      const u = await makeGitStrategy(wrap).update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn(), entry: "a.txt" });
      eq("git 「更新前のまま」の条件（git status が異なる）: unchanged とせず changed-usable", [u.ok, u.state], [false, "changed-usable"]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 「更新前のまま」の条件（追跡ファイルの内容・差分のハッシュ）: 内容が変わったら unchanged とせず changed-usable
    const f = createFixture();
    try {
      writeFileSync(join(f.clone, "a.txt"), "X1\n");
      f.advanceOrigin("a.txt");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const wrap = async (opts) => {
        if (opts.args.includes("merge")) {
          writeFileSync(join(f.clone, "a.txt"), "X2\n");
          return { status: 1, stdout: "", stderr: "refused", timedOut: false, signal: null, error: null, exited: true };
        }
        return runBounded(opts);
      };
      const u = await makeGitStrategy(wrap).update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn(), entry: "a.txt" });
      eq("git 「更新前のまま」の条件（差分の内容が異なる）: unchanged とせず changed-usable", [u.ok, u.state], [false, "changed-usable"]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 更新の期限: 開始前に期限が過ぎていれば、何も変更せず interrupted・unknown
    const f = createFixture();
    try {
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const head0 = git(f.clone, ["rev-parse", "HEAD"]).out;
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: Date.now() - 1 });
      eq("git 更新（期限切れ・開始前）: 何も変更せず interrupted: true・state は unknown", [u.ok, u.interrupted, u.state, git(f.clone, ["rev-parse", "HEAD"]).out === head0], [false, true, "unknown", true]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 更新の期限: 更新の git の呼び出しは、すべて同じ絶対時刻の期限を使う（戦略が期限を正しく渡す）
    const f = createFixture();
    try {
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const dl = deadlineIn();
      const seen = [];
      const rec = async (opts) => { seen.push(opts.deadline); return runBounded(opts); };
      const u = await makeGitStrategy(rec).update({ root: f.clone, plan: c.value.plan, deadline: dl });
      eq("git 更新の期限: 全ての git の呼び出しが同じ絶対時刻の期限を使う", [u.ok, seen.length > 0 && seen.every((d) => d === dl)], [true, true]);
    } finally {
      f.cleanup();
    }
  }

  {
    // 切り替え後の失敗の案内: 現在（切り替え先）と元（切り替え前）のブランチ・HEAD を取り違えず示す（両者が異なる fixture）
    const f = createFixture();
    try {
      f.advanceOrigin("b.txt");
      git(f.clone, ["fetch", "-q", "origin"]);
      git(f.clone, ["checkout", "-q", "--detach", f.firstCommit]);
      git(f.clone, ["branch", "-f", "main", "refs/remotes/origin/main"]);
      const A1 = git(f.clone, ["rev-parse", "refs/heads/main"]).out;
      f.advanceOrigin("a.txt");
      writeFileSync(join(f.clone, "a.txt"), "local\n");
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: deadlineIn(), entry: "nope.mjs" });
      const want = `現在のブランチ: main、HEAD: ${A1}。元のブランチ: （分離した HEAD）、元の HEAD: ${f.firstCommit}`;
      eq("git 切り替え後の失敗の案内: 現在と元の値が異なる fixture（前提確認）", A1 !== f.firstCommit, true);
      eq("git 切り替え後の失敗の案内: 現在（切り替え先）と元（切り替え前）の値を取り違えず示す", [u.ok, u.detail.includes(want), u.next.includes(`復旧: git -C ${f.clone} switch --detach ${f.firstCommit}`)], [false, true, true]);
    } finally {
      f.cleanup();
    }
  }
  {
    // 更新の最中に git が応答しない（merge で止まる）: 期限内に interrupted・unknown で返り、孫（sleep）が残らず、HEAD・参照・作業ツリーは変わらない
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const wrapDir = mkdtempSync(join(tmpdir(), "brw-fs-wrap-"));
    const oldPath = process.env.PATH;
    const f = createFixture();
    try {
      f.advanceOrigin();
      const c = await s.check({ root: f.clone, deadline: deadlineIn() });
      const before = snapshotState(f.clone);
      writeFileSync(join(wrapDir, "git"), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in merge|switch) exec sleep 31.25 ;; esac\ndone\nexec '${realGit}' "$@"\n`);
      chmodSync(join(wrapDir, "git"), 0o755);
      process.env.PATH = `${wrapDir}:${oldPath}`;
      const t0 = Date.now();
      const u = await s.update({ root: f.clone, plan: c.value.plan, deadline: Date.now() + 2000, entry: "nope.mjs" });
      const elapsed = Date.now() - t0;
      process.env.PATH = oldPath;
      const after = snapshotState(f.clone);
      const sleepLeft = await (async () => {
        for (let i = 0; i < 20; i++) {
          if (!spawnSync("ps", ["-eo", "args="], { encoding: "utf8" }).stdout.split("\n").some((l) => l.trim() === "sleep 31.25")) return false;
          await new Promise((r) => setTimeout(r, 100));
        }
        return true;
      })();
      eq("git 更新の最中に応答しない: 期限内に interrupted・unknown で返り、HEAD・参照・作業ツリーは変わらない", [u.ok, u.interrupted, u.state, elapsed >= 1500 && elapsed <= 2000 + SLACK_MS, JSON.stringify(after) === JSON.stringify(before)], [false, true, "unknown", true, true]);
      eq("git 更新の最中に応答しない: 孫（sleep）が残らない", sleepLeft, false);
    } finally {
      process.env.PATH = oldPath;
      f.cleanup();
      rmSync(wrapDir, { recursive: true, force: true });
    }
    eq("git 更新の最中に応答しない: 一時のラッパーを後片付けする", existsSync(wrapDir), false);
  }

  // ---- 5.1 Claude プラグインの戦略（導入の記録・実行元の導入の決定・最新の判定）----
  {
    const p = pluginSetup();
    try {
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: "a".repeat(40) }]));
      eq("claude-plugin matches: 導入の記録があるキャッシュの形なら true（id は claude-plugin）", [cp.id, cp.matches(p.installPath)], ["claude-plugin", true]);
      eq("claude-plugin matches: キャッシュの形でなければ false", cp.matches(p.base), false);
      rmSync(p.recordPath);
      eq("claude-plugin matches: 導入の記録が無ければ false", cp.matches(p.installPath), false);
    } finally {
      p.cleanup();
    }
  }
  {
    const f = createFixture();
    const p = pluginSetup();
    try {
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit }]));
      const latest = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 最新: 記録の gitCommitSha と取得先の先端が一致すれば fresh", [latest.ok, latest.value?.fresh, latest.value?.current, latest.value?.latest], [true, true, f.firstCommit, f.firstCommit]);
      const newSha = f.advanceOrigin("b.txt");
      const old = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 古い: 取得先の先端が進んでいれば fresh でなく、先端を latest にする", [old.ok, old.value?.fresh, old.value?.current, old.value?.latest], [true, false, f.firstCommit, newSha]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const p = pluginSetup();
    try {
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      p.markets({});
      const sha = "a".repeat(40);
      const cases = [
        ["version が 2 でない", JSON.stringify({ version: 1, plugins: {} })],
        ["JSON が壊れている", "{"],
        ["gitCommitSha が無い", JSON.stringify(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0" }]))],
        ["gitCommitSha の形式が違う", JSON.stringify(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: "xyz" }]))],
      ];
      for (const [name, text] of cases) {
        p.record(text);
        const r = await cp.check({ root: p.installPath, deadline: deadlineIn() });
        eq(`claude-plugin 形式違い（${name}）: invalid`, [r.ok, r.code], [false, "invalid"]);
      }
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha }]));
    } finally {
      p.cleanup();
    }
  }
  {
    const f = createFixture();
    const p = pluginSetup();
    try {
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
      p.record(recordOf([{ scope: "user", installPath: "/elsewhere/brw-test/1.0.0", version: "1.0.0", gitCommitSha: f.firstCommit }]));
      const none = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 候補 0 件（導入先が記録に無い）: invalid", [none.ok, none.code], [false, "invalid"]);
      const twoUser = [0, 1].map(() => ({ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit }));
      p.record(recordOf(twoUser));
      const two = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 候補が決まらない（ユーザー単位が 2 件）: invalid で、候補の scope を示す", [two.ok, two.code, (two.detail ?? "").includes("scope=user")], [false, "invalid", true]);
      const twoProject = [0, 1].map(() => ({ scope: "project", projectPath: f.clone, installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit }));
      p.record(recordOf(twoProject));
      const amb = await makeClaudePluginStrategy(runBounded, { cwd: f.clone }).check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 候補が決まらない（同じ導入先の単位が 2 件）: invalid", [amb.ok, amb.code], [false, "invalid"]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const f = createFixture();
    const p = pluginSetup();
    try {
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const sha = f.firstCommit;
      const rec = [{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha }];
      const cases = [
        ["scope が local", recordOf([{ scope: "local", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha }]), { "nekono-dev": { source: { source: "git", url: f.origin } } }],
        ["取得先に ref がある（git）", recordOf(rec), { "nekono-dev": { source: { source: "git", url: f.origin, ref: "main" } } }],
        ["取得先に ref がある（github）", recordOf(rec), { "nekono-dev": { source: { source: "github", repo: "nekono-dev/x", ref: "v1" } } }],
        ["取得先の種類が対象外", recordOf(rec), { "nekono-dev": { source: { source: "directory", path: "/x" } } }],
      ];
      for (const [name, record, markets] of cases) {
        p.record(record);
        p.markets(markets);
        const r = await cp.check({ root: p.installPath, deadline: deadlineIn() });
        eq(`claude-plugin 対象外（${name}）: unsupported`, [r.ok, r.code], [false, "unsupported"]);
      }
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const p = pluginSetup();
    try {
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: "a".repeat(40) }]));
      p.markets({ "nekono-dev": { source: { source: "git", url: join(p.base, "missing.git") } } });
      const off = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin オフライン（取得先に届かない）: unreachable", [off.ok, off.code], [false, "unreachable"]);
      const late = await cp.check({ root: p.installPath, deadline: Date.now() - 1 });
      eq("claude-plugin 期限切れ: timeout", [late.ok, late.code], [false, "timeout"]);
    } finally {
      p.cleanup();
    }
  }
  {
    const f = createFixture();
    const p = pluginSetup();
    try {
      p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
      p.record(recordOf([
        { scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit },
        { scope: "project", projectPath: f.clone, installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit },
      ]));
      const inRepo = await makeClaudePluginStrategy(runBounded, { cwd: f.clone }).check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 実行元の作業ツリーの導入を選ぶ（プロジェクト単位）", [inRepo.ok, inRepo.value?.plan?.scope, inRepo.value?.plan?.projectPath], [true, "project", f.clone]);
      const outside = await makeClaudePluginStrategy(runBounded, { cwd: p.base }).check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 実行元が導入先と一致しなければユーザー単位を選ぶ", [outside.ok, outside.value?.plan?.scope], [true, "user"]);
      const wt = join(f.root, "wt");
      git(f.clone, ["worktree", "add", "-q", wt, "-b", "wt-x"]);
      const linked = await makeClaudePluginStrategy(runBounded, { cwd: wt }).check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 本体の作業ツリーの導入を選ぶ（実行元が linked worktree のとき）", [linked.ok, linked.value?.plan?.scope, linked.value?.plan?.projectPath], [true, "project", f.clone]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const p = pluginSetup();
    try {
      const sha = "b".repeat(40);
      const calls = [];
      const fake = async (opts) => {
        if (opts.args.includes("ls-remote")) {
          calls.push(opts.args[opts.args.indexOf("ls-remote") + 1]);
          return { status: 0, stdout: `${sha}\tHEAD\n`, stderr: "", timedOut: false, signal: null, error: null, exited: true };
        }
        return { status: 1, stdout: "", stderr: "", timedOut: false, signal: null, error: null, exited: true };
      };
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha }]));
      p.markets({ "nekono-dev": { source: { source: "github", repo: "nekono-dev/branch-release-workflow" } } });
      const r = await makeClaudePluginStrategy(fake, { cwd: p.base }).check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 取得先（github 形式）: https://github.com/<repo>.git の先端を比べる（偽の実行・通信なし）", [r.ok, r.value?.fresh, calls], [true, true, ["https://github.com/nekono-dev/branch-release-workflow.git"]]);
    } finally {
      p.cleanup();
    }
  }

  {
    // 5.1 指摘: 決まった導入の必須項目（version・scope）の欠落・不明な値は invalid
    const f = createFixture();
    const p = pluginSetup();
    try {
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
      const sha = f.firstCommit;
      const cases = [
        ["version が無い", [{ scope: "user", installPath: p.installPath, gitCommitSha: sha }]],
        ["version が空", [{ scope: "user", installPath: p.installPath, version: "", gitCommitSha: sha }]],
        ["scope が無い（単一の候補）", [{ installPath: p.installPath, version: "1.0.0", gitCommitSha: sha }]],
        ["scope が不明な値（単一の候補）", [{ scope: "weird", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha }]],
      ];
      for (const [name, entries] of cases) {
        p.record(recordOf(entries));
        const r = await cp.check({ root: p.installPath, deadline: deadlineIn() });
        eq(`claude-plugin 必須項目（${name}）: invalid`, [r.ok, r.code], [false, "invalid"]);
      }
      p.record(recordOf([{ scope: "managed", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha }]));
      const mg = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 単一の managed: unsupported（対象外）", [mg.ok, mg.code], [false, "unsupported"]);
      p.record(recordOf([
        { scope: "local", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha },
        { scope: "managed", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha },
      ]));
      const mixed = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 候補が決まらない（local と managed が混在）: invalid で候補の scope を示す", [mixed.ok, mixed.code, (mixed.detail ?? "").includes("scope=local") && (mixed.detail ?? "").includes("scope=managed")], [false, "invalid", true]);
      p.record(recordOf([
        { scope: "local", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha },
        { scope: "project", projectPath: "/elsewhere/proj", installPath: p.installPath, version: "1.0.0", gitCommitSha: sha },
      ]));
      const lp = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 候補が決まらない（local と別の導入先の project）: invalid で projectPath を示す", [lp.ok, lp.code, (lp.detail ?? "").includes("projectPath=/elsewhere/proj")], [false, "invalid", true]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }

  // ---- 5.2 Claude プラグインの更新・入れ直し・状態の判定（偽の claude を PATH に置く）----
  const updEnv = () => {
    const f = createFixture();
    const p = pluginSetup();
    writeFileSync(join(p.installPath, "launch.mjs"), "");
    const newPath = join(p.base, "claude", "plugins", "cache", "nekono-dev", "brw-test", "1.0.1");
    mkdirSync(newPath, { recursive: true });
    writeFileSync(join(newPath, "launch.mjs"), "");
    p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
    return { f, p, newPath };
  };
  {
    const { f, p, newPath } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "project", projectPath: f.clone, installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      const latest = f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: f.clone });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const after = recordOf([{ scope: "project", projectPath: f.clone, installPath: newPath, version: "1.0.1", gitCommitSha: latest }]);
      const r = await withFakeClaude(p.recordPath, { update: { record: JSON.stringify(after) } }, async (d) => {
        const u = await cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" });
        return { u, calls: callsOf(d), cwd: cwdOf(d, "update") };
      });
      eq("claude-plugin 更新成功（プロジェクト単位）: 更新で最新になり、restartRoot は新しい installPath、導入先のディレクトリで実行", [r.u.ok, r.u.restartRoot, r.calls, r.cwd], [true, newPath, ["marketplace", "update"], realpathSync(f.clone)]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const { f, p, newPath } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      const latest = f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, {
        update: {},
        uninstall: { record: JSON.stringify(recordOf([])) },
        install: { record: JSON.stringify(recordOf([{ scope: "user", installPath: newPath, version: "1.0.1", gitCommitSha: latest }])) },
      }, async (d) => {
        const u = await cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" });
        return { u, calls: callsOf(d), cwd: cwdOf(d, "install") };
      });
      eq("claude-plugin 入れ直しで成功（同じ版で更新が効かない・ユーザー単位）: 入れ直しで最新、restartRoot は新しい installPath、記録のあるディレクトリで実行", [r.u.ok, r.u.restartRoot, r.calls, r.cwd], [true, newPath, ["marketplace", "update", "uninstall", "install"], realpathSync(join(p.base, "claude", "plugins"))]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, {
        update: {},
        uninstall: { record: JSON.stringify(recordOf([])) },
        install: { record: JSON.stringify(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }])) },
      }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" }));
      eq("claude-plugin 入れ直しでも不一致: not-effective・state は changed-usable（入れ直しの開始後は unchanged と言わない）", [r.ok, r.code, r.state], [false, "not-effective", "changed-usable"]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, {
        update: {},
        uninstall: { record: JSON.stringify(recordOf([])) },
        install: { exit: 1 },
      }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" }));
      const want = `復旧: cd ${realpathSync(join(p.base, "claude", "plugins"))} && CLAUDE_CONFIG_DIR=${realpathSync(join(p.base, "claude"))} claude plugin install brw-test@nekono-dev --scope user`;
      eq("claude-plugin 入れ直しの途中失敗（install）: state は unusable、復旧の install を実行場所つきで示す", [r.ok, r.code, r.state, r.next.includes(want)], [false, "failed", "unusable", true]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([
        { scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha },
        { scope: "project", projectPath: f.clone, installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha },
      ]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, { update: {} }, async (d) => {
        const u = await cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" });
        return { u, calls: callsOf(d) };
      });
      eq("claude-plugin 共有のキャッシュ: 入れ直さず not-effective で中止、共有している導入を示す（state は unchanged）", [r.u.ok, r.u.code, r.u.state, r.calls, r.u.next.some((n) => n.includes("scope=project") && n.includes(f.clone))], [false, "not-effective", "unchanged", ["marketplace", "update"], true]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const u = await withFakeClaude(p.recordPath, { update: {} }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: Date.now() - 1, entry: "launch.mjs" }));
      eq("claude-plugin 期限切れ（更新の最中）: interrupted・state は unknown", [u.ok, u.interrupted, u.state], [false, true, "unknown"]);
      eq("claude-plugin 期限切れ: unknown でも復旧の install を実行場所つきで示す", u.next.includes(`復旧: cd ${realpathSync(join(p.base, "claude", "plugins"))} && CLAUDE_CONFIG_DIR=${realpathSync(join(p.base, "claude"))} claude plugin install brw-test@nekono-dev --scope user`), true);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }

  {
    // 5.2 指摘 1: 継承した CLAUDE_CONFIG_DIR が別の場所でも、4 つの呼び出しは判定対象の設定ディレクトリを受け取る
    const { f, p, newPath } = updEnv();
    const savedCfg = process.env.CLAUDE_CONFIG_DIR;
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      const latest = f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, {
        update: {},
        uninstall: { record: JSON.stringify(recordOf([])) },
        install: { record: JSON.stringify(recordOf([{ scope: "user", installPath: newPath, version: "1.0.1", gitCommitSha: latest }])) },
      }, async (d) => {
        process.env.CLAUDE_CONFIG_DIR = join(p.base, "other-config");
        const u = await cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" });
        return { u, envs: ["marketplace", "update", "uninstall", "install"].map((k) => readFileSync(join(d, `env-${k}.log`), "utf8").trim()) };
      });
      const cfg = realpathSync(join(p.base, "claude"));
      eq("claude-plugin 設定ディレクトリ: 継承した CLAUDE_CONFIG_DIR が別でも、4 つの呼び出しは判定対象の設定ディレクトリを受け取る", [r.u.ok, r.envs], [true, [cfg, cfg, cfg, cfg]]);
    } finally {
      if (savedCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = savedCfg;
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 5.2 指摘 2: 更新後の記録で、選んだ導入の現在の installPath を他の導入が共有していれば、入れ直さず共有一覧つきで中止
    const { f, p, newPath } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([
        { scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha },
        { scope: "project", projectPath: f.clone, installPath: newPath, version: "1.0.1", gitCommitSha: oldSha },
      ]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const moved = recordOf([
        { scope: "user", installPath: newPath, version: "1.0.1", gitCommitSha: oldSha },
        { scope: "project", projectPath: f.clone, installPath: newPath, version: "1.0.1", gitCommitSha: oldSha },
      ]);
      const r = await withFakeClaude(p.recordPath, { update: { record: JSON.stringify(moved) } }, async (d) => {
        const u = await cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" });
        return { u, calls: callsOf(d) };
      });
      eq("claude-plugin 更新後に新しいパスを共有（更新の後の記録で数える）: 入れ直さず not-effective、共有の導入を示す", [r.u.ok, r.u.code, r.u.state, r.calls, r.u.next.some((n) => n.includes("scope=project") && n.includes(f.clone))], [false, "not-effective", "changed-usable", ["marketplace", "update"], true]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  if (process.getuid?.() === 0) {
    console.log("SKIP claude-plugin 指紋が読めない（失敗後）: root は権限を無視して読めるため、読み取り失敗を作れず省略（この試験は実行していない）");
  } else {
  {
    // 5.2 指摘 3: 失敗後の指紋が読めない（導入先の一部が読めない）ときは、入れ直しの前でも unknown
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      mkdirSync(join(p.installPath, "locked"));
      writeFileSync(join(p.installPath, "locked", "x.txt"), "x\n");
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      let r;
      process.env.FAKE_CLAUDE_CHMOD = join(p.installPath, "locked");
      try {
        r = await withFakeClaude(p.recordPath, { marketplace: { exit: 1 } }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" }));
      } finally {
        delete process.env.FAKE_CLAUDE_CHMOD;
        chmodSync(join(p.installPath, "locked"), 0o755);
      }
      eq("claude-plugin 指紋が読めない（失敗後）: 比べられないので unknown", [r.ok, r.state], [false, "unknown"]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  }
  {
    // 5.2 指摘 4: 読み直しに失敗した（unknown）ときも、復旧の install を実行場所つきで示す
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, { marketplace: { record: "{" } }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" }));
      const want = `復旧: cd ${realpathSync(join(p.base, "claude", "plugins"))} && CLAUDE_CONFIG_DIR=${realpathSync(join(p.base, "claude"))} claude plugin install brw-test@nekono-dev --scope user`;
      eq("claude-plugin 記録の読み直し失敗: unknown で、復旧の install を実行場所つきで示す", [r.ok, r.state, r.next.includes(want)], [false, "unknown", true]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 5.2 指摘 4（引用）: 空白を含む projectPath でも、復旧の install をシェルで実行できるように引用する
    const f = createFixture();
    const p = pluginSetup();
    try {
      const dir = join(p.base, "my proj");
      mkdirSync(dir);
      git(dir, ["init", "-q"]);
      p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "project", projectPath: dir, installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: dir });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, {
        update: {},
        uninstall: { record: JSON.stringify(recordOf([])) },
        install: { exit: 1 },
      }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" }));
      const want = `復旧: cd '${dir}' && CLAUDE_CONFIG_DIR=${realpathSync(join(p.base, "claude"))} claude plugin install brw-test@nekono-dev --scope project`;
      eq("claude-plugin 引用: 空白を含む projectPath は単一引用符で囲んで示す", [r.ok, r.state, r.next.includes(want)], [false, "unusable", true]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }

  // ---- 5.3 プラグイン戦略の試験（不足分の補完）----
  {
    // プロジェクト単位の入れ直し（install）が導入先のプロジェクトのディレクトリで実行される
    const { f, p, newPath } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "project", projectPath: f.clone, installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      const latest = f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: f.clone });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, {
        update: {},
        uninstall: { record: JSON.stringify(recordOf([])) },
        install: { record: JSON.stringify(recordOf([{ scope: "project", projectPath: f.clone, installPath: newPath, version: "1.0.1", gitCommitSha: latest }])) },
      }, async (d) => {
        const u = await cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" });
        return { u, calls: callsOf(d), cwd: cwdOf(d, "install") };
      });
      eq("claude-plugin 入れ直し（プロジェクト単位）: 導入先のプロジェクトのディレクトリで実行される", [r.u.ok, r.calls, r.cwd], [true, ["marketplace", "update", "uninstall", "install"], realpathSync(f.clone)]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 優先順（3 段階が同時にある）: 実行元の作業ツリーの最上位・本体の作業ツリー・ユーザー単位の候補が全てあるとき、実行元の最上位が勝つ（本体を先に見ると失敗する）
    const f = createFixture();
    const p = pluginSetup();
    try {
      const wt = join(f.root, "wt-top");
      git(f.clone, ["worktree", "add", "-q", wt, "-b", "wt-top"]);
      p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
      p.record(recordOf([
        { scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit },
        { scope: "project", projectPath: f.clone, installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit },
        { scope: "project", projectPath: wt, installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit },
      ]));
      const r = await makeClaudePluginStrategy(runBounded, { cwd: wt }).check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 優先順（最上位・本体・ユーザー単位が同時）: 実行元の作業ツリーの最上位の導入が勝つ", [r.ok, r.value?.plan?.scope, r.value?.plan?.projectPath], [true, "project", wt]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 共有キャッシュの候補が複数: 実行元の本体の作業ツリーの導入が、ユーザー単位より優先される（linked worktree から実行）
    const f = createFixture();
    const p = pluginSetup();
    try {
      const wt = join(f.root, "wt-prio");
      git(f.clone, ["worktree", "add", "-q", wt, "-b", "wt-prio"]);
      p.markets({ "nekono-dev": { source: { source: "git", url: f.origin } } });
      p.record(recordOf([
        { scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit },
        { scope: "project", projectPath: f.clone, installPath: p.installPath, version: "1.0.0", gitCommitSha: f.firstCommit },
      ]));
      const r = await makeClaudePluginStrategy(runBounded, { cwd: wt }).check({ root: p.installPath, deadline: deadlineIn() });
      eq("claude-plugin 共有キャッシュの優先順: 本体の作業ツリーの導入をユーザー単位より優先して選ぶ", [r.ok, r.value?.plan?.scope, r.value?.plan?.projectPath], [true, "project", f.clone]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 入れ直しの途中失敗で導入の記録が残る（uninstall は成功しても記録は残った・install が失敗）: 更新前から変わったので changed-usable
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const r = await withFakeClaude(p.recordPath, { update: {}, uninstall: {}, install: { exit: 1 } }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" }));
      eq("claude-plugin 途中失敗（記録が残る）: changed-usable（記録が残っていれば、起動の手がかりがあるので復旧の install は示さない）", [r.ok, r.code, r.state, r.next.some((n) => n.startsWith("復旧"))], [false, "failed", "changed-usable", false]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 導入先ディレクトリの指紋が更新前と異なるとき（記録は同じ・入れ直しはしていない）は「更新前のまま」と言わない
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      process.env.FAKE_CLAUDE_TOUCH = p.installPath;
      let r;
      try {
        r = await withFakeClaude(p.recordPath, { marketplace: { exit: 1 } }, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: deadlineIn(), entry: "launch.mjs" }));
      } finally {
        delete process.env.FAKE_CLAUDE_TOUCH;
      }
      eq("claude-plugin 指紋が変わった（記録は同じ）: unchanged とせず changed-usable", [r.ok, r.state], [false, "changed-usable"]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 応答しない取得先: check は期限内に timeout で返り、git の子プロセスが残らない
    const srv = await startSilentServer();
    const p = pluginSetup();
    const url = `http://127.0.0.1:${srv.port}/brw-test.git`;
    const gitArgs = `git -c core.hooksPath=/dev/null ls-remote ${url} HEAD`;
    const gitBefore = pidsAll(gitArgs);
    let r;
    let elapsed;
    let gitLeft = [];
    try {
      p.markets({ "nekono-dev": { source: { source: "git", url } } });
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: "a".repeat(40) }]));
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const t0 = Date.now();
      r = await cp.check({ root: p.installPath, deadline: Date.now() + 2000 });
      elapsed = Date.now() - t0;
      gitLeft = await waitNewPids(gitArgs, gitBefore);
    } finally {
      killNew(gitArgs, gitBefore); // 試験が起動した git の子だけを終了させる（残っていた場合の後始末）
      p.cleanup();
      await srv.close();
    }
    eq("claude-plugin 応答しない取得先: 期限内に timeout で返る（経過時間が期限の近く・上限内）", [r.ok, r.code, elapsed >= 1500 && elapsed <= 2000 + SLACK_MS], [false, "timeout", true]);
    eq("claude-plugin 応答しない取得先: git の子プロセスが残らない", gitLeft.length, 0);
  }
  {
    // 応答しない claude: update は期限内に interrupted・unknown で返り、claude の子（sleep）が残らない
    const { f, p } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      f.advanceOrigin("b.txt");
      const cp = makeClaudePluginStrategy(runBounded, { cwd: p.base });
      const pr = await cp.check({ root: p.installPath, deadline: deadlineIn() });
      const sleepArgs = "sleep 31.25";
      const sleepBefore = pidsAll(sleepArgs);
      process.env.FAKE_CLAUDE_HANG = "marketplace";
      let u;
      let elapsed;
      let sleepLeft = [];
      try {
        const t0 = Date.now();
        u = await withFakeClaude(p.recordPath, {}, async () => cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: Date.now() + 2000, entry: "launch.mjs" }));
        elapsed = Date.now() - t0;
        sleepLeft = await waitNewPids(sleepArgs, sleepBefore);
      } finally {
        delete process.env.FAKE_CLAUDE_HANG;
        killNew(sleepArgs, sleepBefore); // 試験が起動した sleep だけを終了させる（残っていた場合の後始末）
      }
      eq("claude-plugin 応答しない claude: 期限内に interrupted・unknown で返る（経過時間が期限の近く・上限内）", [u.ok, u.interrupted, u.state, elapsed >= 1500 && elapsed <= 2000 + SLACK_MS], [false, true, "unknown", true]);
      eq("claude-plugin 応答しない claude: 子の sleep が残らない", sleepLeft.length, 0);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }
  {
    // 期限の引き渡し: check と update の全ての外部呼び出しが、同じ絶対時刻の期限を使う
    const { f, p, newPath } = updEnv();
    try {
      const oldSha = f.firstCommit;
      p.record(recordOf([{ scope: "user", installPath: p.installPath, version: "1.0.0", gitCommitSha: oldSha }]));
      const latest = f.advanceOrigin("b.txt");
      const seen = [];
      const rec = async (o) => { seen.push(o.deadline); return runBounded(o); };
      const cp = makeClaudePluginStrategy(rec, { cwd: p.base });
      const dl = deadlineIn();
      await cp.check({ root: p.installPath, deadline: dl });
      const checkSeen = seen.splice(0);
      const r = await withFakeClaude(p.recordPath, {
        update: {},
        uninstall: { record: JSON.stringify(recordOf([])) },
        install: { record: JSON.stringify(recordOf([{ scope: "user", installPath: newPath, version: "1.0.1", gitCommitSha: latest }])) },
      }, async () => {
        const pr = await cp.check({ root: p.installPath, deadline: dl });
        seen.splice(0);
        await cp.update({ root: p.installPath, latest: pr.value.latest, plan: pr.value.plan, deadline: dl, entry: "launch.mjs" });
        return seen.splice(0);
      });
      eq("claude-plugin 期限の引き渡し: check と update の全ての外部呼び出しが同じ絶対時刻の期限を使う", [checkSeen.length > 0 && checkSeen.every((d) => d === dl), r.length > 0 && r.every((d) => d === dl)], [true, true]);
    } finally {
      p.cleanup();
      f.cleanup();
    }
  }

  // 共通の期限: 複数の git の呼び出しは、絶対時刻の期限を共有する（合計が上限を超えない）
  {
    const f = createFixture();
    try {
      const deadline = Date.now() + 15000;
      const seen = [];
      const run = async (opts) => { seen.push(opts.deadline); return runBounded(opts); };
      await makeGitStrategy(run).check({ root: f.clone, deadline });
      eq("git 期限: 全ての git の呼び出しが同じ絶対時刻の期限を使う", seen.length > 0 && seen.every((d) => d === deadline), true);
    } finally {
      f.cleanup();
    }
  }

};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runFreshStartStrategiesChecks(eq);
  console.log(failed ? `${failed} 件失敗` : "すべて成功");
  process.exitCode = failed ? 1 : 0;
}
