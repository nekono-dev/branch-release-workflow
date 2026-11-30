# 調査ログ: brw-core-slim

## 調査の範囲

- 対象は `brw-prune` 完了後のコード（`scripts/` の判定・CLI・補助手順）。削除済みの周辺機能は調査の対象外。
- 方法: 対象ファイルの読み取り（Read・Grep）。外部の調査（WebSearch）は行っていない（外部の依存は増やさない方針のため不要）。

## 発見 1: 判定の経路が 2 つあり、同じ判断を別々に持っている

- Claude Code のフックは `hooks/hooks.json` の通り `scripts/agent-hooks.mjs` を呼ぶ。判定は `agent-hooks.mjs` の `decideHook` → `judgeBash` → `operation-policy.mjs`（字句解析）→ `operation-decision.mjs`（規則）の経路。
- `brw guard`（Codex 向け）は `scripts/brw.mjs` の `guard()` で、(a) 作成・PR 作成だけは `agent-hooks.mjs` の `denyOfCommand` を使い、(b) それ以外の commit・push は `brw.mjs` の `judgeCommand` を使う。
- `brw.mjs` の `judgeCommand`・`pushTargets`・`autoApprovable`・`hook` は、冒頭コメントで「旧経路」と明記されている。現行のフック登録はこれを使わない。
- 結果として、`guard` の commit・push の判定は、作業の禁止（`work restrict`）や取り込みの規則を見ない。`tests/agent-hooks.mjs` は「`guard` は取り込み・fetch を拒否しない（従来どおり終了コード 0）」と固定している（sync-base-branch 5.2 の意図的な分離）。このため、Claude のフックと Codex の `guard` で判定が食い違う。
- 案内文の生成も 3 系統ある: `operation-decision.mjs` の `ALT_*` 定数、`branch-gate.mjs` の `guidance()`、`agent-hooks.mjs` の文字列。

## 発見 2: コマンドの表面

`brw.mjs` のディスパッチ表（`prune` 後の想定を含む）:

- 現在の最上位: `guard` `hook` `create` `finish` `resume` `merge` `pr-template` `pr` `check` `setup` `work` `publish` `pause` `pr-merge`（`url`・`gen-workflow`・`cleanup`・`wrangler-config`・`render-wrangler` は `brw-prune` で削除される）。計 14 件。
- サブコマンドの下位: `work start|resume|restrict|ready|plan`、`publish`（計画 ID の `--plan`、利用者の端末の `--confirmed`）。
- `publish` の `--confirmed` は、通常の承認を経ない書き込みを利用者の対話端末からだけ受け付ける仕組みで、承認の意味を持つ（利用者の判断 U1 に関係）。

## 発見 3: 補助手順の所在

- `resume-record.mjs`: 片付けの後の再開の記録（`brw-pr-handoff` の要件 7）。
- `carry.mjs`: 未コミットの変更を新しい worktree へ移す（`create --carry`、`brw-branch-gate` の要件 1）。
- `tidy.mjs`: 作業外の変更を別コミットにする（`brw-pr-handoff` の要件 2）。`previewTidy` は名前にプレビューを含むが、プレビュー URL の機能ではない（brw-prune の要件 4.4 で残すと決めている）。
- `work-remainder.mjs`: 応答終了時の未 commit・未 push の確認（`brw-enforcement` の要件 2）。
- `cleanup.mjs`: 公開後と取り込み後の片付けの共通処理（`finish` と `pr` が使う）。

## 発見 4: 宣言の旧パス

- `lib.mjs` の `LEGACY_CONFIG_REL = ".claude/branch-release-workflow.json"`。旧パスだけの宣言がある既存リポジトリは、`setup --migrate` で新しいパスへ移される。
- 旧パスの宣言を認識しないと、そのリポジトリは「宣言が無い（運用の対象外）」として扱われ、保護が黙って外れる。このため移行の扱いは利用者の判断（U2）とした。

## 合成（設計へ反映した判断）

- 判定の規則は `operation-policy.mjs`（取り出し）と `operation-decision.mjs`（規則）の 2 つに残し、この 2 つを唯一の判定経路にする（`decide.mjs` が束ねる）。旧経路 `brw.mjs judgeCommand` は削除する。
- 案内の書式は 1 つの関数（`guidance.mjs`）に集める。各判定は「結論・コマンド・補足」を渡すだけにする。
- 補助手順は 4 つとも、守る振る舞いに対応づけられたため残す（設計の表で根拠を示す）。
- 新しい依存は増やさない（Node 標準ライブラリのみ）。
