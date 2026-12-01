// `brw pr` を公開の唯一の入口にする（brw-core-slim 5.4・要件 4.3）の試験。selftest.mjs から呼ばれる。
// `pr --template`（雛形）・`pr --dry-run`（計画の保存と表示）・`pr --confirmed`（保存した計画だけを使う承認）の契約を、
// 偽の GitHub 接続と一時リポジトリ（本体・worktree・bare の遠隔）で確かめる。遠隔への書き込みは fake の応答の数と遠隔の ref で見る。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWork } from "../scripts/publish-cli.mjs";
import { bodyPathOf } from "../scripts/pr-template.mjs";
import * as publish from "../scripts/publish.mjs";
import { brwEntry } from "./support/brw-entry.mjs";
import { gitOut } from "./support/git-fixture.mjs";
import { ARGS, DONE, VERIFY, branchExists, remoteHas, run, setup, setupBase } from "./pr-flow.mjs";

// 試験用 ssh 代わり（pr-flow の試験と同じ。対象の GitHub パスを BRW_TEST_BARE へ置き換える）
const FAKE_SSH = `#!/bin/sh
cmd=$(printf '%s' "$2" | sed "s#acme/app.git#$BRW_TEST_BARE#")
exec sh -c "$cmd"
`;

// 作業の ID を 1 つ取り出す（work start・ready の出力）。失敗時は null
const quiet = () => ({ out: [], err: [] });
async function startAndReady(t, completion = DONE) {
  const io = quiet();
  const s = await runWork(["start"], { cwd: t.wt, session: () => t.session, io: { out: (x) => io.out.push(String(x)), err: (x) => io.err.push(String(x)) } });
  if (s !== 0) return null;
  const id = io.out[io.out.length - 1]?.trim();
  const r = await runWork(["ready", "--work", id, "--completion", completion, "--verification", VERIFY], { cwd: t.wt, session: () => t.session, io: { out: () => {}, err: () => {} } });
  return r === 0 ? id : null;
}

// 承認の 3 行の案内（[branch-release-workflow] / 次に実行: / 理由: ）が、出力の末尾にまとまっているか
const endsWithGuidance = (text) => {
  const lines = text.trimEnd().split("\n");
  const tail = lines.slice(-3);
  return tail.length === 3 && tail[0].startsWith("[branch-release-workflow] ") && tail[1].startsWith("次に実行: ") && tail[2].startsWith("理由: ");
};

// 副作用の観測点（状態ファイル・遠隔の ref・書き込み数・ブランチ・worktree）。非端末の --confirmed の前後で同じであることを見る
const snap = (t, dir) => {
  const file = publish.stateFileOf(dir);
  return {
    state: file && existsSync(file) ? readFileSync(file, "utf8") : null,
    remote: gitOut(t.dir, "ls-remote", "origin"),
    writes: t.fake.writeCount,
    branch: branchExists(t),
    worktree: t.wt ? existsSync(t.wt) : null,
  };
};

export const runPrEntryChecks = async (eq) => {
  const sshDir = mkdtempSync(join(tmpdir(), "brw-ssh-entry-"));
  const sshPath = join(sshDir, "fake-ssh.sh");
  writeFileSync(sshPath, FAKE_SSH, { mode: 0o755 });
  const saved = { cmd: process.env.GIT_SSH_COMMAND, variant: process.env.GIT_SSH_VARIANT, bare: process.env.BRW_TEST_BARE };
  process.env.GIT_SSH_COMMAND = sshPath;
  process.env.GIT_SSH_VARIANT = "simple";
  try {
    // ---- pr --template は雛形を本文置き場に書き出し、本文のパスと記入指示を出す ----
    {
      const t = setup({ body: null });
      const a = await run(t, ["--template"]);
      const written = existsSync(bodyPathOf(t.dir, "dev/foo"));
      rmSync(bodyPathOf(t.dir, "dev/foo"), { force: true });
      eq("brw-core-slim/4.3 pr --template は雛形を本文置き場に書き出し、本文のパスを出す", [a.code, written, a.out.includes(bodyPathOf(t.dir, "dev/foo"))], [0, true, true]);
      eq("brw-core-slim/4.3 pr --template は push・PR を行わない", [t.fake.writeCount, remoteHas(t)], [0, false]);
      t.cleanup();
    }

    // ---- pr --template に他の引数を付けると使い方の誤り（終了コード 2） ----
    {
      const t = setup({ body: null });
      const x = await run(t, ["--template", "--dry-run"]);
      eq("brw-core-slim/4.3 pr --template に他の引数を付けると使い方の誤り（終了コード 2、書き込み 0）", [x.code, t.fake.writeCount], [2, 0]);
      t.cleanup();
    }

    // ---- pr --dry-run: 計画を保存して表示し、push も PR も行わない。再実行しても重複しない ----
    {
      const t = setup();
      const id = await startAndReady(t);
      eq("brw-core-slim/4.3 試験の前提: 作業を開始し、完了を申告できる", id !== null, true);
      const d1 = await run(t, ["--dry-run"]);
      const plan1 = publish.currentPlan(t.wt, id).plan?.planId;
      eq("brw-core-slim/4.3 pr --dry-run は計画 ID と計画を表示し、3 行の案内で止まる（終了コード 0）", [d1.code, d1.out.includes("計画 ID: "), endsWithGuidance(d1.out), d1.out.includes(`pr --confirmed --work ${id}`)], [0, true, true, true]);
      eq("brw-core-slim/4.3 pr --dry-run は push・PR を行わず、ブランチも遠隔も変えない", [t.fake.writeCount, remoteHas(t), branchExists(t), existsSync(t.wt), typeof plan1], [0, false, true, true, "string"]);
      const d2 = await run(t, ["--dry-run"]);
      const plan2 = publish.currentPlan(t.wt, id).plan?.planId;
      eq("brw-core-slim/4.3 同じ引数で pr --dry-run を再実行しても、作業は 1 件のままで、書き込みは 0", [d2.code, Object.keys(publish.load(publish.stateFileOf(t.wt)).state.works).length, t.fake.writeCount, typeof plan2], [0, 1, 0, "string"]);
      t.cleanup();
    }

    // ---- pr --dry-run は作業が無いとき、書き込みをせずに止まる ----
    {
      const t = setup();
      const x = await run(t, ["--dry-run"]);
      // brw-core-slim 8.2: 作業が 0 件のときは brw resume の 1 件を示す（旧: brw work start）
      eq("brw-core-slim/4.3 作業が無いときの pr --dry-run は、計画を作らず止まり、書き込みは 0", [x.code, x.err.includes("brw resume"), t.fake.writeCount, remoteHas(t)], [1, true, 0, false]);
      t.cleanup();
    }

    // ---- pr --confirmed: 保存した計画だけを使い、利用者の端末（TTY）でだけ実行する ----
    {
      const t = setup();
      await startAndReady(t);
      // brw-core-slim 8.2: 計画の題名は承認と同じ値にする（題名なしの計画に後から題名を渡すと差として止まる）
      await run(t, ["--dry-run", "--title", "変更の要約"]);
      const notTty = await run(t, ["--confirmed", "--title", "変更の要約"]);
      eq("brw-core-slim/4.3 pr --confirmed は端末の外（エージェント）では push・PR を行わず、終了コード 1", [notTty.code, t.fake.writeCount, remoteHas(t)], [1, 0, false]);
      const tty = await run(t, ["--confirmed", "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/4.3 pr --confirmed は保存した計画どおりに push と PR を行う（終了コード 0）", [tty.code, t.fake.writeCount, remoteHas(t)], [0, 1, true]);
      t.cleanup();
    }

    // ---- pr --confirmed は、計画の後に HEAD が変わっていたら、実行せず止まる（照合が一致しない） ----
    {
      const t = setup();
      await startAndReady(t);
      await run(t, ["--dry-run", "--title", "変更の要約"]);
      writeFileSync(join(t.wt, "g.txt"), "計画の後の変更\n");
      gitOut(t.wt, "add", "g.txt");
      gitOut(t.wt, "commit", "-q", "-m", "計画の後の commit");
      const x = await run(t, ["--confirmed", "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/4.3 計画の後に HEAD が変わった --confirmed は、push・PR を行わず止まる（照合の不一致）", [x.code, t.fake.writeCount, remoteHas(t)], [1, 0, false]);
      t.cleanup();
    }

    // ---- pr --confirmed は有効な計画が無いとき、実行せず pr --dry-run を 1 件案内する ----
    {
      const t = setup();
      const x = await run(t, ["--confirmed", "--title", "変更の要約"], { tty: true });
      // 作業が 0 件なので、作業 ID を選ばず brw resume の 1 件を示す（8.2。計画が無い作業の案内は別の試験で確かめる）
      eq("brw-core-slim/4.3 有効な計画が無い pr --confirmed は、書き込みなしで止まり、案内を示す（作業 0 件のときは brw resume）", [x.code, x.err.includes("resume"), t.fake.writeCount, remoteHas(t)], [1, true, 0, false]);
      t.cleanup();
    }

    // ---- 非端末の --confirmed は、公開済みの作業でも副作用（片付け）より前に止まる ----
    {
      const t = setup({ config: { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", afterPublish: { cleanup: false } } });
      await startAndReady(t);
      await run(t, ["--dry-run", "--title", "変更の要約"]);
      const pub = await run(t, ["--confirmed", "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/4.3 試験の前提: 端末での --confirmed で公開済みの作業を作る", [pub.code, t.fake.writeCount], [0, 1]);
      const before = snap(t, t.wt);
      const x = await run(t, ["--confirmed", "--title", "変更の要約"]);
      eq("brw-core-slim/4.3 公開済みの作業への非端末の --confirmed は、片付け・書き込みを行わず終了コード 1 で止まる", [x.code, x.err.includes("端末"), snap(t, t.wt)], [1, true, before]);
      t.cleanup();
    }

    // ---- 公開済みの作業への --confirmed の再実行（--work なし）は、計画の選択で止まらず、PR を増やさず既存の PR の URL を報告する（8.4） ----
    {
      const t = setup({ config: { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop", afterPublish: { cleanup: false } } });
      const id = await startAndReady(t);
      await run(t, ["--dry-run", "--title", "変更の要約"]);
      const pub = await run(t, ["--confirmed", "--title", "変更の要約"], { tty: true });
      const url = publish.readWork(t.wt, id).work.results?.pr?.url ?? null;
      const writesBefore = t.fake.writeCount;
      const remoteBefore = gitOut(t.dir, "ls-remote", "origin");
      const again = await run(t, ["--confirmed", "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim 8.4 試験の前提: 端末での --confirmed で公開し、PR の URL を記録する", [pub.code, writesBefore, typeof url], [0, 1, "string"]);
      eq("brw-core-slim 8.4 公開済みの作業への同じ --confirmed の再実行は、終了コード 0 で既存の PR の URL を報告する", [again.code, `${again.out}${again.err}`.includes(url)], [0, true]);
      eq("brw-core-slim 8.4 再実行で PR・push を増やさず（書き込みは増えず、遠隔の ref も変わらない）", [t.fake.writeCount, gitOut(t.dir, "ls-remote", "origin") === remoteBefore], [writesBefore, true]);
      t.cleanup();
    }

    // ---- 非端末の --confirmed は、分岐元の経路でも PR を作らず、何も変えない ----
    {
      const p = setupBase();
      const before = snap(p, p.dir);
      const x = await run(p, ["--title", "t", "--confirmed"], { cwd: p.dir });
      eq("brw-core-slim/4.3 分岐元の非端末の --confirmed は、PR・push・状態の変更を行わず終了コード 1 で止まる", [x.code, x.err.includes("端末"), p.fake.writeCount, snap(p, p.dir)], [1, true, 0, before]);
      p.cleanup();
    }

    // ---- 非端末の --confirmed は、開発ブランチの経路でも計画の作成・push・PR を行わない ----
    {
      const t = setup();
      await startAndReady(t);
      await run(t, ["--dry-run", "--title", "変更の要約"]);
      const before = snap(t, t.wt);
      const x = await run(t, ["--confirmed", "--title", "変更の要約"]);
      eq("brw-core-slim/4.3 開発ブランチの非端末の --confirmed は、計画・push・PR を行わず終了コード 1 で止まる", [x.code, x.err.includes("端末"), snap(t, t.wt)], [1, true, before]);
      t.cleanup();
    }

    // ---- --dry-run と --confirmed を同時に付けると使い方の誤り ----
    {
      const t = setup();
      const x = await run(t, ["--dry-run", "--confirmed"], { tty: true });
      eq("brw-core-slim/4.3 --dry-run と --confirmed は同時に使えず、使い方の誤り（終了コード 2、書き込み 0）", [x.code, t.fake.writeCount], [2, 0]);
      t.cleanup();
    }
    // ---- 削除したコマンド（brw-core-slim 5.1）は終了コード 2 と、代わりの 1 件を 1 行で示す（書き込みはしない） ----
    const REMOVED_CASES = [
      [["pr-template"], "brw pr --template"],
      [["publish", "--work", "x", "--plan", "p"], "brw pr --confirmed"],
      [["pause", "--work", "x", "--reason", "r"], "brw work pause"],
      [["work", "plan", "--work", "x"], "brw pr --dry-run"],
      [["hook"], "brw setup"],
      [["merge", "dev/x"], "git merge"],
    ];
    // 未知のコマンド名（継承プロパティを含む）は、削除案内にも一覧にも一致させず、終了コード 2 と 9 件の一覧を示す
    for (const name of ["bogus", "toString", "constructor", "__proto__", "hasOwnProperty"]) {
      const x = spawnSync(process.execPath, [brwEntry(), name], { cwd: tmpdir(), encoding: "utf8", env: { ...process.env, BRW_NO_GH: "1" } });
      eq(`brw-core-slim/5.1 未知のコマンド（${name}）は終了コード 2 と 9 件の一覧を示す`, [x.status, x.stderr.includes("guard / create / finish / resume / pr / check / setup / work / pr-merge"), x.stdout], [2, true, ""]);
    }
    for (const [args, hint] of REMOVED_CASES) {
      const x = spawnSync(process.execPath, [brwEntry(), ...args], { cwd: tmpdir(), encoding: "utf8", env: { ...process.env, BRW_NO_GH: "1" } });
      const lines = x.stderr.split("\n").filter((l) => l !== "");
      eq(`brw-core-slim/5.1 削除したコマンド（${args.join(" ")}）は終了コード 2 と代わりの 1 件を 1 行で示す`, [x.status, lines.length, lines[0]?.includes(hint) === true, x.stdout], [2, 1, true, ""]);
    }
  } finally {
    for (const [k, v] of [["GIT_SSH_COMMAND", saved.cmd], ["GIT_SSH_VARIANT", saved.variant], ["BRW_TEST_BARE", saved.bare]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(sshDir, { recursive: true, force: true });
  }
};
