# Brief: brw-core-slim

## Problem
- エージェントも人間も、BRW の決まりに従うのに迷う。拒否された後の案内が長い、またはそのまま実行できず、コマンドをやり直してトークンを使う。
- 判定の入口が複数あり（Claude 用フック、Codex 用 `guard`、各コマンドの前提確認）、同じ判断を別々の場所で行い、案内文も別々に持つ。コマンドの数と引数も多い。

## Current State
- 判定まわりが `operation-policy`・`operation-decision`・`agent-hooks`・`branch-gate` に分かれて重なっている。
- `brw` のサブコマンドは約 15 個あり、再開・片付けの補助（`resume-record`・`carry`・`tidy`・`work-remainder`）が別々に存在する。
- 拒否・案内の文は、生成する場所ごとに形が違う。

## Desired Outcome
- 判定器が 1 つだけあり、Claude のフックと Codex の `guard` が同じ判定を呼ぶ。
- 拒否・案内の出力は、「何が起きたか 1 行 → そのまま実行できる 1 コマンド」の形にそろう。出力は日本語。
- コマンドの数と引数が減り、通常の流れ（作成 → 編集 → 公開 → 片付け）が少数のコマンドで足りる。
- 再開・片付けの補助手順は、核の振る舞いに必要なものだけが残る。

## Approach
- 最小核の作り直し（利用者の決定）。まず「守る振る舞い」（保護ブランチへの直接の commit・push の拒否、作業ブランチと worktree の作成、公開、片付け）を要件にし、それに必要な部品だけを残す。
- 判定器を共有部品として切り出し、フック・`guard`・コマンドがそれを呼ぶ形にする。
- 周辺の補助手順は、設計で「核に必要か」を 1 つずつ確かめ、不要なら削る。

## Scope
- **In**: 判定器の一本化。コマンドの一覧と引数の整理。拒否・案内の出力の形の統一。再開・片付けなどの補助手順の整理。宣言ファイルの形の見直し（破壊的変更を許す）。
- **Out**: プレビュー・配備・ruleset の削除（`brw-prune`）。手順書・指示文の英語化と重複の整理（`brw-entry-unify`）。テストと評価ケースの作り直し（`brw-test-rebuild`）。

## Boundary Candidates
- 判定器（誰が・どのブランチで・何をしてよいか）
- コマンドの表面（サブコマンドと引数）
- 出力の形（拒否・案内・エラー）
- 再開・片付けの補助手順

## Out of Boundary
- 入口（Claude の skill の入れ方、Codex の skill の入れ方）の違いの扱い。
- 手順書の文章。

## Upstream / Downstream
- **Upstream**: `brw-prune`（削除後のコードが対象）。完了済みの `brw-branch-gate`・`brw-enforcement`・`brw-pr-handoff`・`brw-fresh-start`・`sync-base-branch`（核の振る舞いの出どころ。作り直しで要件を引き継ぐ）。
- **Downstream**: `brw-entry-unify`（コマンド一覧と案内文の形を参照）、`brw-test-rebuild`（核の振る舞いを検証する）。

## Existing Spec Touchpoints
- **Extends**: `brw-branch-gate`・`brw-enforcement`・`brw-pr-handoff`・`brw-fresh-start`・`sync-base-branch` の要件を、核として再編する。完了済みの要件のうち、残す・捨てるの区別を要件で明示する。
- **Adjacent**: `harness-plugin-unification`（フックとプラグインの構成）。

## Constraints
- 破壊的変更を許す（利用者の決定）。古い形は認識せず、更新手順を `brw-entry-unify` が 1 か所に書く。
- 完了時点で、保護ブランチの拒否・作成・公開・片付けが動くこと。
- 出力は日本語。
