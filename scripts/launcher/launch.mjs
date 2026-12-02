// 導入先へ単独でコピーされる入口。取得物の配置先は、このファイルが属する Git worktree から導く。
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const gitEnvironment = () => {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANG: "C" };
  // 呼び出し元の Git 環境変数で別リポジトリへ向けられないようにする。
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM"]) {
    delete env[name];
  }
  return env;
};

const gitCommonDirOf = (directory) => {
  const result = spawnSync("git", ["-C", directory, "rev-parse", "--path-format=absolute", "--is-inside-work-tree", "--git-common-dir"], {
    encoding: "utf8",
    env: gitEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
  });
  const values = result.status === 0 ? result.stdout.trim().split(/\r?\n/) : [];
  if (result.error || values.length !== 2 || values[0] !== "true" || !isAbsolute(values[1])) {
    const detail = result.error?.message ?? result.stderr?.trim();
    throw new Error(`入口の場所から Git リポジトリを解決できません${detail ? `: ${detail}` : ""}`);
  }
  return resolve(values[1]);
};

/** 入口のファイルが属する通常の導入先 clone の本体ルートを返す。 */
export function mainRepoOf(launchFile = fileURLToPath(import.meta.url)) {
  if (typeof launchFile !== "string" || launchFile.length === 0) {
    throw new TypeError("入口のファイルパスが必要です");
  }
  const entry = resolve(launchFile);
  const absoluteCommonDir = gitCommonDirOf(dirname(entry));

  // 標準 clone/worktree では共通 Git ディレクトリは <本体>/.git。
  // 別配置の git dir から誤った runtime の場所を推測しない。
  if (absoluteCommonDir.split(/[\\/]/).at(-1) !== ".git") {
    throw new Error("Git の共通ディレクトリが <本体>/.git ではないため、入口の本体を解決できません");
  }
  return dirname(absoluteCommonDir);
}

/** `<本体>/.worktree/.brw/runtime/` を返す。解決不能時は曖昧な fallback をせず失敗する。 */
export function resolveRuntimeDir(launchFile = fileURLToPath(import.meta.url)) {
  return join(mainRepoOf(launchFile), ".worktree", ".brw", "runtime");
}
