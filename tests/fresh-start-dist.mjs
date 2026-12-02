// 試験用の配布 clone を作る支援部品（tests/support/dist-fixture.mjs の createBrwDistClone）の試験。selftest.mjs から呼ばれる（runFreshStartDistChecks）。
// 単独でも実行できる: node tests/fresh-start-dist.mjs。通信なし（一時のローカルの配布元）。一時ディレクトリは後片付けする。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createBrwDistClone, git } from "./support/dist-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SUPPORT = join(here, "support", "dist-fixture.mjs");

/** 配布 clone の材料になる、小さな作業ツリー（実行物と、コピーしてはいけないもの）を作る。 */
function sourceTree() {
  const src = mkdtempSync(join(tmpdir(), "brw-fs-dist-src-"));
  mkdirSync(join(src, "scripts", "fresh-start"), { recursive: true });
  writeFileSync(join(src, "scripts", "brw.mjs"), "// 未コミットの変更を含む版\n");
  writeFileSync(join(src, "scripts", "fresh-start", "core.mjs"), "export {};\n");
  writeFileSync(join(src, "SKILL.md"), "# skill\n");
  mkdirSync(join(src, "references"));
  writeFileSync(join(src, "references", "setup.md"), "# setup\n");
  mkdirSync(join(src, "assets"));
  writeFileSync(join(src, "assets", "pr-template.ja.md"), "# 雛形\n");
  mkdirSync(join(src, "hooks"));
  writeFileSync(join(src, "hooks", "hooks.json"), "{}\n");
  // コピーしないもの: .git・node_modules・.worktree
  mkdirSync(join(src, ".git"));
  writeFileSync(join(src, ".git", "HEAD"), "ref: refs/heads/x\n");
  mkdirSync(join(src, "scripts", "node_modules"), { recursive: true });
  writeFileSync(join(src, "scripts", "node_modules", "x.js"), "");
  mkdirSync(join(src, ".worktree"));
  writeFileSync(join(src, ".worktree", "y.txt"), "");
  return src;
}

export const runFreshStartDistChecks = async (eq) => {
  // (1) 作った配布 clone の先端は配布元と同じ。実行物（scripts/brw.mjs など）が clone にある
  {
    const src = sourceTree();
    const d = createBrwDistClone({ sourceRoot: src });
    try {
      const cloneHead = git(d.clone, ["rev-parse", "HEAD"]).out;
      const originHead = git(d.origin, ["rev-parse", `refs/heads/${d.branch}`]).out;
      eq("配布 clone: 先端は配布元と同じ（作った直後）", [cloneHead, cloneHead === originHead, cloneHead === d.firstCommit], [cloneHead, true, true]);
      eq("配布 clone: 実行物（scripts/brw.mjs・SKILL.md・references・assets・hooks）を含む", [existsSync(join(d.clone, "scripts", "brw.mjs")), existsSync(join(d.clone, "SKILL.md")), existsSync(join(d.clone, "references", "setup.md")), existsSync(join(d.clone, "assets", "pr-template.ja.md")), existsSync(join(d.clone, "hooks", "hooks.json"))], [true, true, true, true, true]);
      eq("配布 clone: 未コミットの変更も含めて現在の内容を使う（作業ツリーの内容）", readFileSync(join(d.clone, "scripts", "brw.mjs"), "utf8"), "// 未コミットの変更を含む版\n");
      eq("配布 clone: .git・node_modules・.worktree はコピーしない", [existsSync(join(d.clone, ".worktree")), existsSync(join(d.clone, "scripts", "node_modules")), existsSync(join(d.clone, "scripts", "fresh-start", "core.mjs"))], [false, false, true]);
    } finally {
      d.cleanup();
      rmSync(src, { recursive: true, force: true });
    }
  }

  // (2) 配布元を進めた後は、配布元の先端が配布 clone より進んでいる（clone の先端は祖先）
  {
    const src = sourceTree();
    const d = createBrwDistClone({ sourceRoot: src });
    try {
      const before = git(d.clone, ["rev-parse", "HEAD"]).out;
      const adv = d.advanceOrigin("next.txt");
      const originHead = git(d.origin, ["rev-parse", `refs/heads/${d.branch}`]).out;
      // 進んだ先端は clone にはまだ無いので、祖先の判定は配布元で行う
      const cloneIsAncestor = git(d.origin, ["merge-base", "--is-ancestor", before, originHead], { ok: false }).status === 0;
      eq("配布元を進める: 配布元の先端が進み（進んだ commit と一致）、配布 clone の先端は祖先のまま", [originHead === adv, originHead !== before, cloneIsAncestor, git(d.clone, ["rev-parse", "HEAD"]).out === before], [true, true, true, true]);
    } finally {
      d.cleanup();
      rmSync(src, { recursive: true, force: true });
    }
  }

  // (3) 配布元を止めた後は配布元に接続できない（取得に失敗する）。再開すると、また接続できる
  {
    const src = sourceTree();
    const d = createBrwDistClone({ sourceRoot: src });
    try {
      d.stopOrigin();
      const stopped = git(d.clone, ["ls-remote", "origin", "HEAD"], { ok: false }).status !== 0;
      d.resumeOrigin();
      const resumed = git(d.clone, ["ls-remote", "origin", "HEAD"], { ok: false }).status === 0;
      eq("配布元を止める: 止めた後は接続できず、再開すると接続できる", [stopped, resumed], [true, true]);
    } finally {
      d.cleanup();
      rmSync(src, { recursive: true, force: true });
    }
  }

  // ensureRuntime の時間切れ試験向け: 配布元からの clone を遅らせられる。
  {
    const src = sourceTree();
    const configuredDelayMs = 180;
    const minimumObservedDelayMs = 150; // 30 ms のスケジューリング余裕を持たせる。
    const d = createBrwDistClone({ sourceRoot: src, delayMs: configuredDelayMs });
    try {
      const dest = join(d.root, "delayed-clone");
      const started = Date.now();
      const result = spawnSync(d.gitPath, ["clone", "-q", d.origin, dest], {
        encoding: "utf8", env: d.gitEnv,
      });
      const elapsed = Date.now() - started;
      eq(`配布元の遅延: ${configuredDelayMs} ms 設定の clone は成功し、${minimumObservedDelayMs} ms 以上かかる`, [result.status, elapsed >= minimumObservedDelayMs], [0, true]);
    } finally {
      d.cleanup();
      rmSync(src, { recursive: true, force: true });
    }
  }

  // 後片付け: cleanup で一時ディレクトリが残らない
  {
    const src = sourceTree();
    const d = createBrwDistClone({ sourceRoot: src });
    d.cleanup();
    eq("配布 clone の後片付け: cleanup で一時の配布元・clone が残らない", existsSync(d.root), false);
    rmSync(src, { recursive: true, force: true });
  }

  // 既定の作業ツリー（このリポジトリ）から作れる: 実行物 scripts/brw.mjs を含む
  {
    const d = createBrwDistClone();
    try {
      eq("配布 clone（既定の作業ツリー）: scripts/brw.mjs と scripts/fresh-start/ を含む", [existsSync(join(d.clone, "scripts", "brw.mjs")), existsSync(join(d.clone, "scripts", "fresh-start", "core.mjs"))], [true, true]);
    } finally {
      d.cleanup();
    }
  }

  // 要件 1.7: 確認を省く手段（環境変数・引数・設定）を支援部品に作らない
  {
    const support = readFileSync(SUPPORT, "utf8");
    eq("配布 clone の支援部品: 確認を省く手段（skip・bypass・FRESH_START 系・--no-fresh）の語を含まない", /skip|bypass|FRESH_START|no-fresh|--no-|SKIP/i.test(support), false);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let failed = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got : ${JSON.stringify(got)}\n     want: ${JSON.stringify(want)}`}`);
  };
  await runFreshStartDistChecks(eq);
  console.log(failed ? `${failed} 件失敗` : "すべて成功");
  process.exitCode = failed ? 1 : 0;
}
