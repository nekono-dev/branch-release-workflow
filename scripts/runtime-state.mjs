// Runtime-specific safety checks shared by setup and fresh-start integration.
import { spawnSync } from "node:child_process";

/** Read runtime dirtiness without allowing Git configuration to invoke external diff tools. */
export function runtimeStatus(runtimeDir, timeoutMs = 5_000) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANG: "C" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM"]) delete env[name];
  const result = spawnSync("git", ["-C", runtimeDir, "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    encoding: "buffer", env, stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.signal || result.status !== 0) {
    return { ok: false, reason: result.error?.message ?? result.stderr?.toString("utf8").trim() ?? `git status が終了コード ${result.status ?? "不明"} で失敗しました` };
  }
  return { ok: true, dirty: result.stdout.length !== 0 };
}
