# Brief: brw-repo-contained

## Problem
BRW を導入した利用者・導入先リポジトリの担当者が困っている。BRW の実体への参照が、導入先リポジトリの外（利用者のホーム配下）に染み出す。

- `~/.local/share/branch-release-workflow/`: BRW 本体の clone（手順書の `git clone`）。
- `~/.agents/skills/branch-release-workflow`: 上の clone へのシンボリックリンク（Codex の skill 探索先）。`install-codex.mjs` が `--skills-dir` を省略すると、ここへ作る。
- `<導入先>/.codex/hooks.json`: フックのコマンドが clone 内の `scripts/agent-hooks.mjs` を、利用者のホームの絶対パスで指す。このファイルはコミット対象。
- `~/.local/bin/brw`: PATH 上の起動スクリプト。参照先の版（Claude プラグインのキャッシュ）が消えると、`brw` が起動できなくなる。

その結果、コミットされる `.codex/hooks.json` に 1 台分の絶対パスが入り、別の clone・別の利用者・クラウド環境ではフックが動かない（`hook-diagnose.mjs` の `stale-launcher` と同じ種類の不具合）。新しい clone や linked worktree ごとに手作業も要る。

出典: cc-sdd-bootstrap での BRW 1.5.0 導入作業（2026-11-30）の引き継ぎ文書（`brw-repo-contained-discovery.md`。cc-sdd-bootstrap リポジトリ側にあり、内容はこの brief に取り込み済み）。

## Current State
- Codex の入口は「clone ＋ `install-codex`」で、clone の置き場は導入先の外。
- `brw` コマンドは PATH 上の薄い起動スクリプトで、リポジトリ内のスクリプトを直接呼ぶ道筋が決まっていない。
- Claude 側はプラグイン（`~/.claude/plugins/cache/...`）で、これも導入先の外。ただしプラグイン方式は Claude Code の仕組みなので、この仕様の対象外。
- 参考にできる型: cc-sdd-bootstrap は、フックを `.agent-hooks/cc-sdd-bootstrap/` に置き、`.codex/hooks.json` では `$(git rev-parse --show-toplevel)/...` の相対で解決している。
- 既存仕様 `brw-entry-unify`（入口資料）と `brw-fresh-start`（Codex の clone の更新）は、どちらも「導入先の外の clone」を前提に書かれていて、未実装。

## Desired Outcome
- skill・`brw` コマンド・フックの実体と参照が、導入先リポジトリのディレクトリ内で完結する。ホーム配下（`~/.local`・`~/.agents` など）への配置を、導入の必須手順にしない。
- コミットされるファイルに、利用者固有の絶対パスを含めない。
- 新規 clone・linked worktree・クラウド環境でも、追加の手作業なしに同じ構成で動く。
- 既にホーム配下の clone・リンク・絶対パスの登録がある導入先を、新しい方式へ移し、旧い配置を安全に外せる。

## Approach
利用者の決定（2026-11-30）:

- **基本方針**: BRW の実体は、導入先リポジトリ内の「コミット対象外のディレクトリ」に、必要なとき毎回取得（fetch）して持つ。
- **コミットする最小の入口**: 取得するための小さな起動部分（launcher）は、cc-sdd-bootstrap と同じ型で `.agent-hooks/branch-release-workflow/` などに置いてコミットする。フックと `brw` の呼び出しは、リポジトリの頂点からの相対で解決する。
- **例外**: セッション開始前に読めない・取得できないなどの不具合がある部分は、コミット対象の `.agent-hooks/` 配下に置く（利用者の指示。cc-sdd-bootstrap の `.agent-hooks/` も、クラウドセッションの最初のスラッシュコマンドを処理するために導入したものと同じ事情）。どの部分が例外になるかは、一次資料または実機の PoC で確かめて設計で決める。
- **未決（設計で決める）**: 取得元、取得物の改変の検出、オフライン時の振る舞い。版は固定せず、最新の版を使う（最新化の確認は `brw-fresh-start` の仕組み。利用者の決定）。`brw-fresh-start`（最新化の確認）との役割分担。

## Scope
- **In**:
  - 導入先リポジトリ内での BRW の持ち方（取得物の置き場、コミットする最小の入口、例外として vendor する範囲）。
  - `brw` コマンドの呼び方（PATH に依存せず、リポジトリ内のスクリプトを直接呼ぶ。SKILL.md・フックの拒否文の案内もその呼び方に合わせる）。
  - Codex の skill 探索（導入先の `.agents/skills/` に実ファイルとして置いた場合に読まれるか。リポジトリ外を指すシンボリックリンクの可否）。
  - `.codex/hooks.json` の書式（絶対パスを無くす。linked worktree で親の登録が読まれる条件、worktree 側に `.codex/` が要ることとの両立）。
  - Claude 側との整合（プラグインとリポジトリ内の登録のどちらを正とするか、Codex と同じ実体を参照できるか、二重登録・版のずれの検出）。
  - `install-codex.mjs` が既定でホーム配下へリンクを作る挙動の見直し（`--skills-dir` 必須化、または既定の変更）。
  - 実現できない部分が残るときの扱い（範囲・理由・利用者が負う作業を手順書に明記）。
  - 旧配置（ホーム配下の clone・リンク・起動スクリプト）の検出と、承認後の片付け。BRW は初回の導入として扱い、登録の自動の書き換えなどの移行は持たない（利用者の決定。手順書を膨らませない）。
- **Out**:
  - Claude Code のプラグイン方式そのもの（キャッシュの場所など）の変更。
  - cc-sdd-bootstrap 側の仕組みの変更（cc-sdd-bootstrap は BRW 固有の仕組みを持たない）。
  - 導入・更新の変更を作業ブランチ → 分岐元への PR で入れる流れ（`brw-install-flow`。保留のまま）。

## Boundary Candidates
- 取得と配置（実体をどこに、どの版で持つか）
- 呼び出しの書式（`brw` コマンド、`.codex/hooks.json`、Claude 側の登録を、リポジトリ相対にそろえる）
- Codex の skill 探索と `install-codex.mjs` の既定の見直し
- 旧配置の片付け

## Out of Boundary
- 最新化の確認そのもの（`brw-fresh-start`）。この仕様は「何を更新するか」の置き場を変えるだけで、確認と更新の振る舞いは持たない。
- 入口資料の文面（`brw-entry-unify`）。この仕様が方式を決め、`brw-entry-unify` がその方式で資料を書く。

## Upstream / Downstream
- **Upstream**: `brw-core-slim`（`brw` コマンドの一覧と案内文の形。判定器・`agent-hooks.mjs` の 1 本化）。
- **Downstream**: `brw-entry-unify`（入口資料を新しい方式で書く）、`brw-test-rebuild`（新しい配置と呼び出しを検証に含める）、`brw-fresh-start`（更新の対象を新しい配置に合わせる）。

## Existing Spec Touchpoints
- **Extends**: なし（新しい境界）。
- **Adjacent**: `brw-entry-unify`（前提の書き換え: `install-codex.md` の「Git clone と `install-codex`」の前提を外す）、`brw-fresh-start`（前提の書き換え: Codex が参照する clone の更新を、新しい配置に合わせる）。この 2 仕様は未実装なので、書き換えは文書だけで済む。

## Constraints
- 外部の動作（Codex の skill 探索・シンボリックリンク・フックの読み込み・linked worktree での `.codex/` の扱い）は、一次資料または実機の PoC で確かめる。このメモは課題の引き継ぎであり、設計・要件の承認ではない。
- BRW のライセンスは Unlicense（コピー・同梱に支障はない）。
- 破壊的変更を許す（roadmap Phase 2 の方針）。旧い形は認識しない。
- 実装の順序: `brw-core-slim` の後、`brw-entry-unify` の前（利用者の決定）。
