# Recovery

Use the stop code in the error message to choose the next step. A stopped operation has not continued with its requested work.

<a id="stop-words"></a>
## Stop words

| Code | Meaning | Next step |
|---|---|---|
| `invalid-profile` | A required profile value is missing or has the wrong type. | Correct the profile and retry. |
| `unknown-form` | No update strategy matches the installation, or more than one matches. | Follow the update guidance for your host: [Claude Code](install-claude.md#update) or [Codex](install-codex.md#update), then retry. |
| `unknown-current` | The current version cannot be determined because its record is unreadable, has an unsupported format, or has no commit. | Follow the update guidance for your host: [Claude Code](install-claude.md#update) or [Codex](install-codex.md#update), then retry. |
| `unknown-latest` | The latest version could not be retrieved. | Check the network connection and retry. |
| `update-failed` | The update command failed, timed out, or Git rejected it. | Resolve the reported cause, follow the update guidance for your host: [Claude Code](install-claude.md#update) or [Codex](install-codex.md#update), then retry. |
| `update-not-effective` | The update completed, but this run still uses the older version. | Retry once. If the restarted run still reports this code, stop and investigate instead of repeating. |
| `restart-unavailable` | The startup script is missing after the update. | Follow the update guidance for your host: [Claude Code](install-claude.md#update) or [Codex](install-codex.md#update), then retry. |

<a id="restore"></a>
## Restore normal operation

### Record a restriction for this work

To prohibit pushing or pull request creation for a specific work item, record the restriction with `brw work restrict --work <WORK_ID> --no-push` or `brw work restrict --work <WORK_ID> --no-pr`. A recorded restriction cannot be removed.

### Require host approval

To stop declaration-based approval skipping, set the relevant `autoApprove` value to `false` in `.branch-release-workflow.json` and commit the change. Use `commit`, `push`, or `pullRequest` for the operation that should require normal host approval. Setting `push` to `false` also means the agent must leave work unpushed and report that status.

### Remove the host hook

Use the host-specific removal instructions: [Claude Code](install-claude.md#removal) or [Codex](install-codex.md#removal).

For the legacy policy removal procedure, see the [migration guide](migration.md#retired-policy).
