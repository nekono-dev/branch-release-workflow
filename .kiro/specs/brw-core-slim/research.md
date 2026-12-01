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

---

# ギャップ分析（2026-12-01、`brw-prune` のマージ後の `main` を対象）

調査は読み取りだけで行った（`/kiro-validate-gap`）。情報の整理であり、実装の決定ではない。`pr-flow.mjs`・`publish.mjs` の内部は一部しか読んでおらず、該当する判定は「要確認」とする。

## 現状の要約
- **判定経路が二重**: (a) Claude のフック `agent-hooks.mjs` の `decideHook` → `judgeBash` → `evaluateAll`（`agent-hooks.mjs:689,655`、`operation-decision.mjs:370`）。(b) 旧経路 `brw.mjs` の `judgeCommand`（`:122`）・`autoApprovable`（`:280`）・自前の字句解析 `extractGitOps`／`splitCommand`（`:73,163`）。(c) `brw guard` は、作成・PR 系が `denyOfCommand`（`agent-hooks.mjs:678`）、commit・push が旧経路 `judgeCommand`（`brw.mjs:826-833`）。
- **サブコマンドは 14 個**（`brw.mjs:840-852`）: guard, hook, create, finish, resume, merge, pr-template, pr, check, setup, work, publish, pause, pr-merge。要件 4 で削除するのは hook・merge・pr-template・publish・pause（`pause` は `work` 配下へ）。`setup --migrate` は `setup-cli.mjs` に残る。
- **案内の形**: `guidance()`（`branch-gate.mjs:33-60`）は見出し・BRW 案内・次のコマンド・作業場所・本文で 4 行以上。**ALT_*** 定数は `operation-decision.mjs:31-59`（`ALT_MERGE:33` が `merge`、`prFlowAlternative:58` が `pr-template` を案内）。

## 要件ごとの充足

| 要件 | 状態 | 根拠 | 差分 |
|---|---|---|---|
| 1.1・1.2 直接 commit・push、素の git での作成の拒否 | 充足 | `lib.mjs:168-174`、`operation-decision.mjs:171,207-215` | 二重経路。案内の形は 3 に合わせる |
| 1.3〜1.6 `create`・`resume`・`pr`・片付け | 充足（1.5 は要確認） | `brw.mjs:425-505,638-714`、`pr-flow.mjs:21,121-169`、`cleanup.mjs:106` | — |
| 1.7・1.8 未導入で通す、対象未確定時の 1 件の案内 | 一部 | `brw.mjs:131-134`、`agent-hooks.mjs:644-650` | 形が統一されていない |
| 2.1〜2.3・2.7 判定器 1 つ・同じ結果・規則変更の同時反映 | 未・一部 | `brw.mjs:122-152,280-315` と `agent-hooks.mjs:655-672` が別々に判定 | 旧経路を消す |
| 2.4〜2.6 入力の取り出し・対象不確定・`autoApprove` | 一部 | `operation-policy.mjs:1143`、`brw.mjs:73,163` に字句解析が重複。`autoApprove` の規則が 2 箇所（`brw.mjs:280-315`、`agent-hooks.mjs:595`、`operation-decision.mjs:233,313`）。対象不確定は deny と ask に分かれる | 統合 |
| 3.1〜3.8 案内の形（1 行目の結論・2 行目の次のコマンド・3 行以内・1 件・日本語） | 未・一部 | `branch-gate.mjs:54-60`（コマンドは 3 行目）、`:38,50`（2 件の選択肢を許す）、`brw.mjs:367,813-832`（形が別）。出口が複数（`guidance()`、`responseOf`、`brw.mjs` の出力） | 整形を 1 か所に |
| 4.1・4.4 通常の流れ 5 コマンド・`work` 配下 | 一部 | `brw.mjs:13-17,840-852`。`publish`・`pause` が余分。`work pause` が無い。`plan`・`restrict` は要件に無い | 整理 |
| 4.2 補助の `guard`・`check`・`setup`・`pr-merge` | 充足 | `brw.mjs:809,782-802,845,851` | — |
| 4.3 `pr` 一本化・`pr --template` | 未 | `brw.mjs:759,841`（`pr-template`）。`pr-flow.mjs` に `--template` が無い | `pr-template` の内容を `pr` に統合 |
| 4.5 引数の必須・任意 | 未（要研究） | `brw.mjs:428-436,531,644`、`pr-flow.mjs:21` | 任意引数の理由が記録されていない |
| 4.6・4.7 削除するコマンド・終了コード 2 と代わりの 1 行 | 未 | `merge`（`brw.mjs:565-596`）、`hook`（`:331-353`）、`migrate`（`setup-cli.mjs`）。`brw.mjs:853` は一覧を出すだけ | 置換表が無い。旧 `hook` 登録の検出（`hook-install.mjs:38-40`）は残す必要がある |
| 5.1・5.2 認識する項目のみ・旧項目を 1 行で示す | 一部 | `lib.mjs`（`brw-prune` が `preview`・`deploy` を読み捨てて注意を出す形）、`brw.mjs:791-794` | 下の「要件間の食い違い」を参照 |
| 5.3 残す項目の一覧 | 充足 | `lib.mjs:88-136` | — |
| 5.4 値が不正なら 1 行 | 一部 | `lib.mjs:82`（複数行）、`brw.mjs:130`（ask） | 1 行にする |
| 5.6 旧パスだけなら書き込みを拒否 | 未 | `lib.mjs:10-11`。`judgeCommand` は区別しない | 拒否の経路が無い |
| 6.1〜6.4・6.6 `resume-record`・`tidy`・`work-remainder`・`cleanup`・`--carry` | 充足 | `resume-record.mjs:213`、`tidy.mjs:47`、`work-remainder.mjs:195`、`cleanup.mjs:49-106`、`carry.mjs:43` | — |
| 6.5 守る振る舞いに無い補助を削る | 未（要研究） | 対応表が無い | `publish-cli.mjs`・`work` 関連の要否 |
| 7.1〜7.4 非回帰・削除済みを呼ぶ試験・入口の境界・完了判定 | 要試験・未・一部 | `selftest.mjs:10,115,302-368`、`prune-equivalence.mjs`、`base-pr-observe.mjs`、`tests/pr-template.mjs`（13 件）が削除対象に依存 | 置換または記録。完了判定の定義が無い |

## 要件間の食い違い（要確認）
- **要件 5.1「旧項目を認識せず」と `brw-prune` の「読み捨てて注意を 1 行出す」**: `brw-prune`（実装済み）は、`preview`・`deploy` を `ignored` として読み捨てる。要件 5.2 は「1 行の注意」を求めるので、読み捨てと両立する可能性がある。どちらに寄せるかを要件の段階で確かめる必要がある。
- 3.8「日本語のみ」と、見出し `[branch-release-workflow]`・`[allow]/[deny]/[ask]/[block]` の英語の扱い。

## 制約・再利用できる部品
- 判定の核: `evaluateAll`、`classifyCommand`、`denyOfCommand`（`guard` は既に使う）。規則の部品: `judgeBranch`・`classifyBranch`・`autoApproveOf`・`validateConfig`。案内: `guidance()`（呼び出し元は少ない）。
- 補助モジュール（`resume-record`・`tidy`・`work-remainder`・`carry`・`cleanup`）は、残す対象と一致する。`BRW_RUN`（`brw-cmd.mjs:15`）は `brw-repo-contained` が環境変数で差し替える。
- `tests/real-env/` は別の手順で動くため、本仕様の範囲外。

## 複雑さ
- 判定器の 1 本化: L（2 系統の挙動差を同値にする試験が要る）。出力の形: M。コマンドの整理: M。宣言: S〜M。補助手順の整理: S。**全体: L**。

## Research Needed
1. 旧経路 `judgeCommand`・`autoApprovable` と `evaluateAll` の結果の差（ask の扱い・`autoApprove.commit`・字句解析の範囲）。期待値の出どころは `selftest.mjs:115-368`・`prune-equivalence.mjs:42-47`。
2. 5.1 と、`brw-prune` の読み捨て（`lib.mjs`）の整合。
3. `publish`・`work plan`・`work restrict`・`work pause` の必要性（`pr-flow.mjs:21,129-169`・`publish-cli.mjs` が内部で何を使うか）。
4. 3 行以内の案内に、拒否理由・次のコマンド・作業場所を収める方法（`tests/branch-gate.mjs:15-109` が現在の形を前提にしている）。
5. 4.5 の任意引数（`--carry`・`--branch-only`・`--base`・`--merged`・`--target`・`--failed`・`--all`・`--branches-only`）の理由づけ。
6. 旧パスだけの宣言で書き込みを拒否する場所（`judgeBash` と `judgeCommand` のどちらか。判定器の 1 本化の後は 1 か所）。
7. `guard` の出力と見出しを「英語を含めない」（3.8）の対象に入れるか。
8. 試験の書き換えの範囲（`selftest.mjs`・`prune-equivalence.mjs`・`base-pr-observe.mjs`・`tests/pr-template.mjs`・`tests/agent-hooks.mjs`・`tests/decision.mjs`・`integration-*.mjs`）のうち、どれを置き換え、どれを `brw-test-rebuild` に回すか。
9. `pr-flow.mjs` の残りと `publish.mjs` の呼び出し元の読了。
10. 完了判定（7.4）の基準。
