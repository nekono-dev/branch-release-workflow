# 設計書

## Overview

BRW の手順書を、英語の 1 本の正本に作り直す。`SKILL.md` を Claude と Codex が共有する本体にし、規則は 1 か所だけに書く。Claude と Codex の違いは、導入の手順を書いた入口資料（`references/install-claude.md`・`references/install-codex.md`）に分けて置く。旧版からの移行と、導入済みの GitHub Ruleset を外す手順は、移行資料 `references/migration.md` の 1 か所にまとめる。手順書の重複・削除済みの語・コマンドの一覧・行数・言語を、テスト `tests/docs-rules.mjs` が機械的に検査する。

コマンドの一覧、案内の形、出力の文言は `brw-core-slim` が持つ。本仕様は、それを参照するだけで、`scripts/` を変えない。

**Purpose**: 手順書の規則を 1 か所にし、エージェントが読み違えない手順にする。
**Users**: BRW を使う開発者と、Claude Code・Codex のエージェント。導入する管理者。
**Impact**: `SKILL.md` は現在 242 行・約 42 KB で、同じ規則が 3〜4 か所に書かれている。作り直しの後は、120 行・10 KB 以内に収まり、導入の手順だけが入口ごとに分かれる。

### Goals
- 規則の正本を 1 か所にし、ほかの箇所はリンクだけを持つ（Requirement 1）。
- 手順書を英語にし、利用者に見せる出力は `brw-core-slim` の日本語のまま（Requirement 2）。
- 共有本体と入口資料の境界を決め、入口固有の語を共有本体から取り除く（Requirement 3）。
- 9 件のコマンドと引数だけを書き、削除された語は移行資料の 1 か所に限る（Requirement 4, 8）。
- 検査を `tests/docs-rules.mjs` に置き、`tests/selftest.mjs` から実行する（Requirement 9）。

### Non-Goals
- コマンドの一覧・引数・案内の形・出力文言・判定の変更（`brw-core-slim`）。
- `scripts/` の変更。本仕様の完了時点で `scripts/` の差分は無い（Requirement 10.1）。
- 評価ケース（`evals/`）の作り直し（`brw-test-rebuild`）。評価ケースは旧い語を含むため、本仕様の検査の対象から外す。
- 導入・更新の PR 化（`brw-install-flow`。保留）と、プラグインの版番号の変更（リリース時）。

## Boundary Commitments

### This Spec Owns
- 手順書の本体 `SKILL.md`（英語）の内容と構成、文書の対応表（どの資料が何の正本か）。
- 入口資料 `references/install-claude.md` と `references/install-codex.md`。
- 参照資料 `references/config.md`（宣言の項目の意味）と `references/recovery.md`（中止の語と復旧）。
- 移行資料 `references/migration.md`（旧版からの更新手順、削除された語の対応表、導入済み Ruleset の外し方）。
- `README.md`（日本語の入口の説明）と、`.claude-plugin/plugin.json`・`marketplace.json` の説明文。
- 手順書の検査 `tests/docs-rules.mjs` と、その `tests/selftest.mjs` への接続。旧い文の一致の試験 `tests/instructions.mjs` の退役。
- `.kiro/steering/`（`product.md`・`tech.md`・`structure.md`）のうち、残る機能に合わせる同期。

### Out of Boundary
- コマンドの一覧、引数、案内の形、出力の文言、判定（`brw-core-slim`）。手順書はこれを参照し、写さない。
- `scripts/` 配下のすべて（案内の文言を含む）。
- 評価ケース（`evals/`）と、試験の作り直し（`brw-test-rebuild`）。
- `hooks/hooks.json`（既に `agent-hooks.mjs` を指しており、変更は無い）、`.codex/`（開発リポジトリの cc-sdd の定義で、製品の一部ではない）、`AGENTS.md`（開発リポジトリだけで使う。`.gitignore` の対象で追跡されない）。
- `scripts/fresh-start/README.md`（モジュールの開発者向け資料。`scripts/` の一部のため変更しない。利用者の判断 D8）。

### Allowed Dependencies
- 手順書の検査は、Node.js の標準モジュールだけで、ファイルを読む（`node:fs`・`node:path`）。
- `SKILL.md` は、`references/` と `README.md` の資料を相対パスで参照する。入口資料は `SKILL.md` を参照し、互いを参照しない。
- `references/recovery.md` の中止の語は、`scripts/fresh-start/` の定義と一致させる（一致は検査が確かめる）。
- `references/migration.md` の対応表は、`brw-core-slim` の削除の表と一致させる（一致は人手の確認と、検査の禁止語の一覧で担保する）。

### Revalidation Triggers
- `brw-core-slim` のコマンドの一覧、引数、案内の形、削除の表が変わったとき（手順書の検査の定義を更新する）。
- `brw-fresh-start` の中止の語が変わったとき（`recovery.md` の表と検査を更新する）。
- 宣言の項目が増減したとき（`references/config.md` と宣言の例を更新する）。
- 導入の形（Claude のプラグイン、Codex のリポジトリ内導入）が変わったとき（入口資料を更新する）。

## Architecture

### Existing Architecture Analysis

現在の文書は次のとおり（行数は `git ls-files` と `wc -l` の結果）。

| 資料 | 行数 | 言語 | 内容 | 扱い |
|---|---|---|---|---|
| `SKILL.md` | 242（約 42 KB） | 日本語 | 規則・コマンド・導入・Codex・Claude の差 | 作り直す（C1） |
| `references/setup.md` | 211 | 日本語 | 導入、PR のマージ、Ruleset、CI、旧版の移行、Codex | 分割して消す（C2・C3・C4） |
| `references/config.md` | 132 | 日本語 | 宣言の項目、確認の省略、PR のマージ | 英語で項目の意味だけにする（C3） |
| `references/cloudflare-previews.md` | 82 | 日本語 | プレビュー | `brw-prune` が削除（本仕様は触れない） |
| `README.md` | 44 | 日本語 | 入口、導入、構成、開発 | 短くする（C5） |
| `.claude-plugin/plugin.json`・`marketplace.json` | 各 1 文 | 日本語 | 説明文（プレビューに言及） | 説明文を直す（C5） |
| `assets/config.example.json` | 数十行 | JSON | 宣言の記入例（`preview` を含む） | `brw-prune` が削除。本仕様は残りを確認する |
| `assets/pr-template.{ja,en}.md` | 各数十行 | Markdown | PR 本文の雛形（利用者の言語） | 変えない。日本語の検査の例外（Requirement 2.4） |
| `hooks/hooks.json` | 約 40 行 | JSON | Claude のフック登録（`agent-hooks.mjs`） | 変えない |
| `tests/instructions.mjs` | 668 | JavaScript | 旧い文の一致の試験 | 退役する（C6） |
| `scripts/**` の案内文 | 日本語（多数） | JavaScript | 利用者・エージェントに見せる出力 | `brw-core-slim` が持つ。本仕様は変えない |

### Architecture Pattern & Boundary Map

```
          共有本体（英語・1 本）                       導入の入口（英語）
   ┌──────────────────────────┐              ┌──────────────────────────┐
   │ SKILL.md (C1)            │◄─参照────────│ install-claude.md (C2)   │
   │  - 文書の対応表          │              │ install-codex.md  (C2)   │
   │  - コマンド表（9 件）    │              └──────────────────────────┘
   │  - 規則（正本）          │◄─参照─┬─────────────────────────────────┐
   └──────────────────────────┘        │ config.md  (C3) 宣言の項目      │
              ▲                         │ recovery.md (C3) 中止の語・復旧 │
              │ 検査                   │ migration.md (C4) 旧版・削除語  │
   ┌──────────────────────────┐         └─────────────────────────────────┘
   │ tests/docs-rules.mjs (C6)│── 読む ── 上の全資料・README・plugin 説明文
   └──────────────────────────┘
   brw-core-slim: コマンド一覧・案内の形・出力文言（参照のみ。ここでは変えない）
```

- 規則の正本は共有本体（`SKILL.md`）と、その規則に関する参照資料（`config.md`・`recovery.md`・`migration.md`）のどれか 1 つ。ほかは正本へのリンクを持つ。
- 入口資料は、導入の手順だけを持つ。共有本体の規則を写さない。
- 検査は、文書の集合全体を読み、重複・削除された語・行数・言語・リンク・コマンドを確かめる。

### Technology Stack

| 層 | 選択 | 理由 |
|---|---|---|
| 手順書 | Markdown（英語） | エージェントが読む形式は既存のままにする（`SKILL.md` の frontmatter を使う） |
| 検査 | Node.js 22 の ESM（`tests/docs-rules.mjs`） | 既存の自己テスト（`tests/selftest.mjs`）と同じ実行方法にそろえる |
| 外部パッケージ | 使わない | README の要件（Node.js と Git のみ）を保つ |

## File Structure Plan

### Directory Structure

```
SKILL.md                       # 変更: 作り直し（共有本体、英語、120 行以内）
README.md                      # 変更: 短い日本語の入口の説明
references/
  install-claude.md            # 新規: Claude Code の導入・更新・確認（C2）
  install-codex.md             # 新規: Codex の導入・更新・確認（C2）
  config.md                    # 変更: 英語・宣言の項目の意味だけ（C3）
  recovery.md                  # 新規: 中止の語 7 件と復旧（C3）
  migration.md                 # 新規: 旧版からの移行・削除語の対応・Ruleset（C4）
  setup.md                     # 削除: 上の 4 資料に分けたため
  cloudflare-previews.md       # 削除（brw-prune が行う。本仕様では触れない）
.claude-plugin/plugin.json     # 変更: description の語を残る機能に合わせる（版番号は変えない）
.claude-plugin/marketplace.json # 変更: description の語を残る機能に合わせる
tests/docs-rules.mjs           # 新規: 手順書の検査（C6）
tests/instructions.mjs         # 削除: 旧い文の一致の試験（C6。退役）
tests/body-docs.mjs            # 削除: 検査を tests/docs-rules.mjs へ統合（C6）
tests/selftest.mjs             # 変更: docs-rules を呼び、instructions を外す
.kiro/steering/product.md      # 変更: 残る機能に合わせる（C7）
.kiro/steering/tech.md         # 変更: 同上。hook・guard の記述を core-slim の後の形に合わせる（C7）
.kiro/steering/structure.md    # 変更: 同上。references・tests の一覧を合わせる（C7）
```

- 変更しないもの: `scripts/`、`hooks/hooks.json`、`assets/`（`brw-prune` が `config.example.json` の `preview` を削る。本仕様は残りを検査で確かめる）、`evals/`、`.codex/`、`AGENTS.md`、`.kiro/steering/commit-push.md`（開発リポジトリの取り決めで、製品の文書ではない）。

## Document Map and Rule Ownership

文書の対応表を `SKILL.md` に 1 表で持つ。対応は次のとおり（Requirement 1.3）。

| 扱う内容 | 正本（規則を書く場所） | ほかの場所の扱い |
|---|---|---|
| 言語の規則（手順は英語、出力は `brw-core-slim` の日本語） | `SKILL.md` の `language` | 繰り返さない（検査で確かめる） |
| 宣言が正本であること、対象外のリポジトリ | `SKILL.md` の `declaration-source` | 入口資料は参照のみ |
| コマンドの一覧と主な引数 | `SKILL.md` の `commands` 表 | 参照資料は表を写さない |
| 保護ブランチ・直接作業の禁止、`brw create` の使用 | `SKILL.md` の `protected-branch` | 入口資料は参照のみ |
| 作業の区切りの commit・push、終了前の `guard --finish` | `SKILL.md` の `commit-boundary`・`guard-finish` | 同上 |
| 公開（`brw pr`）の規則 | `SKILL.md` の `publish` | 同上 |
| PR のマージ（取り込み先ごと、トークン） | `SKILL.md` の `merge-per-target` | 同上 |
| 片付けと再開 | `SKILL.md` の `cleanup`・`resume` | 同上 |
| 基底の更新と取り込み | `SKILL.md` の `sync-base` | 同上 |
| `.worktree/` の配置と `.gitignore` | `SKILL.md` の `worktree-placement` | 入口資料は参照のみ |
| 宣言の項目の意味 | `references/config.md` の `keys` | `SKILL.md` は項目名を書かず、リンクする |
| 中止の語と次の手順 | `references/recovery.md` の `stop-words` | 入口資料は参照のみ |
| 手動の更新手順（Claude・Codex） | 入口資料（各 1 か所） | `recovery.md` は入口資料へのリンク |
| 旧版の移行、削除された語、導入済み Ruleset の外し方 | `references/migration.md` の `migration` | 移行資料以外に削除された語を書かない（検査） |
| 利用者の入口の説明 | `README.md`（日本語） | 規則を書かない。`SKILL.md` へのリンク |

- 規則の識別子（`language`・`protected-branch` など）は、正本の見出しに `<a id="…"></a>` で 1 回だけ置く。他の場所からは `[…](SKILL.md#…)` のリンクで参照する。
- 規則を新しく書くときは、対応表に行を足す。対応表に無い規則は、書いてはならない。

## Requirements Traceability

| 要件 | 対応するコンポーネント・仕組み |
|---|---|
| 1.1, 1.2 | C1（共有本体）、対応表、リンクの規則。C6 の重複検査（識別子の重複、文の重複） |
| 1.3 | C1 の文書の対応表 |
| 1.4 | C6 の重複検査 |
| 2.1, 2.2 | C1 の `language` 節。C6 の日本語検査 |
| 2.3 | C1 の `language` 節（出力は `brw-core-slim` の文言。手順書は文面を写さない）。C6 の引用禁止（出力の文言の引用をしない） |
| 2.4 | C6 の日本語検査（`assets/pr-template.ja.md` を例外） |
| 2.5 | C5（`README.md` と説明文は日本語のまま） |
| 3.1 | C1・C2（同じ `SKILL.md`、同じ `scripts/`） |
| 3.2 | C2（入口資料だけに導入の差） |
| 3.3 | C6 の入口語の検査（`SKILL.md` に入口固有の語が無い） |
| 3.4 | C2（両資料の見出しの順序をそろえる。C6 で見出しの並びを比べる） |
| 4.1 | C1 の `commands` 表 |
| 4.2 | C6 の禁止語の検査。C4 の対応表だけに削除された語 |
| 4.3 | C1 の `publish`・`cleanup`・`resume` の節の順序 |
| 4.4 | C1（内部手順の名前を書かず、利用者に見える結果だけを書く）。C6 の `brw <サブコマンド>` の検査 |
| 5.1–5.11 | C1 の規則の節（`protected-branch`・`commit-boundary`・`guard-finish`・`publish`・`merge-per-target`・`cleanup`・`resume`・`sync-base`・`worktree-placement`・`non-interactive`・`declaration-source`）。Ruleset は C4 のみ |
| 6.1, 6.2 | C2（Claude と Codex の導入資料） |
| 6.3 | C1 の `declaration-source`（入口資料は参照） |
| 6.4 | C3 の `config.md`（削除された項目を書かない。C6 の禁止語の検査） |
| 7.1 | C3 の `recovery.md` の `stop-words` 表。C6 の中止の語の一致検査 |
| 7.2 | C2（手動更新の手順は入口資料だけ） |
| 7.3 | C3 の `recovery.md` の復旧の節 |
| 7.4 | C6 の中止の語の一致検査 |
| 8.1 | C4 の `migration.md`（手順 1〜5） |
| 8.2 | C4 の対応表（`brw-core-slim` の削除の表と一致） |
| 8.3 | C4 の `migration.md`（`brw setup --migrate` の削除と手作業） |
| 8.4 | C4 の `migration.md`（Ruleset の外し方） |
| 8.5 | C4 の対応表の終了コードの説明（`brw-core-slim` 4.7 と一致） |
| 8.6 | C6 の禁止語の検査（移行資料以外に削除語が無い） |
| 9.1–9.8 | C6（`tests/docs-rules.mjs`） |
| 9.9 | C6（`tests/body-docs.mjs` の検査を統合） |
| 10.1 | `scripts/` の差分が無いことを完了の判定に含める |
| 10.2 | 既存の守る振る舞いの試験（`tests/selftest.mjs` の残る試験）が変更なしで通ることを完了の判定に含める |
| 10.3 | C7（steering の同期） |
| 10.4 | C5（plugin・marketplace の説明文） |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|---|---|---|---|---|---|
| C1 共有本体 `SKILL.md` | 文書 | 1 本の正本。規則・コマンド表・文書の対応表 | 1.1–1.3, 2.1–2.3, 3.1, 3.3, 4.1, 4.3, 4.4, 5.1–5.11, 6.3 | `brw-core-slim`（参照） | Document |
| C2 入口資料 `install-claude.md`・`install-codex.md` | 文書 | 入口ごとの導入・更新・確認・外し方 | 3.2, 3.4, 6.1, 6.2, 7.2 | C1（参照） | Document |
| C3 参照資料 `config.md`・`recovery.md` | 文書 | 宣言の項目、中止の語と復旧 | 6.4, 7.1, 7.3 | `brw-fresh-start`（語の定義） | Document |
| C4 移行資料 `migration.md` | 文書 | 旧版の更新、削除語の対応、導入済み Ruleset の外し方 | 8.1–8.6 | `brw-core-slim`・`brw-prune`（削除の表） | Document |
| C5 説明文 `README.md`・`plugin.json`・`marketplace.json` | 文書 | 入口の説明と短い説明文（日本語） | 2.5, 10.4 | C1（リンク） | Document |
| C6 検査 `tests/docs-rules.mjs` | 検査 | 手順書の規則（重複・語・行数・言語・リンク・コマンド・中止の語） | 1.4, 2.4, 3.3, 3.4, 4.2, 4.4, 6.4, 7.4, 8.6, 9.1–9.9 | 手順書の集合（P0）、`scripts/fresh-start/`（中止の語の定義、読み取りのみ） | Service |
| C7 steering 同期 | 文書 | 残る機能に合わせた 3 ファイルの説明 | 10.3 | C1 の対応表（P1） | Document |

### C1 共有本体 `SKILL.md`

| Field | Detail |
|-------|--------|
| Intent | Claude と Codex の両方が読む 1 本の手順書。規則の正本と、文書の対応表を持つ |
| Requirements | 1.1–1.3, 2.1–2.3, 3.1, 3.3, 4.1, 4.3, 4.4, 5.1–5.11, 6.3 |

**Responsibilities & Constraints**
- 節の順序と行数の上限（合計 120 行以内、10 KB 以内）:

| 節（識別子） | 内容 | 目安の行数 |
|---|---|---|
| frontmatter | `name` と英語の `description`（スキルの起動に使う） | 4 |
| 冒頭 | 対象（宣言があるリポジトリ）、`brw` の呼び方 | 5 |
| `language` | 言語の規則（唯一の記述）。手順は英語、出力は `brw-core-slim` の日本語 | 3 |
| 文書の対応表 | 文書の正本の対応（前節の表の要約。資料の一覧） | 10 |
| `commands` | 9 件のコマンドと主な引数の表 | 14 |
| `protected-branch` | 直接作業の禁止、`brw create` の使用、素のブランチ作成の拒否（書き換えなし） | 10 |
| `commit-boundary`・`guard-finish` | 区切りの commit・push、push 禁止、失敗の報告、終了前の確認 | 16 |
| `worktree-placement` | `.worktree/` の配置、利用者が `/.worktree/` を無視する設定、BRW は書かない | 5 |
| `publish` | `brw pr` の完了申告、`--dry-run`、`--confirmed` の扱い、再実行、直接の PR 作成の拒否 | 14 |
| `merge-per-target` | 取り込み先ごとのマージ、エージェントの禁止、トークンの扱い | 8 |
| `cleanup`・`resume` | 片付けの条件、公開後の続き、新しい作業 | 8 |
| `sync-base` | `--ff-only` の更新、許可される取り込み、拒否される形の要点 | 7 |
| `non-interactive` | CI・クラウドの読み替え | 4 |
| `declaration-source` | 宣言が正本、導入の必須（宣言を commit するまで）、対象外 | 4 |

- `commands` 表は、`brw-core-slim` の一覧（`create`・`resume`・`work`・`pr`・`finish`・`pr-merge`・`check`・`setup`・`guard`）と同じ 9 件だけを載せる。`work` は `start`・`list`・`resume`・`restrict`・`pause`・`ready` の副コマンドを持つ。`resume --all` は `brw-core-slim` の表に無いため載せない（利用者の判断 D5）。
- 規則の文は、主語（BRW または agent）と動詞を持つ英語の文にする。
- 内部の段階の名前（`resume-record`・`tidy`・`work-remainder`・`publish`）を書かない。利用者に見える結果（「片付けの後に再開の案内が出る」など）で書く（Requirement 4.4）。
- 入口固有の語（plugin、`--skills-dir`、`/hooks`、`EnterWorktree`、`claude plugin`）を書かない（Requirement 3.3）。入口の差は C2 に書く。

### C2 入口資料 `install-claude.md`・`install-codex.md`

| Field | Detail |
|-------|--------|
| Intent | 入口ごとの導入手順。両資料は同じ見出し順（導入、有効化、更新、確認、外し方） |
| Requirements | 3.2, 3.4, 6.1, 6.2, 7.2 |

- `install-claude.md`: プラグインの導入（マーケットプレイスの指定）、リポジトリでの有効化、CI での `claude -p --plugin-dir` の利用、更新（`claude plugin update branch-release-workflow@nekono-dev`）、フックの確認、`EnterWorktree` の承認と注意（承認は利用者が行う。新しい worktree を作るのは `brw create` だけ）、無効化（プラグインの無効化）。
- `install-codex.md` は [brw-repo-contained](../brw-repo-contained/design.md) の方式に従う。導入先で `brw setup` を実行し、入口・同梱 skill・記録・相対フック登録をコミットする。外部の探索先を明示するときだけ `--skills-dir` を使う。初回取得に必要な通信、`/hooks` での信頼の承認、linked worktree へのコミットの反映と `.codex/` の有効化を説明する。取得物は本体の `.worktree/.brw/runtime/` を共有し、`create` と名前つきの `resume` が更新する。同梱物は `brw check` で確認し `brw setup` でそろえる。AGENTS.md に入れる 1 行では、入口を経由する `brw guard` の実行形を示す。外し方には導入先の `.codex/hooks.json` から BRW の定義だけを外す手順と、旧配置を撤去する場合は一覧を確認して利用者の承認を得る手順を書く。
- 両資料は、宣言の作成と commit を `SKILL.md` の `declaration-source` へのリンクで参照する。
- 手動の更新手順は、両資料の「更新」の節の 1 か所にだけ書く（Requirement 7.2）。

### C3 参照資料 `config.md`・`recovery.md`

- `config.md`: 宣言の項目を、英語の表（項目、型、既定値、意味）で書く。対象の項目は `brw-core-slim` の要件 5.3 の一覧を参照し（その一覧の持ち主は `brw-core-slim`。ここには写さない）、`preview`・`deploy` は書かない（Requirement 6.4）。確認の省略の規則は、`SKILL.md` の `sync-base` と `commit-boundary` を参照し、写さない。
- `recovery.md`: 次の節を持つ。
  - `stop-words`: `brw-fresh-start` の中止の語 7 件（`invalid-profile`・`unknown-form`・`unknown-current`・`unknown-latest`・`update-failed`・`update-not-effective`・`restart-unavailable`）の表。列は「語」「意味」「次の手順」。次の手順は、入口資料の「更新」の節へのリンクか、再実行、通信の確認のどれか。語の一覧は `scripts/fresh-start/` の定義と一致させる（検査で確かめる）。
  - `restore`: 復旧（特定の作業の push・PR を止める記録、宣言の確認省略を止める方法、フックを外す方法）。Ruleset の外し方は `migration.md` へのリンク。
- `recovery.md` の表は、`scripts/fresh-start/README.md` の表と同じ内容になる。両方を残す（利用者の判断 D8）。

### C4 移行資料 `migration.md`

| Field | Detail |
|-------|--------|
| Intent | 旧版からの更新を 1 か所にまとめる。削除された語はここだけに書く |
| Requirements | 8.1–8.6 |

- 節（順序どおり）:
  1. 宣言の移し方: 旧パス `.claude/branch-release-workflow.json` の内容を `.branch-release-workflow.json` へ写し、旧パスを削除する。値を手で確かめる（`brw setup --migrate` は削除された）。旧パスだけの宣言では、Git・GitHub の書き込みが拒否されることを示す。
  2. 削除された宣言の項目の除去: `preview`・`deploy` を宣言から取り除く。
  3. 作業場所の移動: 旧い `.claude/worktrees/` の worktree を `.worktree/` へ移す（手順は `brw-branch-gate` の旧版の手順と同じ。`git worktree move`、ロック時の `unlock`、作り直し）。
  4. Codex のフック定義の入れ直し: 導入先で `brw setup` を再実行し、管理対象の旧い絶対パスの登録を相対登録へ置き換える（入口資料へのリンク）。
  5. プラグインの更新: `claude plugin update`（入口資料へのリンク）。
  6. 削除されたコマンドの対応表（下表）。
  7. 導入済み Ruleset の外し方（下記）。
- 対応表（`brw-core-slim` の削除の表と一致させる。列は「旧い形」「新しい形」「終了コードと案内」）:

| 旧い形 | 新しい形 |
|---|---|
| `brw url` | なし（プレビューは削除された） |
| `brw gen-workflow`・`brw render-wrangler`・`brw wrangler-config` | なし（配備は削除された） |
| `brw cleanup <ブランチ>` | `brw finish <ブランチ>` |
| `brw hook` | なし（フックは Claude と Codex の設定から `agent-hooks.mjs` を直接呼ぶ） |
| `brw merge <ブランチ>` | `git merge <ブランチ>`（判定器が許可する形で行う） |
| `brw pr-template` | `brw pr --template` |
| `brw publish` | `brw pr` |
| `brw pause --work <ID>` | `brw work pause --work <ID> --reason <理由>` |
| `brw work plan` | `brw pr --dry-run` |
| `brw setup --migrate`・`--keep-confirm` | なし（節 1 の手作業） |
| `brw setup --ruleset on\|off`・`brw check --ruleset` | なし（Ruleset は扱わない。下の節） |
| `brw finish --merged` | `brw finish <ブランチ>` を 1 件ずつ |
| `brw create ... --branch-only` | なし（`brw create <名前>` を使う） |

- 旧い形を呼んだときは、終了コード 2 と代わりの 1 件が表示される（`brw-core-slim` 4.7）。資料は、この表示を前提に「表示された 1 件を実行する」と書く。
- 導入済み Ruleset（名前 `brw-pr-squash`）の外し方: BRW は Ruleset を削除しない。管理者が GitHub の Rulesets 画面で、この名前の Ruleset を削除する（ほかの既存のルールは変えない）。BRW の認証用の環境変数 `BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN` を、利用者の環境（シェルの設定など）から外す。`brw check --ruleset` は使えない。
- 削除された語は、この資料の中でだけ書く（Requirement 8.6。検査で確かめる）。

### C5 説明文 `README.md`・`plugin.json`・`marketplace.json`

- `README.md`（日本語のまま。D1）: 何の仕組みか（1 段落）、入口（`SKILL.md`、Claude の導入、Codex の導入へのリンク）、構成（ファイルの一覧）、開発（`node tests/selftest.mjs`、`claude plugin validate .`、`claude plugin eval .`）。規則は書かず、`SKILL.md` にリンクする。
- `plugin.json` の `description` と `marketplace.json` の `description`: プレビューの語を外し、「作業ブランチ運用の強制（フック）と、作業ブランチの作成・公開・片付けの案内」の形にする。版番号（`version`）は変えない（D9）。

### C6 検査 `tests/docs-rules.mjs`

| Field | Detail |
|-------|--------|
| Intent | 手順書の規則が 1 か所にあり、削除された語・古いコマンド・行数・言語が守られていることを確かめる。`tests/body-docs.mjs` の検査もここへ統合する（Requirement 9.9） |
| Requirements | 1.4, 2.4, 3.3, 3.4, 4.2, 4.4, 6.4, 7.4, 8.6, 9.1–9.9 |

**Interface（関数の契約）**

```text
checkDocs(root: string) -> { ok: boolean, failures: Failure[] }
Failure { code: string, file: string, line: number | null, detail: string }
```

- 対象の集合: `SKILL.md`・`references/*.md`・`README.md`（日本語の例外を除く）、`.claude-plugin/*.json` の説明文。`evals/`・`scripts/`・`.kiro/` は対象外。

**検査項目と失敗の code**

| code | 検査 | 要件 |
|---|---|---|
| `rule-id-duplicate` | `<a id="…">` の識別子が文書の集合で 1 回だけ現れる | 1.1, 1.4 |
| `rule-link-broken` | `(SKILL.md#…)` のリンク先に識別子があり、ファイルが存在する | 9.5 |
| `text-duplicate` | 英語の散文の 12 語の連続（ショングラム）が、2 つ以上の異なるファイルに現れる（コードブロック・表を除く）。`install-claude.md` と `install-codex.md` の組は、見出しの並びをそろえるための同じ言い回しを許すため対象外とする | 1.4, 9.1 |
| `removed-term` | 削除された語（下の一覧）が、移行資料以外に現れる | 4.2, 6.4, 8.6, 9.2 |
| `unknown-command` | 手順書の `brw <語>` のうち、`create`・`resume`・`work`・`pr`・`finish`・`pr-merge`・`check`・`setup`・`guard` 以外のもの（`brw` の後のサブコマンドとして解釈）を含む | 4.1, 9.3 |
| `budget-over` | `SKILL.md` が 120 行または 10 KB を超える、または `references/*.md` が 150 行を超える | 9.4 |
| `japanese-in-procedure` | 英語の手順書（`SKILL.md`・`references/*.md`）に、ひらがな・カタカナ・漢字が現れる（`README.md` と `assets/pr-template.ja.md` は対象外） | 2.4, 9.6 |
| `language-rule-repeated` | 言語の規則（`Japanese` の語を含む文）は `SKILL.md` の `language` 節の 1 か所だけに現れる | 2.2 |
| `entry-term-in-shared` | `SKILL.md` に入口固有の語（`plugin`、`--skills-dir`、`/hooks`、`EnterWorktree`、`claude plugin`）が無い | 3.3, 9.7 |
| `entry-heading-order` | `install-claude.md` と `install-codex.md` の `##` 見出しの並び（導入・有効化・更新・確認・外し方の対応）がそろう | 3.4 |
| `stop-word-mismatch` | `recovery.md` の中止の語の集合が、`scripts/fresh-start/` で定義された語の集合と同じ | 7.1, 7.4 |
| `output-quoted` | 手順書に、`brw-core-slim` の出力の文言を引用する行（日本語の文を含むコードブロック）が無い（出力の文言の写しを防ぐ） | 2.3 |

**削除された語の一覧（禁止語。`migration.md` の対応表の旧い形と、`brw-prune` の削除の識別子から作る）**
`brw url`・`gen-workflow`・`render-wrangler`・`wrangler-config`・`brw cleanup`・`brw hook`・`brw merge`・`brw pr-template`・`brw publish`・`brw pause`・`work plan`・`--branch-only`・`--merged`・`--migrate`・`--keep-confirm`・`--ruleset`・`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN`・`brw-pr-squash`・`.claude/branch-release-workflow.json`・`.claude/worktrees`・`preview`・`deploy`・`cloudflare`・`wrangler`・`providers`・`ruleset`（小文字の語も含む）

- 例外: `brw cleanup`・`brw hook`・`brw merge` などの語は、`migration.md` の表の中だけに書く。`brw-core-slim` の 9 件の一覧に含まれない語は、どの資料でも `brw <語>` の形で書かない（`unknown-command` で止まる）。
- `ruleset` の語は、移行資料の Ruleset の節だけに現れる（禁止語の検査の対象。`references/migration.md` は例外）。
- 検査は、語の出現を行番号つきで報告する。

## Data Models

- **規則の識別子**: 小文字とハイフンの識別子。1 つの文書の集合の中で一意。対応表（`SKILL.md`）に載るものだけを使う。
- **禁止語の一覧**: 上の一覧。移行資料と、`brw-core-slim` の削除の表が変わったときは、両方を更新する（Revalidation Triggers）。
- **コマンドの一覧**: 9 件（`create`・`resume`・`work`・`pr`・`finish`・`pr-merge`・`check`・`setup`・`guard`）。副コマンドの `work` は一覧の対象外として扱い、`work` の後の語は `start`・`list`・`resume`・`restrict`・`pause`・`ready` に限る（検査の対象）。
- **中止の語**: `recovery.md` の表の語と、`scripts/fresh-start/` の定義の語の集合。

## Error Handling

### Error Strategy
- 検査は失敗を `Failure` の一覧で返す。失敗の表示は、code・ファイル・行番号・内容の 1 行。検査の実行は、失敗があるとき終了コード 1 にする（`tests/selftest.mjs` の失敗と同じ扱い）。
- 読めないファイルは、検査の失敗（`file-missing`）として扱う。推測して通さない。
- 手順書の作り直しで検査を一時的に外す（例外の一覧に入れる）ことはしない。例外は、この設計に書いた範囲（README・`assets/pr-template.ja.md`・移行資料）だけとする。

### Monitoring
- 完了の判定は、`node tests/selftest.mjs` の終了コードと、`tests/docs-rules.mjs` の失敗の一覧が空であることで行う。

## Testing Strategy

### Unit Tests（`tests/docs-rules.mjs`）
- 各 code について、正しい入力（検査が通る）と誤った入力（検査が失敗する）の対を用意する。誤った入力は、実際の文書を 1 か所だけ書き換えて作る（変異試験）。例: 識別子を 2 箇所に置く、禁止語を `commands` 表に足す、`SKILL.md` に 121 行目を足す、英語の節に日本語を入れる、`recovery.md` の語を 1 つ減らす。
- 行数の上限の境界（120 行・150 行）と、12 語の連続の境界を試す。

### Integration Tests
- 実際の文書の集合に対して `checkDocs` を実行し、失敗が 0 件であることを確かめる（完了の判定）。
- `tests/selftest.mjs` が `docs-rules` を呼び、`instructions` を呼ばないことを確かめる。

### Regression（守る振る舞い）
- `scripts/` に差分が無いこと（`git diff --stat -- scripts/` が空）。
- 既存の守る振る舞いの試験（保護ブランチの拒否、作成、再開、公開、片付け）が、本仕様の変更の後も通ること（Requirement 10.2）。

### Manual Checks（完了の報告に記す）
- `SKILL.md` の 1 表（`commands`）と `brw-core-slim` の一覧を、目で比べる。
- 移行資料の対応表と `brw-core-slim` の削除の表を、目で比べる。
- `recovery.md` の表の次の手順が、実際の出力と合うかは、評価ケース（`brw-test-rebuild`）で確かめる。

## Migration

- 本仕様の完了の後、旧版の手順書は残らない（`SKILL.md` を作り直す）。
- 旧版の利用者の移行手順は `references/migration.md` が持つ（C4）。
- 本仕様は、コードの移行を含まない（`scripts/` を変えない）。

## 利用者の判断が必要な点

以下は、設計の判断のうち利用者の決定が必要なものである。推奨は各項目の末尾に示す。

- **D1（README の言語）**: `README.md` は日本語のまま残す。理由は、利用者の共通の指示（README は日本語）と、brief の「手順は英語」の対象が手順書だけであるため。推奨: 日本語のまま。
- **D2（案内の文の扱い）**: 利用者・エージェントに見せる案内（拒否、残りの確認、再開の案内）は、出力として日本語のまま（`brw-core-slim`）。brief の「指示文の英語化」は、手順書の文と、スクリプトの中の手順の説明に限る。推奨: 出力は日本語のまま。
- **D3（`tests/instructions.mjs` の退役）**: 旧い文の一致の試験を、規則の検査（`tests/docs-rules.mjs`）に替える。文の意味の確認は、評価ケース（`brw-test-rebuild`）に移る。推奨: 退役し、評価ケースで補う。
- **D4（行数の上限）**: `SKILL.md` は 120 行・10 KB 以内とする。根拠は、`SKILL.md` がスキルの起動のたびに全文読まれること。現在は 242 行・約 42 KB。推奨: 承認。
- **D5（`resume --all`）**: `brw-core-slim` の表に `resume --all` が無いため、手順書には載せない（引数なしの一覧だけを書く）。推奨: `brw-core-slim` で残すなら、その時点で追記する。
- **D6（`cleanup` の扱い）**: `brw-core-slim` の要件 6.4 は「片付け（`cleanup`）を残す」と書くが、同じ仕様の 9 件の一覧と `brw-prune` は `brw cleanup` を削除する。本設計は、利用者向けの `cleanup` を置かず、片付けは `finish` と `pr` が行うものとする。推奨: `brw-core-slim` の要件 6.4 の文言を、内部の片付けとして直す。（解決済み: `brw-core-slim` の要件 6.4 と tasks 9.1 を、`cleanup.mjs` を内部モジュールとして宣言の `afterPublish.cleanup` とともに残す形に直した。公開コマンド `brw cleanup` は持たない。この競合は解消した。）
- **D7（`setup --migrate` の削除）**: `brw-core-slim` の決定 U2 は `setup --migrate` を削除するが、`brw-prune` の設計は「残し、読み捨ての項目は写す」としている。本設計は U2 に従う。`brw-prune` は未実装のため、実装の前に `brw-prune` の設計を直す必要がある。推奨: U2 に従い、`brw-prune` の設計を直す。
- **D8（`scripts/fresh-start/README.md` の重複）**: モジュールの開発者向けの表が、`recovery.md` の中止の語の表と重複する。`scripts/` を変えない方針のため、残す。検査は両者の語の一致を確かめる。推奨: 残す。変えるなら `scripts/` の文書だけを直す別の作業とする。
- **D9（版番号）**: 手順書の破壊的変更のため、プラグインの版番号を上げるのは、リリース時とする。本仕様では上げない。推奨: リリース時に上げる。

## 設計の承認

- レビューの記録:
  - 1 回目（機械的な検査と判断の検査）: 要件 1〜10 の対応、境界の節、ファイル構成の節を確かめた。中（medium）1 件（入口資料の 2 本の同じ言い回しが文の重複の検査に掛かる）を、検査の例外として直した。高（high）は無し。
  - 2 回目: 行わない（高が無く、中の修正も検査の定義の範囲に収まるため）。
- 承認の種類: レビューで高（high）の指摘が残らなかったことによる `-y` の承認（主セッションの指示）。
- 承認の範囲: 本設計書（design.md）の内容。利用者の判断 D1–D9 は、利用者が判断するまで推奨どおりに進める。

## Supporting References

- 要件: `requirements.md`。経緯: `brief.md`、ロードマップ `.kiro/steering/roadmap.md`（Phase 2）。
- 上流: `.kiro/specs/brw-core-slim/`（コマンド一覧、案内の形、削除の表）、`.kiro/specs/brw-prune/`（削除の識別子、下流引き継ぎ）、`.kiro/specs/brw-fresh-start/`（中止の語）。
