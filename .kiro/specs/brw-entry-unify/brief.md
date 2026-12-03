# Brief: brw-entry-unify

## Problem
- 手順書と指示文が多く（`SKILL.md` 219 行、`AGENTS.md`、`references/` 3 本、フック・CLI の案内文）、規則が複数の場所に分散・重複している。エージェントが読み違える。
- Claude と Codex で、指示文や使うスクリプトの扱いが分かれている部分がある。

## Current State
- 手順書は日本語で書かれており、長く、同じ規則が複数の場所に出てくる。
- Claude は skill のプラグイン導入、Codex は [brw-repo-contained](../brw-repo-contained/design.md) の `brw setup` で、導入先内に入口・skill・フック登録を置く。

## Desired Outcome
- 手順書と指示文は英語で書かれ、重複が無い。利用者に見せる出力だけが日本語。
- Claude と Codex が同じ手順書・同じスクリプトを使い、違いは入口（skill の入れ方）だけになる。
- 旧版からの更新手順が 1 か所にある。`brw-prune` が消す ruleset 設定を、すでに GitHub に導入済みの利用先が外す手順（現在 `references/setup.md` にある節）も、ここに引き継ぐ。

## Approach
- `brw-core-slim` が決めたコマンド一覧と案内文の形を、手順書の唯一の参照元にする。規則は 1 か所に書き、他からは参照する。
- 入口の違いは、導入手順の資料に分けて置く。

## Scope
- **In**: `brw-prune` の削除後に食い違う `.kiro/steering/`（product・tech・structure）の内容の同期（`brw-prune` の最終タスクで行わない分があれば）。`SKILL.md`・`AGENTS.md`・`references/`・フック／CLI の指示文の英語化と重複の整理。Claude と Codex の指示文の共通化。導入・更新手順の整理（旧版からの移行を含む）。
- **Out**: コマンド・判定器の作り直し（`brw-core-slim`）。テストの作り直し（`brw-test-rebuild`）。`.kiro/` 配下の仕様書の言語（日本語のまま）。

## Boundary Candidates
- 手順書の本体（1 つの正本）
- Claude 入口と Codex 入口の導入手順
- 旧版からの移行手順

## Out of Boundary
- 出力の文言（`brw-core-slim` が持つ。日本語）。

## Upstream / Downstream
- **Upstream**: `brw-core-slim`。
- **Downstream**: `brw-test-rebuild`（評価ケースが手順書を使う）。

## Existing Spec Touchpoints
- **Extends**: `harness-plugin-unification`（プラグイン・導入の構成）。
- **Adjacent**: `brw-fresh-start`（導入手順に最新化の案内がある）。

## Constraints
- 手順は英語、出力は日本語（利用者の決定）。
- Claude と Codex の入口の違い以外は共通にする（利用者の決定）。
