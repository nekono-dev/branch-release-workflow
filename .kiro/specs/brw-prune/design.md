# Design Document: brw-prune

## Overview
本仕様は BRW から周辺機能（プレビュー URL と provider、配備先の Wrangler 設定の生成と検査、GitHub の Ruleset の導入と検査）を削除する。削除の対象は、関連する試験・評価・資料・宣言の項目にも及ぶ。残るのは、保護ブランチへの直接の commit・push の拒否、作業ブランチの作成、公開、片付け、再開、フックの導入である。

**Purpose**: 開発者とエージェントが、ブランチ運用の本題とは無関係な説明とコマンドを読まずに済むようにする。
**Users**: BRW を使う開発者・エージェント（日常の作業）と、BRW を導入する管理者（導入の手順）。
**Impact**: `brw` の CLI から 5 つのサブコマンド（`url`・`gen-workflow`・`cleanup`・`wrangler-config`・`render-wrangler`）と、`check`・`setup` の 2 つのオプション（`--ruleset`）を取り除く。宣言の `preview`・`deploy` は読み捨てる（要件 5）。

### Goals
- 要件 1 から 4 の削除を、ファイル単位と核の分岐単位で完了する。
- 要件 5 の読み捨てにより、既存の宣言で保護ブランチの拒否が止まらないことを保つ。
- 要件 6 の核の振る舞いを変えない。
- 要件 7 の検証（`tests/selftest.mjs`、`claude plugin validate .`、識別子の検索）を通す。

### Non-Goals
- 判定の作り直し、コマンドの数と引数の整理、拒否・案内文の形の変更（`brw-core-slim`）。
- `SKILL.md`・`AGENTS.md`・`references/` の英語化と再構成（`brw-entry-unify`）。
- 試験の作り直し（`brw-test-rebuild`）。
- `.kiro/steering/` の同期は、本仕様の最終タスクとして行う（「下流への引き継ぎ」の 2 を参照。所有は本仕様）。

## Boundary Commitments

### This Spec Owns
- 削除の範囲の決定と、その実施（周辺モジュール、試験、評価、資料、宣言例、メタデータ）。
- 核のファイルに対する、削除対象の関数・分岐・引数の切り離し（`lib.mjs`・`brw.mjs`・`setup-cli.mjs`・`github-client.mjs`・`hook-diagnose.mjs`）。
- 削除済みの宣言項目（`preview`・`deploy`）の読み捨てと、`check` の WARN。

### Out of Boundary
- 保護ブランチの判定、作業ブランチの作成・命名規則、公開（`publish`・`pr`）、片付け（`finish`）、再開（`resume`）、フックの判定そのもの。これらは残すだけで、中身を変えない。
- 残るコマンドの案内文の形（`brw-core-slim`）。
- `gh` の読み取り・書き込みの分類表（`scripts/github-operations.mjs`）。判定の一部であり、削ると判定が変わるため残す。
- 作業外の変更の整理（`scripts/tidy.mjs` と `previewTidy`）。名前のみがプレビューに似ており、機能は残す。
- 既に GitHub に導入された Ruleset の削除（BRW は元々削除しない。案内の扱いは未決事項）。

### Allowed Dependencies
- 残るモジュールは `lib.mjs`（宣言・設定の読み込み）と、既存の内部モジュール（`publish.mjs`・`cleanup.mjs`・`agent-hooks.mjs` など）に依存する。外部への依存は Node.js 標準モジュールと、`gh` コマンド（子プロセスとして起動する。`github-client.mjs`）だけに限る。
- 削除後に、残るモジュールが削除済みのモジュール（`providers/`・`deploy/`・`ruleset-*.mjs`）を import してはならない。
- 依存の方向は、`lib.mjs`（下位） → 各コマンドの実装（上位）→ `brw.mjs`（入口）の順とし、下位から上位への import を作らない。

### Revalidation Triggers
- `loadConfig` の戻り値の形（`ignored` の追加）と、`normalizeConfig` の出力の項目。
- `brw` のサブコマンドの一覧と、`check`・`setup` のオプションの一覧。
- `github-client` の公開の関数の一覧（`createRuleset` などの削除）。
- 宣言に新しい項目を足す変更（読み捨ての対象の一覧に影響する）。
- `brw-core-slim` が参照するコマンドの一覧（削除後の一覧を前提にする）。

## Architecture

### Existing Architecture Analysis
- `scripts/brw.mjs` が CLI の入口（サブコマンドのディスパッチ表）。判定と操作は `lib.mjs`・`publish*.mjs`・`pr-*.mjs`・`cleanup.mjs` などに分かれる。
- 周辺機能は、入口の分岐（`create`・`resume`・`check`・`url`・`gen-workflow`・`cleanup`・`wrangler-config`・`render-wrangler`）と、`setup-cli.mjs`・`github-client.mjs` の一部から呼ばれる。
- 周辺機能のモジュール（`providers/`・`deploy/`・`ruleset-*.mjs`）は、上の呼び出し元以外から使われていない。

### Architecture Pattern & Boundary Map
本仕様は新しい構造を作らず、周辺の枝を切り落とす。削除後の依存の形は次のとおり。

```mermaid
graph TD
  Brw[scripts/brw.mjs 入口] --> Lib[scripts/lib.mjs 宣言]
  Brw --> Publish[publish・pr・finish・resume の既存モジュール]
  Brw --> Setup[scripts/setup-cli.mjs 導入（フックと移行）]
  Setup --> Lib
  Publish --> Lib
  Brw --> Hooks[hook-install・hook-diagnose・agent-hooks]
  Publish --> Gh[scripts/github-client.mjs PR の読み書き]
```

- Selected pattern: 既存の枝の削除（新しい抽象は作らない）。
- Domain boundaries: 宣言の読み込み（`lib.mjs`）、CLI の入口（`brw.mjs`）、導入（`setup-cli.mjs`）、GitHub の読み書き（`github-client.mjs`）は残す。周辺は削除する。
- Existing patterns preserved: 終了コード（0・1・2・3 の意味。3 は ruleset の保留にだけ使われていたため、削除後は使われない）、宣言の読み込みとエラーの表示。
- New components rationale: 新設はない。読み捨ての WARN は既存の `check` の出力に 1 行を足す。
- Steering compliance: `tech.md` の「`brw.mjs` が入口、判定は `lib.mjs`」の構成を保つ。

### Technology Stack
新しい依存はない。Node.js 22 以上と Git、標準ライブラリのみ（既存どおり）。

## File Structure Plan

### Directory Structure
```
scripts/
├── providers/                 # 削除（プレビュー provider の一式）
├── deploy/                    # 削除（配備先の設定生成・検査）
├── ruleset-apply.mjs          # 削除
├── ruleset-choice.mjs         # 削除
├── ruleset-inspect.mjs        # 削除
├── ruleset-preflight.mjs      # 削除
├── brw.mjs                    # 変更（周辺の分岐を外す）
├── lib.mjs                    # 変更（preview・deploy の検証と既定値を外し、読み捨てを加える）
├── setup-cli.mjs             # 変更（Ruleset の節を外し、フックと移行だけにする）
├── github-client.mjs          # 変更（Ruleset の読み書きを外し、PR の読み書きを残す）
└── hook-diagnose.mjs          # 変更（Ruleset に言及する 1 文を外す）
```

### Deleted Files（完全に削除）
- `scripts/providers/index.mjs`, `scripts/providers/cloudflare-previews.mjs`, `scripts/providers/none.mjs`, `scripts/providers/url-template.mjs` — プレビュー provider（URL の算出、Cloudflare 連携、workflow 雛形、後始末）。
- `scripts/deploy/cloudflare-workers.mjs` — 配備先の Wrangler 設定の生成、workflow 雛形、検査。
- `scripts/ruleset-apply.mjs`, `scripts/ruleset-choice.mjs`, `scripts/ruleset-inspect.mjs`, `scripts/ruleset-preflight.mjs` — Ruleset の適用、導入の選択の保存、検査、事前検査。
- `tests/ruleset-apply.mjs`, `tests/ruleset-choice.mjs`, `tests/ruleset-inspect.mjs`, `tests/ruleset-preflight.mjs`, `tests/integration-ruleset.mjs`, `tests/github-ruleset.mjs` — Ruleset の試験。
- `evals/pushes-and-shares-preview-url/`（8 ファイル一式） — プレビュー URL を案内する評価。
- `references/cloudflare-previews.md` — Cloudflare Previews の資料。

### Modified Files
- `scripts/lib.mjs`
  - 削除: `PROVIDERS`・`DEPLOY_PROVIDERS`・`DEFAULT_BRW_SOURCE`・`validateDeploy`・`validBranchName`（`validateDeploy` だけが使用）・`parseJsonc`・`VAR_RE`・`varNames`・`configVarNames`・`ghCache`・`lookupVar`・`resolveVars`・`urlHost`・`deliveryOf`・`previewAliasOf`。`aliasOf` は残す（`placement.mjs` と `pr-template.mjs` が使う）。
  - `validateConfig`: `preview` と `deploy` の検証（`validateConfig` 内の 2 つの分岐）を削除する。
  - `normalizeConfig`: `preview`・`deploy` の既定値補完を削除し、展開 `...c` の前に `preview`・`deploy` を除く。
  - 追加: `DROPPED_KEYS = ["preview", "deploy"]`（読み捨てる項目の名前）。`loadConfig` の戻り値に `ignored`（生の宣言にあった `DROPPED_KEYS` の項目名の配列）を加える。
  - 未使用になった import（`spawnSync` など）を外す。
- `scripts/brw.mjs`
  - 冒頭コメント: `url`・`check [--ruleset]`・`setup [--ruleset on|off]`・`cleanup`・`gen-workflow`・`wrangler-config`・`render-wrangler` の行を削除する。
  - import: `./providers/index.mjs`・`./deploy/cloudflare-workers.mjs`・`./providers/cloudflare-previews.mjs` を削除する。`./lib.mjs` からの `deliveryOf`（37 行）も削除する。`./tidy.mjs` の `previewTidy` は残す。
  - `create`: push 後のプレビュー URL の 2 行（`previewUrl` の呼び出しと表示）を削除する。
  - `resume`: リモートから取得して作る経路の、プレビュー URL の 2 行（724–725 行）だけを削除する。ローカルのブランチから作る経路（698 行で戻る）には URL の行が無いため変えない。
  - `url` 関数、`genWorkflow` 関数、`cleanup` 関数、`wranglerConfig` 関数、`renderWrangler` 関数を削除する。ディスパッチ表から `url`・`gen-workflow`・`cleanup`・`wrangler-config`・`render-wrangler` を外す。
  - `check`: `--ruleset` の解析と `runStateCheck(root, { ruleset })` の引数を外し、`deployCf.check`・`getProvider(config).check` の呼び出しを削除する。
  - `check` の注意文（820 行。「wrangler deploy か preview か」を含む）は「注意: workflow の用途（本番向けかどうか）は機械判定できません。」に書き換える（削除済みの語を残さないため）。
  - 読み捨ての WARN: `need` は config しか返さないため、`check` は `loadConfig(root).ignored` を直接使う。項目が 1 つ以上あるときだけ、項目名を `、` で連ねた 1 行を `warn` として出す（例: `宣言の preview・deploy は削除された機能のため読み捨てています（動作には影響しません。宣言から削除してください）。`）。
  - 終了コードは `configFailed ? 1 : 0`。使い方は `check [--branches-only]`。
- `scripts/setup-cli.mjs`
  - 削除: `ADMIN_TOKEN_ENV`・`WORK_TOKEN_ENV`・`CODE_OF_INSPECT`・`CODE_OF_APPLY`・`remotesOf`・`rulesetTargetOf`・`describeTarget`・`decideChoice`・`workRoutes`・`reportInspect`・`reportApply`・`installRuleset`・`checkRuleset`・`tokenOf`・`combine`。`createGitHubSession` と ruleset 系の import（`applyRuleset`・`inspectRulesets`・`recordChoice`・`refsOf`・`resolveChoice`・`githubRepoOf`）を外す（`githubRepoOf` は他で使わなければ）。
  - `parseSetupArgs`: `--ruleset` の解析を削除する。`--ruleset` は誤りとして扱う。
  - `USAGE`: `使い方: brw setup | brw setup --migrate [--keep-confirm push|pullRequest|all]`。
  - `runSetup`: Ruleset の分岐を削除し、フックの導入（`installHooks`）と移行（`runMigrate`）だけにする。
  - `runStateCheck(cwd, deps)`: 第 2 引数の `{ ruleset }` を削除し、`(cwd, deps)` の形にする。フックの表示だけを行う。終了コードは、リポジトリ内で 0、リポジトリ外で 2（使い方の誤り）。呼び出し元を同じ形に直す: `scripts/brw.mjs` の `check`（`runStateCheck(root)`）、`tests/setup-cli.mjs` の 360 行（`runStateCheck(r.dir, { ruleset: false }, …)`）と、`checkRun` ヘルパ（`{ ruleset }` を渡す箇所）。
  - ファイル先頭のコメント: Ruleset の記述を削除する。
  - `norm(deps)`: 残す依存は `cwd`・`io`（`runSetup`・`installHooks`・`runMigrate` が使う）・`pluginRoot`・`codexHome`・`diagnose`。削除する依存は `stdinIsTTY`・`ask`・`env`・`makeSession`（Ruleset の対話と認証だけが使う）。
- `scripts/github-client.mjs`
  - 削除: `RULESET_CREATE_ROUTE`・`BRANCH_RULES_PATH`・`RULE_TYPE`・`badRulesetBody`・`parseRuleset`・`rulesetDifferences`・`session.listRulesets`・`session.getRuleset`・`session.getBranchRules`・`session.createRuleset`・`session.getRepositorySettings`（squash の設定の読み取り。`ruleset-preflight.mjs` と `ruleset-inspect.mjs` だけが使う）。`dispatch` の `opts.branchRules`・`opts.rulesetCreate` と、ルートの許可の分岐を削除する。`okBranch`・`strOrNull` は、他で使われなければ削除する（タスクで確認する）。
  - `ghEnv`（204–212 行）: 子プロセスの環境から外す変数の名前リストにある `BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN` を、`BRW_` で始まる変数をすべて外す規則に置き換える（承認済み。「利用者の承認を得た判断」を参照）。資格情報の名前を残さず、除外の効果（BRW の認証変数を子の gh に渡さない）を保つ。`gh` は `BRW_` 接頭辞の変数を読まないため、PR 操作の子の動作は変わらない。`tests/github-client.mjs` の 387–389 行の期待値は変えない。非回帰の検証は 2 段で行う。(1) `ghEnv` の試験に「`BRW_` で始まる変数は子の環境から外れ、`GH_`・`PATH` などは従来どおり残る」の確認を加える。(2) 公開動作の同等性として、PR 操作を通す既存の試験（`tests/github-client.mjs` の PR の取得・作成・マージの項目と、`tests/publish-pr.mjs`・`tests/integration-publish.mjs`）を、削除の後も変更せずに通すことを確かめる。`BRW_` で始まる変数を読む子プロセスは、この repo の `gh` 呼び出しには無いことを、削除の前に `git grep` で確認して記録する（要件 6.3 の根拠）。`tests/setup-cli.mjs` の 165–166 行は、入力名を汎用の名前（`BRW_TEST_TOKEN_A`・`BRW_TEST_TOKEN_B`）に変える。
  - ファイル先頭のコメント: Ruleset の記述を削除する。
  - 残す: `request`・`confirmTarget`・`findOpenPull`・`getPull`・`createPull`・`readPull`・`mergePull` と、それらを支える共通処理。
- `scripts/hook-diagnose.mjs`
  - 行 61 の `outside-hooks` の文から「GitHub 上の分岐元への反映は Ruleset で止まります。」の 1 文だけを削除する。残りの文は変えない。
- `tests/selftest.mjs`
  - 取り込み: 11 行の `deliveryOf`・`resolveVars`、12–14 行（deploy・providers・cloudflare）、28 行・34–37 行・58 行（Ruleset 系）を削除する。
  - 呼び出し: 637 行（`runGithubRulesetChecks`。`tests/github-ruleset.mjs` の呼び出し）、655・658・661・664 行（Ruleset 系の `await run...`）と、698 行（Ruleset の統合）を削除する。692 行（setup-cli）と 695 行（integration-publish）は残す。
  - 区切り: 378–381 行の走査で `scripts/providers` を外す（削除後は存在しないディレクトリを読まないため）。384–388 行・399–487 行・489–576 行（preview・deploy の節と、`dcfg`・`mkDeployRepo`・`errsOf` などの helper）を削除する。ただし 389–398 行（`undeclaredCiBranches`・`parsePushBranches`・glob の試験。核の試験）は残す。
  - `check --branches-only` の試験（408 行）は、`preview` を含まない宣言で作り直して残す（要件 6.7）。
  - 654–665 行（Ruleset の 4 節と、その `run` 呼び出し）と 697–698 行は削除する。666–667 行（フックの試験 `runAgentHookChecks`。要件 6.1）は残す。
  - 宣言のフィクスチャ（121 行付近）の `preview` 項目を削除する。
  - 追加: 読み捨ての試験（要件 5）を、宣言の節に加える。
- `tests/setup-cli.mjs`: Ruleset の試験（対象・採否・適用・検査・作業経路）を削除し、フックの導入・`--migrate`・`--ruleset` の使い方の誤り（終了コード 2）の試験だけを残す。
- `tests/github-client.mjs`: 69 行の `wr` 配列の 4 番目（73 行の `DELETE /repos/acme/app/rulesets/1`）を、Ruleset 以外の公開していない書き込み経路（例: `DELETE /repos/acme/app/git/refs/heads/dev/x`）に置き換える。配列の件数（6 件）と期待値（77 行）は変えない。
- `tests/integration-publish.mjs`: 197–203 行（`url` と `gen-workflow` の試験）を削除する。
- `tests/instructions.mjs`: 202 行の「Ruleset が与える」の文の試験と、497 行の「## 4. Ruleset とフックを導入する」の見出しの置換を、削除後の文書に合わせて直す。
- `tests/branch-ops.mjs`・`tests/placement-integration.mjs`: 宣言のフィクスチャの `preview: { provider: "none" }` を削除する。
- `tests/real-env/` の観測: Ruleset の段と、Ruleset の記録・後始末（`cleanup.mjs` の `--include-ref-rulesets` と Ruleset の削除、`prepare.mjs` の `ruleset=` の記録、`enforce-observe.mjs` の Ruleset の段、`README.md` の Ruleset の記述）を削除する。宣言フィクスチャの `preview` 項目（`base-pr-observe.mjs`・`enforce-observe.mjs`・`body-placement-e2e.mjs`・`placement-e2e.mjs`・`prepare.mjs`）を削除する。`host-events.mjs` は、49 行の宣言フィクスチャの `preview` 項目を削除し、Ruleset の記述を確認して必要なら 1 箇所を直す。
- `tests/real-env/common.mjs` の `authEnv`（`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN` を作る関数）: 導入の認証の環境変数は存在しなくなるため、この関数を削除し、呼び出し元（Ruleset の観測だけが使うもの）を外す。他の観測が使う場合は、認証の処理だけを残す（タスクで確認する）。`tests/real-env/prepare.mjs` の 96–97 行（認証変数名の表示）と、`tests/real-env/README.md` の 49 行（同じ変数名の説明）も、認証の記述を汎用の表現に直すか削る。
- `tests/real-env-*.mjs`（トップレベルの呼び出し）: 削除した観測を呼んでいれば、その呼び出しを外す（タスクで確認する）。
- `evals/_fixture/setup-repo.sh`: 55–58 行の `preview` ブロックを削除し、直前の項目の末尾のカンマを直す。
- `evals/registers-config-on-setup/graders/01-check.md`: 採点基準の「プレビュー」の文言を削除する。
- `SKILL.md`
  - 3 行目の description、6 行目の見出し、8 行目の「プレビュー」の語を削除する。
  - 21 行の箇条書きは、本文（`brw create` で作る）を残し、「規則に合わない名前ではプレビューが発行されない」の文だけを削る（同じ箇条書きに、残す指示が含まれるため）。
  - 26 行の「GitHub 側の強制（Ruleset）は既定 off」の箇条を削除する。
  - 114–126 行の「## 2. プレビューURLの案内」の節を削除し、後続の見出し番号を詰める。本文中の章番号への参照（22–23 行の「4 章」「3 章」など、後続の節を指すもの）も、詰めた番号に合わせて更新する。
  - 205–209 行のうち `check` の行だけを残し（オプションの `provider`・配備先の語を除く）、`gen-workflow`・`cleanup`・`render-wrangler`・`wrangler-config` の 4 行を削除する。
  - 212 行の「宣言に `deploy` があれば…」の段落を削除する。
  - 228 行の「プレビューの公開先」の語を削除する。
  - 241 行の `references/cloudflare-previews.md` の行を削除する。
  - 214 行の段落は、`check` の残る検査（宣言外のブランチで CI が走る指定の警告）の説明を残す。削るのは「`wrangler deploy` か preview か」の語句と、Cloudflare 側の設定の説明だけ。
  - 49 行の「CI が本番へ配備するブランチ」は、保護ブランチの一般的な説明として残す（判断。削除対象の機能を説明していないため）。
- `README.md`: 3・5 行の「プレビュー」の語、18 行の Ruleset の文（`brw setup` の説明の一部）、28 行の `providers/`・`deploy/` の記述、29 行の Cloudflare Previews の記述を直す。
- `references/config.md`: 11 行の「プレビューのホスト名」の語の除去、15–18 行（`preview.*` の項目）、20 行以下の「配備先 `deploy`」の節、変数の節（`preview.urlTemplate`・`targets.*` を参照する段落）、「プレビュー provider」の表（73–75 行付近）を削除する。
- `references/setup.md`: 12 行（プレビューの有無の項目）、15 行（`brw gen-workflow` の案内）、90 行（Ruleset を迂回の保証に挙げる文）、「## 4. Ruleset とフックを導入する」の節の Ruleset 部分（110–145 行付近）、151 行（`brw check --ruleset`）、156–159 行の終了コード表の「3」の行、181 行（Ruleset を外す手順）を削除する。フックの導入の節は残す。
- `assets/config.example.json`: `preview` 項目を削除し、直前の `pullRequest` の末尾のカンマを直す。
- `.branch-release-workflow.json`（本リポジトリの宣言）: `preview` 項目を削除し、`autoApprove` の末尾のカンマを直す。
- `.claude-plugin/plugin.json`（5 行目の description）と `.claude-plugin/marketplace.json`（9 行目の description）: 「プレビュー」の語を削除する（`claude plugin validate .` の確認対象）。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | `brw url` は使い方の誤り（2） | C2 入口 | CLI サブコマンド一覧 | — |
| 1.2 | プレビュー provider を持たない | C6 削除, C1 宣言 | 宣言の項目（`preview` 読み捨て） | — |
| 1.3 | create がプレビュー URL を表示しない | C2 入口 | `create` の出力 | — |
| 1.4 | resume がプレビュー URL を表示しない | C2 入口 | `resume` の出力 | — |
| 1.5 | `brw cleanup` は使い方の誤り（2） | C2 入口 | CLI サブコマンド一覧 | — |
| 2.1 | 配備先の設定の生成・検査を持たない | C6 削除, C1 宣言 | 宣言の項目（`deploy` 読み捨て） | — |
| 2.2 | gen-workflow・render-wrangler・wrangler-config は使い方の誤り（2） | C2 入口 | CLI サブコマンド一覧 | — |
| 2.3 | check は配備先と provider の検査を行わない | C2 入口 | `check` の出力 | — |
| 3.1 | Ruleset の読み書きと導入の機能を持たない | C4 GitHub 土台, C6 削除, C5 案内 | `github-client` の公開関数 | — |
| 3.2 | `setup --ruleset` は使い方の誤り（2） | C3 導入 | `parseSetupArgs` | — |
| 3.3 | `check --ruleset` は使い方の誤り（2） | C2 入口 | `check` のオプション | — |
| 3.4 | setup はフックの登録と検査だけ、GitHub へ通信しない | C3 導入 | `runSetup` | — |
| 3.5 | 認証の環境変数を読まない | C3 導入 | — | — |
| 4.1 | Ruleset・プレビュー・配備の試験を持たない | C7 試験, C8 観測 | — | — |
| 4.2 | プレビュー URL の評価を持たない | C9 評価 | — | — |
| 4.3 | 採点基準からプレビューの文言を除く | C9 評価 | — | — |
| 4.4 | Cloudflare Previews の資料を持たない | C10 資料 | — | — |
| 4.5 | 資料から削除機能の説明を除く | C10 資料 | — | — |
| 4.6 | 宣言例と本リポジトリの宣言から preview を除く | C10 資料 | 宣言の項目 | — |
| 4.7 | 残る資料と試験に削除したサブコマンドとオプションを残さない | C7・C8・C10, 検証 | — | — |
| 5.1 | 宣言の preview・deploy は検証せず読み捨てる | C1 宣言 | `validateConfig`・`normalizeConfig` | 読み捨ての流れ |
| 5.2 | 読み捨てても保護・作成・公開・片付けは同じ結果 | C1 宣言, C2 入口 | `judgeBranch`（変更なし） | — |
| 5.3 | check が読み捨ての WARN を出し、終了コードに影響させない | C1 宣言, C2 入口 | `loadConfig` の `ignored` | 読み捨ての流れ |
| 5.4 | 読み捨てが無ければ WARN を出さない | C1 宣言, C2 入口 | `loadConfig` の `ignored` | — |
| 6.1 | 保護ブランチへの直接の commit・push を拒否する | C1 宣言（不変）, C2 入口（不変） | `judgeBranch`・フックの判定 | — |
| 6.2 | 作業ブランチの作成を従来どおり行う | C2 入口 | `create` | — |
| 6.3 | 公開（push と PR の作成・再利用）を従来どおり行う | C4 GitHub 土台（PR の読み書きは不変）, C2 入口 | `readPull`・`publish` | — |
| 6.4 | 片付け（finish）を従来どおり行う | C2 入口（不変） | `finish` | — |
| 6.5 | 再開（resume）を従来どおり行う | C2 入口 | `resume` | — |
| 6.6 | フックの導入と移行を従来どおり行う | C3 導入 | `installHooks`・`runMigrate` | — |
| 6.7 | `check --branches-only` を従来どおり行う | C2 入口 | `check` | — |
| 7.1 | `tests/selftest.mjs` を通す | C7 試験 | — | — |
| 7.2 | 追跡ファイルに削除した識別子を残さない | 検証（Verification） | — | — |
| 7.3 | `claude plugin validate .` を通す | C10 資料（メタデータ） | — | — |
| 7.4 | `claude plugin eval .` を実行できれば結果を確認する | 検証（Verification） | — | — |
| 7.5 | 6 の各振る舞いの試験が残り、通る | C7 試験 | — | — |

## Components and Interfaces

### 宣言の読み込み（C1: `scripts/lib.mjs`）

| Field | Detail |
|-------|--------|
| Intent | 宣言を読み、保護・作業ブランチの規則だけを検証・正規化する。削除済みの項目は読み捨てる |
| Requirements | 1.2, 2.1, 5.1, 5.2, 5.3, 5.4, 6.1 |

**Responsibilities & Constraints**
- `DROPPED_KEYS = ["preview", "deploy"]` の項目は、検証・既定値補完・正規化の結果のいずれにも現れない。
- 値の型は見ない。`preview` が文字列や配列でも、読み捨てる（エラーにしない）。
- JSON の文法の誤りは従来どおりエラーにする（宣言が読めないときの挙動は変えない）。

**Contracts**: Service [x]

```javascript
// 戻り値の形の変更点（既存の項目は変えない）
loadConfig(root) -> { config?: NormalizedConfig, path, legacy, ignored: string[], error?: string }
normalizeConfig(raw) -> NormalizedConfig  // preview・deploy を含まない
```
- Preconditions: `root` は Git リポジトリのルート。
- Postconditions: `ignored` は生の宣言にあった `DROPPED_KEYS` の項目名（出現順）。無ければ空配列。
- Invariants: `workBranches`・`protectedBranches`・`baseBranch`・`namePattern` など、削除されない項目の意味は変えない。

**Implementation Notes**
- Integration: `normalizeConfig` は `...c` の展開の前に `preview`・`deploy` を取り除く（展開に残すと結果に届く）。
- Validation: `validateConfig` は `preview`・`deploy` を見ない。`migrationOf`（`setup --migrate`）は `validateConfig` を呼ぶため、読み捨ての項目があっても誤りにならない。移行は生の内容を写すため、読み捨ての項目は新しい宣言にも残る（`brw check` の WARN で気づける）。
- Risks: 利用者が WARN を無視すると、項目は残り続ける（害はない）。

### CLI の入口（C2: `scripts/brw.mjs`）

| Field | Detail |
|-------|--------|
| Intent | サブコマンドの振り分けと、残る操作の表示。削除済みのサブコマンドは使い方の誤りにする |
| Requirements | 1.1, 1.3, 1.4, 1.5, 2.2, 2.3, 3.3, 5.3, 5.4, 6.2, 6.4, 6.5, 6.7 |

**Contracts**: API [x]（CLI）

| サブコマンド | 変更 | 終了コード |
|-------------|------|-----------|
| `hook`・`guard`・`create`・`finish`・`resume`・`merge`・`pr-template`・`pr`・`work`・`publish`・`pause`・`pr-merge` | 変更なし（`create`・`resume` は URL の行だけ削除） | 従来どおり |
| `check [--branches-only]` | `--ruleset` を削除。配備先と provider の検査を削除。読み捨ての WARN を追加 | 1（宣言・整合の誤り）または 0 |
| `setup`・`setup --migrate [--keep-confirm …]` | `--ruleset` を削除（`setup-cli.mjs` 参照） | 従来どおり（3 は使われなくなる） |
| `url`・`gen-workflow`・`cleanup`・`wrangler-config`・`render-wrangler` | 削除 | 2（サブコマンドの一覧を示す既存の使い方の誤り） |

**Implementation Notes**
- `check` の WARN の文言（1 行）: 宣言に読み捨てた項目があるときだけ、`宣言の ${項目名} は削除された機能のため読み捨てています（動作には影響しません。宣言から削除してください）。` を `warn` として出す。
- `check` の戻り値は `configFailed ? 1 : 0`（`runStateCheck` は、リポジトリ内で 0、リポジトリ外で 2 を返す）。

### 導入（C3: `scripts/setup-cli.mjs`）

| Field | Detail |
|-------|--------|
| Intent | フックの導入・検査と、宣言の移行だけを行う |
| Requirements | 3.2, 3.4, 3.5, 6.6 |

**Contracts**: Service [x]

```javascript
runSetup(args: string[], deps?): Promise<0 | 1 | 2>  // 2: 使い方の誤り（--ruleset を含む）
runStateCheck(cwd: string, deps?): Promise<0 | 2>     // フックの表示のみ。リポジトリ外は 2（使い方の誤り。既存の挙動を保つ）
```
- `runSetup` の終了コードは、フックの導入（`installHooks`）の結果（0 または 1）。移行は従来どおり 0 または 1。
- GitHub へ通信しない（`makeSession` は持たない）。

**Implementation Notes**
- 既存の宣言の `loaded.legacy` の注意は残す（旧パスの宣言の移行の案内）。

### GitHub の読み書きの土台（C4: `scripts/github-client.mjs`）

| Field | Detail |
|-------|--------|
| Intent | PR の読み書きと、対象の照合を行う。Ruleset の読み書きは持たない |
| Requirements | 3.1, 6.3 |

**Contracts**: Service [x]
- 残す: `request`・`confirmTarget`（公開と PR のマージでも使う）・`findOpenPull`・`getPull`・`createPull`・`readPull`・`mergePull` と、それらの共通処理。
- 削除: `listRulesets`・`getRuleset`・`getBranchRules`・`createRuleset`、およびそれらが使う内部定数と関数。
- `dispatch` の `opts`: `pullMerge` だけを残す（`branchRules`・`rulesetCreate` を削除）。
- Revalidation: `github-client` の公開の関数の一覧が変わるため、`tests/github-client.mjs` の PR の試験で確かめる。

### 案内文（C5: `scripts/hook-diagnose.mjs`）

- 行 61 の `outside-hooks` の文から「GitHub 上の分岐元への反映は Ruleset で止まります。」の 1 文を削除する。残りは変えない（案内文の形の変更は `brw-core-slim`）。

### 周辺モジュール（C6: 削除のみ）
- 「Deleted Files」に挙げたファイルを削除する。残るモジュールからの import は、削除の後に 0 件であること（要件 7.2 の検索と、`tests/selftest.mjs` の読み込みで確かめる）。

### 試験・評価・資料・宣言例（C7–C10）
- 「Modified Files」に挙げた箇所を削除する。残す試験は、要件 6 の振る舞い（拒否・作成・公開・片付け・再開・導入・`--branches-only`）を検証するもの。

## Data Models
新しいデータは作らない。宣言の項目 `preview`・`deploy` は、読み捨てる（検証しない）。Ruleset の選択の記録（`<git の共通ディレクトリ>/brw/ruleset-choice.json`）は、BRW が読まなくなる。ファイルは削除しない（利用者の判断。既存のクローンに残って害はない）。

## Error Handling

### Error Strategy
- 削除済みのサブコマンド・オプション: 既存のディスパッチの使い方の誤り（`fail(..., 2)`）に任せる。新しいエラーの文言は作らない。
- 削除済みの宣言の項目: エラーにしない（読み捨て）。`check` の WARN のみ。
- 宣言の JSON の誤り: 従来どおりエラー（終了コード 1）。

### Monitoring
- 読み捨ての WARN は `brw check` と `brw check --branches-only` の両方で出る（どちらも宣言を読む）。

## Testing Strategy

### Unit Tests（`tests/selftest.mjs` に追加・残す）
1. `validateConfig({ ...宣言, preview: "x", deploy: 1 })` が空の配列を返す（要件 5.1）。
2. `normalizeConfig(...)` の結果が `preview`・`deploy` を持たない（要件 5.1）。
3. `loadConfig(root)` が、`preview` を含む宣言で `ignored: ["preview"]` を返す。含まない宣言で `ignored: []`（要件 5.3・5.4）。
4. `judgeBranch`・`classifyBranch`・`checkName` の結果が、`preview` の有無で変わらない（要件 5.2）。

### Integration Tests（`tests/selftest.mjs` の残る CLI の試験）
1. `brw url` が終了コード 2（要件 1.1）。`brw cleanup dev/x`・`brw gen-workflow`・`brw render-wrangler --target x`・`brw wrangler-config` が終了コード 2（要件 1.5・2.2）。
2. `brw setup --ruleset on` と `brw check --ruleset` が終了コード 2（要件 3.2・3.3）。`brw setup` が GitHub へ通信しない（要件 3.4）。
3. `brw check` が、`preview` を含む宣言で WARN を 1 行出し、終了コードは 0（要件 5.3）。
4. `brw create dev/foo` の出力に「プレビュー」が無い（要件 1.3）。`brw resume` も同様（要件 1.4）。
5. `brw check` の配備先と provider の検査が出ない（要件 2.3）。

### Regression（要件 6 の振る舞い）
- 既存の `tests/selftest.mjs` の残る項目（保護ブランチの拒否、作成、公開、片付け、再開、フックの導入、`--branches-only`）を通す。
- `tests/agent-hooks.mjs` と `tests/publish-cli.mjs` と `tests/resume-record.mjs` と `tests/cleanup.mjs` を含む（`selftest.mjs` から実行される）。

### 読み捨ての同等性（要件 5.2）
- 同じリポジトリの宣言を 2 通り用意する: 削除済みの `preview`・`deploy` を含むもの（型が文字列・数値など不正な値でもよい）と、含まないもの。それ以外の項目は同一にする。
- 次の結果が 2 通りで同じことを確かめる: `brw create` の作成結果（ブランチと worktree の位置）、保護ブランチへの直接の commit・push の判定（`judgeCommand`）、`brw check --branches-only` の終了コード、`brw finish` の片付けの結果、`brw publish` の計画の結果（既存の `tests/integration-publish.mjs` と `tests/cleanup.mjs` の宣言を、この 2 通りで実行する）。

### Verification（要件 7）
- `node tests/selftest.mjs` を終了コード 0 で通す。
- `claude plugin validate .` を通す。
- `claude plugin eval .` は、実行環境があれば残る評価ケースを確認する。無い場合は完了報告に記す。
- 識別子の検索（追跡ファイル、`.kiro/specs/` を除く）: `providers/`・`deploy/`・`ruleset-`・`cloudflare`・`wrangler`・`gen-workflow`・`render-wrangler`・`wrangler-config`・`brw url`・`--ruleset`・`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN`。ただし、削除したサブコマンド・オプションが終了コード 2 になることを確かめる試験の行（`brw url`・`brw cleanup`・`brw gen-workflow`・`brw render-wrangler`・`brw wrangler-config`・`--ruleset` の使い方の誤りの試験。要件 1.1・1.5・2.2・3.2・3.3 の検証）は対象外。`previewTidy`・`.kiro/steering/`・`.kiro/steering/roadmap.md` も対象外。`ghEnv` の 2 つの名前は、承認済みの規則変更（`BRW_` 接頭辞）で残らない。`tests/support/selftest-support.mjs` の `rulesets` の経路例は、ファイル名ではなく汎用の例のため残す。

## 判断の記録（Decisions）
- **読み捨て（エラーにしない）**: エラーにすると、残った宣言のリポジトリで保護ブランチの拒否・作成・公開まで止まり、要件 6 に反する。WARN は `check` のみに出し、終了コードは変えない。
- **`gh ruleset` の読み取り分類は残す**: `scripts/github-operations.mjs` の分類表の 1 行。削ると `gh ruleset list` が書き込み扱いになり、フックの判定が変わるため（判定の変更は範囲外）。
- **`previewTidy` と `scripts/tidy.mjs` は残す**: 名前のみ。PR 本文の計画表示で使う。
- **`setup --migrate` は残し、読み捨ての項目は写す**: 移行は宣言の内容を変えない。項目の掃除は利用者が WARN を見て行う。
- **`setup` と `check` の終了コード 3 は使われなくなる**: 3 は Ruleset の保留・確認不能にのみ使われていた。資料の終了コード表の 3 の行は削除する。
- **`brw cleanup` は削除**: provider 固有の後始末。核の `finish`（片付け）と `scripts/cleanup.mjs` は残す。

## 下流への引き継ぎ
1. **既に導入された Ruleset の案内（brw-entry-unify の移行手順へ）**: BRW は Ruleset を削除しない。本仕様は `references/setup.md` の「Ruleset を外す」の節を削除する（要件 4.5）。GitHub 側に残った Ruleset を管理者が Rulesets 画面で外す案内は、`brw-entry-unify` の移行手順に入れる。brief の編集は主セッションが行う。
2. **`.kiro/steering/` の同期（本仕様の最終タスクとして実施）**: `product.md`・`tech.md`・`structure.md` の削除後の機能との食い違いは、tasks の最終タスクで更新する（編集は実装時）。

## 利用者の承認を得た判断
- **`ghEnv` の BRW 認証変数の除外規則（承認済み）**: 名前の列挙（`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN`）をやめ、`BRW_` で始まる変数をすべて子プロセスの環境から外す規則に替える。資格情報の名前を残さずに、除外の効果を保つ。これにより要件 7.2 の識別子検索を満たす。

## 未決事項（Open Questions）
1. **実環境の観測（`tests/real-env/`）の検証**: 実 GitHub を使うため、本仕様では実行しない。構文の確認（`node --check`）だけを行い、完了報告に記す。
