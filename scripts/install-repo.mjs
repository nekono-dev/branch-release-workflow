// 導入先へ、入口・Codex skill・同梱記録・Codex hook 登録を配置する。
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ensureRuntime } from "./launcher/launch.mjs";
import { installCodexHooks, registrationSourceOf } from "./hook-install.mjs";
import { runtimeStatus } from "./runtime-state.mjs";

const OFFICIAL_SOURCE_URL = "https://github.com/nekono-dev/branch-release-workflow.git";
const INSTALL_DIR = ".agent-hooks/branch-release-workflow";
const SKILL_DIR = ".agents/skills/branch-release-workflow";
const VENDOR_NAME = "vendor.json";
const ENTRY_SOURCE = "scripts/launcher/launch.mjs";
const sha256 = (data) => `sha256:${createHash("sha256").update(data).digest("hex")}`;

/** Installation failure with a stable partial-write report for retry guidance. */
export class InstallRepoError extends Error {
  constructor(message, { written = [], failedFile = null, cause } = {}) {
    super(message, { cause });
    this.name = "InstallRepoError";
    this.written = [...written];
    this.failedFile = failedFile;
  }
}

function assertNoSymlinkAncestors(path) {
  const absolute = resolve(path);
  const parts = absolute.split(sep).filter(Boolean);
  let current = sep;
  for (const part of parts) {
    current = join(current, part);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (stat.isSymbolicLink()) throw new Error(`シンボリックリンクを含む配置先には書き込みません: ${current}`);
  }
}

function ensureDirectory(path) {
  assertNoSymlinkAncestors(path);
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`ディレクトリ以外が配置先にあります: ${path}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    mkdirSync(path);
  }
}

function ensureParentDirectories(root, file) {
  const relativeParent = relative(root, dirname(file));
  let current = root;
  for (const component of relativeParent === "" ? [] : relativeParent.split(sep)) {
    current = join(current, component);
    ensureDirectory(current);
  }
}

function readPreviousVendor(file) {
  try {
    if (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile()) return null;
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (typeof value?.sourceUrl !== "string" || typeof value?.version !== "string" || typeof value?.commit !== "string" || value.files === null || typeof value.files !== "object" || Array.isArray(value.files)) return null;
    return value;
  } catch {
    return null;
  }
}

function isSafePreviousSkillPath(path) {
  if (typeof path !== "string" || path.includes("\\") || path.startsWith("/") || path.endsWith("/")) return false;
  const parts = path.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..")
    && path.startsWith(`${SKILL_DIR.split(sep).join("/")}/references/`);
}

function writeAtomicIfChanged(file, bytes, ownedDigest) {
  const existing = (() => {
    try {
      const stat = lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`通常のファイルではないため上書きしません: ${file}`);
      return readFileSync(file);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  })();
  if (existing !== null) {
    if (existing.equals(bytes)) return false;
    if (!ownedDigest || sha256(existing) !== ownedDigest) throw new Error(`既存ファイルが BRW の記録と一致しないため上書きしません: ${file}`);
  }
  const temporary = join(dirname(file), `.${file.split(sep).at(-1)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(temporary, bytes, { flag: "wx", mode: 0o644 });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return true;
}

function listSkillFiles(runtimeDir) {
  const sourceRoot = join(runtimeDir, "SKILL.md");
  const refsRoot = join(runtimeDir, "references");
  const output = [];
  const visit = (source, targetRelative) => {
    const stat = lstatSync(source);
    if (stat.isSymbolicLink()) throw new Error(`同梱元にシンボリックリンクがあります: ${source}`);
    if (stat.isFile()) { output.push({ source, targetRelative }); return; }
    if (!stat.isDirectory()) throw new Error(`同梱元が通常のファイル・ディレクトリではありません: ${source}`);
    for (const entry of readdirSync(source, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) throw new Error(`同梱元にシンボリックリンクがあります: ${join(source, entry.name)}`);
      visit(join(source, entry.name), join(targetRelative, entry.name));
    }
  };
  visit(sourceRoot, "SKILL.md");
  visit(refsRoot, "references");
  return output;
}

function runtimeIdentity(runtimeDir) {
  const git = (...args) => execFileSync("git", ["-C", runtimeDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = git("rev-parse", "HEAD");
  const manifest = JSON.parse(readFileSync(join(runtimeDir, ".claude-plugin", "plugin.json"), "utf8"));
  if (typeof manifest.version !== "string" || manifest.version.length === 0) throw new Error("取得物の .claude-plugin/plugin.json に version がありません");
  const version = manifest.version;
  return { version, commit };
}

function externalSkillLink(skillsDir, internalSkillDir) {
  if (typeof skillsDir !== "string" || skillsDir.length === 0) throw new TypeError("skillsDir は空でないパスで指定してください");
  const destinationRoot = resolve(skillsDir);
  const target = join(destinationRoot, "branch-release-workflow");
  assertNoSymlinkAncestors(destinationRoot);
  let current = destinationRoot;
  const missing = [];
  while (!existsSync(current)) {
    missing.unshift(current);
    const parent = dirname(current);
    if (parent === current) throw new Error(`探索先を作成できません: ${destinationRoot}`);
    current = parent;
  }
  for (const dir of missing) mkdirSync(dir);
  ensureDirectory(destinationRoot);
  try {
    const stat = lstatSync(target);
    if (!stat.isSymbolicLink() || resolve(destinationRoot, readlinkSync(target)) !== resolve(internalSkillDir)) {
      throw new Error(`明示された探索先に別の項目があります。既存項目を保持します: ${target}`);
    }
    return false;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  symlinkSync(internalSkillDir, target, "dir");
  return true;
}

async function installRepoFromSource({ repoDir, skillsDir, sourceUrl = OFFICIAL_SOURCE_URL, featuresText = "" }) {
  const written = [];
  let failedFile = null;
  try {
    if (typeof repoDir !== "string" || repoDir.length === 0) throw new TypeError("repoDir は空でないパスで指定してください");
    if (typeof sourceUrl !== "string" || sourceUrl.length === 0) throw new TypeError("sourceUrl は空でない URL で指定してください");
    if (sourceUrl !== OFFICIAL_SOURCE_URL) throw new Error("通常の導入では公式の取得元だけを使用できます");
    const requestedRoot = resolve(repoDir);
    assertNoSymlinkAncestors(requestedRoot);
    const registration = registrationSourceOf(requestedRoot);
    if (!registration.source) throw new Error("Git linked worktree の登録元を決められません");
    const targetRoot = resolve(registration.source);
    assertNoSymlinkAncestors(targetRoot);
    if (!registration.git) throw new Error("Git 管理下の導入先だけに導入できます");
    const runtime = await ensureRuntime({ repoDir: targetRoot, sourceUrl, timeoutMs: 30_000 });
    if (runtime.status === "unavailable") throw new Error(`取得物を用意できません: ${runtime.reason ?? "理由不明"}`);

    const runtimeDir = runtime.runtimeDir;
    const state = runtimeStatus(runtimeDir);
    const quotedRuntime = `'${runtimeDir.replaceAll("'", "'\\''")}'`;
    if (!state.ok) throw new Error(`取得物の状態を確認できないため、同梱を停止しました: ${state.reason}。確認: git -C ${quotedRuntime} status`);
    if (state.dirty) throw new Error(`取得物に未コミットの変更があるため、記録された Git commit と異なる内容を同梱しません。確認: git -C ${quotedRuntime} status。変更を保管してから取得物を再取得し、導入をやり直してください`);
    const launchSource = join(runtimeDir, ENTRY_SOURCE);
    const launchStat = lstatSync(launchSource);
    if (launchStat.isSymbolicLink() || !launchStat.isFile()) throw new Error(`入口の原本がありません: ${launchSource}`);
    const skillFiles = listSkillFiles(runtimeDir);
    const { version, commit } = runtimeIdentity(runtimeDir);
    const installDir = join(targetRoot, INSTALL_DIR);
    const skillDir = join(targetRoot, SKILL_DIR);
    const vendorPath = join(installDir, VENDOR_NAME);
    const previous = readPreviousVendor(vendorPath);
    const sourceFiles = [
      { source: launchSource, relativePath: join(INSTALL_DIR, "launch.mjs") },
      ...skillFiles.map(({ source, targetRelative }) => ({ source, relativePath: join(SKILL_DIR, targetRelative) })),
    ];
    const fileBytes = new Map(sourceFiles.map(({ source, relativePath }) => [relativePath, readFileSync(source)]));
    const hashes = Object.fromEntries([...fileBytes].sort(([a], [b]) => a.localeCompare(b)).map(([path, bytes]) => [path.split(sep).join("/"), sha256(bytes)]));
    const vendor = { sourceUrl, version, commit, files: hashes };
    const vendorBytes = Buffer.from(`${JSON.stringify(vendor, null, 2)}\n`);

    ensureDirectory(targetRoot);
    for (const { relativePath } of sourceFiles) {
      const target = join(targetRoot, relativePath);
      failedFile = relativePath.split(sep).join("/");
      ensureParentDirectories(targetRoot, target);
      const bytes = fileBytes.get(relativePath);
      const priorHash = previous?.files?.[failedFile];
      if (writeAtomicIfChanged(target, bytes, priorHash)) written.push(failedFile);
    }
    const newFiles = new Set(Object.keys(hashes));
    const retired = [];
    for (const [oldPath, oldHash] of Object.entries(previous?.files ?? {})) {
      if (!isSafePreviousSkillPath(oldPath) || newFiles.has(oldPath)) continue;
      const oldTarget = join(targetRoot, oldPath);
      failedFile = oldPath;
      try {
        assertNoSymlinkAncestors(oldTarget);
        const stat = lstatSync(oldTarget);
        if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`廃止する同梱資料が通常のファイルではありません: ${oldPath}`);
        if (sha256(readFileSync(oldTarget)) !== oldHash) throw new Error(`廃止する同梱資料が vendor.json の記録と一致しません: ${oldPath}`);
        unlinkSync(oldTarget);
        retired.push(oldPath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    failedFile = join(INSTALL_DIR, VENDOR_NAME).split(sep).join("/");
    ensureParentDirectories(targetRoot, vendorPath);
    const previousVendorHash = previous ? sha256(readFileSync(vendorPath)) : null;
    if (writeAtomicIfChanged(vendorPath, vendorBytes, previousVendorHash)) written.push(failedFile);

    const hookResult = installCodexHooks({ repoDir: requestedRoot, featuresText });
    if (hookResult.changes.length > 0) written.push(".codex/hooks.json");

    const notes = [
      "導入先には launch.mjs と .agents/skills/branch-release-workflow/（SKILL.md・references/）を同じ BRW commit から同梱しました。vendor.json に取得元・版・commit・各ファイルの SHA-256 を記録しました。",
      "完結できない部分: Codex はフックを信頼する操作が必要です。取得物が無い環境で初回起動するには取得元へのネットワーク接続が必要です。",
      `Codex skill は導入先内に配置済みです: ${join(targetRoot, SKILL_DIR)}`,
    ];
    if (hookResult.status === "conflict" || hookResult.status === "unsupported") {
      const file = hookResult.file ? relative(hookResult.source ?? targetRoot, hookResult.file).split(sep).join("/") : ".codex/hooks.json";
      notes.push(`Codex hook は ${hookResult.status} [${hookResult.reasonCode}] のため登録されていません (${file}): ${hookResult.reason}`);
    }
    if (skillsDir !== undefined) {
      const linkCreated = externalSkillLink(skillsDir, skillDir);
      notes.push(`明示された探索先 ${resolve(skillsDir)} に導入先内の skill への${linkCreated ? "リンクを作成しました" : "リンクが既にあります"}。`);
    }
    if (retired.length) notes.push(`旧 vendor 記録で管理されていた廃止済み references を撤去しました: ${retired.join(", ")}`);
    if (hookResult.linked) notes.push(`linked worktree では Codex の登録と入口・skill・runtime を親 checkout ${targetRoot} に配置しました。worktree から実行する前に、この配置を含む commit を worktree のブランチへ反映してください。実行コマンドは worktree 自身の頂点を使うため、その commit が無い worktree からは入口を解決できません。runtime は親 checkout の共有場所を使い、別の runtime は作りません。`);
    return { written, hooks: hookResult.status, notes };
  } catch (error) {
    throw new InstallRepoError(`導入に失敗しました${failedFile ? ` (${failedFile})` : ""}: ${error?.message ?? String(error)}`, { written, failedFile, cause: error });
  }
}

/** 導入先の BRW 配布物を置く。通常の呼び出し元は公式 sourceUrl を渡す。 */
export function installRepo(options) {
  return installRepoFromSource(options);
}
