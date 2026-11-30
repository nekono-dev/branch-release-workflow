# Research & Design Decisions

---
**Purpose**: 削除の対象を、コードと資料の実際の参照から決めた根拠を残す。
---

## Summary
- **Feature**: `brw-prune`
- **Discovery Scope**: Extension（既存の BRW から周辺機能を取り除く。新規の外部依存はない）
- **Key Findings**:
  - プレビュー・配備・Ruleset は、独立したモジュールと、核（`brw.mjs`・`lib.mjs`・`setup-cli.mjs`・`github-client.mjs`）の小さな分岐として結び付いている。
  - 宣言の `preview`・`deploy` は、`lib.mjs` の `normalizeConfig` が生の宣言を展開しているため、検証を消すだけでは残留する。読み捨ての実装では、展開から明示的に除く必要がある。
  - `previewTidy`（`scripts/tidy.mjs`）は名前にプレビューを含むが、作業外の変更の計画表示であり削除対象ではない。
  - 既存の宣言に残った `preview` をエラーにすると、保護ブランチの拒否まで止まるため、読み捨てを既定とした。

## Research Log

### 削除対象の参照の調査（Grep と Read による実測）
- **Context**: 削除の範囲を、推測ではなく参照から決めるため。
- **Sources Consulted**: 追跡ファイルの `git grep`（`preview`・`deploy`・`ruleset`・`wrangler`・`cloudflare`・`urlTemplate` と、日本語の「プレビュー」「配備」「Ruleset」）、`scripts/brw.mjs` のディスパッチ表、`scripts/lib.mjs`、`scripts/setup-cli.mjs`、`scripts/github-client.mjs`、`tests/selftest.mjs` の取り込みと区切り。
- **Findings**:
  - 参照が多い順: `tests/selftest.mjs`（約 129 箇所）、`tests/integration-ruleset.mjs`、`scripts/providers/cloudflare-previews.mjs`、`tests/ruleset-choice.mjs`、`scripts/setup-cli.mjs`、`tests/setup-cli.mjs`、`scripts/ruleset-preflight.mjs`、`scripts/ruleset-inspect.mjs`、`scripts/deploy/cloudflare-workers.mjs`、`scripts/ruleset-apply.mjs`、`scripts/github-client.mjs`、`references/cloudflare-previews.md`、`scripts/brw.mjs`、`scripts/lib.mjs`、`references/setup.md`、`references/config.md`、`scripts/providers/index.mjs`、`SKILL.md`。
  - `brw.mjs` で `preview`・`deploy` を使う箇所は、`create`（push 後のプレビュー URL）、`resume`（同）、`url`、`check`（deploy・provider の検査）、`gen-workflow`、`cleanup`（provider 固有の後始末）、`wrangler-config`、`render-wrangler`。
  - `setup-cli.mjs` の ruleset 関連は、対象の決定（`rulesetTargetOf`・`remotesOf`）、採否（`decideChoice`）、適用（`installRuleset`・`reportApply`）、検査（`reportInspect`・`checkRuleset`）、作業経路（`workRoutes`）、環境変数（`ADMIN_TOKEN_ENV`・`WORK_TOKEN_ENV`）、`--ruleset` の解析。フック導入（`installHooks`）と移行（`migrationOf`・`runMigrate`）は ruleset と無関係。
  - `github-client.mjs` の ruleset 関連は、`RULESET_CREATE_ROUTE`・`BRANCH_RULES_PATH`・`RULE_TYPE`・`badRulesetBody`・`parseRuleset`・`rulesetDifferences`、`dispatch` の `branchRules`・`rulesetCreate` の許可、`listRulesets`・`getRuleset`・`getBranchRules`・`createRuleset`。PR の読み書き（`readPull`・PR 作成・マージ）は独立している。
  - `github-operations.mjs` の `ruleset: ["list", "view", "check"]` は gh コマンドの読み取り分類の 1 行。
  - `lib.mjs` の `parseJsonc`・`lookupVar`・`resolveVars`・`varNames`・`configVarNames`・`urlHost`・`deliveryOf`・`previewAliasOf`・`DEFAULT_BRW_SOURCE`・`validateDeploy`・`validBranchName` は、preview・deploy 以外から使われていない。`aliasOf` は `placement.mjs` と `pr-template.mjs` が使うため残す。
- **Implications**: 削除は「ファイル単位（周辺モジュール）」と「核の分岐単位（呼び出しと検査の行）」の 2 段で行う。核の分岐は関数単位で外す。

### 宣言の読み込み経路（`normalizeConfig` の展開）
- **Context**: 読み捨てを実装するときに、削除した項目が残らないか。
- **Findings**: `normalizeConfig(c)` は `{ baseBranch..., ...c, preview, afterPublish, pullRequest, ... }` の形で、生の宣言 `c` を展開している。`preview` と `deploy` は、展開の後に上書きされない限り、生の値のまま結果に残る。
- **Implications**: 正規化の結果から `preview`・`deploy` を明示的に除く。除かないと、残った値が後続の処理に届くおそれがある（現在は後続が無いが、将来の混入を防ぐ）。

### 既存の宣言に残る項目の扱い（読み捨て・WARN・エラーの比較）
- **Context**: 要件 5.1 から 5.4 の判断。
- **Alternatives Considered**:
  1. エラーにする（`validateConfig` で拒否）: `brw create`・`brw resume`・`brw pr` が、その宣言のあるリポジトリで全て止まる。保護ブランチの拒否（要件 6.1）も、宣言が読めないため止まりうる。
  2. 読み捨て（検証せず、判定に使わない）と `check` での WARN: 動作は変わらない。利用者には `check` で気づかせる。
  3. 無言の読み捨て: 残ったことに利用者が気づけない。
- **Selected Approach**: 2 を採る。
- **Rationale**: 要件 6 の非回帰を最優先にする。WARN は `check` だけに出し、終了コードには含めない。
- **Trade-offs**: 利用者が WARN を見なければ、古い項目は残る。WARN の文言は、残してよいが効果がないことを示す。

### `gh ruleset` の読み取り分類を残す判断
- **Context**: `github-operations.mjs` の分類表に `ruleset` が含まれる。
- **Alternatives Considered**: 1 行を削る。
- **Selected Approach**: 残す。
- **Rationale**: 分類表は機能ではなく、`gh` の呼び出しを読み取りと書き込みに分けるフックの判定である。1 行を削ると `gh ruleset list` が書き込み扱いになり、判定の結果が変わる。判定の変更は本仕様の範囲外（要件 6 の非回帰）。
- **Follow-up**: `brw-core-slim` で分類表を見直す時に判断する。

### 既に導入された Ruleset の扱い
- **Context**: 既存の利用者の GitHub には、`brw-pr-squash` などの Ruleset が残っている可能性がある。
- **Findings**: BRW は Ruleset を削除しない。削除手順は `references/setup.md` の「Ruleset を外す」の節にある。
- **Implications**: 本仕様で節を削ると、残った Ruleset を外す案内が消える。BRW から案内が消えても GitHub 側の Ruleset は残る。対策は `brw-entry-unify` の移行手順で扱う（未決事項）。

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| 段階的な削除（周辺ファイル → 核の分岐 → 資料と試験） | 独立したものから消す | 各段で失敗を局所化できる | 途中で参照切れが起きうる | 採用。タスクの順序に反映 |
| 全部を一度に削除 | 一括で置換 | 作業が短い | 参照の取りこぼしが見つけにくい | 不採用 |
| 削除済みの機能を無効化フラグで残す | 設定で止める | 戻しやすい | 核の複雑さが残り、目的（簡略化）に反する | 不採用（破壊的変更を許す決定） |

## Design Decisions

### Decision: 削除済みの宣言項目は読み捨てる（エラーにしない）
- **Context**: 要件 5。既存の宣言に `preview`・`deploy` が残る。
- **Selected Approach**: 検証と正規化から外し、`loadConfig` が読み捨てた項目名を返す。`brw check` だけが WARN を出す。
- **Rationale**: 要件 6 を守る。エラーにすると、残った宣言のリポジトリで保護ブランチの拒否が止まる。
- **Follow-up**: 利用者が承認しない場合は、設計を見直す。

### Decision: 核の分岐は関数単位で外す（ファイル単位の削除は周辺だけ）
- **Context**: `brw.mjs`・`setup-cli.mjs`・`github-client.mjs` は核のファイルであり、残す部分が多い。
- **Selected Approach**: 周辺ファイルは削除し、核のファイルは削除対象の関数・分岐・引数だけを外す。
- **Rationale**: 要件 6 の振る舞いを変えないため。

### Decision: `previewTidy` と `tidy.mjs` は残す
- **Context**: 名前にプレビューを含む。
- **Selected Approach**: 残す。
- **Rationale**: PR 本文の計画表示で使われ、プレビュー URL の機能ではない。

## Risks & Mitigations
- 参照の取りこぼし（削除後に import が壊れる） — 削除の後、`tests/selftest.mjs` の読み込みと、追跡ファイルに対する識別子の検索（要件 7.2）で確かめる。`tests/support/import-scan.mjs` は fresh-start 部品の走査用で、ここでは使わない。
- 核の振る舞いの変化（非回帰） — `tests/selftest.mjs` の残る項目（拒否・作成・公開・片付け・再開・導入）を、削除の前後で通す。
- 既存の宣言の WARN の文言が長い — 1 行に収める。
- 既に導入された Ruleset の案内の消失 — 未決事項として `brw-entry-unify` に引き継ぐ。
- 利用者の古いクローンに残る `brw/ruleset-choice.json` — BRW は読まないため害はない。削除もしない（記録の掃除は利用者の判断）。

## References
- `.kiro/specs/brw-prune/brief.md` — 問題・範囲・境界。
- `.kiro/steering/roadmap.md`「Phase 2: BRW の簡略化」 — 削除の順序と共通の制約。
