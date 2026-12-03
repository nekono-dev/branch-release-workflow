// 導入状態の読み取り専用検査。ファイル・Git 状態・外部設定は変更しない。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { detectLegacy } from "./legacy-clean.mjs";
import { mergeCodexHooks, registrationSourceOf } from "./hook-install.mjs";
import { BRW_RUN } from "./brw-cmd.mjs";
import { ignoreStatus, ignoreWarning } from "./placement.mjs";

const INSTALL = ".agent-hooks/branch-release-workflow";
const SKILL = ".agents/skills/branch-release-workflow";
const RUNTIME = ".worktree/.brw/runtime";
const OFFICIAL = "https://github.com/nekono-dev/branch-release-workflow.git";
const SHA = /^sha256:[0-9a-f]{64}$/;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const finding = (code, message, fix, file) => ({ code, ...(file ? { file } : {}), message, fix });
const sha256 = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANG: "C" };
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM"]) delete GIT_ENV[key];

// Reject symlinked path components before opening a file. This keeps manifest and home paths inside their declared roots.
function regularFile(root, rel) {
  if (typeof rel !== "string" || rel.includes("\\") || rel.startsWith("/") || rel.split("/").some((p) => !p || p === "." || p === "..")) return null;
  const target = resolve(root, rel);
  const back = relative(resolve(root), target);
  if (back === ".." || back.startsWith(`..${sep}`) || isAbsolute(back)) return null;
  let current = resolve(root);
  try {
    const rootStat = lstatSync(current);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || realpathSync(current) !== current) return null;
    for (const part of rel.split("/")) {
      current = join(current, part);
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) return null;
      if (current !== target && !stat.isDirectory()) return null;
      if (current === target && !stat.isFile()) return null;
    }
    return target;
  } catch { return null; }
}

function gitRead(cwd, args) {
  return spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"], timeout: 5000 });
}

function readJson(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch { return null; }
}

function vendorPathToRuntime(path) {
  const launch = `${INSTALL}/launch.mjs`;
  if (path === launch) return "scripts/launcher/launch.mjs";
  if (path === `${SKILL}/SKILL.md`) return "SKILL.md";
  const prefix = `${SKILL}/references/`;
  if (path.startsWith(prefix)) return path.slice(SKILL.length + 1);
  return null;
}

function safeVendorEntries(files) {
  if (!isObject(files)) return [];
  return Object.entries(files).filter(([path, digest]) => {
    const dest = vendorPathToRuntime(path);
    return dest !== null && SHA.test(digest) && !dest.includes("\\") && !dest.startsWith("/") && dest.split("/").every((part) => part && part !== "." && part !== "..");
  });
}

function hasBrwHook(value) {
  if (Array.isArray(value)) return value.some(hasBrwHook);
  if (!isObject(value)) return false;
  if (typeof value.command === "string" && (/^node "\$\(git rev-parse --show-toplevel\)\/\.agent-hooks\/branch-release-workflow\/launch\.mjs" hook codex (?:PreToolUse|PermissionRequest|PostToolUse|Stop|UserPromptSubmit)$/.test(value.command)
    || /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/agent-hooks\.mjs" claude (?:PreToolUse|PostToolUse|Stop|UserPromptSubmit)$/.test(value.command)
    || /^node '(?:[^']|'\\'')*\/branch-release-workflow\/scripts\/agent-hooks\.mjs' (?:claude|codex) (?:PreToolUse|PermissionRequest|PostToolUse|Stop|UserPromptSubmit)$/.test(value.command))) return true;
  return Object.values(value).some(hasBrwHook);
}

function hasDuplicateCodexRegistration(root) {
  const file = regularFile(root, ".codex/hooks.json");
  if (!file) return false;
  let doc;
  try { doc = JSON.parse(readFileSync(file, "utf8")); } catch { return false; }
  return mergeCodexHooks(doc).reasonCode === "duplicate-managed";
}

function shellQuote(value) { return `'${value.replace(/'/g, `'\\''`)}'`; }

function pluginRecords(home, projectRoots, runtimeVersion, runtimeCommit) {
  const relRecord = ".claude/plugins/installed_plugins.json";
  const recordPath = regularFile(home, relRecord);
  const records = recordPath ? readJson(recordPath) : null;
  const file = join(home, relRecord);
  if (!isObject(records) || records.version !== 2 || !isObject(records.plugins)) return { file, items: [], malformed: false };
  const items = [];
  for (const [key, list] of Object.entries(records.plugins)) {
    if (!/^branch-release-workflow@[^@/]+$/i.test(key) || !Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isObject(entry) || typeof entry.installPath !== "string") continue;
      if (entry.scope === "project" && (typeof entry.projectPath !== "string" || !projectRoots.has(resolve(entry.projectPath)))) continue;
      if (entry.scope !== "project" && entry.scope !== "user") continue;
      const installPath = resolve(entry.installPath);
      const relativePath = relative(resolve(home), installPath);
      if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) continue;
      const manifestPath = regularFile(home, `${relativePath.split(sep).join("/")}/.claude-plugin/plugin.json`);
      if (!manifestPath) continue;
      const manifest = readJson(manifestPath);
      if (isObject(manifest) && typeof manifest.version === "string") {
        const mismatch = runtimeVersion !== null && (manifest.version !== runtimeVersion || (typeof entry.version === "string" && entry.version !== runtimeVersion)
          || (runtimeCommit !== null && typeof entry.gitCommitSha === "string" && entry.gitCommitSha !== runtimeCommit));
        items.push({ key, entry, manifest, manifestPath, mismatch });
      }
    }
  }
  return { file, items, malformed: false };
}

/** 導入の状態を読み取りだけで検査し、各項目に 1 件の修正コマンドを添える。 */
export function checkInstall({ repoDir, home }) {
  const findings = [];
  if (typeof repoDir !== "string" || typeof home !== "string") return { findings };
  let requested;
  try { requested = realpathSync(repoDir); } catch { return { findings }; }
  let registration;
  try { registration = registrationSourceOf(requested); } catch { return { findings }; }
  if (!registration?.source || !registration.git) return { findings };
  let root;
  try { root = realpathSync(registration.source); } catch { return { findings }; }

  // Scan only tracked files in BRW's committed installation surface.
  const tracked = gitRead(root, ["ls-files", "-z", "--", ".codex/hooks.json", `${INSTALL}/`, `${SKILL}/`]);
  if (!tracked.error && tracked.status === 0) {
    for (const rel of tracked.stdout.split("\0").filter(Boolean)) {
      if (!rel.startsWith(`${INSTALL}/`) && !rel.startsWith(`${SKILL}/`) && rel !== ".codex/hooks.json") continue;
      const file = regularFile(root, rel);
      if (!file) continue;
      let text;
      try { text = readFileSync(file, "utf8"); } catch { continue; }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (/(?:\/home\/[^/\s"']+|\/Users\/[^/\s"']+|\/root(?:\/|\b)|[A-Za-z]:\\Users\\[^\\\s"']+)/.test(lines[i])) {
          findings.push(finding("absolute-path", `${rel}:${i + 1} に利用者固有の絶対パスがあります。`, `vi +${i + 1} -- ${shellQuote(rel)}`, `${rel}:${i + 1}`));
        }
      }
    }
  }

  const ignore = ignoreStatus(root);
  if (ignore === "not-ignored") {
    findings.push(finding("runtime-not-ignored", ignoreWarning().join(" "), "printf '\\n/.worktree/\\n' >> .gitignore", ".gitignore"));
  }

  const vendorFile = regularFile(root, `${INSTALL}/vendor.json`);
  const vendor = vendorFile ? readJson(vendorFile) : null;
  let installDirPresent = false;
  try { const st = lstatSync(join(root, INSTALL)); installDirPresent = !st.isSymbolicLink() && st.isDirectory() && realpathSync(join(root, INSTALL)) === join(root, INSTALL); } catch {}
  const runtime = join(root, RUNTIME);
  let runtimeRoot = null;
  try {
    if (realpathSync(runtime) === resolve(runtime) && lstatSync(runtime).isDirectory()) runtimeRoot = runtime;
  } catch {}
  let runtimeVersion = null;
  let runtimeCommit = null;
  let runtimeStatus = null;
  if (runtimeRoot) {
    const gitMarker = join(runtimeRoot, ".git");
    let safeGitRoot = false;
    try { const st = lstatSync(gitMarker); safeGitRoot = !st.isSymbolicLink() && st.isDirectory() && realpathSync(runtimeRoot) === resolve(runtimeRoot); } catch {}
    const top = safeGitRoot ? gitRead(runtimeRoot, ["rev-parse", "--show-toplevel"]) : null;
    if (top?.status === 0 && resolve(top.stdout.trim()) === resolve(runtimeRoot)) {
      const head = gitRead(runtimeRoot, ["rev-parse", "HEAD"]);
      if (!head.error && head.status === 0 && /^[0-9a-f]{40}$/i.test(head.stdout.trim())) runtimeCommit = head.stdout.trim();
      runtimeStatus = gitRead(runtimeRoot, ["-c", "core.fsmonitor=false", "status", "--porcelain", "--untracked-files=all"]);
      const manifestPath = regularFile(runtimeRoot, ".claude-plugin/plugin.json");
      const manifest = manifestPath ? readJson(manifestPath) : null;
      if (isObject(manifest) && typeof manifest.version === "string") runtimeVersion = manifest.version;
    }
  }

  if (isObject(vendor) && vendor.sourceUrl === OFFICIAL && typeof vendor.version === "string" && vendor.version.length > 0 && typeof vendor.commit === "string" && /^[0-9a-f]{40}$/i.test(vendor.commit) && isObject(vendor.files)) {
    const entries = safeVendorEntries(vendor.files);
    if (entries.length !== Object.keys(vendor.files).length || entries.length === 0) {
      findings.push(finding("vendor-drift", "vendor.json のファイル一覧に不正な相対パス・ハッシュ、または空の記録があります。", `${BRW_RUN} setup`, `${INSTALL}/vendor.json`));
    }
    let commitMismatch = false;
    if (runtimeRoot !== null && runtimeCommit !== null) commitMismatch = runtimeCommit !== vendor.commit;
    if (runtimeVersion !== null && vendor.version !== runtimeVersion) commitMismatch = true;
    for (const [rel, digest] of entries) {
      const bundled = regularFile(root, rel);
      const runtimeRel = vendorPathToRuntime(rel);
      const runtimeFile = runtimeRoot && runtimeRel ? regularFile(runtimeRoot, runtimeRel) : null;
      let mismatch = commitMismatch;
      try { mismatch ||= !bundled || sha256(readFileSync(bundled)) !== digest || (runtimeRoot !== null && (!runtimeFile || sha256(readFileSync(runtimeFile)) !== digest)); } catch { mismatch = true; }
      if (mismatch) findings.push(finding("vendor-drift", `${rel} の同梱内容・vendor.json の記録・取得物の内容に食い違いがあります。`, `${BRW_RUN} setup`, rel));
    }
  } else if (vendorFile || installDirPresent) {
    findings.push(finding("vendor-drift", `${INSTALL}/vendor.json がありません、読み取れないか、記録の形式が不正です。`, `${BRW_RUN} setup`, `${INSTALL}/vendor.json`));
  }

  if (runtimeStatus && !runtimeStatus.error && runtimeStatus.status === 0 && runtimeStatus.stdout.trim()) {
    findings.push(finding("runtime-modified", `取得物に未コミットの変更があります: ${runtimeStatus.stdout.trim().split(/\r?\n/).slice(0, 5).join("、")}。内容を確認し、必要な変更を保全してから取得物を取り直してください。`, "git -C .worktree/.brw/runtime status --short", `${RUNTIME}/`));
  }

  const skill = join(root, SKILL);
  const skillFile = regularFile(root, `${SKILL}/SKILL.md`);
  let skillDirOk = false;
  try { skillDirOk = realpathSync(skill) === resolve(skill) && lstatSync(skill).isDirectory(); } catch {}
  if (!skillDirOk || !skillFile) {
    findings.push(finding("skill-missing", `${SKILL}/SKILL.md がありません、または skill が導入先内の実ファイルではありません。`, `${BRW_RUN} setup`, `${SKILL}/SKILL.md`));
  }

  const projectRoots = new Set([root, registration.worktree].filter((path) => typeof path === "string").map((path) => resolve(path)));
  const plugins = pluginRecords(resolve(home), projectRoots, runtimeVersion, runtimeCommit);
  const settingsPaths = [".claude/settings.json", ".claude/settings.local.json"];
  let duplicateEntry;
  for (const projectRoot of projectRoots) {
    duplicateEntry = settingsPaths.find((rel) => {
      const f = regularFile(projectRoot, rel);
      if (!f) return false;
      try { return hasBrwHook(JSON.parse(readFileSync(f, "utf8"))); } catch { return false; }
    });
    if (duplicateEntry) { duplicateEntry = join(projectRoot, duplicateEntry); break; }
  }
  const codexDuplicate = hasDuplicateCodexRegistration(root);
  if (codexDuplicate) {
    findings.push(finding("registration-duplicate", ".codex/hooks.json の同じイベント・matcher に BRW hook が二重登録されています。", "vi .codex/hooks.json", ".codex/hooks.json"));
  } else if (plugins.items.length > 0 && duplicateEntry) {
    findings.push(finding("registration-duplicate", `Claude のプラグインと ${duplicateEntry} の両方に BRW hook の登録があります。同じホストで二重に実行されます。`, `vi ${shellQuote(duplicateEntry)}`, duplicateEntry));
  }
  for (const item of plugins.items) {
    if (item.mismatch) findings.push(finding("registration-mismatch", `Claude の登録 ${item.key} は版 ${item.manifest.version}（記録: ${item.entry.version ?? "不明"}）で、取得物の版 ${runtimeVersion ?? "不明"} または commit と食い違います。`, `claude plugin update ${shellQuote(item.key)}`, `${plugins.file} (${item.key})`));
  }

  let legacy = [];
  try { legacy = detectLegacy({ home: resolve(home) }); } catch {}
  const broken = legacy.find((item) => item.kind === "launcher" && item.brwOwned && /参照先が無い/.test(item.reason ?? ""));
  if (broken) findings.push(finding("legacy-launcher-broken", `旧起動スクリプト ${broken.path} は存在しない参照先を指しています。`, `${BRW_RUN} setup --clean-legacy`, broken.path));

  return { findings };
}
