# 要件定義書

## Introduction

BRW（branch-release-workflow。作業ブランチ運用を強制するフックと CLI の一式）を使う開発者とエージェントは、決まりに従うための判定・案内・コマンドの種類が多く、どれに従えばよいか迷う。拒否の後の案内が長く、そのまま実行できないため、同じ操作をやり直してトークンを使う。判定の入口も Claude 用フックと Codex 用 `guard` の 2 系統に分かれ、同じ判断を別々に持っている。

この仕様は、プレビュー・配備・Ruleset の削除（`brw-prune`、完了済み）の後の BRW を、**守る振る舞いだけを残す最小の核**に作り直す要件を定める。守る振る舞いは、完了済みの仕様（`brw-branch-gate`・`brw-enforcement`・`brw-pr-handoff`・`brw-fresh-start`・`sync-base-branch`・`harness-plugin-unification`）の要件から引き継ぐ。どの要件を残し、統合し、捨てるかは「既存仕様の要件の扱い」に明示する。

経緯と判断の根拠は [brief.md](brief.md) と、ロードマップ `.kiro/steering/roadmap.md` の「Phase 2: BRW の簡略化」に記録している。

## Boundary Context

- **In scope**: 判定器を 1 つにすること、コマンドの一覧と引数を減らすこと、拒否・案内・エラーの出力の形を 1 つにすること、再開・片付けなどの補助手順を核に必要なものだけ残すこと、宣言ファイルの形を見直すこと（破壊的変更を許す）。
- **Out of scope**:
  - プレビュー・配備・Ruleset の削除（`brw-prune` が担う。本仕様の開始時点で完了している前提）。
  - `SKILL.md`・`AGENTS.md`・`references/` の英語化と書き直し（`brw-entry-unify`）。本仕様は、出力の形と核の挙動を定め、手順書の文章は書き直さない。
  - 試験と評価ケースの作り直し（`brw-test-rebuild`）。本仕様は、削る振る舞いの試験を残しても壊れない状態を保つことだけを求める。
  - Claude Code の plugin と Codex の導入（入口）の違い。両者の共通の判定器との境界だけを扱う。
  - 導入・更新の PR 化（`brw-install-flow`。保留中で、本仕様では作らない）。
- **Adjacent expectations**:
  - `brw-entry-unify` は、本仕様が定めるコマンドの一覧と出力の形を参照し、旧い形から新しい形へ移る手順を 1 か所に書く。
  - `brw-test-rebuild` は、本仕様の守る振る舞い（拒否・作成・公開・片付け）を検証する試験を作り直す。
  - 入口の導入（plugin の導入、Codex の導入、フックの信頼の登録）は既存の仕様（`harness-plugin-unification`）の振る舞いを変えない。

## 用語

- **守る振る舞い**: 保護ブランチ・恒常的な分岐元・宣言外のブランチへの直接の commit・push の拒否、開発ブランチと worktree の作成（`brw create`）、再開（`brw resume`）、公開（push と PR の作成・再利用）、片付け（PR 後と取り込み後）。核はこれだけを守る。
- **判定器**: 操作（コマンドや MCP 呼び出し）と宣言・作業の状態から、許可・拒否・確認省略のどれかを決める部品。Claude のフックと `brw guard` が共通に呼ぶ。
- **拒否・案内の出力**: 判定器の結果を利用者・エージェントに見せる文面。拒否、置き換えの案内、確認の要求、停止の案内を含む。
- **旧い形**: この版より前のコマンド名・引数・宣言の項目。新しい版では認識しない。
- **補助手順**: 再開の記録（`resume-record`）、作業外の変更の分離（`tidy`）、応答終了時の残りの確認（`work-remainder`）、片付け（`cleanup`）。

## 既存仕様の要件の扱い

完了済みの仕様の要件を、本仕様で「残す」「統合する」「捨てる」に分けた。番号は各仕様の要件の番号。「残す」は同じ振る舞いを本仕様の要件で守る。「統合する」は、同じ判定・同じ出力の形の中に組み込む。「捨てる」は、本仕様の守る振る舞いに含めない（既に削除されたものを含む）。

| 既存仕様 | 要件 | 扱い | 理由（本仕様の要件での受け先） |
|---|---|---|---|
| brw-branch-gate | 1 通常のブランチ作成を `brw create` に置き換える | 残す | 守る振る舞い（作成）。要件 1.2・1.3 |
| brw-branch-gate | 2 Bash 以外の入口も BRW の手順に収束させる | 統合 | 判定器の一本化。要件 2.1 |
| brw-branch-gate | 3 作業場所の変更と既存ブランチの再開 | 残す | 守る振る舞い（再開）。要件 1.4 |
| brw-branch-gate | 4 拒否と置き換えの案内 | 統合 | 出力の形を 1 つにする。要件 3 |
| brw-branch-gate | 5 判定できないときの安全側、未導入の環境に干渉しない | 残す | 要件 2.5・1.7 |
| brw-branch-gate | 6 導入状態の検査と利用者向けの資料 | 統合 | 検査は `check` に、資料は `brw-entry-unify` へ。要件 4.2 |
| brw-branch-gate | 7 配置先 `<本体>/.worktree/` | 残す | 配置先の決まり。要件 1.3 |
| brw-enforcement | 1 Claude Code と Codex で BRW を強制する（SSH 別名を含む） | 残す | 判定器の入力の規則。要件 2.1・2.5 |
| brw-enforcement | 2 通常の push と PR 作成、作業完了の判定 | 残す | 公開。要件 1.5・1.6 |
| brw-enforcement | 2 応答終了時の未 push の確認（2.9〜2.13・2.16〜2.19） | 残す | 補助手順 `work-remainder` と判定器で守る。要件 6.3 |
| brw-enforcement | 2 区切りごとの commit・push の指示（2.14・2.15） | 統合 | 手順書の文言。`brw-entry-unify` が持つ。核は指示の対象にしない |
| brw-enforcement | 3 取り込み先に応じた merge と PR の使い分け | 残す（`pr-merge` と判定） | 利用者の端末での `pr-merge` は残す。ローカル merge の判定は判定器が持つ（要件 2.1） |
| brw-enforcement | 4 Ruleset の導入選択 | 捨てる | `brw-prune` で削除済み |
| brw-enforcement | 5 Ruleset の権限検査・適用 | 捨てる | `brw-prune` で削除済み |
| brw-enforcement | 6 導入状態と有効範囲の確認 | 統合 | `check` に残す（Ruleset の項目は捨てる）。要件 4.2 |
| brw-pr-handoff | 1 PR の作成口を `brw pr` に一本化 | 残す | 公開の入口。要件 1.5・4.1 |
| brw-pr-handoff | 2 作業外の変更を別コミットとして残す | 残す | 補助手順 `tidy`。要件 6.2 |
| brw-pr-handoff | 3 PR 本文の雛形と記入指示 | 統合 | `pr --template` に統合。要件 4.3 |
| brw-pr-handoff | 4 PR 作成と同時の片付け | 残す | 守る振る舞い（片付け）。要件 1.6 |
| brw-pr-handoff | 5 片付けの設定と既定値 | 残す | 宣言の `cleanup`。要件 5.1 |
| brw-pr-handoff | 6 他の仕組みを知らずに連携（`brw pr` と `brw pr-template`） | 統合 | 呼び出し入口は `brw pr` だけにする。要件 4.3 |
| brw-pr-handoff | 7 PR 作成前に中断した作業を再開する | 残す | 明示的な `brw resume`。要件 6.1 |
| brw-fresh-start | 1〜4 作成・再開の前の最新化の確認と中止 | 残す | 作成・再開の前段。要件 1.3・1.4（最新化の仕組みの形は設計で定める） |
| sync-base-branch | 1〜4 基底の fast-forward、開発ブランチへの取り込み、拒否と案内、確認の省略 | 残す | 判定器の規則。要件 2.1・3.4 |
| sync-base-branch | 5 Claude Code と Codex で同じ判定 | 残す | 要件 2.2 |
| sync-base-branch | 5.2 `brw guard` は取り込み・fetch を判定せず、常に通す | 捨てる | U3 で確定。`guard` も判定器の結果を使い、フックと同じ判定にする（要件 2.2） |
| sync-base-branch | 6 既存の規則を変えない | 残す | 要件 7.4 |
| harness-plugin-unification | 1・2 両ハーネスで同じ手順で導入・更新、同じ判定 | 残す | 入口の共通部分。要件 7.3 |
| harness-plugin-unification | 3・4・5 Codex のフック定義・信頼・診断 | 残す（入口の範囲） | 入口の違いとして本仕様の対象外。振る舞いは変えない。要件 7.3 |
| harness-plugin-unification | 6・7 宣言の置き場・クラウドや CI での導入 | 残す（入口の範囲） | 対象外。要件 7.3 |
| harness-plugin-unification | 8 旧方式の削除 | 残す | 旧い形の扱いと一致する。要件 5.1 |

## Requirements

### Requirement 1: 守る振る舞いを、削除の後も同じ入力に同じ結果で返す

**Objective:** As a BRW を使う開発者・エージェント, I want 保護ブランチの拒否・作成・再開・公開・片付けが、この核の変更の後も従来どおり動いてほしい, so that 周辺を削っても、ブランチ運用の本題が壊れない

#### Acceptance Criteria

1. When 保護ブランチ、恒常的な分岐元、または宣言外のブランチへの直接の `git commit` または `git push` が判定される, the BRW shall 操作を拒否する。
2. When 開発ブランチと worktree の作成が、素の git コマンドで試みられる, the BRW shall 操作を拒否し、`brw create <名前>` を案内する（置き換えの案内の形は要件 3 に従う）。
3. When `brw create <名前>` が命名規則に合う名前で実行される, the BRW shall 作業ブランチと、`<本体>/.worktree/` の下の worktree を作成する。
4. When `brw resume <ブランチ>` が実行される, the BRW shall 既存の作業ブランチの worktree を用意して作業場所を再開する。
5. When 作業ブランチの公開が `brw pr` で行われ、計画どおり push と PR の作成・再利用が成功する, the BRW shall 公開を完了し、PR の URL を報告する。
6. When PR の作成が成功し、宣言の片付けが有効であるとき, the BRW shall 作業ブランチの worktree とローカルのブランチを片付ける。取り込み済みのブランチは `brw finish` で片付ける。
7. While リポジトリが BRW の宣言を持たない（導入していない）間で、旧パスの宣言も無いとき, the BRW shall 通常のエージェント操作を通し、案内を出さない。
8. If 判定に必要な対象（リポジトリ、ブランチ、送り先）を確定できないとき, then the BRW shall 操作を止め、確定できなかった理由と、確定させる 1 件のコマンドを示す。

### Requirement 2: 判定器を 1 つにし、Claude のフックと Codex の guard が同じ判定を呼ぶ

**Objective:** As a 開発者, I want Claude Code と Codex で同じ操作が同じ判定になってほしい, so that どちらのエージェントで作業しても決まりが変わらない

#### Acceptance Criteria

1. The BRW shall 操作の可否（拒否・通す・確認省略）を決める判定を、1 つの判定器だけで行う。
2. When Claude Code のフックと `brw guard` が同じ操作と同じ状態で判定される, the BRW shall 同じ判定の種類、同じ理由、同じ案内を返す。
3. The BRW shall 判定器以外に、拒否または確認省略を決める別の判定の経路（別の関数、別のコマンド、別の文字列による分岐）を持たない。
4. The BRW shall 操作の取り出し（コマンドの字句解析、MCP の入力、gh・GitHub の書き込み経路の識別）を判定器の入力側に置き、判定の規則は判定器だけに置く。
5. If 判定器が対象を確定できないとき, then the BRW shall 対象の操作を止め、理由を表示する（安全側に倒す）。
6. Where 宣言で確認省略（autoApprove）が有効なとき, the BRW shall 確認省略の判定も判定器が行い、フックと `guard` で同じ結果にする。
7. When 判定器の規則が変わったとき, the BRW shall 規則の変更をフックと `guard` の両方に同時に反映し、片方だけ古い規則で判定させない。

### Requirement 3: 拒否・案内・確認の出力を 1 つの形にする

**Objective:** As a エージェント（BRW を知らない呼び出し側を含む）, I want 拒否の文面を読んで、そのまま次の 1 手を実行したい, so that 案内を解釈し直す手間と、やり直しのトークンを減らせる

#### Acceptance Criteria

1. When 拒否・置き換えの案内・確認の要求・停止の案内を出すとき, the BRW shall 出力の 1 行目に、何が起きたかを日本語の 1 行で示す。
2. When 拒否・置き換えの案内を出すとき, the BRW shall 2 行目に、そのまま実行できる 1 件のコマンドを示す（BRW の実行形を含む絶対形）。
3. If 利用者本人の操作（対話端末での実行など）が必要で、エージェントが代行できないとき, then the BRW shall 利用者が自分の端末で実行する 1 件のコマンドを示す。
4. If 1 件のコマンドでは次の 1 手を示せないとき（宣言が無い、判定できないなど）, then the BRW shall 2 行目に `brw check` を示す。
5. The BRW shall 案内の 2 手以上の選択肢（「1)・2)」の並び）を出さず、代替手段が複数あるときも 1 件のコマンドを選んで示す。
6. The BRW shall 拒否・案内の出力を 3 行以内にし、理由の詳細は利用者が求めたときにだけ表示する。
7. The BRW shall フックの応答、`brw guard` の出力、各サブコマンドの拒否の文面を、同じ整形の関数（1 か所）で作る。
8. The BRW shall 拒否・案内の本文を日本語で出し、コマンド名・パス・ブランチ名以外の英語の文を含めない。見出しや判定の記号（`[branch-release-workflow]`・`[deny]` など）は識別子として英語のままでよい（利用者の決定。2026-12-01）。

### Requirement 4: コマンドの一覧と引数を減らし、通常の流れを少数のコマンドで足りるようにする

**Objective:** As a エージェント, I want 作成から片付けまでを少数のコマンドで行いたい, so that どのコマンドを使うか迷わない

#### Acceptance Criteria

1. The BRW shall 通常の流れ（作成 → 再開 → 作業の状態 → 公開 → 片付け）を、次のサブコマンドだけで行えるようにする: `create`・`resume`・`work`・`pr`・`finish`。
2. The BRW shall 補助のサブコマンドとして `guard`（Codex 向けの判定、`--finish` で作業終了前の確認）・`check`（導入と宣言の検査、`--branches-only` を含む）・`setup`（導入）・`pr-merge`（利用者の端末でのマージ）を残す。
3. The BRW shall `pr` を公開の唯一の入口にし、本文の雛形は `pr --template` で出す。`pr-template` と `publish` の別のサブコマンドを残さない。
4. The BRW shall 作業の状態の変更を `work` の下に集め（`work start`・`work resume`・`work ready`・`work pause`）、`pause` を別のコマンドとして残さない。
5. The BRW shall 引数を、各サブコマンドで必須のものと、利用者が必要なときだけ指定する任意のものに限る。任意の引数は、設計で 1 件ずつ理由を示したものに限る。
6. The BRW shall `merge`（開発ブランチ間のローカル取り込み）・`hook`（`brw.mjs` の下のフックの入口）・`setup --migrate`（旧パスの移行）をコマンドまたは手段として残さない。取り込みは判定器が許可する素の `git merge` で行い、フックの入口は `scripts/agent-hooks.mjs` だけにする。
7. The BRW shall 削除したコマンドを呼んだとき、終了コード 2 と、代わりに使う 1 件のコマンドを 1 行で示す。

### Requirement 5: 宣言ファイルの形を見直し、旧い形を認識しない

**Objective:** As a リポジトリの管理者, I want 宣言に判定・公開・片付けに必要な項目だけを書きたい, so that 宣言を読み誤らず、導入先の設定が短く保てる

#### Acceptance Criteria

1. The BRW shall 宣言ファイルで、この仕様の定める項目だけを認識する。旧い形の項目（削除済みの `preview`・`deploy`・Ruleset の項目、旧パスの宣言など）は読み捨てず、認識しない。
2. If 宣言に認識しない項目（旧い形）が含まれるとき, then the BRW shall 宣言を不正として扱わず、その項目を判定に使わない。旧い項目を知らせる通知は出さない（利用者の決定。2026-12-01）。
3. The BRW shall 宣言に残す項目を、判定（`protectedBranches`・`baseBranch`・`baseBranches`・`workBranches`・`namePattern`・`maxNameLength`）、確認省略（`autoApprove`）、片付け（`afterPublish.cleanup`）、本文の言語（`pullRequest.language`）に限る。この一覧は本仕様が持つ。`brw-entry-unify` の宣言の項目の資料は、この一覧を参照する。
4. Where 宣言の項目の値が不正なとき, the BRW shall 判定を行わず、宣言の不正を 1 行で示す。
5. The BRW shall 宣言の形の変更（旧い形の認識の停止）を破壊的変更として扱い、新しい版への更新手順は `brw-entry-unify` が 1 か所に書く。本仕様は更新手順を書かない。
6. If 旧パス（`.claude/branch-release-workflow.json`）の宣言だけがあり、新しいパスの宣言が無いとき, then the BRW shall Git・GitHub の書き込み（commit・push・ブランチと worktree の作成・再開・PR の作成）を拒否し、`brw check` の 1 件を示して、新しい形への更新手順を案内する。読み取りの操作は通す。

### Requirement 6: 補助手順は、核の守る振る舞いに必要なものだけを残す

**Objective:** As a 保守する開発者, I want 補助の手順が、どの振る舞いのために必要かを説明できるようにしたい, so that 必要のない手順が核に残らない

#### Acceptance Criteria

1. The BRW shall 明示的な `brw resume <ブランチ>` と、公開後の修正で取り込み先を復元する記録（`resume-record`）を維持する。公開後の自動再開通知の撤去と再開経路の更新は `brw-pr-handoff` の要件 7 と群 11 で扱う。
2. The BRW shall 作業外の変更の分離（`tidy`）を残す。理由は、公開の前に作業外の変更を別のコミットにして作業の履歴と区別し、PR の本文の「作業外の変更」の節で見分けられるようにする振る舞い（`brw-pr-handoff` の要件 2）を守るため。
3. The BRW shall 応答終了時の残りの確認（`work-remainder`）を残す。理由は、未 push の作業ブランチを残さない振る舞い（`brw-enforcement` の要件 2）を守るため。
4. The BRW shall 片付けの内部モジュール `cleanup.mjs` を、宣言の `afterPublish.cleanup` の項目とともに残す（公開コマンド `brw cleanup` は持たない）。理由は、守る振る舞いの片付け（要件 1.6）を行うため。
5. The BRW shall 補助手順のうち、守る振る舞いに対応しないものを残さない。対応する振る舞いを設計で示せないものは削除する。
6. The BRW shall 作業の持ち越し（`create --carry`）を、作成の一部として残す。理由は、未コミットの変更を作業場所へ移す作成の振る舞い（`brw-branch-gate` の要件 1）を守るため。

### Requirement 7: 非回帰と入口の境界

**Objective:** As a 開発者, I want 入口（plugin や Codex の導入）を変えずに、核だけが簡潔になってほしい, so that 導入済みの環境が壊れず、作り直しの範囲が明確になる

#### Acceptance Criteria

1. When 同じ操作と同じ宣言・状態で、この仕様の前の版と後の版を判定させたとき, the BRW shall 守る振る舞い（要件 1）の結果（拒否・通す・確認省略の別）を変えない。
2. If 守る振る舞いの試験が、削除または統合したサブコマンドを呼んでいるとき, then the BRW shall その試験を新しい形に置き換えるか、`brw-test-rebuild` の対象として記録し、残りの試験が通る状態にする。
3. The BRW shall 入口（Claude Code の plugin の導入、Codex の導入、フックの信頼の登録、クラウドや CI での導入）の手順と振る舞いを変えない。判定器との境界（フックの入力と判定器の出力の受け渡し）だけを、本仕様の対象とする。
4. The BRW shall 完了時点で、保護ブランチの拒否・作成・再開・公開・片付けが動き続けることを、各段階の作業の完了の判定に含める。
5. The BRW shall 手順書（`SKILL.md`・`AGENTS.md`・`references/`）の文章を、この仕様の完了の条件に含めない。手順書との整合は `brw-entry-unify` が行う。
