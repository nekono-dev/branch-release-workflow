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
