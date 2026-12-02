// BRW_RUN による案内の実行形切替を確認する。単独実行: node tests/brw-run.mjs
import { spawnSync } from "node:child_process";
import { writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "probe") {
  const { classifyCommand } = await import("../scripts/operation-policy.mjs");
  const { normalizeConfig } = await import("../scripts/lib.mjs");
  const { planGate } = await import("../scripts/branch-gate.mjs");
  const cwd = process.cwd();
  const command = "git switch -c dev/brw-run-probe";
  const op = classifyCommand(command, cwd).operations.find((item) => item.kind === "create");
  const output = planGate({
    host: "claude",
    command,
    toolInput: { command },
    op,
    config: normalizeConfig({ workBranches: ["dev/*"], protectedBranches: ["main"], baseBranch: "main" }),
    facts: {
      mainRoot: cwd,
      cwd,
      currentBranch: "main",
      mainBranch: "main",
      worktreeOf: () => null,
      trackedChanges: 0,
      untrackedChanges: 0,
      branchExists: () => ({ local: false, origin: false }),
      declaredAt: () => true,
    },
    hasLeadingCd: false,
    unresolved: op.unresolved,
    here: cwd,
  });
  writeSync(1, output.reason);
} else {
  const file = fileURLToPath(import.meta.url);
  const root = join(dirname(file), "..");
  const run = (runValue) => {
    const env = { ...process.env };
    if (runValue === undefined) delete env.BRW_RUN;
    else env.BRW_RUN = runValue;
    return spawnSync(process.execPath, [file, "probe"], { cwd: root, encoding: "utf8", env });
  };
  const withEnv = run('node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw');
  const withoutEnv = run();
  const expectedDefault = `次に実行: node '${join(root, "scripts", "brw.mjs")}' create dev/brw-run-probe`;
  const ok = withEnv.status === 0 && withoutEnv.status === 0
    && withEnv.stdout.split("\n")[1] === '次に実行: node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw create dev/brw-run-probe'
    && withoutEnv.stdout.split("\n")[1] === expectedDefault;
  console.log(`${ok ? "ok" : "FAIL"} brw-repo-contained/3.1 案内は BRW_RUN を使い、未指定なら従来の絶対パスを使う`);
  if (!ok) {
    console.log(JSON.stringify({ withStatus: withEnv.status, withoutStatus: withoutEnv.status, withError: withEnv.error?.message, withoutError: withoutEnv.error?.message, withEnv: withEnv.stdout, withoutEnv: withoutEnv.stdout, withStderr: withEnv.stderr, withoutStderr: withoutEnv.stderr }, null, 2));
    process.exitCode = 1;
  }
}
