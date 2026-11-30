# Requirements Document

## Project Description (Input)
BRW（branch-release-workflow。作業ブランチ運用を強制するフックと CLI の一式）を使う開発者とエージェントは、ブランチ運用の本題（保護ブランチへの直接の commit・push の防止、作業ブランチの作成・公開・片付け）とは別の機能の説明・コマンド・試験まで読まされ、どの手順に従えばよいか迷う。プレビュー・配備（Cloudflare 等）・Ruleset の機能は、コード量と試験の大きな割合を占めている。

変えたいこと: プレビュー・配備・Ruleset 関連の機能と、それに紐づく試験・評価・資料・宣言の項目を削除する。削除の後も、保護ブランチへの直接の commit・push の拒否、作業ブランチの作成、公開、片付けが従来どおり動くこと。

範囲: 削除に限る。核のコマンドや判定の作り直し（`brw-core-slim`）、手順書の英語化（`brw-entry-unify`）、試験の作り直し（`brw-test-rebuild`）は範囲外。詳細は `brief.md` と roadmap の「Phase 2: BRW の簡略化」。

## Introduction
BRW から周辺機能（プレビューの URL 案内と provider、配備先の Wrangler 設定の生成、GitHub の Ruleset の導入と検査）を取り除き、ブランチ運用の本題だけを残す。周辺機能を先に削ることで、後続の `brw-core-slim` が扱うコードを減らす。破壊的変更を許す（利用者の決定）。古い形は認識せず、残っていても動作を止めない。

## Boundary Context
- **In scope**:
  - プレビュー（URL の算出・案内、provider の検査・workflow 雛形・後始末）、配備（配備先の宣言・Wrangler 設定の生成と検査）、Ruleset（一覧・検査・適用、導入の選択の保存）の機能の削除。
  - 上の機能だけを対象とするサブコマンド・オプション、試験、評価ケース、資料（`references/` の該当ファイルと該当の節）、宣言の項目（`preview`・`deploy`）、宣言例（`assets/`）の削除。
  - 上の機能を呼んでいる核の箇所（`create`・`resume` の案内、`check` の検査、`setup` の Ruleset 節、設定の検証と既定値）の最小の切り離し。
- **Out of scope**:
  - 判定の作り直し、コマンドの数と引数の整理、拒否・案内文の形の変更（`brw-core-slim`）。
  - `SKILL.md`・`AGENTS.md`・`references/` の英語化と再構成（`brw-entry-unify`）。本仕様は削除された機能の記述を取り除くだけで、残る記述を書き直さない。
  - 試験と評価の作り直し（`brw-test-rebuild`）。本仕様は削る機能の試験を消し、残る試験が通ることだけを保つ。
  - 作業外の変更の整理（`tidy`）と PR 本文の計画表示（`scripts/tidy.mjs` の `previewTidy`）。名前にプレビューを含むが、プレビュー URL の機能ではないため残す。
  - 作業ブランチの判定・拒否・案内文の形、再開・片付け・PR 公開の補助手順（`resume-record`・`carry`・`tidy`・`work-remainder`）。
  - `.kiro/steering/` の `product.md`・`tech.md`・`structure.md` の同期は、本仕様の最終タスクとして行う（所有は本仕様。主セッションの判断に基づく）。
  - `gh` コマンドの読み取り・書き込みの分類表（`scripts/github-operations.mjs`）の項目。核の判定に属するため残す（設計で理由を記す）。
- **Adjacent expectations**:
  - `brw-branch-gate`・`brw-pr-handoff`・`brw-fresh-start`・`sync-base-branch` で完了した振る舞い（保護ブランチの拒否、作業ブランチの作成、公開、片付け、再開、最新化の確認）は、本仕様の後も同じ入力に対して同じ結果を返す。
  - 既存の宣言ファイル（`.branch-release-workflow.json`）の `preview`・`deploy` の項目は、削除の後も読み込みを妨げない（要件 5）。

## Requirements

### Requirement 1: プレビュー機能の削除
**Objective:** As a BRW を使う開発者・エージェント, I want プレビュー URL の案内と provider の機能を取り除いてほしい, so that ブランチ運用の本題と無関係な説明やコマンドを読まずに済む

#### Acceptance Criteria
1. When `brw url` が実行される, the BRW shall 未知のサブコマンドとして使い方を示し、終了コード 2 で終了する。
2. The BRW shall プレビュー provider（URL 雛形・Cloudflare Previews・none の各方式と、その選択の仕組み）を持たない。
3. When `brw create` が作業ブランチを push して完了する, the BRW shall プレビュー URL を表示しない。
4. When `brw resume` が作業ブランチの worktree を作る, the BRW shall プレビュー URL を表示しない。
5. When `brw cleanup` が実行される, the BRW shall 未知のサブコマンドとして使い方を示し、終了コード 2 で終了する（provider 固有の後始末の機能を持たない）。

### Requirement 2: 配備機能の削除
**Objective:** As a BRW を使う開発者・エージェント, I want 配備先の設定の生成と検査を取り除いてほしい, so that Cloudflare 向けの配備の手順を読まずに、ブランチ運用の本題に集中できる

#### Acceptance Criteria
1. The BRW shall 配備先の設定生成・検査・workflow 雛形の機能を持たない。
2. When `brw gen-workflow`・`brw render-wrangler`・`brw wrangler-config` のいずれかが実行される, the BRW shall 未知のサブコマンドとして使い方を示し、終了コード 2 で終了する。
3. When `brw check` が実行される, the BRW shall 配備先と provider の検査を行わず、宣言・分岐・workflow の整合の検査とフックの稼働の表示だけを行う。

### Requirement 3: GitHub の Ruleset 機能の削除
**Objective:** As a BRW を導入する管理者, I want Ruleset の導入・検査の機能を取り除いてほしい, so that 導入の手順が Ruleset の認証や選択の説明を伴わずに済む

#### Acceptance Criteria
1. The BRW shall GitHub の Ruleset の一覧・詳細の取得、作成、実効ルールの照会、導入の選択の保存、事前検査と適用後の検査の機能を持たない。
2. When `brw setup --ruleset on` または `brw setup --ruleset off` が実行される, the BRW shall 未知のオプションとして使い方を示し、終了コード 2 で終了する。
3. When `brw check --ruleset` が実行される, the BRW shall 未知のオプションとして使い方を示し、終了コード 2 で終了する。
4. When `brw setup` が実行される, the BRW shall フックの登録と検査だけを行い、GitHub へ通信しない。
5. The BRW shall `BRW_SETUP_GH_TOKEN` と `BRW_WORK_GH_TOKEN` を読まない。

### Requirement 4: 周辺機能の試験・評価・資料・宣言例の削除
**Objective:** As a BRW の保守者, I want 削る機能に紐づく試験・評価・資料・宣言の項目を一緒に消してほしい, so that 削除されたはずの機能の説明や検査が残らない

#### Acceptance Criteria
1. The BRW shall 削る機能だけを検証する試験（Ruleset・プレビュー・配備を対象とする試験の全体）を持たない。
2. The BRW shall 削る機能だけを検証する評価ケース（プレビュー URL を案内する評価）を持たない。
3. When 残る評価ケースの採点基準（graders）が削る機能（プレビュー URL）を要求している, the BRW shall その採点基準の該当の項目を取り除く。
4. The BRW shall プレビュー方式の専用の資料（Cloudflare Previews の資料）を持たない。
5. The BRW shall `references/config.md`・`references/setup.md`・`SKILL.md`・`README.md` から、削る機能の説明（プレビュー・配備・Ruleset の節、項目、コマンドの行）を取り除く。残る記述の書き直しは行わない。
6. The BRW shall 宣言例と、本リポジトリ自身の宣言ファイルから `preview` の項目を取り除く。
7. The BRW shall 残る試験・評価・資料の中に、削除したサブコマンド（`url`・`gen-workflow`・`render-wrangler`・`wrangler-config`・`cleanup`）と削除したオプション（`--ruleset`）の説明を含めない。

### Requirement 5: 既存の宣言に残る削除済みの項目の扱い
**Objective:** As a 既存のリポジトリを持つ利用者, I want 古い宣言ファイルに `preview` や `deploy` が残っていても作業が止まらないようにしたい, so that 保護ブランチの拒否・作業ブランチの作成・公開・片付けを続けられる

#### Acceptance Criteria
1. When 宣言ファイルに `preview` または `deploy` の項目がある, the BRW shall その項目を検証せず、エラーにせず、判定・既定値・案内に使わずに読み捨てる。
2. When 宣言ファイルに `preview` または `deploy` の項目があり、ほかの項目が正しい, the BRW shall 保護ブランチの拒否・作業ブランチの作成・公開・片付けを、項目が無い宣言と同じ結果で行う。
3. When `brw check` が実行され、宣言に `preview` または `deploy` の項目がある, the BRW shall その項目を読み捨てたことを 1 行の注意（WARN）として表示し、終了コードには影響させない。
4. When 宣言ファイルに読み捨てた項目が無い, the BRW shall `brw check` で読み捨ての注意を表示しない。

### Requirement 6: 削除の後も残る核の振る舞い
**Objective:** As a BRW を使う開発者・エージェント, I want 保護ブランチの拒否・作成・公開・片付けが削除の後も従来どおり動いてほしい, so that 周辺機能を削っても、ブランチ運用の本題が壊れない

#### Acceptance Criteria
1. When 保護ブランチ（宣言の `protectedBranches`）への直接の `git commit` または `git push` が Claude Code のフックまたは `brw guard` で判定される, the BRW shall 従来どおり拒否する。
2. When 作業ブランチの作成が `brw create <名前>` で行われ、命名規則に合う, the BRW shall 従来どおり作業ブランチと worktree（`<本体>/.worktree/` の下）を作成する。
3. When 作業ブランチの公開が `brw pr` または `brw publish` で行われ、計画どおり push と PR の作成・再利用が行われる, the BRW shall 従来どおり公開する。
4. When 取り込み済みの作業ブランチの片付けが `brw finish` で行われる, the BRW shall 従来どおり worktree と作業ブランチを片付ける。
5. When `brw resume <ブランチ>` が実行される, the BRW shall 従来どおり作業場所を再開する。
6. When `brw setup` が実行される, the BRW shall フックの登録と `brw setup --migrate` の移行を従来どおり行う。
7. When 宣言の `workBranches`・`protectedBranches`・`baseBranch`・`namePattern` が有効なまま、`brw check --branches-only` が実行される, the BRW shall 従来どおり宣言と分岐の整合を検査する。

### Requirement 7: 削除の検証
**Objective:** As a 変更を確認する人, I want 削除が完了したことを機械的に確かめられるようにしたい, so that 削り残しや壊れた参照を見逃さない

#### Acceptance Criteria
1. When 削除の作業が完了する, the BRW shall `node tests/selftest.mjs` を終了コード 0 で通す。
2. When 削除の作業が完了する, the BRW shall 追跡されたファイル（`.kiro/specs/` を除く）で、削除した機能の識別子（`providers/`・`deploy/`・`ruleset-`・`cloudflare`・`wrangler`・`gen-workflow`・`render-wrangler`・`wrangler-config`・`brw url`・`--ruleset`・`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN`）を含む行を残さない。ただし、削除したサブコマンド・オプションが使い方の誤り（終了コード 2）になることを確かめる試験の行（要件 1.1・1.5・2.2・3.2・3.3 の検証）と、`previewTidy`・`.kiro/steering/`・`.kiro/steering/roadmap.md` は対象外とする。
3. When 削除の作業が完了する, the BRW shall `claude plugin validate .` を通す。
4. Where `claude plugin eval .` を実行できる環境がある, the BRW shall 残る評価ケースの結果を確認する。実行できない場合は、その旨を完了報告に記す。
5. When 削除の作業が完了する, the BRW shall 要件 6 の各振る舞い（拒否・作成・公開・片付け・再開・導入）について、`tests/selftest.mjs` が実行する試験が 1 件以上残り、それらが通ること。

## 未決事項（要件の確認が必要な点）
- `.kiro/steering/product.md`・`tech.md`・`structure.md` は削除後の機能と食い違う。本仕様の最終タスクで同期する（主セッションの判断）。
- 既存の宣言の `preview`・`deploy` は、要件 5 の「読み捨て（WARN のみ）」を既定とした。エラーにする案は、残った宣言のリポジトリで保護ブランチの拒否まで止まるため採らない（利用者の承認が必要な場合は設計で再検討する）。
