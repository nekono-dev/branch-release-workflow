# 要件定義書

## Introduction

BRW（branch-release-workflow）の手順書と指示文は、`SKILL.md`（現在 242 行・約 42 KB）、`references/` の 3 本、`README.md`、Claude と Codex の導入の説明、スクリプトの案内文に分散している。同じ規則が複数の場所に書かれ、エージェントが読み違える原因になっている。Claude と Codex も、同じ内容を別々に持つ部分がある。

本仕様は、`brw-core-slim` が定める 9 件のコマンドと案内の形を唯一の参照元として、手順書を英語で作り直す要件を定める。作り直しの後は、規則を 1 か所に書き、Claude と Codex で手順書・スクリプト・案内文を共有し、入口（スキルの入れ方）の違いだけを導入手順の資料に残す。旧版からの移行と、既に導入済みの GitHub Ruleset を外す手順は、移行資料の 1 か所にまとめる。

経緯と判断の根拠は [brief.md](brief.md) と、ロードマップ `.kiro/steering/roadmap.md` の「Phase 2: BRW の簡略化」に記録している。

## Boundary Context

- **In scope**:
  - 手順書の本体（`SKILL.md`）、`references/` の資料、入口ごとの導入資料、移行資料。
  - `README.md` の入口の説明と、`.claude-plugin/plugin.json` の説明文（利用者に見える文のうち手順でないもの）。
  - 手順書の機械的な検査（規則の重複、削除済みの語、コマンドの一覧、行数、言語、相互参照）。
  - `.kiro/steering/`（`product.md`・`tech.md`・`structure.md`）のうち、`brw-core-slim` の完了後に残る食い違いの同期。
- **Out of scope**:
  - コマンド・判定器・案内の出力の文言と形（`brw-core-slim`。出力は日本語）。本仕様は `scripts/` を変更しない。
  - 試験の作り直し（`brw-test-rebuild`）。ただし手順書の検査は本仕様が持つ（設計で決める）。
  - 導入・更新の PR 化（`brw-install-flow`。保留中で、本仕様では作らない）。
  - プラグインの版番号（`version`）の変更。破壊的変更の版上げはリリース時に行う（利用者の判断）。
- **Adjacent expectations**:
  - `brw-core-slim`（上流）: 9 件のコマンドと引数、案内の形（1 行目の結論・2 行目の次のコマンド・日本語）、素のブランチ作成の拒否（両入口とも書き換えない）、旧パス宣言の書き込み拒否（`legacy-declaration`）。手順書はこれに合わせる。
  - `brw-prune`（上流・未実装）: プレビュー・配備・Ruleset の機能と、それに関する資料・宣言の項目を削除する。手順書から削除済みの語を取り除くのは本仕様の役割。既に導入された Ruleset を外す案内は、`brw-prune` の下流引き継ぎとして本仕様の移行資料に置く。
  - `brw-fresh-start`（完了済み）: 最新化の中止の語（7 語）とその意味は、スクリプトの定義が正本である。手順書の表はその写しで、検査で一致を確かめる。
  - `brw-test-rebuild`（下流）: 評価ケースが手順書を使う。手順書の規則を変えたら、評価ケースの参照先も合わせる。

## 用語

- **共有本体**: Claude と Codex の両方が読む 1 本の `SKILL.md`。
- **入口**: エージェントがスキルを使えるようにする経路。Claude は Claude Code のプラグイン、Codex は [brw-repo-contained](../brw-repo-contained/design.md) の `brw setup` による導入先内への配置。
- **入口資料**: 入口ごとの導入・更新・確認の手順だけを書いた資料（`references/install-claude.md` と `references/install-codex.md`）。
- **正本**: ある規則を書く唯一の場所。ほかの場所は正本へのリンクだけを持つ。
- **移行資料**: 旧版から新版へ移るための手順と、削除された語の対応を 1 か所にまとめた資料。
- **案内の形**: `brw-core-slim` が定める、出力の 1 行目（結論）と 2 行目（次に実行する 1 件のコマンド）の形。

## Requirements

### Requirement 1: 規則は 1 か所に書き、ほかは参照する

**Objective:** As a 手順書の保守者, I want 規則が 1 か所にしかないこと, so that 規則を直したときに、古い記述が残らない

#### Acceptance Criteria

1. The 手順書 shall 規則を、正本となる 1 か所にだけ書き、ほかの箇所からは正本へのリンクだけを置く。
2. The 共有本体 shall `SKILL.md` の 1 本だけとし、入口資料と参照資料は共有本体から参照される。
3. The `SKILL.md` shall 文書の対応表を持ち、どの資料が何を正本として持つかを 1 表で示す。
4. If 同じ規則（同じ文または同じ正本の識別子）が 2 か所以上の資料に現れたとき, then the 手順書の検査 shall 失敗する。

### Requirement 2: 言語

**Objective:** As a エージェント, I want 手順が英語で、利用者に見せる出力だけが日本語であること, so that 手順を正確に読み、利用者には日本語で伝わる

#### Acceptance Criteria

1. The 手順書（`SKILL.md`・`references/`・入口資料・移行資料） shall 英語で書く。
2. The 言語の規則 shall `SKILL.md` の 1 か所だけに書く。ほかの資料は、この規則を繰り返さない。
3. The 手順書 shall 利用者・エージェントに見せる案内の文面を写して書かず、「コマンドは日本語の 1 行目の結論と、2 行目の次に実行する 1 件のコマンドを出す」と説明する。文面そのものの正本は `brw-core-slim` が持つ。
4. If 英語の手順書に日本語（ひらがな・カタカナ・漢字）が含まれているとき, then the 手順書の検査 shall 失敗する。ただし、PR 本文の雛形（`assets/pr-template.ja.md`）は例外とする。
5. The `README.md` と `.claude-plugin/plugin.json` の説明文 shall 日本語のまま残す（人が読む文書のため）。

### Requirement 3: 共有本体と入口の分離

**Objective:** As a 保守者, I want Claude と Codex の違いが導入の手順だけにあること, so that 判定や案内が入口によって食い違わない

#### Acceptance Criteria

1. The Claude と Codex shall 同じ `SKILL.md`、同じ `scripts/`、同じ案内文を使う。
2. The 入口の違い（導入、更新、フックの登録と信頼、作業場所の扱い、入口固有のツールの注意） shall 入口資料（`references/install-claude.md` または `references/install-codex.md`）だけに書く。
3. The `SKILL.md` shall 入口固有の語（プラグインや Codex 固有の導入コマンド、フックの承認、入口固有のツールの名前）を含まない。
4. The 入口資料 shall 同じ見出しの順序（導入、有効化、更新、確認、外し方）で書き、両方を比べられるようにする。

### Requirement 4: コマンドの記述

**Objective:** As a エージェント, I want 使うコマンドが 1 覧で分かり、削除されたものが混ざらないこと, so that 迷わず 1 件を選べる

#### Acceptance Criteria

1. The `SKILL.md` shall `brw-core-slim` が定める 9 件のコマンド（`create`・`resume`・`work`・`pr`・`finish`・`pr-merge`・`check`・`setup`・`guard`）と、その主な引数を 1 表で示す。
2. The 手順書 shall 削除または統合されたコマンド・引数（`brw-core-slim` の削除の表に載るもの）を、移行資料以外に書かない。
3. The 手順書 shall 作成、作業、公開、片付けの流れを、この順序で書く（`create` → `work` → `pr` → 利用者のマージ → `finish`）。
4. The 手順書 shall 補助の内部手順（再開の記録、作業外の変更の分離、応答終了時の残りの確認、片付け）を、コマンドの名前として書かない。利用者に見える結果（片付けの後の再開の案内、終了前の残りの確認）だけを書く。

### Requirement 5: 守る規則の内容

**Objective:** As a 利用者, I want 保護ブランチ・公開・マージ・片付けの規則が 1 つの正本で示されること, so that 規則の食い違いで本番へ直接届くことが起きない

#### Acceptance Criteria

1. The `SKILL.md` shall 保護ブランチ・分岐元・宣言外のブランチへの直接の commit と push を行わない規則を、正本として 1 か所に書く。
2. The `SKILL.md` shall 素のブランチ作成（`git switch -c`・`git checkout -b`・`git worktree add -b` など）が両方の入口で拒否され、書き換えられないこと、作業ブランチは `brw create` で作ることを書く。
3. The `SKILL.md` shall 作業の区切りの commit と push の規則、push が禁じられたときの扱い、失敗したときの報告、応答の終了前の `brw guard --finish` を、1 か所に書く。
4. The `SKILL.md` shall 公開（`brw pr`）の規則を書く。完了の申告の記録、`--dry-run` で計画を見ること、`--confirmed` は利用者の端末だけで使うこと、再実行で PR が重複しないこと、直接の `gh pr create` と GitHub の API による作成が拒否されることを含む。
5. The `SKILL.md` shall PR のマージを取り込み先ごとに書く。分岐元向けは利用者が `brw pr-merge` を自分の端末で実行し、保護ブランチ向けは利用者が GitHub 上でマージする。エージェントはマージ・自動マージの予約を行わず、マージ権限のあるトークンを渡さない。
6. The `SKILL.md` shall 片付けと再開を書く。片付けは `finish` と `pr` の成功後に行われること、公開後の続きは同じブランチを `brw resume` で再開すること、新しい機能は `brw create` で作ることを含む。
7. The `SKILL.md` shall 基底の更新と取り込みの規則を、`--ff-only` の更新、許可される取り込み、拒否される形（リベース、`--no-ff`、`--squash` など）の要点で書く。細かい判定は `brw-core-slim` の判定器が持つ。
8. The `SKILL.md` shall `.worktree/` の無視の設定（導入先の `.gitignore` に `/.worktree/` を利用者が入れること）を 1 か所に書く。BRW は導入先の `.gitignore` を書き換えない。
9. If 宣言ファイルが無いリポジトリで操作されたとき, then the 手順書 shall この運用の対象外であることを書き、通常の作業として進めてよいことを示す。
10. The `SKILL.md` shall 非対話の環境（CI・クラウドセッション）の読み替えを 1 節で書く。
11. The 手順書 shall GitHub Ruleset を扱わない（導入の選択も無い）ことを、移行資料以外で書かない。

### Requirement 6: 導入資料

**Objective:** As a 導入する人, I want 自分の入口の導入手順だけを読めばよいこと, so that 導入で迷わない

#### Acceptance Criteria

1. The `references/install-claude.md` shall Claude Code のプラグインの導入、リポジトリでの有効化、更新（`claude plugin update`）、フックの確認、EnterWorktree の注意を書く。
2. The `references/install-codex.md` shall `brw setup` による入口と skill の同梱、初回取得に必要な通信、フック登録と Codex での信頼の承認、linked worktree の `.codex/`、取得物と同梱資料の更新、AGENTS.md に入れる 1 行（導入先の入口から `brw guard` を実行）を書く。
3. The 導入の手順 shall 宣言ファイル `.branch-release-workflow.json` を作ってリポジトリに commit するところまでを必須として書く。この規則は `SKILL.md` に 1 か所で書き、入口資料はそれを参照する。
4. The 宣言の項目の一覧 shall `references/config.md` の 1 か所に置き、削除された項目（`preview`・`deploy`）を含めない。

### Requirement 7: 失敗時の案内と復旧

**Objective:** As a エージェント, I want 中止や失敗のときに、次に行う 1 手が分かること, so that 同じ操作をやり直さずに済む

#### Acceptance Criteria

1. The `references/recovery.md` shall `brw-fresh-start` の中止の語（7 語）ごとに、意味と次の手順を 1 表で書く。語はスクリプトの定義と一致する。
2. The 手動更新の手順 shall 入口資料にだけ書き、`references/recovery.md` は入口資料を参照する。
3. The `references/recovery.md` shall 復旧の操作（作業の push・PR を止める記録、宣言の確認省略を止める方法、フックを外す方法）を 1 か所に書く。
4. If 中止の語が 1 つでもスクリプトの定義と食い違うとき, then the 手順書の検査 shall 失敗する。

### Requirement 8: 旧版からの移行

**Objective:** As a 既存の利用者, I want 旧版からの更新手順が 1 か所にあること, so that 古い宣言や古い入口を残したまま、どこを直すかが分かる

#### Acceptance Criteria

1. The `references/migration.md` shall 旧版からの更新手順を 1 か所にまとめる。内容は次のとおり: 旧パス（`.claude/branch-release-workflow.json`）の宣言の移し方、削除された宣言の項目の除去、旧い作業場所（`.claude/worktrees/`）から `.worktree/` への移動、Codex のフック定義の入れ直し、プラグインの更新。
2. The `references/migration.md` shall 削除されたコマンドと引数の対応表を持つ。表は `brw-core-slim` の削除の表と一致し、各行に代わりの 1 件のコマンド（または「なし」）を書く。
3. The `references/migration.md` shall 旧版の `brw setup --migrate` が削除され、その代わりに手で移すことを書く。
4. The `references/migration.md` shall 既に GitHub に導入された Ruleset（名前 `brw-pr-squash`）を外す手順を書く。内容は、BRW が Ruleset を削除しないこと、管理者が GitHub の Rulesets 画面で削除すること、導入時の認証用の環境変数（`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN`）を利用者の環境から外すこと、`brw check --ruleset` が使えなくなったことである。
5. If 旧い形のコマンドを呼んだとき, then the 移行資料の対応表 shall `brw-core-slim` が示す終了コード 2 と代わりの 1 件の案内と一致する。
6. The 移行資料以外の資料 shall 削除された語（コマンド、引数、宣言の項目、環境変数、Ruleset の名前、旧パス）を書かない。

### Requirement 9: 手順書の機械的な検査

**Objective:** As a 保守者, I want 重複・削除済みの語・行数・言語を機械的に検査できること, so that 規則の 1 か所化が後から崩れない

#### Acceptance Criteria

1. The 手順書の検査 shall 規則の正本の識別子の重複、同じ文の 2 か所以上への出現を検出する。
2. The 手順書の検査 shall 削除された語が移行資料以外に現れると失敗する。
3. The 手順書の検査 shall 手順書の中の `brw <サブコマンド>` が、`brw-core-slim` の 9 件の一覧に無いと失敗する。
4. The 手順書の検査 shall `SKILL.md` が 120 行かつ 10 KB を超えると失敗し、各 `references/` の資料が 150 行を超えると失敗する。
5. The 手順書の検査 shall 相互参照（リンクとアンカー）が解決することを確かめる。
6. The 手順書の検査 shall 英語の手順書に日本語が含まれると失敗する（Requirement 2.4 の例外を除く）。
7. The 手順書の検査 shall 入口固有の語（Requirement 3.3）が `SKILL.md` に現れると失敗する。
8. The 手順書の検査 shall `tests/selftest.mjs` から実行され、旧い文の一致を確かめる試験（`tests/instructions.mjs`）を置き換える。
9. The 手順書の検査 shall `tests/body-docs.mjs` の検査を `tests/docs-rules.mjs` へ統合し、`tests/selftest.mjs` の呼び出しとファイルを削除する。

### Requirement 10: 非回帰と範囲

**Objective:** As a 利用者, I want 手順書の作り直しで動作が変わらないこと, so that 守る振る舞いが保たれる

#### Acceptance Criteria

1. The 本仕様 shall `scripts/` の振る舞いと出力文言を変えない（完了時の `scripts/` の差分が無い）。
2. When 手順書の作り直しが完了したとき, the BRW shall 保護ブランチの拒否、作成、再開、公開、片付けの試験が、変更なしで通る状態にする。
3. The `.kiro/steering/`（`product.md`・`tech.md`・`structure.md`） shall 完了時点で、削除済みの機能（プレビュー・配備・Ruleset）と、削除されたコマンドの語を含まない。残る機能の説明と一致させる。
4. The `.claude-plugin/plugin.json` の説明文 shall 削除済みの機能（プレビュー案内など）を含まず、残る機能の説明と一致する。

## 既存仕様の要件の扱い（参照）

- `brw-core-slim` の要件 3（案内の形）と要件 4（コマンドの一覧）を、本仕様の Requirement 4 と 7 が参照する。
- `brw-prune` の下流引き継ぎ 1（既存の Ruleset の案内）は Requirement 8.4 が受ける。
- `brw-prune` の下流引き継ぎ 2（steering の同期）は、`brw-prune` の最終タスクで行われる部分を除き、Requirement 10.3 が受ける。
