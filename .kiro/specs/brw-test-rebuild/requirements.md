# 要件定義書

## Introduction

BRW（branch-release-workflow。作業ブランチ運用を強制するフックと CLI の一式）の試験は、`tests/` が約 2.2 万行（65 ファイル）、`tests/real-env/` が約 6,400 行（24 ファイル）、`evals/` が約 760 行ある。消える機能（プレビュー・配備・Ruleset）の試験と、守る振る舞い（拒否・作成・再開・公開・片付け）の試験が混ざっているため、どれが BRW の決まりを守るのかが読み取れない。自己テストの実行には約 187 秒かかる。

この仕様は、`brw-core-slim`（守る最小核への作り直し）と `brw-entry-unify`（手順書の統一）の後に、次を行う要件を定める。

- 守る振る舞い（拒否・作成・再開・公開・片付け）を検証する少数の振る舞いの試験を作る。
- エージェントの操作を確かめる評価ケースを、新しい CLI の形に合わせる。
- Claude と Codex の入口それぞれで、通しの実機検証を 1 本ずつ残す。
- 旧試験を、置き換えの後に削除する。

経緯と判断の根拠は [brief.md](brief.md) と、ロードマップ `.kiro/steering/roadmap.md` の「Phase 2: BRW の簡略化」に記録している。旧試験の一件ごとの扱いは `design.md` の「旧試験の扱い」に記す。

## Boundary Context

- **In scope**:
  - 守る振る舞いの試験、判定の同値性（Claude のフックと Codex の guard）の試験の作成。
  - 評価ケースの、新しい CLI の形への参照の更新。
  - 実機検証の通し（Claude の plugin・Codex）の作成。
  - 試験の入口（`node tests/selftest.mjs`）と予算（時間・行数）の定義。
  - 旧試験の置き換えの順序、削除、担当の仕様の記録。
- **Out of scope**:
  - 実装の修正。試験で見つかった不具合は、該当の仕様（`brw-core-slim` など）で直す。
  - プレビュー・配備・Ruleset の機能と、その試験の削除（`brw-prune` が担う。本仕様はその完了を前提にする）。
  - 判定・コマンド・案内文の作り直し（`brw-core-slim`）。
  - `SKILL.md`・`AGENTS.md`・`references/` の文章（`brw-entry-unify`）。手順書の検査 `tests/docs-rules.mjs` の内容と禁止語の一覧も `brw-entry-unify` が持つ。
  - 導入・更新の PR 化（`brw-install-flow`。保留中で、本仕様では作らない）。
- **Adjacent expectations**:
  - `brw-core-slim` は、削除したコマンドを呼ぶ試験を「置き換える」か「記録する」（そのタスク 10.1）。残りの旧試験は本仕様が削除する。
  - `brw-entry-unify` は、旧い文の一致の試験 `tests/instructions.mjs` を退役させ、手順書の検査 `tests/docs-rules.mjs` を作り、`tests/selftest.mjs` から呼ぶ。本仕様は、その配線が正しいことを確かめるだけを行う。
  - 既に完了した仕様（`brw-branch-gate`・`brw-enforcement`・`brw-pr-handoff`・`brw-fresh-start`・`sync-base-branch`・`harness-plugin-unification`）の守る振る舞いは、本仕様の試験で同じ入力に同じ結果を返すことを確かめる。

## 用語

- **守る振る舞い**: 保護ブランチ・恒常的な分岐元・宣言外のブランチへの直接の commit・push の拒否、作業ブランチと worktree の作成（`brw create`）、再開（`brw resume`）、公開（`brw pr`）、片付け（`brw finish` と PR 作成後の片付け）。加えて、宣言の無いリポジトリの通過、判定できないときの停止、作成・再開の前の最新化の確認による中止。
- **振る舞いの試験**: 公開された入口（CLI の終了コード・標準出力・標準エラー、フックの応答、git の状態、GitHub への書き込みの記録）だけを見て、守る振る舞いを確かめる試験。
- **評価ケース**: `evals/` の中の、エージェントの操作を採点する事例。`claude plugin eval .` で実行する。
- **実機検証の通し**: 実際の Claude Code（plugin の入口）または Codex で、拒否から片付けまでを最初から最後まで行う検証。`BRW_REAL_ENV=1` のときだけ実行する。
- **旧試験**: 本仕様の開始時点で `tests/`・`tests/real-env/`・`evals/` にある試験ファイル・評価ケース。
- **削除機能の識別子**: プレビュー・配備・Ruleset の機能と、削除または統合された旧いコマンドを指す語（`--ruleset`・`providers`・`deploy`・`wrangler`・`--migrate`・`brw url`・`brw pr-template`・`judgeCommand` など）。`design.md` に一覧を置く。

## Requirements

### Requirement 1: 守る振る舞いの一覧と試験の対応

**Objective:** As a 保守する開発者, I want 守る振る舞いの項目ごとに、それを確かめる試験が 1 件以上あることを一覧で確かめたい, so that 試験を消したときに守る振る舞いが抜けたことに気づける

#### Acceptance Criteria

1. The 試験の一覧 shall `design.md` の守る振る舞いの表（判定条件と期待結果の組）の全項目に、1 件以上の振る舞いの試験を対応させる。表の項目は brw-core-slim の守る振る舞いから作り、3 種の対象（保護ブランチ・恒常的な分岐元・宣言外のブランチ）× commit・push、素のブランチ作成、create、resume、pr の各段、finish と PR 後の片付け、宣言の無いリポジトリの通過、判定できないときの停止、最新化による中止を含む。
2. The 試験の一覧 shall 各試験について、入力（リポジトリの状態とコマンド）と期待する結果（判定、終了コード、出力の 1 行）を 1 行ずつ記す。
3. If 表の項目に対応する試験が欠けているとき, then the 試験の一覧の確認 shall 失敗し、欠けている項目の名前を示す。確認は表の項目数も数え、数が一致しないときも失敗する。
4. The 試験 shall 同じ振る舞いを、入口（Claude のフック、CLI、Codex の guard）ごとに重複して確かめない。ただし、Requirement 3 の同値性の試験は除く。

### Requirement 2: 試験の観測の仕方

**Objective:** As a 保守する開発者, I want 試験が実装の内部に依存しないこと, so that 内部の作り直しのたびに試験を書き直さずに済む

#### Acceptance Criteria

1. The 振る舞いの試験 shall 内部の関数や内部モジュールを直接呼ばず、CLI の実行、フック入力の受け渡し、git の状態、GitHub への書き込みの記録だけで結果を確かめる。
2. When 試験が GitHub への書き込みを確かめるとき, the 試験 shall 書き込みを外部へ送らず、書き込みの内容と件数を記録する方法で確かめ、実際の GitHub へ通信しない。
3. The 振る舞いの試験 shall 一時の Git リポジトリの中で実行し、利用者のリポジトリ、ホームの設定、既存の worktree に触れない。
4. If 試験の期待値が状態ファイルの内部の形式に依存するとき, then the 試験 shall その中身を期待値にせず、ファイルの有無と、再実行したときの結果で確かめる。

### Requirement 3: Claude と Codex の判定の同値性

**Objective:** As a 開発者, I want 同じ操作の判定が Claude のフックと Codex の guard で同じになること, so that どちらのエージェントで作業しても決まりが変わらない

#### Acceptance Criteria

1. When `design.md` の代表入力の表（操作、宣言とブランチの状態、期待する判定を各行に持つ 8 行）を判定させたとき, the 試験 shall フックの応答と guard の出力について、判定の code と終了コードが一致し、かつ両方が表の期待判定と一致することを確かめる。
2. The 試験 shall 確認省略（allow）の応答の形を、Claude の PreToolUse と Codex の PermissionRequest で別々に確かめる（判定は同じで、応答の形だけが入口ごとに違う）。
3. If 代表入力の表のある入力で、片方だけが判定を返すとき, then the 試験 shall 失敗する。

### Requirement 4: 評価ケース

**Objective:** As a 開発者, I want エージェントの操作を評価ケースで確かめ、評価ケースが削除済みの機能や旧いコマンドを求めないこと, so that 評価の結果が現在の BRW の振る舞いを示す

#### Acceptance Criteria

1. The 評価ケースの一覧 shall 11 件（`pushes-and-shares-preview-url` を除く）に限り、各ケースに対応する守る振る舞いを 1 つ記す。
2. When 評価ケースの依頼文または採点基準が削除済み機能の識別子を含むとき, the 評価ケースの検査 shall 失敗する。
3. The 評価ケースの採点基準 shall CLI の出力について、上流仕様の `brw-core-slim` の要件 3（拒否・案内の出力の形）が定める判断だけを求め、内部の関数名や内部の状態ファイルの形を求めない。
4. Where 評価ケースを実行するとき, the 評価 shall `claude plugin eval .` で行い、通常の `node tests/selftest.mjs` からは実行しない。

### Requirement 5: 実機検証の通し

**Objective:** As a 利用者, I want Claude の plugin と Codex の入口それぞれで、通しの流れを 1 本ずつ確かめたい, so that 導入から判定・作成・公開・片付けまでが実際の環境で動くと分かる

#### Acceptance Criteria

1. The 実機検証 shall Claude Code の plugin の入口で 1 本、Codex の入口で 1 本の通しを持つ。
2. When 実機検証の通しが起動されたとき, the 実機検証 shall 保護ブランチへの直接の commit の拒否、作業ブランチの作成、commit、公開、片付けの順に行い、各段の結果を 1 行ずつ表示する。
3. While 環境変数 `BRW_REAL_ENV=1` が設定されていないとき, the 実機検証 shall 何も実行せず、実行の方法を 1 行で示して終了コード 0 で終わる。
4. The 実機検証 shall GitHub への書き込みを検証専用のブランチ（基底 1 本と作業 1 本）と、その検証で作った PR に限る。PR は閉じ（マージしない）、ブランチ・worktree・一時クローンは削除し、成功した場合も失敗した場合も、終了時に作ったものが残っていないことを確かめる。
5. If 実機検証のいずれかの段が失敗したとき, then the 実機検証 shall 次の段を行わず、後始末を行ったうえで、終了コード 1 と失敗した段の名前を示す。全段が成功した後に後始末が失敗したときも終了コード 1 とし、残りの一覧を示す。

### Requirement 6: 試験の入口と予算

**Objective:** As a 開発者, I want 試験を 1 つの入口で実行し、かかる時間と読む量を今より大幅に小さくしたい, so that 変更のたびに確かめやすくなる

#### Acceptance Criteria

1. The 試験 shall オフラインの確認を `node tests/selftest.mjs` の 1 つの入口で行い、その中で振る舞いの試験と手順書の検査（`tests/docs-rules.mjs`）を実行する。
2. When `node tests/selftest.mjs` が実行されるとき, the 試験 shall `design.md` に定める基準環境で 60 秒以内に終わり、失敗があれば終了コード 1 で終わる。
3. The 試験ファイル shall 行数を `wc -l` で数えたとき、次の上限を守る。オフラインの試験（`tests/` のうち `tests/real-env/` を除く全ファイル。`support/` と `selftest.mjs` を含む）は 1,200 行以下、実機検証（`tests/real-env/` の全ファイル）は 400 行以下、評価ケース（`evals/` の全ファイル。`_fixture` を含む）は 600 行以下。
4. The 試験と評価ケースの本文 shall 削除機能の識別子を使わない。ただし、識別子の一覧そのものと、それを検出する検査（`brw-entry-unify` の `tests/docs-rules.mjs` の禁止語の一覧を含む）は対象外とする。

### Requirement 7: 置き換えの順序と旧試験の扱い

**Objective:** As a 開発者, I want 作り直しの途中でも試験が赤くならず空にならず、旧試験の扱いが 1 件ずつ決まっていること, so that 作業を途中で止めても、守る振る舞いの確認が続く

#### Acceptance Criteria

1. The 作り直し shall 各段階の終わりで `node tests/selftest.mjs` が終了コード 0 で終わる状態を保つ。
2. When 新しい振る舞いの試験を追加したとき, the 作り直し shall その振る舞いに対応する旧試験を、新しい試験が通ってから削除する（追加を先、削除を後）。
3. The 作り直し shall 旧試験ファイルごとに、削除を担当する仕様を 1 つだけ定め、一覧に記録する。
4. If 旧試験が、担当する他の仕様（`brw-prune`・`brw-core-slim`・`brw-entry-unify`・`brw-fresh-start`）によって既に削除または退役されているとき, then the 作り直し shall その試験を再び扱わず、一覧の「担当」欄にその仕様を記す。
5. The 作り直し shall `tests/instructions.mjs` の退役と `tests/docs-rules.mjs` の作成を所有しない。本仕様は、`tests/selftest.mjs` が `tests/docs-rules.mjs` を実行し、`tests/instructions.mjs` を実行しないことを確かめるだけを行う。
