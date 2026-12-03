import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const GIT_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
  LANG: "C",
};
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM"]) delete GIT_ENV[key];

const itemFor = (path, kind, brwOwned, reason) => ({ path, kind, brwOwned, ...(reason ? { reason } : {}) });
const BROKEN_LAUNCHER_REASON = "BRW を指す launcher ですが参照先が無いため壊れています";
export const isBrokenOwnedLauncher = (item) => item?.kind === "launcher" && item.brwOwned === true && item.reason === BROKEN_LAUNCHER_REASON;
const pathsFor = (home) => {
  const root = resolve(home);
  return {
    root,
    clone: join(root, ".local/share/branch-release-workflow"),
    skill: join(root, ".agents/skills/branch-release-workflow"),
    launcher: join(root, ".local/bin/brw"),
  };
};

// 指定のホーム外を検査・削除しないよう、親がシンボリックリンクなら対象から外す。
const parentProblem = (root, path) => {
  const rel = relative(root, dirname(path));
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return "対象が指定されたホームの外にあります";
  let current = root;
  try {
    current = sep;
    const rootParts = root.split(sep).filter(Boolean);
    for (const part of rootParts) {
      current = join(current, part);
      const rootStat = lstatSync(current);
      if (rootStat.isSymbolicLink()) return `ホームへの経路にシンボリックリンクがあります: ${current}`;
      if (current === root && !rootStat.isDirectory()) return "指定されたホームが実ディレクトリではありません";
    }
    current = root;
    for (const part of rel.split(sep).filter(Boolean)) {
      current = join(current, part);
      let stat;
      try { stat = lstatSync(current); } catch (error) {
        if (error.code === "ENOENT") return undefined;
        return `親ディレクトリを確認できません: ${error.message}`;
      }
      if (stat.isSymbolicLink()) return `親ディレクトリがシンボリックリンクです: ${current}`;
      if (!stat.isDirectory()) return `親がディレクトリではありません: ${current}`;
    }
  } catch (error) {
    return `ホームを確認できません: ${error.message}`;
  }
  return undefined;
};

const statOf = (path) => {
  try { return lstatSync(path); } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    return { error };
  }
};

const officialOrigin = (value) => {
  if (typeof value !== "string") return false;
  let pathname;
  let host;
  if (/^git@github\.com:/i.test(value)) {
    host = "github.com";
    pathname = value.slice(value.indexOf(":") + 1);
  } else if (/^ssh:\/\/git@github\.com\//i.test(value)) {
    host = "github.com";
    pathname = value.replace(/^ssh:\/\/git@github\.com\//i, "");
  } else {
    try {
      const url = new URL(value);
      host = url.hostname.toLowerCase();
      pathname = url.pathname.replace(/^\//, "");
      if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    } catch {
      return false;
    }
  }
  return host === "github.com" && pathname.replace(/\.git$/i, "").toLowerCase() === "nekono-dev/branch-release-workflow";
};

const gitRead = (directory, args) => spawnSync("git", ["-C", directory, ...args], {
  encoding: "utf8",
  env: GIT_ENV,
  stdio: ["ignore", "pipe", "pipe"],
  timeout: 5000,
});

const inspectClone = (path, root) => {
  const parentIssue = parentProblem(root, path);
  if (parentIssue) return itemFor(path, "clone", false, parentIssue);
  const stat = statOf(path);
  if (!stat) return undefined;
  if (stat.error) return itemFor(path, "clone", false, `旧 clone を確認できません: ${stat.error.message}`);
  if (stat.isSymbolicLink() || !stat.isDirectory()) return itemFor(path, "clone", false, "旧 clone が実ディレクトリではありません");
  const gitDir = statOf(join(path, ".git"));
  if (gitDir?.error || !gitDir?.isDirectory()) return itemFor(path, "clone", false, "通常の clone ではないか、linked worktree のため保全しました");
  let real;
  try { real = realpathSync(path); } catch (error) { return itemFor(path, "clone", false, `旧 clone の実体を確認できません: ${error.message}`); }
  if (resolve(real) !== resolve(path)) return itemFor(path, "clone", false, "旧 clone の実体が既定の配置先と異なります");
  const remote = gitRead(path, ["remote", "get-url", "origin"]);
  if (remote.error || remote.status !== 0 || !officialOrigin(remote.stdout.trim())) {
    return itemFor(path, "clone", false, "origin が公式 BRW GitHub リポジトリと確認できません");
  }
  const top = gitRead(path, ["rev-parse", "--show-toplevel"]);
  if (top.error || top.status !== 0 || resolve(top.stdout.trim()) !== resolve(real)) {
    return itemFor(path, "clone", false, "Git の作業ルートが指定 clone の実体と一致しません");
  }
  const worktrees = gitRead(path, ["worktree", "list", "--porcelain"]);
  if (worktrees.error || worktrees.status !== 0) return itemFor(path, "clone", true, "linked worktree の有無を確認できないため保全しました");
  if ((worktrees.stdout.match(/^worktree /gm) ?? []).length > 1) {
    return itemFor(path, "clone", true, "linked worktree があるため保全しました");
  }
  const localOnly = gitRead(path, ["rev-list", "--max-count=1", "--all", "--reflog", "--not", "--remotes=origin"]);
  if (localOnly.error || localOnly.status !== 0) return itemFor(path, "clone", true, "origin にない commit や stash を確認できないため保全しました");
  if (localOnly.stdout.trim()) return itemFor(path, "clone", true, "origin にないローカル commit または stash があるため保全しました");
  const branches = gitRead(path, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"]);
  if (branches.error || branches.status !== 0) return itemFor(path, "clone", true, "ローカルブランチを確認できないため保全しました");
  for (const line of branches.stdout.trim().split(/\r?\n/).filter(Boolean)) {
    const [ref, sha] = line.split(" ");
    const name = ref.slice("refs/heads/".length);
    const tracking = gitRead(path, ["rev-parse", "--verify", `refs/remotes/origin/${name}`]);
    if (tracking.error || tracking.status !== 0 || tracking.stdout.trim() !== sha) {
      return itemFor(path, "clone", true, "origin の追跡先と異なるローカルブランチがあるため保全しました");
    }
  }
  const status = gitRead(path, ["status", "--porcelain", "--ignored", "--untracked-files=all"]);
  if (status.error || status.status !== 0) return itemFor(path, "clone", true, "clone の変更状態を確認できないため保全しました");
  if (status.stdout.trim()) return itemFor(path, "clone", true, "未コミットの利用者変更があるため保全しました");
  return itemFor(path, "clone", true);
};

const inspectSkillLink = (path, root, clonePath, cloneItem) => {
  const parentIssue = parentProblem(root, path);
  if (parentIssue) return itemFor(path, "skill-link", false, parentIssue);
  const stat = statOf(path);
  if (!stat) return undefined;
  if (stat.error) return itemFor(path, "skill-link", false, `skill のリンクを確認できません: ${stat.error.message}`);
  if (!stat.isSymbolicLink()) return itemFor(path, "skill-link", false, "skill の配置がシンボリックリンクではありません");
  let realLink;
  let realClone;
  try {
    realLink = realpathSync(path);
    realClone = realpathSync(clonePath);
  } catch {
    return itemFor(path, "skill-link", false, "リンク先が存在しないか、実体を確認できません");
  }
  if (resolve(realLink) !== resolve(realClone) || resolve(realClone) !== resolve(clonePath)) {
    return itemFor(path, "skill-link", false, "リンク先が既定の公式 BRW clone と一致しません");
  }
  if (!cloneItem?.brwOwned) return itemFor(path, "skill-link", false, "リンク先の clone が公式 BRW と確認できません");
  return itemFor(path, "skill-link", true);
};

const launcherReference = (text, home) => {
  const allowed = [
    "$HOME/.local/share/branch-release-workflow/scripts/brw.mjs",
    "${HOME}/.local/share/branch-release-workflow/scripts/brw.mjs",
  ];
  // 旧版の 2 行の形式だけを文字列として確認する。
  const match = text.match(/^#!\/bin\/sh\r?\nexec node \"([^\"\r\n]+)\" \"\$@\"\r?\n?$/);
  if (!match) return undefined;
  const reference = match[1];
  if (reference === `${home}/.local/share/branch-release-workflow/scripts/brw.mjs`) return reference;
  if (reference === allowed[1] || reference === allowed[2]) return join(home, ".local/share/branch-release-workflow/scripts/brw.mjs");
  return undefined;
};

const inspectLauncher = (path, root, clonePath, cloneItem) => {
  const parentIssue = parentProblem(root, path);
  if (parentIssue) return itemFor(path, "launcher", false, parentIssue);
  const stat = statOf(path);
  if (!stat) return undefined;
  if (stat.error) return itemFor(path, "launcher", false, `起動スクリプトを確認できません: ${stat.error.message}`);
  if (stat.isSymbolicLink() || !stat.isFile()) return itemFor(path, "launcher", false, "起動スクリプトが通常ファイルではありません");
  let text;
  try { text = readFileSync(path, "utf8"); } catch (error) { return itemFor(path, "launcher", false, `起動スクリプトを読み取れません: ${error.message}`); }
  const reference = launcherReference(text, root);
  if (!reference) return itemFor(path, "launcher", false, "BRW の既定 launcher 形式と確認できません");
  const refStat = statOf(reference);
  if (!refStat) return itemFor(path, "launcher", true, BROKEN_LAUNCHER_REASON);
  if (refStat.error || refStat.isSymbolicLink() || !refStat.isFile()) return itemFor(path, "launcher", false, "launcher の参照先が通常ファイルではありません");
  if (resolve(reference) !== resolve(join(clonePath, "scripts/brw.mjs"))) return itemFor(path, "launcher", false, "launcher の参照先が既定の BRW clone と一致しません");
  if (!cloneItem?.brwOwned) return itemFor(path, "launcher", false, "launcher の参照先が公式 BRW clone と確認できません");
  return itemFor(path, "launcher", true);
};

export function detectLegacy({ home }) {
  const paths = pathsFor(home);
  const clone = inspectClone(paths.clone, paths.root);
  const found = [clone, inspectSkillLink(paths.skill, paths.root, paths.clone, clone), inspectLauncher(paths.launcher, paths.root, paths.clone, clone)];
  return found.filter(Boolean);
}

export function cleanLegacy({ home, approved }) {
  const firstScan = detectLegacy({ home });
  if (!approved) return { removed: [], kept: firstScan };

  const removed = [];
  const removalOrder = { launcher: 0, "skill-link": 1, clone: 2 };
  for (const item of [...firstScan].sort((a, b) => removalOrder[a.kind] - removalOrder[b.kind])) {
    const brokenLauncher = isBrokenOwnedLauncher(item);
    if (!item.brwOwned || (item.reason && !brokenLauncher)) continue;
    // 削除の直前に、所有物であることと実体が変わっていないことを確認する。
    const current = detectLegacy({ home }).find((candidate) => candidate.path === item.path && candidate.kind === item.kind);
    const currentBrokenLauncher = isBrokenOwnedLauncher(current);
    if (!current?.brwOwned || (current.reason && !currentBrokenLauncher)) continue;
    try {
      const statBefore = lstatSync(item.path);
      if (item.kind === "clone") {
        const owned = inspectClone(item.path, pathsFor(home).root);
        if (!owned?.brwOwned || owned.reason) continue;
        const statNow = lstatSync(item.path);
        if (statBefore.dev !== statNow.dev || statBefore.ino !== statNow.ino || !statNow.isDirectory()) continue;
        rmSync(item.path, { recursive: true, force: false });
      } else {
        const expected = item.kind === "skill-link" ? "skill-link" : "launcher";
        const latest = detectLegacy({ home }).find((candidate) => candidate.path === item.path && candidate.kind === expected);
        const latestBrokenLauncher = isBrokenOwnedLauncher(latest);
        if (!latest?.brwOwned || (latest.reason && !latestBrokenLauncher)) continue;
        const statNow = lstatSync(item.path);
        if (statBefore.dev !== statNow.dev || statBefore.ino !== statNow.ino) continue;
        rmSync(item.path, { force: false });
      }
      removed.push(item.path);
    } catch {
      // 撤去できなかった項目は最終報告に残す。
    }
  }
  const removedSet = new Set(removed);
  const kept = detectLegacy({ home }).map((item) => {
    if (item.reason) return item;
    if (item.brwOwned && !removedSet.has(item.path)) return itemFor(item.path, item.kind, true, "所有物の再確認後に安全な撤去を完了できませんでした");
    return item;
  });
  const discoveryOrder = new Map(firstScan.map((item, index) => [item.path, index]));
  removed.sort((a, b) => discoveryOrder.get(a) - discoveryOrder.get(b));
  return { removed, kept };
}
