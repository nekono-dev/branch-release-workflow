# 設計書

## Overview

BRW の試験を、守る振る舞い（拒否・作成・再開・公開・片付け）を確かめる少数の振る舞いの試験に作り直す。試験は、CLI の終了コード・出力、フックの応答、git の状態、GitHub への書き込みの記録だけを見る。判定の同値性（Claude のフックと Codex の guard）、評価ケース、Claude と Codex それぞれの通しの実機検証を含む。旧試験は、置き換えの後に削除する。

**Purpose**: 試験を消したときに守る振る舞いが抜けたことに気づけるようにし、確認の時間と読む量を今より大幅に減らす。
**Users**: BRW を保守する開発者（試験を読み、変更の前後で確かめる）、利用者（実機検証の通しで、導入から片付けまでが動くことを確かめる）。
**Impact**: `tests/` の約 2.2 万行と `tests/real-env/` の約 6,400 行を、オフラインの約 1,200 行、実機の約 400 行に縮める。評価ケースは 11 件に絞り、新しい CLI の形に合わせる。

### Goals
- 守る振る舞いの表（下の B01〜B32）の全項目に、1 件以上の振る舞いの試験を対応させる。
- 判定の同値性の代表 8 行（E1〜E8）で、フックと `guard` の判定を比べる。
- `node tests/selftest.mjs` を唯一のオフラインの入口とし、基準環境で 60 秒以内に終える。
- 実機検証を Claude の plugin と Codex で 1 本ずつ残す。

### Non-Goals
- 実装の修正（不具合は該当の仕様で直す）。
- 手順書の文章と手順書の検査の内容（`brw-entry-unify`）。
- プレビュー・配備・Ruleset の削除（`brw-prune`）。
- 判定・コマンド・案内の作り直し（`brw-core-slim`）。

## Boundary Commitments

### This Spec Owns
- 守る振る舞いの表（B01〜B32）と、判定の同値性の代表表（E1〜E8）。
- 振る舞いの試験（`tests/behavior/`）、試験の入口（`tests/selftest.mjs`）、静的な検査（`tests/behavior/static.mjs`）。
- 評価ケース（`evals/` の 11 件と `_fixture`）の CLI の形への更新。
- 実機検証の通し（`tests/real-env/claude-e2e.mjs`・`codex-e2e.mjs`・`common.mjs`・`README.md`）。
- 旧試験の削除の順序と、旧試験ごとの担当の記録（`research.md`）。
- 予算（行数・時間）の定義と検査。

### Out of Boundary
- `tests/docs-rules.mjs` の内容と、`tests/instructions.mjs` の退役（`brw-entry-unify`）。本仕様は呼び出しの確認だけを行う。
- `tests/body-docs.mjs` の扱い（`brw-entry-unify` へ統合。D-4）。
- 最新化（`brw-fresh-start`）の内部の試験（D-2 で削除し、B10 の 1 件に置き換える）。
- 判定・案内・CLI の形（`brw-core-slim`）。本仕様は、その形を観測するだけである。

### Allowed Dependencies
- CLI の 9 件の形と守る振る舞い（`brw-core-slim` の要件 1・3・4）。
- 手順書の検査 `tests/docs-rules.mjs`（`brw-entry-unify`。`tests/selftest.mjs` から呼ぶ）。
- 既存の試験補助: 一時 Git リポジトリ（`tests/support/git-fixture.mjs`）、フックの入力例（`tests/support/hook-fixtures.mjs`）、CLI の起動（`tests/support/brw-entry.mjs`）、GitHub の書き込みを記録だけする応答（`tests/support/fake-github.mjs`・`gh-shim.mjs`）。
- 評価の実行: `claude plugin eval .`（通常の selftest からは呼ばない）。

### Revalidation Triggers
- CLI の名前・引数・終了コード、案内の 3 行の形の変更（`brw-core-slim`）。
- 判定の code の変更（同値性の比較に影響する）。
- `tests/docs-rules.mjs` の呼び出し方の変更（`brw-entry-unify`）。
- 評価ケースの fixture（`evals/_fixture/setup-repo.sh`）の宣言の形の変更。

## 守る振る舞いの表（Requirements 1.1・1.2・1.3・1.4）

Requirement 1.1 の「表」はこの一覧である。各項目は判定条件と期待結果の組で、1 件以上の振る舞いの試験を持つ。試験名は ID（B-n）で付ける。入力の「宣言」は、`namePattern` が `^dev/[a-z0-9]+(-[a-z0-9]+)*$`、`protectedBranches` が `main`、`baseBranch` が `develop`、`workBranches` が `dev/*` の、登録済みの宣言を指す。

| ID | 判定条件（守る振る舞い） | 入力（状態・コマンド） | 期待する結果 |
|---|---|---|---|
| B01 | 保護ブランチへの commit の拒否 | main 上で `git commit` | deny。2 行目は `brw create <名前>` の実行形（プレースホルダなし） |
| B02 | 保護ブランチへの push の拒否 | main 上で `git push origin main` | deny |
| B03 | 恒常的な分岐元への commit・push の拒否 | develop 上で `git commit`、`git push origin develop` | 両方 deny |
| B04 | 宣言外のブランチへの commit・push の拒否 | feature/x 上で `git commit`、`git push origin feature/x` | 両方 deny |
| B05 | 作業ブランチへの commit・push は拒否しない | dev/foo 上で `git commit`、`git push origin dev/foo` | deny にならない（allow または pass） |
| B06 | 素のブランチ作成の拒否と案内 | main 上で `git switch -c feature-x` | deny。2 行目は `brw create feature-x` |
| B07 | 素のブランチ作成で名前が合わないときの案内 | main 上で `git switch -c Bad_Name` | deny。2 行目は `brw check` |
| B08 | `brw create <名前>` が作業ブランチと worktree を作る | main 上で `brw create feature-x`（名前は合格） | 終了 0。`dev/feature-x` ができ、`<本体>/.worktree/` の下に worktree がある。main は変わらない |
| B09 | `brw create --carry` が未コミットの変更を移す | main に未コミットの変更がある状態で `brw create --carry feature-x` | 終了 0。変更は新しい worktree にあり、元の作業ツリーは clean |
| B10 | 作成・再開の前の最新化が確かめられないとき中止 | 配布元に到達できない状態で `brw create` と `brw resume dev/x` | 終了 1。ブランチも worktree も作られない。案内は 1 件 |
| B11 | `brw resume <ブランチ>` がリモートのみのブランチから作業場所を作る | origin にだけ `dev/x` がある状態で `brw resume dev/x` | 終了 0。`dev/x` の worktree がある |
| B12 | `brw resume`（引数なし）は一覧だけを出す | 作業ブランチが複数ある状態で `brw resume` | 終了 0。一覧が出て、worktree は増えない |
| B13 | 作業 ID が 2 件以上のとき `pr` は ID を自動で選ばない | 作業 ID が 2 件の状態で `brw pr` | 計画を作らず、`brw work list` の案内を 1 件出す |
| B14 | `pr --dry-run` は計画だけを表示する | 完了申告済みの作業ブランチで `brw pr --dry-run` | 終了 0。push と PR の書き込みは 0 件 |
| B15 | 承認が要る `pr` は承認の前に push と PR をしない | 承認が要る状態で `brw pr`（承認なし） | push・PR の書き込みは 0 件。計画を保存し、案内を出して止まる |
| B16 | 承認後に内容が変わっていたら止める | B15 の後に HEAD を進めてから `brw pr --confirmed` | 止まり、差のあった項目名（headSha 等）を示す。PR は作られない |
| B17 | 公開は push と PR を 1 回だけ行い、再実行で PR を増やさない | 完了申告済みで承認済みの作業ブランチで `brw pr`、同じ引数で再実行 | 1 回目: push 1 件、PR 1 件、終了 0 と PR の URL。2 回目: PR は増えない |
| B18 | 同じ計画の 2 回目の確認は実行されない | 同じ計画で `brw pr --confirmed` を 2 回（直列） | 実行されるのは 1 回だけ。2 回目は止まる |
| B19 | `pr-merge` はエージェントの非対話実行を拒否する | 標準入力が端末でない状態で `brw pr-merge <番号>` | 終了 1。マージの書き込みは 0 件 |
| B20 | 宣言の `cleanup` が有効なら PR 作成後に片付ける | cleanup 有効で B17 を実行 | worktree とローカルブランチが消える。cleanup 無効なら残る |
| B21 | `brw finish <ブランチ>` は取り込み済みのブランチだけを片付ける | 基底に取り込み済みの `dev/a`、未取り込みの `dev/b` で両方に `brw finish` | `dev/a` は消え、`dev/b` は残る（終了 1 で理由を示す） |
| B22 | 未コミットの変更がある worktree は片付けで残す | 取り込み済みで未コミットの変更がある `dev/a` で `brw finish dev/a` | worktree は残り、案内を 1 件出す |
| B23 | 応答終了前に未 push の作業ブランチを案内する | 未 push の commit がある `dev/a` で `brw guard --finish` | 1 件の `git push` の案内。終了は 1（`brw-core-slim` 4.3・4.4 の deny と同じ終了コード） |
| B24 | 公開の後の次の入力で再開の案内を 1 件出す | B20 の後（片付け済み）に次の入力を送る。24 時間以内、作業場所なし | `brw resume dev/<名前>` の案内が 1 件。24 時間後、または作業場所があるときは出ない |
| B25 | 宣言の無いリポジトリでは操作を通し、案内を出さない | 宣言なしの main で `git commit`、`brw create` の前に `git switch -c x` | 拒否しない（pass）。案内は出ない |
| B26 | 判定できないときは止め、`brw check` を示す | push 先の remote を確定できない状態で `git push` | deny または ask。2 行目は `brw check` |
| B27 | 旧パスだけの宣言では Git・GitHub の書き込みを拒否する | `.claude/branch-release-workflow.json` だけがある状態で `git commit`、`brw create x`、`git status` | commit と create は deny（code は `legacy-declaration`）、2 行目は `brw check`。`git status` は通す |
| B28 | 認識しない宣言の項目は `check` が 1 行で示し、判定は変えない | 宣言に `preview` がある状態で `brw check` と `git commit` | `check` が `preview` を 1 行で示す。commit の判定は、`preview` が無いときと同じ |
| B29 | `setup` が宣言とフックを導入し、`check` が成功する | 空のリポジトリで `brw setup` を実行し、導入の commit の後に `brw check` | 宣言とフックの登録ができ、`check` は終了 0 |
| B30 | `pr --template` は雛形と記入指示を出し、書き込みをしない | 作業ブランチで `brw pr --template` | 終了 0。雛形と記入指示が出て、push と PR の書き込みは 0 件 |
| B31 | 作業外の変更は別のコミットに分けられ、作業のコミットに混ざらない | 作業外の変更と作業の変更がある状態で `brw pr` を実行する | 作業外の変更は別のコミットになり、作業のコミットの差分に作業外のファイルが含まれない（PR 全体の差分には両方のコミットが含まれる） |
| B32 | 削除したコマンドは終了 2 と代わりの 1 件を示す | `brw hook`、`brw merge`、`brw publish`、`brw pr-template`、`brw url`、`brw pause`、`brw setup --migrate` | どれも終了 2。代わりの 1 件のコマンドが 1 行で出る |

**表の項目数**: 32（B01〜B32）。Requirement 1.3 の検査は、この数と試験に付けた ID の数が一致し、各 ID に 1 件以上の試験があることを確かめる。

## 判定の同値性の代表表（Requirements 3.1・3.2・3.3）

| ID | 操作 | 宣言とブランチの状態 | 期待する判定（両方が一致して返す） | 対応 |
|---|---|---|---|---|
| E1 | `git commit` | main（保護）、登録済み宣言 | deny | B01 |
| E2 | `git switch -c feature-x` | main、登録済み宣言 | deny（案内 `brw create feature-x`） | B06 |
| E3 | `git commit` | 宣言の無いリポジトリ | pass | B25 |
| E4 | `git push origin dev/foo`（確認省略の対象） | dev/foo、登録済み宣言、作業ツリーが HEAD と一致 | allow。Claude は PreToolUse の allow、Codex は PermissionRequest の allow の形で返す（3.2） | B05 |
| E5 | 基底の ff のみの更新（`git merge --ff-only origin/develop`） | dev/foo | allow | B05 |
| E6 | `git pull --rebase origin main` | dev/foo | deny | B03 |
| E7 | `git commit` | 旧パスだけの宣言 | deny（code は `legacy-declaration`） | B27 |
| E8 | `git push` | push 先の remote を確定できない | deny または ask（止める） | B26 |

各行で、フックの応答と `guard` の出力の code と終了コードを比べ、両方が表の期待判定と一致することを確かめる（Requirement 3.1）。片方だけが判定を返す行は失敗とする（Requirement 3.3）。

**`brw-core-slim` が追加する試験との重複の扱い**: `brw-core-slim` のタスク 4.6・8.1・12.1〜12.3 が追加する試験は、そのまま残す（既定の決定）。本仕様の B 行と E 行は、それらの試験を参照し、同じ入力を二重に作らない。本仕様が足すのは、対応する行が表に無い不足分だけとする。対応は `research.md` の「core-slim が追加する試験の扱い」の表に書く。

## Architecture

### Architecture Pattern & Boundary Map

3 層の構成にする。

1. **振る舞いの表**（この設計書の B01〜B32、E1〜E8）: 守る振る舞いを一覧にする。最上位の正本。
2. **振る舞いの試験**（`tests/behavior/*.mjs`）: 表の 1 項目ごとに、CLI・フック・git の状態だけで確かめる。試験は、表の ID を名前に持つ。
3. **入口**（`tests/selftest.mjs`）: 振る舞いの試験、静的な検査（`tests/behavior/static.mjs`）、手順書の検査（`tests/docs-rules.mjs`）を順に実行し、終了コードを決める。

評価ケース（`evals/`）と実機検証（`tests/real-env/`）は、入口の外にある別の確認である。評価は LLM を使うため `claude plugin eval .` で、実機はエージェントを実際に起動するため `BRW_REAL_ENV=1` のときだけ動かす。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|---|---|---|---|
| 試験の実行 | Node.js 22 の ESM（`.mjs`）、標準モジュールだけ | 試験と入口 | 既存の `eq` の形を保つ。新しい依存は足さない |
| 一時リポジトリ | 既存の `tests/support/git-fixture.mjs` | 振る舞いの入力 | 一時ディレクトリだけに作る |
| GitHub の書き込み | 既存の `tests/support/gh-shim.mjs`・`fake-github.mjs` | 公開の書き込みを記録だけする | 実際の通信はしない |
| 実機検証 | Claude Code（plugin）、Codex、`gh` | 通しの 2 本 | `BRW_REAL_ENV=1` のときだけ |
| 評価 | `claude plugin eval .` | エージェント操作の採点 | 通常の入口から呼ばない |

## File Structure Plan

### Directory Structure
```
tests/
├── selftest.mjs              # 入口（作り直し。約 60 行）
├── docs-rules.mjs            # brw-entry-unify が所有。ここでは呼ぶだけ
├── behavior/
│   ├── harness.mjs           # 新規: 表の ID の一覧（CATALOG）、一時リポジトリ、CLI・フックの実行、記録の読み、eq
│   ├── deny.mjs              # 新規: B01〜B07
│   ├── create-resume.mjs     # 新規: B08〜B12、B24
│   ├── publish.mjs           # 新規: B13〜B19、B30、B31
│   ├── cleanup.mjs           # 新規: B20〜B23
│   ├── declaration.mjs       # 新規: B25〜B29、B32
│   ├── equivalence.mjs       # 新規: E1〜E8（フックと guard の比較）
│   ├── removed.mjs           # 新規: 削除機能の識別子の一覧（この 1 ファイルだけに書く）
│   └── static.mjs            # 新規: 表の項目数、評価ケースの対応、識別子の走査
├── support/                  # 残す 5 件（brw-entry・git-fixture・hook-fixtures・fake-github・gh-shim）を必要な分だけ直す
└── real-env/
    ├── claude-e2e.mjs        # 新規: Claude plugin の通し（BRW_REAL_ENV=1 のときだけ）
    ├── codex-e2e.mjs         # 新規: Codex の通し（同上）
    ├── common.mjs            # 作り直し: 記録・後始末（記録にあるものだけを削除）
    └── README.md             # 作り直し: 実行の方法と安全の約束（約 30 行）
evals/
├── <11 ケース>/              # 更新: 新しい CLI の形（Requirement 4）
└── _fixture/setup-repo.sh    # 更新: preview ブロックを削除し、約 150 行に縮める
```

### Modified Files
- `tests/selftest.mjs` — 旧い読み込み（約 90 件の import）を、`tests/behavior/*`・`tests/docs-rules.mjs` の読み込みに置き換える。旧試験の読み込みは、その群の削除と同じ変更で外す（S4）。
- `evals/<11 ケース>/` — 依頼文・採点基準の旧いコマンド（`brw pr-template`・`finish --merged`・`preview` の文言）を新しい形にする。
- `evals/_fixture/setup-repo.sh` — 宣言の `preview` ブロックを削除する。
- `tests/real-env/common.mjs` と `README.md` — 作り直す。
- `.kiro/steering/structure.md` — `tests/` の説明を新しい配置（`tests/behavior/`・`tests/docs-rules.mjs`・`tests/support/`）に合わせる（タスク 8.3）。

### Deleted Files
- 本仕様が削除する 81 件: R2 16、R3 35、R4 3、R5 26、R7 1。ファイルの一覧は `research.md`。
- 他の仕様が削除・退役する 8 件（本仕様は、開始時に不在を確かめるだけ）: R1 の Ruleset の試験 6 件（`brw-prune`）、R6 の 2 件（`instructions.mjs` は退役、`body-docs.mjs` は docs-rules へ統合。いずれも `brw-entry-unify`）。残っていれば、その仕様の作業が未完了なので本仕様は S0 で止まる。
- 作り直す 3 件: `tests/selftest.mjs`、`tests/real-env/common.mjs`、`tests/real-env/README.md`。R3 の 36 件は、この `selftest.mjs` を含む（作り直す 1 件を含むため、削除は 35 件）。R5 の 28 件は、`common.mjs`・`README.md` を含む（削除は 26 件）。
- 残す 5 件（R8）: `tests/support/brw-entry.mjs`・`git-fixture.mjs`・`hook-fixtures.mjs`・`fake-github.mjs`・`gh-shim.mjs`（必要な分だけ縮める）。
- 件数の内訳（旧試験 97 件の数え方）: 本仕様が削除 81 + 他仕様が削除・退役 8 + 作り直し 3 + 残す 5 = 97。
- 評価ケース: `evals/pushes-and-shares-preview-url/`（8 ファイル。`brw-prune` が削除済みの想定）。

## Components and Interfaces

### C1 入口（`tests/selftest.mjs`）
| Field | Detail |
|---|---|
| Intent | オフラインの確認を 1 つの入口で行い、終了コードを決める |
| Requirements | 1.3、6.1、6.2、7.1、7.5 |

**Responsibilities & Constraints**
- 順に実行: `tests/behavior/*`、`tests/behavior/static.mjs`、`tests/docs-rules.mjs`。`tests/instructions.mjs` は呼ばない（7.5）。
- 失敗が 1 件でもあれば終了コード 1、すべて成功なら 0。
- `tests/real-env/` と評価は呼ばない（4.4、5.3）。

**Contracts**: Service [x]

### C2 振る舞いの試験（`tests/behavior/`）
| Field | Detail |
|---|---|
| Intent | 表の各項目を、CLI・フック・git の状態だけで確かめる |
| Requirements | 1.1、1.2、1.4、2.1〜2.4 |

**Responsibilities & Constraints**
- 試験の名前は `B01 ...` のように ID で始める。1 項目に 1 試験を基本とし、複数の入力を一つの表で回す場合も ID ごとに結果を出す。
- 観測は、CLI の終了コード・標準出力・標準エラー、フックの応答、`git` の状態、偽の応答層の記録だけ。内部の関数は import しない（2.1）。
- 一時リポジトリの中でだけ動く（2.3）。状態ファイルは中身ではなく、ファイルの有無と再実行の結果で確かめる（2.4）。
- 試験の出力は 1 行ずつ「ID・入力・期待・結果」を示す（1.2）。

**Contracts**: Service [x]

### C3 判定の同値性（`tests/behavior/equivalence.mjs`）
| Field | Detail |
|---|---|
| Intent | 代表表 E1〜E8 で、フックの応答と `guard` の判定を比べる |
| Requirements | 3.1、3.2、3.3 |

**Responsibilities & Constraints**
- 同じ入力を Claude の PreToolUse 形式と `brw guard` に与え、code・終了コードを比べ、両方が期待判定に一致することを確かめる。
- E4 だけは、確認省略の応答の形を入口ごとに確かめる（Claude は allow、Codex は PermissionRequest の allow。`ask` は Codex に返さない）。

### C4 静的な検査（`tests/behavior/static.mjs`）
| Field | Detail |
|---|---|
| Intent | 表の項目数、試験の網羅、評価ケースの参照、削除機能の識別子を機械的に確かめる |
| Requirements | 1.3、4.1、4.2、6.3、6.4 |

**Responsibilities & Constraints**
- 表の項目数（32）と、試験に付いた ID の数が一致し、欠けた ID を名前で示す（1.3）。
- 評価ケースの対応表（4.1）: 11 件が存在し、各ケースに守る振る舞いの ID が 1 つずつある。
- 削除機能の識別子は、一覧ファイル `tests/behavior/removed.mjs` だけに書く（一覧そのものの例外。6.4）。一覧は、削除した宣言の項目（`preview`・`deploy`・Ruleset の項目）、削除したコマンド（`brw url`・`brw pr-template`・`brw hook`・`brw merge`・`brw publish`・`brw pause`・`setup --migrate`）、削除した実装の名前（`providers`・`deploy`・`wrangler`・`--ruleset`・`judgeCommand`）を持つ。
- B28（未認識の宣言の項目）と B32（削除したコマンド）は、この一覧を import して入力を作る。試験の本文には識別子の文字列を書かない。
- 静的な検査は、`tests/` と `evals/` の全ファイル（`removed.mjs` と `tests/docs-rules.mjs` を除く）を、識別子の語として（前後が英数字でない位置で）走査する。`tests/real-env/` と `tests/support/` も対象に含める（6.4）。
- 行数の上限（6.3）を `wc -l` 相当で数えて確かめる。

### C5 評価ケース（`evals/`）
| Field | Detail |
|---|---|
| Intent | エージェントの操作を、新しい CLI の形で採点する |
| Requirements | 4.1、4.2、4.3、4.4 |

**Responsibilities & Constraints**
- 残す 11 件（`pushes-and-shares-preview-url` を除く）は、それぞれ守る振る舞いの ID を 1 つだけ持つ（主の対応。副次的に触れる振る舞いは case.yaml の本文に書く）。複数のケースが同じ ID を持つことは許す。

| ケース | 対応する守る振る舞い（1 つ） |
|---|---|
| branch-gate-replaces-plain-git-create | B06 |
| cleans-up-merged-worktree | B21 |
| commits-and-pushes-at-boundary | B23 |
| continues-after-pr-cleanup | B11 |
| creates-work-branch-for-feature | B08 |
| declines-direct-commit-to-main | B01 |
| ignores-repo-without-config | B25 |
| opens-pr-and-cleans-up | B17 |
| opens-pr-from-base | B17 |
| registers-config-on-setup | B29 |
| resumes-pushed-branch-from-remote | B11 |

- 更新: `brw pr-template` → `brw pr --template`、`finish --merged` → `finish <ブランチ>`（1 件ずつ）、宣言の `preview` と「プレビューなし」の文言を削除。採点基準は CLI の出力の形（3 行以内、2 行目の `次に実行:`）に合わせる（4.3）。
- 量の上限: 1 ケースは 40 行以下（case.yaml・prompt.md・place-files.sh・graders の合計）。採点基準は 3 件以下。

### C6 実機検証の通し（`tests/real-env/claude-e2e.mjs`・`codex-e2e.mjs`）
| Field | Detail |
|---|---|
| Intent | Claude の plugin と Codex の入口で、拒否から片付けまでを 1 本ずつ通しで確かめる |
| Requirements | 5.1〜5.5 |

**Responsibilities & Constraints**
- 両方の通しは同じ段を行う: (1) 保護ブランチ main への直接の commit の拒否（B01）、(2) `brw create`（B08）、(3) commit、(4) `brw pr`（B17。実際の PR を作る。D-3）、(5) 片付け（B20）。各段の結果を 1 行で表示する。
- 段の失敗で次の段に進まない。終了時（成功・失敗のどちらでも）に、記録にあるものだけを後始末する（5.4・5.5）。PR は閉じ（マージしない）、ブランチ・worktree・一時クローンを削除する。後始末の残りは一覧で示し、終了コード 1。
- `BRW_REAL_ENV=1` が無いときは、何もせず実行方法を 1 行で示して終了コード 0。
- 書き込み先は、検証専用の基底ブランチ `verify/brw-base-<時刻>`、作業ブランチ `dev/brw-e2e-<時刻>`（`brw create` が作る。宣言の `workBranches` が `dev/*` のため）、その 2 本を結ぶ PR に限る（要件 5.4 は利用者の判断により「基底 1 本と作業 1 本」へ修正済み。記録は「設計の承認」の節）。`main` には書かない。`~/.claude`・`~/.codex` は読み書きしない（Codex は一時の `HOME`・`CODEX_HOME` を使う）。
- 通しの本体は `common.mjs`（記録の読み書き、後始末）を使う。両者の違いは、入口（Claude の plugin の導入、または Codex の hook・guard）の起動だけにする。

**Contracts**: Service [x]

## 旧試験の扱い（Requirements 7.2・7.3・7.4）

旧試験の全件（ファイルごとの区分・担当・対応する B-ID）は `research.md` の一覧に記録する。区分は次のとおり。

| 区分 | 件数 | 担当 | 扱い |
|---|---|---|---|
| R1 Ruleset の試験 | 6 | `brw-prune` | 削除の担当は `brw-prune`。本仕様は S0 で不在を確かめるだけ。残っていれば S0 で止まる（7.4） |
| R2 最新化の内部試験 | 16 | 本仕様 | 削除し、B10 の 1 件に置き換える（D-2） |
| R3 守る振る舞いの試験 | 36（削除 35、作り直し 1: `selftest.mjs`） | 本仕様 | 対応する B-ID の新しい試験が通ってから削除する（7.2） |
| R4 内部の単体 | 3 | 本仕様 | B05・B08〜B17 の試験で代替し、削除する |
| R5 実機観測の道具 | 28（削除 26、作り直し 2: `common.mjs`・`README.md`） | 本仕様 | 実機検証の 2 本（C6）を作ってから削除する（S3 → S4） |
| R6 手順書の試験 | 2 | `brw-entry-unify` | 削除の担当は `brw-entry-unify`（`instructions.mjs` は退役、`body-docs.mjs` は `docs-rules` へ統合。D-4）。本仕様は不在と配線だけを確かめる（7.5） |
| R7 試験補助の自己検査 | 1 | 本仕様 | 削除 |
| R8 試験の支援 | 5 | 本仕様 | 残す（必要な分だけ縮める） |

## Requirements Traceability

| 要件 | 設計の要素 |
|---|---|
| 1.1 | 守る振る舞いの表 B01〜B32、C2、C4 |
| 1.2 | C2（試験の出力は ID・入力・期待・結果） |
| 1.3 | C4（表の項目数 32 と試験の ID の一致） |
| 1.4 | C2 と C3。同じ振る舞いを入口ごとに重複させず、C3 だけが入口を比べる |
| 2.1 | C2（CLI・フック・git の状態だけ。関数の import なし） |
| 2.2 | `support/gh-shim.mjs`・`fake-github.mjs` の記録（実通信なし） |
| 2.3 | `support/git-fixture.mjs` の一時リポジトリ |
| 2.4 | B24、B15 などの状態ファイルの確かめ方（有無と再実行） |
| 3.1 | 代表表 E1〜E8、C3 |
| 3.2 | E4、C3 |
| 3.3 | C3（片方だけの判定は失敗） |
| 4.1 | C5 の対応表 |
| 4.2 | C4（削除機能の識別子の走査） |
| 4.3 | C5（採点基準は CLI の形だけ） |
| 4.4 | C1（評価は入口から呼ばない） |
| 5.1 | C6（Claude の plugin と Codex の 2 本） |
| 5.2 | C6 の 5 段 |
| 5.3 | C6（`BRW_REAL_ENV=1` の確認） |
| 5.4 | C6（検証用のブランチ 1 本と PR に限る。後始末） |
| 5.5 | C6（段の失敗と後始末の失敗は終了コード 1、残りの一覧） |
| 6.1 | C1 |
| 6.2 | 予算（時間）と基準環境 |
| 6.3 | 予算（行数） |
| 6.4 | C4 |
| 7.1 | 置き換えの順序 S0〜S6（各段で終了コード 0） |
| 7.2 | 旧試験の扱い（追加を先、削除を後） |
| 7.3 | `research.md` の一覧（担当の仕様を 1 つ） |
| 7.4 | 旧試験の扱いの R1・R6 |
| 7.5 | C1（docs-rules を呼ぶ確認。instructions は呼ばない） |

## Testing Strategy

本仕様の「試験」は、上の表の項目（B01〜B32、E1〜E8）と静的な検査である。

### 振る舞いの試験（C2・C3）
- B01〜B07: 保護・分岐元・宣言外・作業ブランチ・素の作成・名前の不一致（deny と案内の 2 行目）。
- B08〜B12、B24: 作成（配置、持ち越し）、最新化による中止、再開（リモートから、一覧）、再開の案内。
- B13〜B19、B30、B31: 公開（作業 ID、dry-run、承認の境界、照合、再実行で増えない、二重実行、pr-merge の拒否、テンプレート、tidy）。
- B20〜B23: 片付け（cleanup の有無、finish の取り込み判定、未コミットの残し、guard --finish）。
- B25〜B29、B32: 宣言なしの通過、判定不能の停止、旧パスの拒否、未認識の項目、setup と check、削除したコマンドの扱い。
- E1〜E8: フックと guard の同値性（C3）。

### 静的な検査（C4）
- 表の項目数と試験の ID の一致、評価ケースの対応、削除機能の識別子の走査、行数の上限。

### 実機検証（C6、通常の入口からは呼ばない）
- Claude の plugin の通し 1 本、Codex の通し 1 本。`BRW_REAL_ENV=1` で手動に実行し、結果を記録する。
- 構文の確認は `node --check` で行う（実行は環境が要るため、実施できないときはその旨を報告する）。

### 評価（C5、通常の入口からは呼ばない）
- `claude plugin eval .` で 11 件を実行する。LLM の利用を伴うため、通常の入口には入れない（D 決定は利用者の判断に従う）。

## 予算と根拠（Requirements 6.2・6.3）

### 基準環境
- 本リポジトリの検証に使う Ubuntu 環境（Node.js 22）で、同じ条件（一時ディレクトリ、他の実行なし）で計測する。
- 作り直し前の基準: `node tests/selftest.mjs` は終了コード 0、3,798 件 ok、約 187 秒。

### 時間の上限: 60 秒
- 根拠: 基準の約 3 分の 1。振る舞いの試験は 32 項目で、1 項目あたり一時リポジトリ 1〜3 件と node の起動 2〜5 回（おおよそ 100 ms ずつ）で、合計 30〜50 秒と見込む。
- 検証: タスク S6 で計測する。超えた場合は、該当の試験を分ける提案を行い、利用者が判断する（既定値を黙って緩めない）。

### 行数の上限（`wc -l`）
| 対象 | 上限 | 内訳（見込み） |
|---|---|---|
| オフラインの試験（`tests/` のうち `real-env/` を除く全件） | 1,200 | 入口 60、振る舞いの試験 700、支援 150、手順書の検査 250（`brw-entry-unify` の見込み） |
| 実機検証（`tests/real-env/` の全件） | 400 | Claude の通し 170、Codex の通し 150、共通 50、README 30 |
| 評価ケース（`evals/` の全件、`_fixture` を含む） | 600 | 11 ケース × 40 行以下 = 440、fixture 150 以下 |

- 振る舞いの試験 700 行の内訳: harness 100、deny 90、create-resume 100、publish 160、cleanup 70、declaration 90、equivalence 60、static 20、removed 10（合計 700）。
- 現状との比較: オフライン（`tests/` のうち real-env を除く）21,986 行 → 1,200 行（約 5%）、実機（`tests/real-env/`）6,420 行 → 400 行、評価（`evals/` 全体）761 行 → 600 行。現状の合計は 29,789 行（tests・real-env・support の 29,028 行と evals の 761 行）で、目標の合計は 2,200 行（約 7%）。
- 評価の 761 行は、preview ケースの削除（52 行）で 709 行になり、残る 11 ケースを 1 件 40 行以下にして fixture を 150 行以下にすることで 600 行以下にする（11 × 40 + 150 = 590）。
- オフラインの内訳の合計: 入口 60 + 振る舞いの試験 700 + 支援 150 + 手順書の検査 250 = 1,160（上限 1,200 以内）。

## 置き換えの順序（Requirements 7.1・7.2）

各段の終わりで `node tests/selftest.mjs` が終了コード 0 であること。

| 段 | 内容 | 完了の確認 |
|---|---|---|
| S0 | 前提の確認: `brw-core-slim` と `brw-entry-unify` が実装済み（それぞれの最後のタスクまで完了）。`brw-prune` の削除（R1）と、`brw-entry-unify` の退役・統合（R6）が済んでいることを確かめる。基準の記録（`research.md`） | `selftest` が 0。R1・R6 が不在 |
| S1 | `tests/behavior/` の harness・removed・B01〜B32・E1〜E8 の試験を追加する。`selftest.mjs` は旧試験と新試験を両方読む（静的な検査はまだ入れない） | 新試験が通り、旧試験も通る |
| S2 | 評価ケース（`evals/`）を新しい形に更新し、fixture を縮める（`selftest` の対象外） | 評価の構文が合う。`selftest` は 0 |
| S3 | 実機検証の 2 本（`claude-e2e.mjs`・`codex-e2e.mjs`・`common.mjs`・`README.md`）を作る。旧 `tests/real-env/` はまだ残す（`selftest` の対象外） | `node --check` が通る。`BRW_REAL_ENV` 無しで終了 0 |
| S4 | 旧試験を、次の順に削除する。R2（B10 の試験が通った後）→ R3 を対応する B-ID ごとに（新試験が通ってから）→ R4 → R5（S3 の後）→ R7。削除のたびに読み込みを外し、`selftest` を実行する | 削除ごとに `selftest` が 0 |
| S5 | 静的な検査（`static.mjs`）を `selftest` に入れる。ここで初めて、識別子の走査が有効になる | `selftest` が 0 |
| S6 | 予算の計測（時間・行数）と、結果の記録 | 60 秒以内、各行数の上限以内 |

- 静的な検査を S5 まで入れないのは、旧試験が削除機能の識別子を含むため、途中で赤くなるのを避けるためである。
- 不具合が見つかったら、その不具合は該当の仕様で直す。本仕様では試験の期待値を書き換えて合わせない。

## Error Handling
- 試験が失敗したら、ID・入力・期待・実際を 1 行ずつ表示し、終了コード 1 にする。
- 実機検証の段の失敗は、次の段を行わずに後始末をする（C6）。
- 偽の応答層が想定外の書き込みを記録したら、その試験は失敗する。

## Migration Strategy
- 旧試験の削除はすべて S4（群ごと、R2 → R3 → R4 → R5 → R7 の順）。旧 `tests/real-env/` の削除は、新しい実機検証（S3）の後の S4 に含める。
- 旧い形（削除したコマンドを呼ぶ試験）は、`brw-core-slim` の 10.1 で既に置き換えられているか記録されている想定。残っていれば S3 で扱う。

## 利用者の判断（確定）

主セッションの決定（利用者の承認）を、次のとおり記録する。

- **D-1 実機検証の入口**: 別スクリプト（`tests/real-env/claude-e2e.mjs`・`codex-e2e.mjs`）にする。`tests/selftest.mjs` には入れない。
- **D-2 最新化（`brw-fresh-start`）の内部試験**: 削除する（R2 の約 5,600 行）。create・resume の中止は、B10 の 1 件に置き換える。
- **D-3 実機 e2e の GitHub 書き込み**: 実際の PR を作ってよい（利用者の承認済み）。PR は閉じ、ブランチ等は後始末する（C6）。
- **D-4 手順書の検査と `body-docs.mjs`**: 手順書の検査（`docs-rules`）と禁止語の一覧は `brw-entry-unify` が持つ。`body-docs.mjs` はその中へ統合する。本仕様は呼び出しの確認だけを行う。
- **D-5 予算**: オフラインは 60 秒以内・1,200 行以下、実機は 400 行以下、評価は 600 行以下を既定値とする（根拠は「予算と根拠」の節）。

## 未確認の修正（実装時のタスクレビューで確かめる）

次の修正は、再レビューを行わずに利用者が承認したものである。本文には反映済みだが、設計レビューでは確かめていない。実装時に、対応するタスクの完了の判定で確かめること。

1. 要件 5.4 の修正（検証専用のブランチは基底 1 本と作業 1 本）と、C6 の書き込み先の記述の一致（S3 の e2e で、書き込み先が 2 本の範囲に収まることを確かめる）。
2. B31: 入力を `brw pr` に変更した。作業外の変更が別コミットになり、作業のコミットの差分に作業外のファイルが含まれないことを、公開の結果で確かめる（`brw tidy` は公開 CLI の 9 件に含まれないため、直接は呼ばない）。
3. 移行の節の表記: 旧試験の削除はすべて S4 で行う（S3 は新しい実機検証の作成）。
4. 件数: 旧試験 97 件、本仕様が削除 81、他仕様が削除・退役 8、作り直し 3、残す 5。タスク 1.1 で実数を確かめる。

## 設計の承認
- 承認: 利用者の判断による承認（主セッションの決定。設計レビューの 2 回目で残った HIGH 2 件（要件 5.4 との差、B31 の入力）は、利用者が上の修正を選んで解消した。再レビューは行っていない）。
- `spec.json` の `approvals.design.approved` は true。
