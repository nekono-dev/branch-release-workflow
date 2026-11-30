# Brief: brw-prune

## Problem
- BRW を使う開発者とエージェントが、ブランチ運用の本題（保護ブランチへの直接の commit・push の防止、作業ブランチの作成・公開・片付け）とは別の機能の説明・コマンド・テストまで読まされ、迷う。
- 周辺機能（プレビュー・配備・ruleset）が、コード量とテストの大きな割合を占める。

## Current State
- `scripts/providers/`（プレビューの URL 算出と Cloudflare 連携）、`scripts/deploy/`（配備先の設定生成）、`scripts/ruleset-*.mjs`（リポジトリ規則の検査・選択・適用）、`publish.mjs` の一部がある。
- これらを扱う試験（`tests/`）・評価ケース（`evals/`）・資料（`references/cloudflare-previews.md` など）・宣言ファイルの項目（`preview` など）がある。

## Desired Outcome
- 上の周辺機能と、それに紐づく試験・評価・資料・宣言の項目が無くなり、残るのはブランチ運用の本題だけになる。
- 削除の後も、保護ブランチの拒否・作成・公開・片付けが従来どおり動く。

## Approach
- 削除に限る。核のコマンドや判定の作り直しは `brw-core-slim` に任せ、この仕様では行わない。
- 削る範囲は、独立していて他の機能から呼ばれないものから順に。呼び出し元が核にある場合は、核側に最小の切り離しだけ入れる。
- なぜ先か: 独立した周辺機能を先に消せば、`brw-core-slim` が扱うコードが減る。

## Scope
- **In**: プレビュー、配備、ruleset 関連の機能・試験・評価・資料・宣言の項目の削除。削除に伴う宣言ファイルの検証の調整。
- **Out**: 核のコマンド・判定器・案内文の作り直し。手順書の英語化。再開・片付けなどの補助手順の整理（`brw-core-slim`）。

## Boundary Candidates
- プレビュー（`providers/`）
- 配備（`deploy/`）
- ruleset（`ruleset-*`）と、それを呼ぶ導入（`setup`）側の接点

## Out of Boundary
- 作業ブランチの判定・拒否・案内文の形。
- 再開・片付け・PR 公開の補助手順。

## Upstream / Downstream
- **Upstream**: 完了済みの `brw-branch-gate`・`brw-pr-handoff`・`brw-fresh-start`・`sync-base-branch`。
- **Downstream**: `brw-core-slim`（削除後のコードを対象にする）。

## Existing Spec Touchpoints
- **Extends**: `brw-enforcement`・`harness-plugin-unification` のうち、ruleset やプレビューを要件にしている部分は、この仕様で削る範囲を設計で確かめる。
- **Adjacent**: `brw-pr-handoff`（公開の流れ。プレビュー URL を PR に載せる部分があれば切り離す）。

## Constraints
- 破壊的変更を許す（利用者の決定）。削る宣言の項目は、残っていても読み捨てにするか、エラーにするかを設計で決める。
- 完了時点で、残る機能の動作が壊れていないこと。
