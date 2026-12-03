# Claude Code installation

Use the same `SKILL.md` and BRW scripts as Codex. This guide covers only the Claude Code entry point.

## Installation

Install the plugin from the GitHub marketplace:

```sh
claude plugin install branch-release-workflow --marketplace nekono-dev/branch-release-workflow --scope project
```

If the marketplace is already configured for the project, install the plugin by name from that marketplace. For local development from a checkout, Claude Code can load the checkout with `claude --plugin-dir <path-to-checkout>`.

## Activation

For team and CI use, add the marketplace and enable the plugin in the repository's `.claude/settings.json`, then commit that file:

```json
{
  "extraKnownMarketplaces": {
    "nekono-dev": { "source": { "source": "github", "repo": "nekono-dev/branch-release-workflow" } }
  },
  "enabledPlugins": { "branch-release-workflow@nekono-dev": true }
}
```

The plugin installs hooks that can affect tool execution. Show the settings change and get the user's approval before writing it. Create and commit the repository declaration as required by [the shared declaration procedure](../SKILL.md#declaration-source).

## Update

<a id="update"></a>

Update the installed marketplace plugin once with:

```sh
claude plugin update branch-release-workflow@nekono-dev
```

Restart Claude Code when the update command requests it. For noninteractive CI jobs that load a checkout with `--plugin-dir`, update the checkout using the CI's normal pinned-revision or checkout process.

## Verification

Run `brw check` in the target repository and confirm the declaration is recognized. Confirm the BRW hooks are loaded by checking Claude Code's hook status or hook output for the plugin's `PreToolUse`, `PostToolUse`, `Stop`, and `UserPromptSubmit` events. The plugin's `PreToolUse` hook also guards Claude Code's built-in `EnterWorktree` tool. To enter an existing BRW worktree, pass its path (for example, the path returned by `brw resume`) and have the user approve the prompt. Use `brw create` to create a new work branch; `EnterWorktree` does not replace it.

For CI, clone or check out the plugin and load it with Claude Code's noninteractive mode:

```sh
git clone --depth 1 https://github.com/nekono-dev/branch-release-workflow.git "$RUNNER_TEMP/brw"
claude -p "<task>" --plugin-dir "$RUNNER_TEMP/brw"
```

Configure the CI job with its required Claude credentials. It uses the checked-out repository's committed declaration, so ensure that declaration is registered and that any CI-created branch matches it.

## Removal

<a id="removal"></a>

Disable the plugin with `claude plugin disable branch-release-workflow@nekono-dev`. For repository activation, remove the plugin entry from `.claude/settings.json` (and the marketplace entry if no longer needed). Show the change and get the user's approval before writing it because disabling the plugin changes which hooks run.
