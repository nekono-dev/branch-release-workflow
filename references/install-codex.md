# Codex installation

This guide installs BRW inside the target repository. The shared procedure and rules are in [the BRW skill](../SKILL.md).

## Installation

Create and commit the repository declaration as required by [the shared declaration procedure](../SKILL.md#declaration-source) before running setup.

Use Node.js 22 or later and Git. The first setup retrieves BRW's shared runtime from the official GitHub repository, so GitHub network access is required. The runtime is shared by the repository and its linked worktrees at `.worktree/.brw/runtime/`; it is not committed.

If the repository does not yet have the BRW launcher, run setup from a BRW checkout while the target repository is the current directory:

```sh
node /path/to/branch-release-workflow/scripts/brw.mjs setup
```

Once installed, use the repository launcher:

```sh
node .agent-hooks/branch-release-workflow/launch.mjs brw setup
```

Setup writes the launcher to `.agent-hooks/branch-release-workflow/launch.mjs`, the skill's real files to `.agents/skills/branch-release-workflow/`, the installation record to `.agent-hooks/branch-release-workflow/vendor.json`, and BRW's relative hook registration to `.codex/hooks.json`. Review and commit these files. If you explicitly need the skill exposed through another Codex skill search directory, pass `--skills-dir <dir>`; otherwise omit it.

## Activation

Open Codex's `/hooks` view, inspect the BRW commands, and approve trust there. Setup does not change Codex's trust state. Keep `.codex/hooks.json` tracked in the parent checkout.

For a linked worktree, Codex reads the parent checkout's hook definitions when the worktree has a `.codex/` directory. BRW enables that directory when setting up or creating the worktree. Commit the parent registration before relying on it, and do not add another hook entry for BRW in the linked worktree; that would run BRW twice. The skill files are available in each worktree after the setup commit is present there.

Add this one-line instruction to the repository's `AGENTS.md`:

> Before each Git commit or push, run `node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw guard '<exact git commit or push command>'` and follow its result.

The root lookup makes the instruction work from repository subdirectories.

## Update

A new shared runtime is fetched during `brw create` and a named `brw resume`. To refresh the committed launcher, skill files, and `vendor.json` from that runtime, run:

```sh
node .agent-hooks/branch-release-workflow/launch.mjs brw setup
```

Review and commit any changed installation files. Runtime updates and bundled-file synchronization are separate: `create` or named `resume` updates the shared runtime, while `setup` copies the launcher and skill into the repository and refreshes their record.

## Verification

Run the installation and declaration checks from any directory in the repository:

```sh
node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw check
```

Confirm that the output reports a valid declaration, the bundled files match `vendor.json` and the runtime, and the expected registrations are present. Also confirm that Codex has trusted BRW in `/hooks`. The same root-based invocation works from subdirectories and linked worktrees.

## Removal

To inspect older BRW installation locations, run `node .agent-hooks/branch-release-workflow/launch.mjs brw setup --clean-legacy`. It lists candidates without deleting them. Run the same command with `--yes` only after the user has explicitly approved removal. This cleanup does not replace removing the current repository hook entries.

In the tracked `.codex/hooks.json`, remove only entries that exactly match BRW's managed commands, and preserve every other hook and setting. Remove BRW's tracked launcher, skill files, and `vendor.json` only when decommissioning BRW from the repository; do not remove unrelated files. Inspect and clean legacy locations before removing the launcher so the cleanup command remains available.
