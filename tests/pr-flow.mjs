// `brw pr`（pr-flow）の統合試験。selftest.mjs から呼ばれる。偽の GitHub 接続と、実際の一時リポジトリ（本体・worktree・bare の遠隔）で確かめる。
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createGitHubSession } from "../scripts/github-client.mjs";
import { BRW_RUN } from "../scripts/brw-cmd.mjs";
import { runPr } from "../scripts/pr-flow.mjs";
import { runWork } from "../scripts/publish-cli.mjs";
import { bodyPathOf, UNFILLED_MARK } from "../scripts/pr-template.mjs";
import * as publish from "../scripts/publish.mjs";
import { RESUME_LINE_HEAD, readRecords } from "../scripts/resume-record.mjs";
import * as resumeRecordMod from "../scripts/resume-record.mjs";
import { createFakeGitHub } from "./support/fake-github.mjs";
import { gitOut, mkRepoWithRemote, mkWorktree } from "./support/git-fixture.mjs";

const CONFIG = { workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "develop" };
// このリポジトリの scripts/（CLI の複製を作業場所・本体へ置くときの元）
const REPO_SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const GH_SSH = "git@github.com:acme/app.git";
const FAKE_SSH = `#!/bin/sh
cmd=$(printf '%s' "$2" | sed "s#acme/app.git#$BRW_TEST_BARE#")
if [ -n "$BRW_TEST_SSH_LOG" ] && printf '%s' "$2" | grep -q 'git-receive-pack'; then printf 'push\n' >> "$BRW_TEST_SSH_LOG"; fi
exec sh -c "$cmd"
`;
export const DONE = "依頼の完了条件を満たした";
export const VERIFY = "npm test が成功";
export const ARGS = ["--title", "変更の要約", "--completion", DONE, "--verification", VERIFY];

const PR = (head) => ({
  number: 7, html_url: "https://github.com/acme/app/pull/7", state: "open", draft: false,
  base: { ref: "main", repo: { id: 4242, full_name: "acme/app" } },
  head: { ref: "dev/foo", sha: head, repo: { id: 4242, full_name: "acme/app" } },
});

// repo（本体は main）と、push 済みの作業ブランチ dev/foo の worktree を作る。PR の応答の head は、その時点の worktree の HEAD になる
export function setup({ config = CONFIG, body = "## 概要\n\n書き終えた本文\n", mutate, beforeTransport } = {}) {
  const r = mkRepoWithRemote({ branch: "main", config });
  gitOut(r.dir, "remote", "set-url", "origin", GH_SSH);
  process.env.BRW_TEST_BARE = r.remote;
  const wt = mkWorktree(r.dir, "dev/foo");
  gitOut(wt, "config", "branch.dev/foo.brwBase", "main");
  writeFileSync(join(wt, "f.txt"), "f\n");
  gitOut(wt, "add", "f.txt");
  gitOut(wt, "commit", "-q", "-m", "作業");
  const bodyPath = bodyPathOf(r.dir, "dev/foo");
  if (body !== null) { require_mkdir(bodyPath); writeFileSync(bodyPath, body); }
  const routes = {
    "GET /repos/acme/app": { status: 200, body: { id: 4242, full_name: "acme/app" } },
    "GET /repos/acme/app/pulls?state=open&head=acme:dev/foo&per_page=100": { status: 200, body: [] },
    "GET /repos/acme/app/pulls?state=open&head=acme:dev/foo&base=main&per_page=100": { status: 200, body: [] },
    // 応答の head は、書き込みの時点の worktree の HEAD（別コミットが加わった後の値）にする
    "POST /repos/acme/app/pulls": { status: 201, get body() { return PR(gitOut(wt, "rev-parse", "HEAD")); } },
  };
  const fake = createFakeGitHub({ routes });
  const transport = async ({ method, path, body: b, host }) => {
    await beforeTransport?.({ method, path });
    const before = fake.applied.length;
    try { return await fake.request(method, path, b, { host }); } finally { if (mutate && fake.applied.length > before) mutate({ wt, dir: r.dir }); }
  };
  const session = createGitHubSession({ host: "github.com", token: "test-token-flow", transport });
  return { ...r, wt, bodyPath, fake, session };
}
import { mkdirSync } from "node:fs";
function require_mkdir(p) { mkdirSync(dirname(p), { recursive: true }); }

// 分岐元 develop の試験（brw-pr-handoff 7.4）。main の先に develop（d1）を作り、origin へ push 済みにする。本体は develop のチェックアウト。
const BASE_BODY = "分岐元からの本文\n";
const BASE_PR = (head) => ({
  number: 7, html_url: "https://github.com/acme/app/pull/7", state: "open", draft: false,
  base: { ref: "main", repo: { id: 4242, full_name: "acme/app" } },
  head: { ref: "develop", sha: head, repo: { id: 4242, full_name: "acme/app" } },
});
export function setupBase() {
  const r = mkRepoWithRemote({ branch: "main", config: CONFIG });
  gitOut(r.dir, "remote", "set-url", "origin", GH_SSH);
  process.env.BRW_TEST_BARE = r.remote;
  gitOut(r.dir, "checkout", "-q", "-b", "develop");
  writeFileSync(join(r.dir, "d1.txt"), "d1\n");
  gitOut(r.dir, "add", "d1.txt");
  gitOut(r.dir, "commit", "-q", "-m", "d1");
  gitOut(r.dir, "push", "-q", "origin", "develop");
  const bodyPath = bodyPathOf(r.dir, "develop");
  require_mkdir(bodyPath);
  writeFileSync(bodyPath, BASE_BODY);
  const routes = {
    "GET /repos/acme/app": { status: 200, body: { id: 4242, full_name: "acme/app" } },
    "GET /repos/acme/app/pulls?state=open&head=acme:develop&per_page=100": { status: 200, body: [] },
    "GET /repos/acme/app/pulls?state=open&head=acme:develop&base=main&per_page=100": { status: 200, body: [] },
    "POST /repos/acme/app/pulls": { status: 201, get body() { return BASE_PR(gitOut(r.dir, "rev-parse", "HEAD")); } },
  };
  const fake = createFakeGitHub({ routes });
  const transport = async ({ method, path, body: b, host }) => fake.request(method, path, b, { host });
  const session = createGitHubSession({ host: "github.com", token: "test-token-flow-base", transport });
  return { ...r, bodyPath, fake, session };
}

export const run = async (t, args, extra = {}) => {
  const out = [];
  const err = [];
  const code = await runPr(args, { cwd: extra.cwd ?? t.wt, session: () => t.session, stdinIsTTY: extra.tty === true, io: { out: (s) => out.push(s), err: (s) => err.push(s) } });
  return { code, out: out.join("\n"), err: err.join("\n") };
};
export const branchExists = (t) => { try { gitOut(t.dir, "rev-parse", "--verify", "--quiet", "refs/heads/dev/foo"); return true; } catch { return false; } };
export const remoteHas = (t) => gitOut(t.dir, "ls-remote", "origin", "refs/heads/dev/foo").length > 0;

export const runPrFlowChecks = async (eq) => {
  const sshDir = mkdtempSync(join(tmpdir(), "brw-ssh-flow-"));
  const sshPath = join(sshDir, "fake-ssh.sh");
  writeFileSync(sshPath, FAKE_SSH, { mode: 0o755 });
  const saved = { cmd: process.env.GIT_SSH_COMMAND, variant: process.env.GIT_SSH_VARIANT, bare: process.env.BRW_TEST_BARE, sshLog: process.env.BRW_TEST_SSH_LOG };
  process.env.GIT_SSH_COMMAND = sshPath;
  process.env.GIT_SSH_VARIANT = "simple";
  try {
    // ---- 一連の流れ: 別コミット → 準備 → 計画 → 公開 → 片付け ----
    {
      const t = setup();
      writeFileSync(join(t.wt, "extra.txt"), "作業外\n"); // 未コミットの変更 → 別コミットになる
      const x = await run(t, ARGS);
      eq("brw-pr-handoff/1.2 brw pr は、別コミット・準備・計画・公開・片付けを 1 回で通す", [x.code, t.fake.writeCount, existsSync(t.wt), branchExists(t), remoteHas(t), existsSync(t.bodyPath)], [0, 1, false, false, true, false]);
      eq("brw-pr-handoff/2.1 未コミットの変更は、PR の前に別コミットとして遠隔のブランチに含まれる", gitOut(t.dir, "log", "-3", "--format=%s", "origin/dev/foo").split("\n")[0], "chore: 作業外の変更（ボーイスカウト）");
      eq("brw-pr-handoff/4.8 片付けの後に、本体のパスと次の brw create を案内する", [x.out.includes(t.dir), x.out.includes("brw create"), x.out.includes("片付けました")], [true, true, true]);
      eq("brw-pr-handoff/4.10 片付けの後に、作業状態のファイルが残らない", existsSync(publish.stateFileOf(t.dir)) ? Object.keys(JSON.parse(readFileSync(publish.stateFileOf(t.dir), "utf8")).works).length : 0, 0);
      t.cleanup();
    }

    // ---- 本文が無い・未記入: 副作用の前に止まる ----
    {
      const none = setup({ body: null });
      const x = await run(none, ARGS);
      eq("brw-pr-handoff/3.8 本文ファイルが無いときは、brw pr --template を案内して止まり、push も PR もしない", [x.code, x.err.includes("brw pr --template"), remoteHas(none), none.fake.writeCount, existsSync(none.wt)], [1, true, false, 0, true]);
      none.cleanup();
      const unfilled = setup({ body: `${UNFILLED_MARK} -->\n## 概要\n` });
      const y = await run(unfilled, ARGS);
      eq("brw-pr-handoff/3.8 未記入の印が残る本文は、副作用の前に止まる", [y.code, y.err.includes("未記入"), remoteHas(unfilled), unfilled.fake.writeCount], [1, true, false, 0]);
      unfilled.cleanup();
    }

    // ---- 承認を要さない（autoApprove の対象）の pr は、--confirmed なしで完了し、計画を使用済み（consumed）にする（brw-core-slim 8.5） ----
    {
      // 片付けを無効にする（片付けると作業の状態ファイルが消え、計画を読めないため）
      const t = setup({ config: { ...CONFIG, afterPublish: { cleanup: false } } });
      const x = await run(t, ARGS);
      const plans = publish.load(publish.stateFileOf(t.wt)).state.plans;
      eq("brw-core-slim/8.5 作業ブランチの対象の pr は --confirmed なしで完了し、計画は consumed になり有効な計画は残らない", [x.code, t.fake.writeCount, plans.some((p) => p.status === "consumed"), plans.some((p) => p.status === "valid")], [0, 1, true, false]);
      t.cleanup();
    }

    // ---- 承認が要る pr（対象外）は、計画を保存して承認の案内を示して止まり、遠隔へ書き込まない（brw-core-slim 8.5） ----
    // push も承認が要る宣言（push: false・pullRequest: false）: push せず、PR も作らず、計画は有効なまま残る
    {
      const t = setup({ config: { ...CONFIG, autoApprove: { push: false, pullRequest: false } } });
      const refBefore = gitOut(t.remote, "for-each-ref", "--format=%(objectname)", "refs/heads/dev/foo").trim();
      const x = await run(t, ARGS);
      const plans = publish.load(publish.stateFileOf(t.wt)).state.plans;
      eq("brw-core-slim/8.5 対象外の pr は計画を保存して止まり、遠隔の ref も PR も変えず、計画は有効なまま残る", [x.code, t.fake.writeCount, gitOut(t.remote, "for-each-ref", "--format=%(objectname)", "refs/heads/dev/foo").trim() === refBefore, plans.some((p) => p.status === "valid"), x.err.includes("--confirmed")], [1, 0, true, true, true]);
      t.cleanup();
    }

    // ---- push が対象で PR が対象外（承認が要る pr）: push も行わず、計画を 1 件保存して止まる。計画を作り直すと古い計画 ID は使えない（brw-core-slim 8.6） ----
    {
      const t = setup({ config: { ...CONFIG, autoApprove: { push: true, pullRequest: false }, afterPublish: { cleanup: false } } });
      const x = await run(t, ARGS);
      const plansOf = () => publish.load(publish.stateFileOf(t.wt)).state.plans;
      const first = plansOf();
      eq("brw-core-slim/8.6 push が対象で PR が対象外の pr は、--confirmed なしで push せず、PR も作らず、計画を 1 件保存して止まる", [x.code, t.fake.writeCount, remoteHas(t), first.filter((p) => p.status === "valid").length, first[0]?.approvalHeld, x.err.includes("--confirmed")], [1, 0, false, 1, ["pr"], true]);
      const oldId = first[0]?.planId;
      const workId = first[0]?.workId;
      // 計画をもう一度作る（題名を変えて内容を変える。同じ内容なら同じ計画 ID になるため）
      await run(t, ["--title", "別の題名", "--completion", DONE, "--verification", VERIFY]);
      const second = plansOf().filter((p) => p.status === "valid");
      eq("brw-core-slim/8.6 計画を作り直しても、有効な計画は最新の 1 件だけで、古い計画は残らない", [second.length, second[0]?.planId !== oldId], [1, true]);
      const old = publish.runPush(t.wt, workId, { planId: oldId, repository: { id: 4242, owner: "acme", name: "app" }, confirmed: true });
      eq("brw-core-slim/8.6 古い計画 ID の --confirmed は plan-not-found で止まり、遠隔の ref は変わらない", [old.error?.code, remoteHas(t)], ["plan-not-found", false]);
      t.cleanup();
    }

    // ---- 承認待ちで止まり、利用者の端末での再実行で push と PR を承認の後に行う（brw-core-slim 8.6） ----
    {
      const t = setup({ config: { ...CONFIG, autoApprove: { push: true, pullRequest: false } } });
      const x = await run(t, ARGS);
      eq("brw-pr-handoff/1.4 PR の通常の承認が必要なときは、利用者の端末で実行する brw pr の全文を案内して止まり、push も PR も行わず、削除しない", [x.code, x.err.includes("--confirmed"), /brw\.mjs'? pr /.test(x.err), t.fake.writeCount, existsSync(t.wt), branchExists(t), remoteHas(t)], [1, true, true, 0, true, true, false]);
      const y = await run(t, ARGS, { tty: true });
      eq("brw-pr-handoff/1.4 --confirmed を付けず TTY でも承認は得られない（承認待ちのまま）", [y.code, t.fake.writeCount, remoteHas(t)], [1, 0, false]);
      const z = await run(t, [...ARGS, "--confirmed"], { tty: true });
      eq("brw-pr-handoff/1.4 利用者の端末での再実行（--confirmed）は、push と PR を承認の後に行い、片付けまで進む", [z.code, t.fake.writeCount, remoteHas(t), existsSync(t.wt), branchExists(t)], [0, 1, true, false, false]);
      t.cleanup();
    }

    // ---- 同じ計画への --confirmed が重なっても、公開は一度だけ ----
    {
      let arrivals = 0;
      let armed = false;
      let barrierTimedOut = false;
      let barrierReleased = false;
      let release;
      let timeout;
      let gate;
      const t = setup({ config: { ...CONFIG, afterPublish: { cleanup: false } }, beforeTransport: async ({ method, path }) => {
        if (!armed || method !== "GET" || path !== "/repos/acme/app") return;
        if (barrierReleased) return;
        arrivals += 1;
        if (arrivals === 2) { barrierReleased = true; release(); }
        if (arrivals <= 2) await gate;
      } });
      const deps = { cwd: t.wt, session: () => t.session, stdinIsTTY: false, io: { out() {}, err() {} } };
      const started = await runWork(["start"], deps);
      const workId = publish.currentWork(t.wt).work.workId;
      const ready = await runWork(["ready", "--work", workId, "--completion", DONE, "--verification", VERIFY], deps);
      const planned = await run(t, [...ARGS, "--dry-run", "--work", workId]);
      gate = new Promise((resolve) => {
        release = () => { clearTimeout(timeout); resolve(); };
        timeout = setTimeout(() => { barrierTimedOut = true; release(); }, 10000);
      });
      armed = true;
      const sshLog = join(t.dir, ".confirmed-pushes.log");
      writeFileSync(sshLog, "");
      process.env.BRW_TEST_SSH_LOG = sshLog;
      const confirmedArgs = [...ARGS, "--confirmed", "--work", workId];
      const results = await Promise.all([
        run(t, confirmedArgs, { tty: true }),
        run(t, confirmedArgs, { tty: true }),
      ]);
      const pushCount = readFileSync(sshLog, "utf8").trim().split("\n").filter(Boolean).length;
      const postCount = t.fake.requests.filter((r) => r.method === "POST" && r.path === "/repos/acme/app/pulls").length;
      eq("brw-core-slim/11.x 同一計画の並列 --confirmed は作業を準備して両方とも公開段階へ到達する", [started, ready, planned.code, arrivals, barrierTimedOut], [0, 0, 0, 2, false]);
      eq("brw-core-slim/11.x 同一計画の並列 --confirmed は少なくとも一方が成功する", results.some((r) => r.code === 0), true);
      eq("brw-core-slim/11.x 同一計画の並列 --confirmed は push と PR 作成をそれぞれ一度だけ行う", [pushCount, postCount], [1, 1]);
      if (saved.sshLog === undefined) delete process.env.BRW_TEST_SSH_LOG;
      else process.env.BRW_TEST_SSH_LOG = saved.sshLog;
      t.cleanup();
    }

    // ---- 公開済み・片付け有効の --confirmed 再実行は非 TTY では何も触らない ----
    {
      const t = setup({ config: { ...CONFIG, afterPublish: { cleanup: true } }, mutate: ({ wt }) => writeFileSync(join(wt, "late.txt"), "片付けを止める変更\n") });
      const first = await run(t, ARGS);
      const state = publish.load(publish.stateFileOf(t.wt)).state;
      const published = Object.values(state.works).find((w) => w.branch === "dev/foo");
      rmSync(join(t.wt, "late.txt"));
      const before = {
        head: gitOut(t.wt, "rev-parse", "HEAD"),
        status: gitOut(t.wt, "status", "--porcelain"),
        localBranch: branchExists(t),
        worktree: existsSync(t.wt),
        remote: gitOut(t.remote, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/dev/foo").trim(),
        requests: t.fake.requests.length,
        writes: t.fake.writeCount,
      };
      const replay = await run(t, [...ARGS, "--confirmed"], { tty: false });
      const after = {
        head: gitOut(t.wt, "rev-parse", "HEAD"),
        status: gitOut(t.wt, "status", "--porcelain"),
        localBranch: branchExists(t),
        worktree: existsSync(t.wt),
        remote: gitOut(t.remote, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/dev/foo").trim(),
        requests: t.fake.requests.length,
        writes: t.fake.writeCount,
      };
      eq("brw-core-slim/11.x cleanup 有効の公開済み作業を作り、片付けは未追跡ファイルで止まる", [first.code, published?.status, existsSync(t.wt), existsSync(join(t.wt, "late.txt"))], [1, "published", true, false]);
      eq("brw-core-slim/11.x 非TTY 再実行前の公開済み worktree は cleanup 有効で clean、片付け可能", [gitOut(t.wt, "status", "--porcelain").trim(), existsSync(join(t.wt, "late.txt")), JSON.parse(readFileSync(join(t.dir, ".branch-release-workflow.json"), "utf8")).afterPublish.cleanup], ["", false, true]);
      eq("brw-core-slim/11.x 公開済み作業への非 TTY --confirmed は拒否され、worktree・branch・remote・GitHub を変えない", [replay.code, replay.err.includes("利用者が自分の端末で実行したときだけ有効です"), after], [1, true, before]);
      t.cleanup();
    }

    // ---- 片付けが無効: 何も削除せず、手動の手順を案内する ----
    {
      const t = setup({ config: { ...CONFIG, afterPublish: { cleanup: false } } });
      const x = await run(t, ARGS);
      eq("brw-pr-handoff/5.5 片付けが無効のときは PR を作るが何も削除せず、手動の片付けを案内する", [x.code, t.fake.writeCount, existsSync(t.wt), branchExists(t), x.out.includes("brw finish dev/foo")], [0, 1, true, true, true]);
      t.cleanup();
    }

    // ---- 開発ブランチへの取り込み（push だけで完了）は片付けない ----
    {
      const t = setup();
      const x = await run(t, ["--target", "dev/other", "--completion", DONE, "--verification", VERIFY]);
      eq("brw-pr-handoff/1.5 開発ブランチへの取り込み（push で完了）は PR を作らず、片付けず、git merge を案内する", [x.code, t.fake.writeCount, existsSync(t.wt), branchExists(t), x.out.includes("git merge")], [0, 0, true, true, true]);
      t.cleanup();
    }

    // ---- PR 作成後に片付けが止まり、再実行で続きから片付く ----
    {
      const t = setup({ mutate: ({ wt }) => writeFileSync(join(wt, "late.txt"), "PR 作成後の変更\n") });
      const x = await run(t, ARGS);
      eq("brw-pr-handoff/4.6 PR 作成後に未コミットの変更が現れたときは、片付けず理由を示し、PR は作成済みのまま", [x.code, t.fake.writeCount, existsSync(t.wt), x.out.includes("片付けは行いませんでした")], [1, 1, true, true]);
      rmSync(join(t.wt, "late.txt"));
      const y = await run(t, []);
      eq("brw-pr-handoff/4.9 変更を取り除いて brw pr を再実行すると、PR を重複して作らず、片付けだけが行われる", [y.code, t.fake.writeCount, existsSync(t.wt), branchExists(t)], [0, 1, false, false]);
      t.cleanup();
    }


    // ---- push だけで完了した作業は、PR の片付け待ちとして扱わない ----
    {
      const t = setup();
      await run(t, ["--target", "dev/other", "--completion", DONE, "--verification", VERIFY]);
      const y = await run(t, ["--target", "dev/other", "--completion", DONE, "--verification", VERIFY]);
      eq("brw-pr-handoff/1.5 push だけで完了した作業は、再実行しても「PR 作成済み」「片付け待ち」として扱わず、新しい作業として進む", [y.code, y.out.includes("PR は作成済み"), existsSync(t.wt), branchExists(t)], [0, false, true, true]);
      t.cleanup();
    }

    // ---- 準備後に HEAD が変わった再実行は、前回の検証（未通過を含む）を引き継ぐ ----
    {
      const t = setup({ config: { ...CONFIG, autoApprove: { push: true, pullRequest: false } } });
      await run(t, ["--title", "変更の要約", "--completion", DONE, "--verification", "テストが成功した"]);
      writeFileSync(join(t.wt, "more.txt"), "追加\n"); // 承認待ちで止まった後に、変更が加わる（別コミットで HEAD が変わる）
      await run(t, ["--title", "変更の要約"]);
      const work = Object.values(JSON.parse(readFileSync(publish.stateFileOf(t.wt), "utf8")).works)[0];
      eq("brw-pr-handoff/6.4 HEAD が変わった後の再準備でも、前回の完了申告・検証の要約を引き継ぐ", [work.ready.completion, work.ready.verification.summary, work.ready.verification.passed], [DONE, "テストが成功した", true]);
      const f = setup();
      const fx = await run(f, ["--title", "t", "--completion", DONE, "--verification", "失敗した", "--failed"]);
      eq("brw-pr-handoff/6.4 検証が未通過（--failed）のときは、公開の準備で止まり、push も PR もしない", [fx.code, fx.err.includes("検証が成功していない"), remoteHas(f), f.fake.writeCount], [1, true, false, 0]);
      f.cleanup();
      t.cleanup();
    }

    // ---- 片付け後の再開の記録と案内（brw-pr-handoff 7.1・7.2・4.9） ----
    {
      const t = setup();
      const x = await run(t, ARGS);
      const rec = readRecords(t.dir);
      eq("brw-pr-handoff/9.5 片付けは、切り出し元（brwBase）を再開の記録の base に入れる", rec[0]?.base, "main");
      // 9.7: 実行前のメモ（同じ作業場所・10 分以内）の sessionId を、片付けの記録に入れる
      {
        const t2 = setup();
        resumeRecordMod.writeSessionHint?.(t2.dir, { sessionId: "pre-s", dir: realpathSync(t2.wt), now: new Date() });
        await run(t2, ARGS);
        const r2 = readRecords(t2.dir);
        eq("brw-pr-handoff/9.7 片付けは、同じ作業場所の実行前のメモの sessionId を記録に入れる", r2[0]?.sessionId ?? null, "pre-s");
        eq("brw-pr-handoff/9.7 採用したメモは消費される（片付けの後、メモのファイルが無い）", existsSync(join(t2.dir, ".git", "brw", "session-hint.json")), false);
        t2.cleanup();
      }
      {
        const t3 = setup();
        resumeRecordMod.writeSessionHint?.(t3.dir, { sessionId: "other-s", dir: join(t3.dir, "elsewhere"), now: new Date() });
        await run(t3, ARGS);
        eq("brw-pr-handoff/9.7 片付けは、別の作業場所のメモ（別のセッションの brw pr）を使わない", readRecords(t3.dir)[0]?.sessionId ?? null, null);
        t3.cleanup();
      }
      eq("brw-pr-handoff/7.2 片付けの後に、公開した作業ブランチ・PR の URL・リポジトリ・時刻の再開の記録が残り、セッションは空", [rec.length, rec[0]?.branch, rec[0]?.prUrl, rec[0]?.repository, rec[0]?.sessionId, /\.\d{3}Z$/.test(rec[0]?.at ?? "")], [1, "dev/foo", "https://github.com/acme/app/pull/7", "acme/app", null, true]);
      eq("brw-pr-handoff/7.1 片付けの案内は、続きの再開（brw resume）と新しい作業（brw create）を分け、本体のパスと cd を示す", [x.out.includes(`${BRW_RUN} resume dev/foo`), x.out.includes("brw create"), x.out.includes(`cd '${t.dir}'`), x.out.includes(t.dir)], [true, true, true, true]);
      eq("brw-pr-handoff/4.9 本体でセッションを開始した場合は追加の操作が要らないことを示す", x.out.includes("ホストが本体へ戻す"), true);
      t.cleanup();
    }
    {
      // 記録の書き込みに失敗しても、片付けの結果は成功のまま、警告 1 行だけを出す
      const t = setup();
      mkdirSync(join(t.dir, ".git", "brw", "resume.json"), { recursive: true });
      const x = await run(t, ARGS);
      const warnings = x.out.split("\n").filter((l) => l.startsWith("注意: 再開の記録を書けませんでした"));
      eq("brw-pr-handoff/7.2 再開の記録を書けなくても片付けは成功し、警告は 1 行だけ", [x.code, x.out.includes("片付けました"), warnings.length, existsSync(t.wt), branchExists(t)], [0, true, 1, false, false]);
      t.cleanup();
    }
    {
      // 分岐元からの PR は片付けないため、記録も案内も無い
      const b = setupBase();
      await run(b, ["--title", "分岐元からの PR"], { cwd: b.dir });
      eq("brw-pr-handoff/7.2 分岐元からの PR は片付けないので、再開の記録を書かない", readRecords(b.dir).length, 0);
      b.cleanup();
    }
    {
      // 片付けが無効のときは何も削除せず、記録も案内も無い
      const t = setup({ config: { ...CONFIG, afterPublish: { cleanup: false } } });
      const x = await run(t, ARGS);
      eq("brw-pr-handoff/7.2 片付けが無効のときは、再開の記録も続きの案内も出さない", [readRecords(t.dir).length, x.out.includes("resume dev/foo")], [0, false]);
      t.cleanup();
    }
    {
      // 片付けが止まったとき（未コミットの変更が残る）は、記録も続きの案内も無い
      const t = setup({ mutate: ({ wt }) => writeFileSync(join(wt, "late.txt"), "PR 作成後の変更\n") });
      const x = await run(t, ARGS);
      eq("brw-pr-handoff/7.2 片付けが止まったときは、再開の記録を書かず、続きの案内も出さない", [x.code, readRecords(t.dir).length, x.out.includes("resume dev/foo")], [1, 0, false]);
      t.cleanup();
    }

    // ---- 作業場所の中の CLI から brw pr を実行したとき、片付け後の案内の実行形は実在するパスになる（brw-pr-handoff 4.9・7.1） ----
    for (const withMain of [true, false]) {
      const t = setup();
      // 作業場所（片付けで消える）の中に CLI の複製を置き、その複製の pr-flow を読み込んで実行する
      cpSync(REPO_SCRIPTS, join(t.wt, "scripts"), { recursive: true });
      if (withMain) cpSync(REPO_SCRIPTS, join(t.dir, "scripts"), { recursive: true });
      const mod = await import(pathToFileURL(join(t.wt, "scripts", "pr-flow.mjs")).href);
      const out = [];
      const code = await mod.runPr(ARGS, { cwd: t.wt, session: () => t.session, stdinIsTTY: false, io: { out: (s) => out.push(String(s)), err: (s) => out.push(String(s)) } });
      const text = out.join("\n");
      const wtCli = join(t.wt, "scripts", "brw.mjs");
      const mainCli = join(t.dir, "scripts", "brw.mjs");
      eq(`brw-pr-handoff/9.4 片付けの実出力（本体の複製 ${withMain}）に、共有の案内の行の頭（RESUME_LINE_HEAD）で始まる行がある`, text.split("\n").some((l) => l.trimStart().startsWith(RESUME_LINE_HEAD)), true);
      if (withMain) eq("brw-pr-handoff/4.9 作業場所の中の CLI で片付けたとき、本体に複製があれば、案内の実行形は実在する本体の brw.mjs を指す", [code, text.includes(`node '${mainCli}' resume dev/foo`), existsSync(mainCli), text.includes(wtCli), branchExists(t)], [0, true, true, false, false]);
      else eq("brw-pr-handoff/4.9 作業場所の中の CLI で片付けたとき、本体に複製が無ければ、消えた作業場所のパスを示さず、利用している環境に従う手動の案内にする", [code, text.includes(wtCli), text.includes("利用している環境に従う"), text.includes("brw resume `dev/foo`"), branchExists(t)], [0, false, true, true, false]);
      t.cleanup();
    }

    // ---- 事前確認 ----
    {
      const t = setup();
      const x = await run(t, ARGS, { cwd: t.dir });
      eq("brw-pr-handoff/1.3 開発ブランチでない場所（本体の main）では、PR を作らず理由を示して止まる", [x.code, x.err.includes("開発ブランチではない"), t.fake.writeCount], [1, true, 0]);
      const y = await run(t, ["--bogus"]);
      eq("brw-pr-handoff/1.2 不明なオプションは使い方の誤り（終了コード 2）", y.code, 2);
      t.cleanup();
    }

    // ---- 分岐元のチェックアウトからの brw pr は、分岐元からの PR（7.3 の調整役）へ渡す（7.4） ----
    {
      const b = setupBase();
      const x = await run(b, ["--title", "分岐元からの PR"], { cwd: b.dir });
      const sent = b.fake.applied[0]?.body;
      eq("brw-pr-handoff/7.4 分岐元のチェックアウトの brw pr は分岐元からの PR へ渡り、PR を作って終了コード 0 にする", [x.code, x.out.includes("PR を作成しました"), b.fake.writeCount], [0, true, 1]);
      eq("brw-pr-handoff/7.4 分岐元からの PR の引数は head（分岐元）・base（保護ブランチ）・本文の実際の値", [sent?.head, sent?.base, sent?.body], ["develop", "main", BASE_BODY]);
      // 期待値の移行（brw-core-slim 8.5）: 承認を要さない分岐元の PR は計画を保存して消費するため、状態ファイルは残る。作業の記録（works）は作らない
      const worksCount = existsSync(publish.stateFileOf(b.dir)) ? Object.keys(publish.load(publish.stateFileOf(b.dir)).state.works).length : 0;
      eq("brw-pr-handoff/7.4 分岐元からの PR は作業の記録を作らず、分岐元のブランチが残る", [worksCount, gitOut(b.dir, "branch", "--show-current")], [0, "develop"]);
      b.cleanup();
    }

    // ---- 分岐元でも開発ブランチでもない場所は、理由と手順を示して止まる（書き込み 0） ----
    {
      const p = setupBase();
      gitOut(p.dir, "checkout", "-q", "main");
      const x = await run(p, ["--title", "t"], { cwd: p.dir });
      eq("brw-pr-handoff/1.4 保護ブランチの上では、保護ブランチの理由と分岐元での実行の手順を示して止まり、書き込みは 0", [x.code, x.err.includes("保護ブランチ"), x.err.includes("分岐元"), x.err.includes("開発ブランチではないため"), p.fake.writeCount], [1, true, true, true, 0]);
      p.cleanup();
    }
    {
      const p = setupBase();
      gitOut(p.dir, "checkout", "-q", "-b", "feature/x");
      const x = await run(p, ["--title", "t"], { cwd: p.dir });
      eq("brw-pr-handoff/1.4 宣言の範囲外のブランチでは、宣言の確認と brw create を示して止まり、書き込みは 0", [x.code, x.err.includes("宣言"), x.err.includes("brw create"), p.fake.writeCount], [1, true, true, 0]);
      p.cleanup();
    }
    {
      const p = setupBase();
      gitOut(p.dir, "checkout", "-q", "--detach");
      const x = await run(p, ["--title", "t"], { cwd: p.dir });
      eq("brw-pr-handoff/1.4 detached HEAD では、ブランチを確定できない理由と手順を示して止まり、書き込みは 0", [x.code, x.err.includes("detached HEAD"), x.err.includes("ブランチ"), p.fake.writeCount], [1, true, true, 0]);
      p.cleanup();
    }
    // ---- 承認の照合と失効（brw-core-slim 8.2）: 計画の後に変わった項目は実行せず、差の項目名を示す ----
    // 作業を始めて準備まで進め、計画（--dry-run）を作る。準備は work の CLI（runWork）で行う
    const readyFor = async (t) => {
      const deps = { cwd: t.wt, session: () => t.session, stdinIsTTY: false, io: { out() {}, err() {} } };
      if (await runWork(["start"], deps) !== 0) throw new Error("work start に失敗");
      const id = publish.currentWork(t.wt).work.workId;
      if (await runWork(["ready", "--work", id, "--completion", DONE, "--verification", VERIFY], deps) !== 0) throw new Error("work ready に失敗");
      return id;
    };
    {
      const t = setup();
      const id = await readyFor(t);
      const p = await run(t, ["--dry-run", "--work", id, "--title", "変更の要約"]);
      eq("brw-core-slim/8.2 明示の --work で計画を作る（終了コード 0・計画 ID を出す）", [p.code, p.out.includes("計画 ID: ")], [0, true]);
      gitOut(t.wt, "commit", "-q", "--allow-empty", "-m", "計画の後の commit");
      const c = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/8.2 headSha を変えた後の --confirmed は実行されず、差の項目名 headSha を示す（書き込み 0・遠隔に ref なし）", [c.code, c.err.includes("headSha"), t.fake.writeCount, remoteHas(t)], [1, true, 0, false]);
      eq("brw-core-slim/8.2 差の後の案内は pr --dry-run の 1 件（同じ題名の引数を含む）", c.err.includes("pr --dry-run") && c.err.includes("--title"), true);
      t.cleanup();
    }
    {
      const t = setup();
      const id = await readyFor(t);
      await run(t, ["--dry-run", "--work", id, "--title", "変更の要約"]);
      const c = await run(t, ["--confirmed", "--work", id, "--title", "別の題名"], { tty: true });
      eq("brw-core-slim/8.2 題名を変えた --confirmed は止まり、差の項目名 title を示す（書き込み 0）", [c.code, c.err.includes("title"), t.fake.writeCount], [1, true, 0]);
      t.cleanup();
    }
    {
      const t = setup();
      const id = await readyFor(t);
      await run(t, ["--dry-run", "--work", id]);
      const c = await run(t, ["--confirmed", "--work", id, "--title", "後から付けた題名"], { tty: true });
      eq("brw-core-slim/8.2 題名なしで作った計画に後から題名を渡すと、差の項目 title で止まる（書き込み 0）", [c.code, c.err.includes("title"), t.fake.writeCount], [1, true, 0]);
      t.cleanup();
    }
    {
      const t = setup();
      const id = await readyFor(t);
      await run(t, ["--dry-run", "--work", id, "--title", "変更の要約"]);
      publish.setRestrictions(t.wt, id, { noPr: true });
      const c = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/8.2 作業の禁止を後から加えた後の --confirmed は restrictions-changed で止まり、計画を失効させる（書き込み 0）", [c.code, c.err.includes("restrictions-changed"), t.fake.writeCount, publish.currentPlan(t.wt, id).plan ?? null], [1, true, 0, null]);
      t.cleanup();
    }
    {
      // 作業 ID が 0 件: 自動で選ばず brw resume の 1 件を示し、計画を作らない（dry-run・--confirmed の両方）
      const t = setup();
      const p = await run(t, ["--dry-run"]);
      const c = await run(t, ["--confirmed"], { tty: true });
      eq("brw-core-slim/8.2 作業 0 件の --dry-run は brw resume の 1 件を示し、計画を作らない", [p.code, p.err.includes(`${BRW_RUN} resume`), existsSync(publish.stateFileOf(t.wt))], [1, true, false]);
      eq("brw-core-slim/8.2 作業 0 件の --confirmed も brw resume の 1 件を示し、書き込みしない", [c.code, c.err.includes(`${BRW_RUN} resume`), t.fake.writeCount], [1, true, 0]);
      t.cleanup();
    }
    {
      // 作業 ID が 2 件以上: 自動で選ばず work list の 1 件を示し、計画を作らない。--work で明示したあとにだけ計画を作る
      const t = setup();
      const first = await readyFor(t);
      await runWork(["start"], { cwd: t.wt, session: () => t.session, stdinIsTTY: false, io: { out() {}, err() {} } });
      const second = publish.currentWork(t.wt).work.workId;
      await runWork(["ready", "--work", second, "--completion", DONE, "--verification", VERIFY], { cwd: t.wt, session: () => t.session, stdinIsTTY: false, io: { out() {}, err() {} } });
      const p = await run(t, ["--dry-run"]);
      eq("brw-core-slim/8.2 作業 2 件以上の --dry-run は work list の 1 件を示し、計画を作らない", [p.code, p.err.includes(`${BRW_RUN} work list`), publish.currentPlan(t.wt, first).plan ?? null, publish.currentPlan(t.wt, second).plan ?? null], [1, true, null, null]);
      const c = await run(t, ["--confirmed"], { tty: true });
      eq("brw-core-slim/8.2 作業 2 件以上の --confirmed も ID を選ばず work list の 1 件を示す（書き込み 0）", [c.code, c.err.includes(`${BRW_RUN} work list`), t.fake.writeCount], [1, true, 0]);
      // 2 件目を始めたときに 1 件目は中断されているため、明示の再開（work resume）で計画できる状態にしてから指定する
      await runWork(["resume", "--work", first], { cwd: t.wt, session: () => t.session, stdinIsTTY: false, io: { out() {}, err() {} } });
      const q = await run(t, ["--dry-run", "--work", first]);
      eq("brw-core-slim/8.2 2 件以上でも --work で明示したあとに計画を作る", [q.code, publish.currentPlan(t.wt, first).plan !== null], [0, true]);
      t.cleanup();
    }
    // 承認の照合（8.2 の修正）: 対象リポジトリの ID を GitHub で取り直し、違えば push・PR の前に止まる
    {
      const t = setup();
      const id = await readyFor(t);
      await run(t, ["--dry-run", "--work", id, "--title", "変更の要約"]);
      const orig = t.session;
      const inner = t.fake;
      // 同じ URL が別の ID のリポジトリに置き換わった応答を返す（GET /repos/acme/app だけ）
      t.session = createGitHubSession({ host: "github.com", token: "test-token-swap", transport: async ({ method, path, body: b, host }) => (method === "GET" && path === "/repos/acme/app" ? { status: 200, body: { id: 9999, full_name: "acme/app" } } : inner.request(method, path, b, { host })) });
      const c = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/8.2 対象リポジトリの ID が計画と違う --confirmed は、差の項目 repoId で止まり、push・PR を行わない", [c.code, c.err.includes("repoId"), t.fake.writeCount, remoteHas(t)], [1, true, 0, false]);
      t.session = orig;
      const same = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/8.2 同じ ID に戻れば、同じ --confirmed は進んで公開する（書き込みは成功分だけ）", [same.code, t.fake.writeCount > 0], [0, true]);
      t.cleanup();
    }
    // 計画の後に push 先の URL を変えると、版（destination）の失効で止まる。URL を戻しても、失効した計画は使えない
    {
      const t = setup();
      const id = await readyFor(t);
      await run(t, ["--dry-run", "--work", id, "--title", "変更の要約"]);
      gitOut(t.wt, "remote", "set-url", "--push", "origin", "git@github.com:acme/other.git");
      const c = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/8.2 計画の後に push 先を変えた --confirmed は、destination-changed で失効させて止まる（書き込み 0）", [c.code, c.err.includes("destination-changed"), t.fake.writeCount, remoteHas(t)], [1, true, 0, false]);
      gitOut(t.wt, "remote", "set-url", "--push", "origin", GH_SSH);
      const back = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約"], { tty: true });
      eq("brw-core-slim/8.2 push 先を元に戻しても、失効した計画は使えず pr --dry-run の 1 件を示す（書き込み 0）", [back.code, back.err.includes("--dry-run"), t.fake.writeCount, remoteHas(t)], [1, true, 0, false]);
      t.cleanup();
    }
    // 対象リポジトリの再照会が認証で失敗したとき: 何も変えず、利用者の端末で再実行する pr --confirmed の 1 件を示す（8.2 の修正）
    {
      const t = setup();
      const id = await readyFor(t);
      await run(t, ["--dry-run", "--work", id, "--title", "変更の要約"]);
      const inner = t.fake;
      const planBefore = publish.currentPlan(t.wt, id).plan?.planId ?? null;
      t.session = createGitHubSession({ host: "github.com", token: "test-token-auth", transport: async ({ method, path, body: b, host }) => (method === "GET" && path === "/repos/acme/app" ? { status: 401, body: { message: "Bad credentials" } } : inner.request(method, path, b, { host })) });
      const c = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約"], { tty: true });
      const next = c.err.split("\n").find((l) => l.startsWith("次に実行: ")) ?? "";
      eq("brw-core-slim/8.2 再照会の認証失敗では、書き込み・push・状態の変更をせず止まる", [c.code, t.fake.writeCount, remoteHas(t), publish.readWork(t.wt, id).work.status, publish.currentPlan(t.wt, id).plan?.planId ?? null], [1, 0, false, "ready", planBefore]);
      eq("brw-core-slim/8.2 再照会の失敗の 2 行目は、利用者の端末で再実行する pr --confirmed の 1 件（引数を保持し、プレースホルダや brw check にしない）", [next.includes(`pr --confirmed --work ${id}`), next.includes("--title"), next.includes("brw check"), next.includes("<")], [true, true, false, false]);
      t.cleanup();
    }
    // 明示の --target は、案内する --confirmed 行に残る（再照会の失敗のとき）。案内の行は内部の runPlan に渡さないため、計画は従来どおり作れる
    {
      const t = setup();
      const id = await readyFor(t);
      const dry = await run(t, ["--dry-run", "--work", id, "--title", "変更の要約", "--target", "main"]);
      eq("brw-core-slim/8.2 明示の --target 付きの計画は作れる（内部の runPlan は --target を受けない）", [dry.code, publish.currentPlan(t.wt, id).plan !== null], [0, true]);
      eq("brw-core-slim/8.2 計画作成時の承認の案内にも、明示の --target が残る", [dry.out.includes("--confirmed"), dry.out.includes("--target main")], [true, true]);
      const inner = t.fake;
      t.session = createGitHubSession({ host: "github.com", token: "test-token-target", transport: async ({ method, path, body: b, host }) => (method === "GET" && path === "/repos/acme/app" ? { status: 401, body: { message: "Bad credentials" } } : inner.request(method, path, b, { host })) });
      const c = await run(t, ["--confirmed", "--work", id, "--title", "変更の要約", "--target", "main"], { tty: true });
      const next = c.err.split("\n").find((l) => l.startsWith("次に実行: ")) ?? "";
      eq("brw-core-slim/8.2 明示の --target 付きで再照会が失敗したとき、案内の --confirmed 行に --target main が残る（書き込み 0）", [c.code, next.includes("--confirmed"), next.includes("--target main"), t.fake.writeCount], [1, true, true, 0]);
      t.cleanup();
    }
  } finally {
    for (const [k, v] of [["GIT_SSH_COMMAND", saved.cmd], ["GIT_SSH_VARIANT", saved.variant], ["BRW_TEST_BARE", saved.bare], ["BRW_TEST_SSH_LOG", saved.sshLog]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(sshDir, { recursive: true, force: true });
  }
};
