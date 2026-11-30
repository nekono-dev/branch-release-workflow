# Brief: brw-test-rebuild

## Problem
- `tests/` と `evals/` が約 3 万行あり、作り直しの足かせになる。消える機能のテストが混ざり、どれが守る振る舞いか分からない。

## Current State
- 機能・実装単位の試験が多数あり、実機検証用（`tests/real-env/`）も大きい。

## Desired Outcome
- 守る振る舞い（拒否・作成・公開・片付け）を検証する少数のテストと、エージェントの操作を確かめる評価ケースだけが残る。旧テストは置き換えられ、削除される。

## Approach
- `brw-core-slim` の要件を、検証する振る舞いの一覧にする。それぞれに、実装の内部に依存しない試験を 1 つ以上対応させる。
- 実機検証は、Claude と Codex それぞれの入口で、通しで 1 本ずつ残す。

## Scope
- **In**: 試験と評価ケースの作り直し、旧試験の削除、実行手順の整理。
- **Out**: 実装・手順書の変更（見つかった不具合は該当の仕様で直す）。

## Boundary Candidates
- 振る舞いの試験
- 評価ケース（エージェントの操作）
- 実機検証

## Out of Boundary
- 実装の修正。

## Upstream / Downstream
- **Upstream**: `brw-core-slim`、`brw-entry-unify`。
- **Downstream**: なし。

## Existing Spec Touchpoints
- **Extends**: 完了済みの各仕様が持つ試験を置き換える。
- **Adjacent**: なし。

## Constraints
- 削った機能の試験は残さない。
- 検証の実行に要する時間と読み手の負担を、今より小さくする。
