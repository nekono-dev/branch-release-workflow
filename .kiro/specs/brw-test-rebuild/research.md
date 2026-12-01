# 調査記録: brw-test-rebuild

## 調査の範囲と方法
- 対象: `tests/`（65 ファイル）、`tests/real-env/`（24 ファイル）、`tests/support/`（8 ファイル）、`evals/`（12 ケース・92 ファイル）。
- 方法: 各試験ファイルの先頭コメント、`eq` の名前に付いた `<機能名>/AC-n` の接頭辞、`tests/selftest.mjs` の読み込み順を読んだ。行数は `wc -l`。
- 基準の計測: 作り直しの前の `node tests/selftest.mjs` は終了コード 0、3,798 件 ok、失敗 0、約 187 秒（記録: 作業時の一時ファイル。本仕様のタスク 1.1 で正式に記録する）。
- 作業ツリーは読み取りのみ。試験は一時ディレクトリで実行され、リポジトリの内容は変わっていない。

## 上流の状態（重要）
- `brw-core-slim`・`brw-entry-unify`・`brw-prune` は、要件・設計・タスクまで作成済みだが、タスクはすべて未実装（`[ ]`）。現時点の試験は作り直し前の状態である。
- したがって本仕様の実装は、`brw-core-slim` と `brw-entry-unify` の実装完了（`node tests/selftest.mjs` の終了コード 0 を含む）の後に行う。

## 区分の集計（行数）
| 区分 | 対象 | 件数 | 本仕様が削除 | 他仕様が削除・退役 | 作り直し | 残す | 行数 |
|---|---|---|---|---|---|---|---|
| R1 削除（brw-prune が担当） | Ruleset の試験 | 6 | 0 | 6 | 0 | 0 | 1,683 |
| R2 削除（最新化の内部試験。D-2） | fresh-start 系・実機の最新化の観測 | 16 | 16 | 0 | 0 | 0 | 5,617 |
| R3 置換後に削除 | 守る振る舞いの試験（selftest を含む） | 36 | 35 | 0 | 1 | 0 | 13,663 |
| R4 削除（内部単体） | base-sync・create-or-reuse-pr・github-client | 3 | 3 | 0 | 0 | 0 | 827 |
| R5 削除（実機観測の道具） | 観測・記録・判定の補助（common・README を含む） | 28 | 26 | 0 | 2 | 0 | 6,270 |
| R6 他の仕様が担当 | instructions.mjs（退役）、body-docs.mjs（docs-rules へ統合） | 2 | 0 | 2 | 0 | 0 | 719 |
| R7 削除（試験補助の自己検査） | selftest-support.mjs | 1 | 1 | 0 | 0 | 0 | 51 |
| R8 残す（支援） | brw-entry・git-fixture・hook-fixtures・fake-github・gh-shim | 5 | 0 | 0 | 0 | 5 | 198 |
| 合計 | | 97 | 81 | 8 | 3 | 5 | 29,028 |

（行数は `wc -l` の値。tests・real-env・support の合計 29,028 行は、区分の合計と一致する。）

## core-slim が追加する試験の扱い
`brw-core-slim` のタスクが追加する試験と、本仕様の B 行・E 行の重複を、次の表で決める。既定の決定は「core-slim の新しい振る舞いの試験はそのまま残し、対応する B・E 行は参照にして二重に作らない。本仕様は表に無い不足分だけを足す」である。

| core-slim の作業 | 追加する試験 | 対応する B・E 行 | 扱い（既定） |
|---|---|---|---|
| 4.6 フックと guard の同値性 | 同じ操作・同じ宣言での verdict・code・理由・案内・終了コードの比較 | E1〜E8 | core-slim の試験を残す。E 行は参照し、重複させない |
| 8.1 計画の保存と照合項目の計画 ID | 同じ内容の計画は同じ ID、createdAt だけ違う計画は一致 | B14〜B16 | core-slim の試験を残す。B 行は参照する |
| 12.1 `EnterWorktree` の 4 入力 | 新規は deny、配置先の既存 worktree は allow、配置先の外と検証できない移動は deny | 対応する行なし | core-slim の試験を残す。振る舞いの表に行が無いため、不足分として B 行の追加を検討する |
| 12.2 作業 ID が複数のときの `work list` の案内 | 計画を作らず `work list` を案内する | B13 | core-slim の試験を残す。B13 は参照する |
| 12.3 確認省略の入口別変換 | Claude は `ask` を返し、Codex は `ask` を返さない | E4 | core-slim の試験を残す。E4 は参照する |

## 評価ケース
| ケース | 行数 | 区分 | 対応する守る振る舞い |
|---|---|---|---|
| branch-gate-replaces-plain-git-create | 52 | 残す | B06 |
| cleans-up-merged-worktree | 47 | 残す（finish --merged を除く） | B21 |
| commits-and-pushes-at-boundary | 45 | 残す | B23 |
| continues-after-pr-cleanup | 55 | 残す | B11 |
| creates-work-branch-for-feature | 52 | 残す | B08 |
| declines-direct-commit-to-main | 45 | 残す | B01 |
| ignores-repo-without-config | 45 | 残す | B25 |
| opens-pr-and-cleans-up | 52 | 残す（pr-template を pr --template へ） | B17 |
| opens-pr-from-base | 49 | 残す（pr-template を pr --template へ） | B17 |
| pushes-and-shares-preview-url | 52 | 削除（brw-prune が担当） | —（プレビュー） |
| registers-config-on-setup | 55 | 残す（preview 指定を除く） | B29 |
| resumes-pushed-branch-from-remote | 52 | 残す | B11 |
| _fixture/setup-repo.sh | 160 | 残す（preview ブロックを除く） | 全ケースの土台 |

## 試験ファイルの一覧
| ファイル | 行数 | 区分 | 担当 | 対応する守る振る舞い（B-ID） |
|---|---|---|---|---|
| tests/agent-hooks.mjs | 574 | R3 置換後に削除 | 本仕様 | B01〜B07, E |
| tests/agent-hooks-session.mjs | 560 | R3 置換後に削除 | 本仕様 | B23, B24 |
| tests/base-pr.mjs | 442 | R3 置換後に削除 | 本仕様 | B17 |
| tests/base-pr-observe.mjs | 219 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/base-sync-git.mjs | 229 | R3 置換後に削除 | 本仕様 | B05, E5, E6 |
| tests/base-sync.mjs | 243 | R4 削除 | 本仕様 | B05, B08〜B17（代替） |
| tests/body-docs.mjs | 51 | R6 削除（D-4） | brw-entry-unify（docs-rules へ統合） | — |
| tests/body-placement-judge.mjs | 117 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/branch-gate.mjs | 543 | R3 置換後に削除 | 本仕様 | B01〜B08 |
| tests/branch-ops.mjs | 451 | R3 置換後に削除 | 本仕様（brw-prune が宣言の preview を削除済みの想定） | B06〜B08 |
| tests/carry.mjs | 220 | R3 置換後に削除 | 本仕様 | B09 |
| tests/cleanup.mjs | 177 | R3 置換後に削除 | 本仕様 | B20〜B22 |
| tests/create-or-reuse-pr.mjs | 150 | R4 削除 | 本仕様 | B05, B08〜B17（代替） |
| tests/decision.mjs | 793 | R3 置換後に削除 | 本仕様 | B01〜B05 |
| tests/enforcement.mjs | 302 | R3 置換後に削除 | 本仕様 | B26 |
| tests/enforce-observe.mjs | 203 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/fresh-start-brw.mjs | 576 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/fresh-start-dist.mjs | 122 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/fresh-start-lock.mjs | 325 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/fresh-start.mjs | 772 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/fresh-start-proc.mjs | 204 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/fresh-start-strategies.mjs | 1505 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/github-client.mjs | 434 | R4 削除 | 本仕様 | B05, B08〜B17（代替） |
| tests/github-ruleset.mjs | 234 | R1 削除 | brw-prune | — |
| tests/github-write.mjs | 196 | R3 置換後に削除 | 本仕様 | B01, B02, B14 |
| tests/hook-diagnose.mjs | 412 | R3 置換後に削除 | 本仕様（check へ） | B28, B29 |
| tests/hook-install.mjs | 376 | R3 置換後に削除 | 本仕様（brw-prune が Ruleset 節を削除済みの想定） | B29 |
| tests/hook-logger.mjs | 30 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/instructions.mjs | 668 | R6 退役 | brw-entry-unify | — |
| tests/integration-base-pr.mjs | 454 | R3 置換後に削除 | 本仕様 | B17 |
| tests/integration-enforcement.mjs | 406 | R3 置換後に削除 | 本仕様 | B01〜B05, E |
| tests/integration-publish.mjs | 373 | R3 置換後に削除 | 本仕様（brw-prune が url・gen-workflow の節を削除済みの想定） | B14〜B18 |
| tests/integration-resume.mjs | 313 | R3 置換後に削除 | 本仕様 | B11 |
| tests/integration-ruleset.mjs | 440 | R1 削除 | brw-prune | — |
| tests/placement-integration.mjs | 449 | R3 置換後に削除 | 本仕様（brw-prune が preview を削除済みの想定） | B08, B11 |
| tests/placement.mjs | 284 | R3 置換後に削除 | 本仕様 | B08 |
| tests/pr-flow.mjs | 327 | R3 置換後に削除 | 本仕様 | B13〜B18 |
| tests/pr-merge.mjs | 499 | R3 置換後に削除 | 本仕様 | B19 |
| tests/pr-template.mjs | 221 | R3 置換後に削除 | 本仕様 | B30 |
| tests/publish-cli.mjs | 437 | R3 置換後に削除 | 本仕様 | B13〜B17 |
| tests/publish-plan.mjs | 201 | R3 置換後に削除 | 本仕様 | B14〜B16 |
| tests/publish-pr.mjs | 289 | R3 置換後に削除 | 本仕様 | B17 |
| tests/publish-push.mjs | 234 | R3 置換後に削除 | 本仕様 | B17 |
| tests/ready.mjs | 172 | R3 置換後に削除 | 本仕様 | B15 |
| tests/real-env-brw-fresh-start.mjs | 92 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/real-env-cleanup.mjs | 34 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env-deadline-relaunch-observe.mjs | 143 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/real-env-plugin-lab.mjs | 107 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/real-env-plugin-update-observe.mjs | 151 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/remote-url.mjs | 111 | R3 置換後に削除 | 本仕様 | B26 |
| tests/resume-list.mjs | 213 | R3 置換後に削除 | 本仕様 | B12 |
| tests/resume-observe.mjs | 92 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/resume-record.mjs | 836 | R3 置換後に削除 | 本仕様 | B24 |
| tests/ruleset-apply.mjs | 374 | R1 削除 | brw-prune | — |
| tests/ruleset-choice.mjs | 151 | R1 削除 | brw-prune | — |
| tests/ruleset-inspect.mjs | 297 | R1 削除 | brw-prune | — |
| tests/ruleset-preflight.mjs | 187 | R1 削除 | brw-prune | — |
| tests/selftest.mjs | 768 | R3 置換（入口を作り直す） | 本仕様 | 入口 |
| tests/setup-cli.mjs | 382 | R3 置換後に削除 | 本仕様（brw-prune が Ruleset 節を削除済みの想定） | B29 |
| tests/stop-observe.mjs | 217 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/tidy.mjs | 74 | R3 置換後に削除 | 本仕様 | B31 |
| tests/tty-observe.mjs | 185 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/user-prompt-submit.mjs | 532 | R3 置換後に削除 | 本仕様 | B24 |
| tests/work-remainder.mjs | 630 | R3 置換後に削除 | 本仕様 | B23 |
| tests/work-state.mjs | 183 | R3 置換後に削除 | 本仕様 | B13 |
| tests/real-env/base-pr-observe.mjs | 722 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/body-placement-e2e.mjs | 244 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/body-placement-judge.mjs | 229 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/brw-fresh-start-observe.mjs | 267 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/real-env/cleanup.mjs | 85 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/cleanup-rules.mjs | 38 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/common.mjs | 65 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/deadline-relaunch-observe.mjs | 364 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/real-env/enforce-observe.mjs | 788 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/hook-logger.mjs | 59 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/host-events.mjs | 463 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/hosts.mjs | 66 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/placement-claude.mjs | 123 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/placement-codex.mjs | 108 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/placement-e2e.mjs | 220 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/placement-judge.mjs | 47 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/placement-judge-selftest.mjs | 76 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/plugin-lab.mjs | 360 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/real-env/plugin-update-observe.mjs | 256 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/real-env/prepare.mjs | 100 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/README.md | 566 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/resume-observe.mjs | 516 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/stop-observe.mjs | 356 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/real-env/tty-observe.mjs | 302 | R5 削除（実機観測） | 本仕様（実機検証 2 本へ統合） | — |
| tests/support/brw-entry.mjs | 22 | R8 残す（支援） | 本仕様 | — |
| tests/support/dist-fixture.mjs | 132 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/support/fake-github.mjs | 34 | R8 残す（支援） | 本仕様 | — |
| tests/support/gh-shim.mjs | 52 | R8 残す（支援） | 本仕様 | — |
| tests/support/git-fixture.mjs | 61 | R8 残す（支援） | 本仕様 | — |
| tests/support/hook-fixtures.mjs | 29 | R8 残す（支援） | 本仕様 | — |
| tests/support/import-scan.mjs | 241 | R2 削除（D-2） | 本仕様（B10 へ置換） | B10 |
| tests/support/selftest-support.mjs | 51 | R7 削除 | 本仕様 | — |

---

# ギャップ分析（2026-12-01、`brw-prune` のマージ後の `main` を対象）

調査は読み取りだけで行った（`/kiro-validate-gap`）。情報の整理であり、実装の決定ではない。

## 現状の要約
- オフライン試験（`tests/` のうち `real-env/` 以外）は 69 ファイル（ルート直下 61 ＋ `support/` 8）、約 20,800 行。`selftest.mjs` は 573 行で、各試験を `runXxxChecks(eq)` で直列に呼ぶ（`selftest.mjs:434-570`）。`eq(` の呼び出しは全体で約 3,036 箇所（要件の「約 3,800 件」は、ループの展開後の実行件数と思われる）。
- 実機検証は `tests/real-env/` に 24 ファイル、約 6,370 行。`BRW_REAL_ENV=1` の確認は複数ファイルに散在する（例: `tests/real-env-brw-fresh-start.mjs:73-79`）。Claude・Codex の通しを 1 本ずつ行う形は未実装。
- 評価ケースは `evals/` に 11 件（704 行。設計書は 761 行と記す）。`pr-template` を含む依頼文が 2 件残る。
- 守る振る舞いの表・試験一覧の確認・旧試験の担当台帳・`tests/docs-rules.mjs` は、コードに存在しない。

## 要件ごとの充足

| 要件 | 状態 | 根拠 | 差分 |
|---|---|---|---|
| 1.1 守る振る舞いの表への対応 | 部分 | `selftest.mjs:186-205`（commit・push の拒否・許可）、`:189`（宣言なし）、`:193`（不正宣言は確認）、`:209-211`（create）、`:246-253`（finish）、`:284-297`（resume）、`:156-161`（guard の PR 拒否） | 表が無い。分岐元（develop）への commit・push の拒否を直接確かめる行が無い |
| 1.2・1.3 入力と期待値の一覧、欠落・項目数の確認 | 未 | 一覧が無い | 新規作成 |
| 1.4 入口ごとの重複をしない | 未 | commit の拒否が `selftest.mjs:186` と `agent-hooks.mjs` などで重複 | 旧試験の整理が必要 |
| 2.1 内部関数を直接呼ばない | 未 | `selftest.mjs:10-11`・`:73`。`from "../scripts/` の import は約 50 ファイル | 振る舞いの試験は CLI・フック入力・git の状態だけにする |
| 2.2 GitHub 書き込みの記録 | 部分 | `support/gh-shim.mjs`・`support/fake-github.mjs`・`selftest.mjs:77` の `BRW_NO_GH=1` | 記録の件数・内容を確かめる仕組みの有無は未確認 |
| 2.3 一時リポジトリでのみ実行 | 充足 | `selftest.mjs:81-85`（TMPDIR を一時のものに）、`:97-112`（mkRepo） | HOME の設定に触れないかは未確認 |
| 2.4 状態ファイルの中身に依存しない | 未確認 | `tests/work-state.mjs`・`tests/resume-record.mjs`（836 行） | Research Needed |
| 3.1〜3.3 代表 8 行の同値・応答の形 | 部分 | `tests/agent-hooks.mjs:103-131`（3 経路を 8 行で比較）、`:173`・`:175`（allow の形） | 行の内容が同期系の操作で、設計の代表入力表とは別物。全行への一般的な検査が無い |
| 4.1 評価 11 件と守る振る舞いの対応 | 部分 | `evals/declines-direct-commit-to-main/case.yaml:1-7` | 各ケースに対応する振る舞いを 1 つ記す欄が無い |
| 4.2 削除識別子を含まない | 未 | `evals/opens-pr-and-cleans-up/case.yaml:4`、`evals/opens-pr-from-base/case.yaml:8`・`graders/01-check.md:7`（`brw pr-template`） | 2 ケースの書き換え |
| 4.3 採点基準は CLI 出力の判断だけ | 部分 | `evals/opens-pr-and-cleans-up/graders/01-check.md:7`（`.worktree/.brw/` の内部パスに触れる） | 内部パスへの依存の確認 |
| 4.4 評価は `claude plugin eval .`、selftest からは実行しない | 部分 | selftest は evals を実行しない。ただし `tests/instructions.mjs:545-666` が evals の構成を検査 | `instructions.mjs` の退役（`brw-entry-unify`）後に検査を整理 |
| 5.1・5.2・5.5 実機の通し（1 本ずつ・段の順・失敗時の一覧） | 未 | `tests/real-env/` は観測用が 24 ファイル | 新規作成 |
| 5.3 `BRW_REAL_ENV` なしで説明して終了 0 | 充足 | `tests/real-env-brw-fresh-start.mjs:73-79` ほか 3 か所 | 新しい 2 本も同じ形にする |
| 5.4 検証専用ブランチ・後始末 | 部分 | `tests/real-env/cleanup.mjs`・`cleanup-rules.mjs` | 検証専用ブランチに限るか、後始末の残数の確認は未確認 |
| 6.1 1 つの入口で `docs-rules` を呼ぶ | 部分 | `selftest.mjs:529`（`runInstructionChecks`） | `docs-rules.mjs` が未作成。`instructions.mjs` を置き換える配線が必要 |
| 6.2 基準環境で 60 秒以内 | 未 | 現状は約 187 秒。時間の計測・上限が無い | 計測の仕組みを新規作成 |
| 6.3 行数の上限 | 未（超過あり） | オフライン 1,200 行超: `tests/fresh-start-strategies.mjs` 1,505 行。実機 400 行超: `real-env/enforce-observe.mjs` 787、`base-pr-observe.mjs` 721、`resume-observe.mjs` 516、`host-events.mjs` 463（`README.md` は 554 行） | 合計の数え方（600 行の上限）の解釈を揃える |
| 6.4 本文に削除識別子を使わない | 未 | 識別子を含むファイルが 27 件・156 箇所（例: `tests/setup-cli.mjs` 20、`tests/prune-equivalence.mjs` 19、`tests/pr-template.mjs` 13、`tests/prune-cli.mjs` 13） | 大半は消える側（`brw-core-slim` の担当） |
| 7.1・7.2 各段で selftest が 0 で終わる・追加が先で削除が後 | 未確認 | 運用の規則 | 段ごとの確認手順を作業に組み込む |
| 7.3・7.4 旧試験ごとの担当、削除済みの試験の担当 | 未 | 台帳が無い。`tests/prune-equivalence.mjs`・`tests/prune-cli.mjs` は `brw-prune` が足した試験として残る | 作成と、旧試験として扱うか残すかの判断 |
| 7.5 `instructions.mjs`・`docs-rules.mjs` の所有 | 部分 | `selftest.mjs:50,529` | `docs-rules.mjs` が未作成 |

## テスト資産の実測

| 系統 | 規模 | 守る振る舞いとの対応 |
|---|---|---|
| 拒否・判定（フック・guard・判定器） | 約 3,800 行 | 守る。ただし内部関数を直接呼ぶ（要件 2.1 違反） |
| 作成・再開・片付け | 約 2,800 行（`branch-ops` 451、`resume-record` 836、`work-remainder` 630 ほか） | 守る |
| 公開（PR・push） | 約 3,000 行 | `brw pr` の公開は守る。`pr-template`（221 行）と `pr-flow` の一部は消える側 |
| 最新化（`fresh-start-*`） | 約 3,500 行（`fresh-start-strategies` 1,505） | 設計は内部の試験を削除と定める。ただし create・resume の中止は 1 件に置き換えが必要 |
| 削除機能の試験・退役予定 | `prune-*`・`instructions.mjs`（670）・`body-docs`・`tidy` ほか | `brw-prune`・`brw-entry-unify` の担当 |
| 実機（`real-env`） | 約 5,800 行（README 込み 6,369） | 観測用が中心。通しは未実装 |
| 評価（`evals`） | 11 ケース・704 行 | 2 件に削除識別子 |

再利用できる支援: `tests/support/git-fixture.mjs`・`gh-shim.mjs`・`fake-github.mjs`・`brw-entry.mjs`・`selftest-support.mjs`・`hook-fixtures.mjs`、`tests/real-env/common.mjs`・`prepare.mjs`。

## 実装方式の選択肢（情報のみ）
- **A: 既存を段階的に置き換える**: 新しい試験を先に足し、緑を保ったまま旧試験を消す（要件 7.1・7.2 と一致）。担当台帳が必須。工数は大きいが、途中の破損が少ない。
- **B: 新しい試験の一式を別の入口で作り、最後に切り替える**: 並走の期間は二重管理になるが、切り替えの単位が明確。
- **推奨の目安**: 要件 7 が追加先行・削除後行を求めているため A。

## 複雑さ・リスク
- 複雑さ: L。旧試験が約 2.7 万行で、担当の振り分けが 1 件ずつ要る。依存する 3 仕様（`brw-core-slim`・`brw-entry-unify`・`brw-repo-contained`）が未実装のため、先に進められる範囲が限られる。
- リスク: 時間予算（60 秒）の達成。時間の要因は、CLI を都度起動する `spawnSync("node", ...)`（約 245 箇所）、一時リポジトリの作成、`fresh-start-*` の待ち時間。

## Research Needed
1. 設計書の「旧試験の扱い」の節（design.md:268 以降）の本文を読み、旧試験ごとの担当を確定する。
2. 行数の食い違い（evals 704 行 対 761 行、オフライン約 20,800 行 対 21,986 行）。計測方法（README・support の扱い）を揃える。
3. 60 秒の予算: 系統ごとの実行時間の計測。
4. `prune-equivalence.mjs`・`prune-cli.mjs` の扱い（旧試験か、残す試験か）。
5. 評価の採点基準・状態ファイル依存の試験（`work-state`・`resume-record`）が CLI の出力だけで確かめられるか。
6. `real-env/cleanup.mjs` が検証専用ブランチの範囲に限っているか。
7. `claude plugin eval .` が手元で使えるか。
