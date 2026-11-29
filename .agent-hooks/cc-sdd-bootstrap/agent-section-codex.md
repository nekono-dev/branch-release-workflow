<!-- cc-sdd-bootstrap:begin（この区画は cc-sdd の導入のたびに書き足される。編集しない） -->

This section is written by cc-sdd-bootstrap installs. Do not edit it directly.

Do not edit `.agent-hooks/cc-sdd-bootstrap/` directly either. Change it by running the install command again, and review the changes with git.

Before starting work, read the project rules in `.kiro/steering/` (`product.md`, `tech.md`, `structure.md`, and any project documents).

Skills that are not in the skill list: read `.agents/skills/<name>/SKILL.md` directly and follow its steps to the end. If the file cannot be found, check the install and retry. Do not proceed with development until the file is readable.

Request type to skill: new feature ideas and splitting: `$kiro-discovery`; progress check: `$kiro-spec-status`; gap with existing code: `$kiro-validate-gap`; design review: `$kiro-validate-design`; final check after implementation: `$kiro-validate-impl`; steering upkeep: `$kiro-steering`; before claiming completion: `$kiro-verify-completion`.

Delegation to subagents (other models that the orchestrator hands work to). The tier in parentheses is model strength; a larger number is higher. Tier 4 is never used for subagents, and each role is capped at `subagents.maxModel.<provider>` (default tier 3).

| Orchestrator | Implement / fix | Review / debug | Investigate |
|---|---|---|---|
| Haiku (1) | orchestrator itself | Luna | Luna |
| Sonnet (2) | Haiku | Terra | Luna |
| Opus (3) | Sonnet | Sol | Luna |
| Fable (4) | Opus | Sol | Terra |
| Luna (1) | orchestrator itself | Haiku | Haiku |
| Terra (2) | Luna | Sonnet | Haiku |
| Sol (3) | Terra | Opus | Haiku |
| Astra (4) | Sol | Opus | Sonnet |

Implementation uses the same provider one tier below the orchestrator (the orchestrator itself at the lowest tier). Review and debug root-cause work use the other provider, at or below the orchestrator's tier. Investigation uses the other provider, two tiers below the orchestrator (lowest tier 1).

Before each launch, get the name with the current model. Set `--role` to the work's role (`implement`, `review`, `debug`, or `investigate`); the example uses `implement`: `node .agent-hooks/cc-sdd-bootstrap/delegate.mjs --resolve-model --from codex --role implement --orchestrator-model <your model>`. The output is one line: `<name> <effort>`.

- Launch (Codex): use `cc_sdd_implement` as `agent_type`, pass the resolved name as `model` and the effort as `reasoning_effort`, and set `fork_turns` to `none`.

For the other provider, use `--role review`, `--role debug`, or `--role investigate` with `--instructions <file>`, for example: `node .agent-hooks/cc-sdd-bootstrap/delegate.mjs --from codex --role review --orchestrator-model <your model> --instructions <file>`.

Put instruction files in `~/.cache/cc-sdd-bootstrap-scratch/` (not in the repository or `/tmp`). Each file states the scope, required rules, forbidden operations, and output format. Do not rely on the subagent reading CLAUDE.md or AGENTS.md.

Run write-capable subagents one at a time, and do not run read-only subagents while one is writing.

<!-- cc-sdd-bootstrap:end -->
