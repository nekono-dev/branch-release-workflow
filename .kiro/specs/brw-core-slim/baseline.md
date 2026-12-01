# 基準の記録（brw-core-slim 1.1・1.2）

記録日: 2026-12-01。対象: `brw-prune` のマージ後の `main` を取り込んだ `dev/simplify-discovery-roadmap`（`brw-core-slim` の変更前）。

## 自己テスト
- `node tests/selftest.mjs`: 終了コード 0、成功 3531 件、失敗 0 件（`すべて成功`）。失敗している試験は無い。

## 代表入力の判定の表（1.1。11.1 で同じ入力と比べる）
一時リポジトリ（宣言あり・登録済み、remote あり）で、フックの `PreToolUse`（Claude）と `brw guard` の両方を実行した結果。再実行の手順: `node ~/.cache/cc-sdd-bootstrap-scratch/baseline-table.mjs`（作業用のスクリプトで、リポジトリには入れない）。

| 状態 | 入力 | フック（Claude PreToolUse） | guard |
|---|---|---|---|
| 保護ブランチ main で commit | `git commit -m x` | deny | exit 1（[deny] 'main' は保護ブランチです。作業ブランチ（dev/*）で作業してください。） |
| 保護ブランチ main で push | `git push origin main` | deny | exit 1（[deny] 'main' は保護ブランチです。作業ブランチ（dev/*）で作業してください。） |
| 作業ブランチで push（autoApprove.push あり） | `git push origin dev/a` | pass（応答なし） | exit 0（[allow] ） |
| 作業ブランチで push（autoApprove なし） | `git push origin dev/a` | pass（応答なし） | exit 0（[allow] ） |
| 作業ブランチで commit | `git commit -m x` | allow | exit 0（[allow] ） |
| 素の git switch -c（名前が規則に合う） | `git switch -c dev/new` | allow | exit 1（[deny] [branch-release-workflow] この環境（codex）では操作を書き換えられないため、置き換えず拒否します） |
| 素の git checkout -b（名前が規則に合わない） | `git checkout -b Feature_X` | deny | exit 1（[deny] [branch-release-workflow] ブランチ名 'Feature_X' は作業ブランチの命名規則に合わないため） |
| 宣言の無いリポジトリで commit | `git commit -m x` | pass（応答なし） | exit 0（[allow] ） |
| 旧パスだけの宣言で main に commit | `git commit -m x` | deny | exit 1（[deny] 'main' は保護ブランチです。作業ブランチ（dev/*）で作業してください。） |
| 作業ブランチで git pull --rebase origin main | `git pull --rebase origin main` | deny | exit 0（[allow] ） |
| 作業ブランチで git push origin HEAD:main | `git push origin HEAD:main` | deny | exit 1（[deny] 'main' は保護ブランチです。作業ブランチ（dev/*）で作業してください。） |

### 読み取り
- 11.1 で差として許されるのは 2 種類だけ: (1) U3 の `guard` の取り込み判定（`git pull --rebase origin main` は、フックは deny・`guard` は allow で食い違う。完了後は `guard` も deny）、(2) 旧い形の削除（素の `git switch -c` はフックが `allow`＝書き換えで `brw create` へ置き換える。完了後は deny で `brw create` を案内する。旧パスだけの宣言は、今は読まれて main の拒否が働くが、完了後は書き込み全般を拒否する）。
- 作業ブランチの `git push` は、この一時リポジトリ（GitHub の送り先ではない）では `autoApprove` の有無によらず pass になる。確認省略の差は GitHub の送り先で現れるため、試験（`tests/agent-hooks.mjs` ほか）の側で見る。

## 守る振る舞いと検証の対応（1.2）

| 守る振る舞い | 代表の試験（既存） |
|---|---|
| 保護ブランチへの直接の commit・push の拒否 | `tests/enforcement.mjs`、`tests/selftest.mjs` の branch-guard の節、`tests/decision.mjs`、`tests/agent-hooks.mjs` |
| 素のブランチ作成の扱い・作成 | `tests/branch-gate.mjs`、`tests/branch-ops.mjs`、`tests/integration-*.mjs` |
| 再開 | `tests/resume-record.mjs`、`tests/resume-list.mjs`、`tests/integration-resume.mjs` |
| 公開（PR・push） | `tests/pr-flow.mjs`、`tests/publish-*.mjs`、`tests/base-pr.mjs`、`tests/create-or-reuse-pr.mjs`、`tests/integration-base-pr.mjs` |
| 片付け | `tests/cleanup.mjs`、`tests/work-remainder.mjs`、`tests/carry.mjs` |
| 宣言の無いリポジトリの通過 | `tests/agent-hooks.mjs`、`tests/enforcement.mjs`（宣言なしの行） |
