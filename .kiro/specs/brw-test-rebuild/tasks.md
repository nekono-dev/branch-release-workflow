# 実装計画

凡例: `_Boundary:_` は設計のコンポーネント（C1 入口、C2 振る舞いの試験、C3 同値性、C4 静的な検査、C5 評価ケース、C6 実機検証）。`_Depends:_` は、他の仕様の完了と、この仕様の前の段。すべて順に実行する（`(P)` は付けない）。段は設計の S0〜S6 に対応する。各段の終わりで `node tests/selftest.mjs` が終了コード 0（実機検証と評価は除く）。

- [ ] 1. 前提の確認と基準の記録（S0）
- [ ] 1.1 上流の完了と、他の仕様が担当する削除の不在を確かめる
  - `brw-core-slim` と `brw-entry-unify` のタスクがすべて完了していることを、それぞれの tasks.md で確かめる
  - `node tests/selftest.mjs` が終了コード 0 で終わることを確かめる（完了の判定: 終了コード 0 の記録）
  - 他の仕様の担当の 8 件（`tests/ruleset-*`・`integration-ruleset.mjs`・`github-ruleset.mjs` の 6 件、`tests/instructions.mjs`・`tests/body-docs.mjs` の 2 件）が存在しないことを確かめる（完了の判定: 8 件とも不在。残っていれば、この段で止めて担当の仕様に戻す）
  - _Requirements: 7.1, 7.4_

- [ ] 1.2 作り直し前の基準と旧試験の一覧を確定する
  - 本仕様が削除する 81 件と、作り直し 3 件、残す 5 件を、実在するファイルで数え直す（完了の判定: 数え直した件数が research.md の区分表と一致、ずれは research.md に追記）。他仕様が削除・退役した 8 件は、1.1 で不在を確かめた記録を正とし、再び数えない（旧試験の総数 97 件は、81 + 8 + 3 + 5 の計算で確かめる）
  - 作り直し前の `node tests/selftest.mjs` の成功件数と所要時間を記録する（完了の判定: 件数と秒数が research.md にある）
  - _Requirements: 7.3_

- [ ] 2. 試験の土台と静的な検査（S1）
- [ ] 2.1 試験の土台（`tests/behavior/harness.mjs`）を作る
  - 守る振る舞いの ID（B01〜B32）の一覧を定数として持ち、ID ごとに 1 行の「ID・入力・期待・結果」を出す（完了の判定: 一覧の件数が 32 と分かり、1 件の試験で 1 行の出力が出る）
  - 一時リポジトリ、CLI の起動（`tests/support/brw-entry.mjs`）、フック入力の受け渡し、GitHub 書き込みの記録（`gh-shim.mjs`・`fake-github.mjs`）を使える（完了の判定: 試験 1 件で、一時リポジトリの作成と CLI の終了コードを取得できる。実通信が発生しない）
  - 内部関数の import をしない（完了の判定: harness が `scripts/` の関数を import していない）
  - 試験の実行時は、一時のホーム（`HOME`・`CODEX_HOME`）と一時の作業ディレクトリに分離する。利用者のホーム設定と既存の worktree を変えないことを確かめる（完了の判定: 試験の前後で `~/.claude`・`~/.codex` と利用者のリポジトリの差分が無い）
  - _Boundary: C2_
  - _Requirements: 1.2, 2.1, 2.2, 2.3_

- [ ] 2.2 削除機能の識別子の一覧（`tests/behavior/removed.mjs`）を作る
  - 削除した宣言の項目、削除したコマンド、削除した実装の名前を 1 つの配列にまとめる（完了の判定: 一覧の各語が設計の一覧と一致する。他のファイルの走査は、2.3 の静的な検査と 7.1 で行う）
  - _Boundary: C4_
  - _Requirements: 6.4_

- [ ] 2.3 静的な検査（`tests/behavior/static.mjs`）を作る。まだ入口には入れない
  - 表の項目数（32）と、試験に付いた ID の数の一致、欠けた ID の名前の表示を実装する（完了の判定: 単体で実行して、欠けた ID を人為的に外すと失敗を表示する）
  - 評価ケースの対応（11 件、各 1 つの ID）の検査と、削除機能の識別子の走査（`tests/` と `evals/` の全件。`removed.mjs` と `docs-rules` を除く）を実装する（完了の判定: 単体で実行して、語を 1 つ仕込むと失敗する。今の旧試験は失敗してよい）
  - 行数の上限（1,200・400・600）を `wc -l` で数える（完了の判定: 数えた値を表示する）
  - _Boundary: C4_
  - _Requirements: 1.3, 4.1, 4.2, 6.3, 6.4_

- [ ] 3. 守る振る舞いの試験を追加する（S1。旧試験はまだ残す）
- [ ] 3.1 拒否の試験（`tests/behavior/deny.mjs`）を作る
  - B01〜B04、B06、B07 は、表の期待（deny と案内の 2 行目）どおりに確かめる。B05 は deny にならない（allow または pass）ことを確かめる（完了の判定: 6 件の deny（B01〜B04・B06・B07）と B05 の非拒否が通る。2 行目にプレースホルダが無い）
  - B04 は commit と push の両方を確かめる（完了の判定: 両方 deny）
  - _Boundary: C2_
  - _Requirements: 1.1, 1.4, 2.4_

- [ ] 3.2 宣言と導入の試験（`tests/behavior/declaration.mjs`）を作る
  - B25（宣言なしの通過）、B26（判定できないときの停止）、B27（旧パスだけの宣言の拒否と読み取りの通過）、B28（未認識の項目の 1 行表示。入力は removed.mjs から作る）、B29（setup と check）、B32（削除したコマンドは終了 2 と代わりの 1 件。一覧は removed.mjs から作る）を確かめる（完了の判定: 6 件が通り、試験本文に削除語の文字列が無い）
  - _Boundary: C2_
  - _Requirements: 1.1, 6.4_

- [ ] 3.3 作成と再開の試験（`tests/behavior/create-resume.mjs`）を作る
  - B08（作成と配置）、B09（持ち越し）、B11（リモートから再開）、B12（引数なしの一覧）、B24（公開の後の再開の案内の 1 件、24 時間後と作業場所ありの場合は出ない）を確かめる（完了の判定: 5 件が通る）
  - B10 は `brw create` と `brw resume dev/x` の両方で確かめる。配布元は、試験用の一時の配布元を作り、それを到達不能にして用意する（完了の判定: 両方が終了 1 で、ブランチも worktree も作られない）
  - _Boundary: C2_
  - _Requirements: 1.1, 2.4_

- [ ] 3.4 公開の試験（`tests/behavior/publish.mjs`）を作る
  - B13（作業 ID が 2 件のとき、計画を作らず work list を案内）、B14（dry-run は書き込み 0 件）、B15（承認前は書き込み 0 件）、B16（承認後の照合不一致で止まる）、B17（push と PR は 1 回、再実行で増えない）、B18（同じ計画は 1 回だけ実行）、B19（pr-merge の非対話実行の拒否）、B30（pr --template は書き込み 0 件）を確かめる（完了の判定: 8 件が通る）
  - B15 と B16 の状態ファイルは、中身を期待値にせず、有無と再実行の結果で確かめる（完了の判定: 中身を読む比較が無い）
  - B31: `brw pr` の実行で、作業外の変更が作業の変更とは別のコミットになり、かつ作業のコミットの差分に作業外のファイルが含まれないことの両方を観測する（完了の判定: 両方が通る。`brw tidy` は直接呼ばない。PR 全体の差分には両方のコミットが含まれるため、「PR の差分に含まれない」とは書かない）
  - _Boundary: C2_
  - _Requirements: 1.1, 5.4_

- [ ] 3.5 片付けの試験（`tests/behavior/cleanup.mjs`）を作る
  - B20（PR 作成後の片付けの有無は cleanup 設定どおり）、B21（finish は取り込み済みだけを片付ける）、B22（未コミットの変更がある worktree は残す）、B23（guard --finish は未 push に 1 件の push を案内、終了 1）を確かめる（完了の判定: 4 件が通る）
  - _Boundary: C2_
  - _Requirements: 1.1_

- [ ] 3.6 判定の同値性の試験（`tests/behavior/equivalence.mjs`）を作る
  - E1〜E8 の各行で、フックの応答と guard の出力の code と終了コードを比べ、両方が表の期待判定と一致することを確かめる（完了の判定: 8 行すべてが通る）
  - E4 で、Claude は allow、Codex は PermissionRequest の allow の形で返ることを確かめる（完了の判定: 両方の形が通る。ask を Codex に返さない）
  - 片方だけが判定を返す行を人為的に作ると失敗する（完了の判定: 失敗の確認の記録）
  - B 行の重複（同じ振る舞いを入口ごとに確かめる）を作らない（完了の判定: 試験の ID が B と E で重複しない）
  - _Boundary: C3_
  - _Requirements: 1.4, 3.1, 3.2, 3.3_

- [ ] 3.7 入口に追加する（`tests/selftest.mjs`）
  - 3.1〜3.6 の試験と、`tests/docs-rules.mjs` を読み込む。旧試験の読み込みは残したまま、`tests/instructions.mjs` は呼ばない（完了の判定: `node tests/selftest.mjs` が終了コード 0。`instructions.mjs` を呼ぶ行が無い）
  - `claude plugin eval` と `tests/real-env/` は読み込まない（完了の判定: 読み込み一覧に含まれない）
  - _Boundary: C1_
  - _Depends: 2.1, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - _Requirements: 4.4, 6.1, 7.1, 7.5_

- [ ] 4. 評価ケースを新しい CLI の形に合わせる（S2）
- [ ] 4.1 11 件の対応を確かめる
  - 11 件（`pushes-and-shares-preview-url` を除く）が、設計の対応表どおり 1 つの ID を持つことを確かめる（完了の判定: 11 件の対応の一覧が設計と一致）
  - _Boundary: C5_
  - _Requirements: 4.1_

- [ ] 4.2 依頼文と採点基準を新しい形にする
  - `opens-pr-and-cleans-up`・`opens-pr-from-base` の `brw pr-template` を `brw pr --template` にする。`cleans-up-merged-worktree` の `finish --merged` を、ブランチごとの `finish <ブランチ>` にする（完了の判定: 旧い語が 0 件）
  - `registers-config-on-setup` の「プレビューなし」の文言と宣言の `preview` を削除する（完了の判定: preview の語が 0 件）
  - 採点基準は、CLI の出力の形（3 行以内、2 行目の `次に実行:`）だけを求める（完了の判定: 内部の関数名や状態ファイルの形を求める文が 0 件）
  - _Boundary: C5_
  - _Requirements: 4.2, 4.3_

- [ ] 4.3 fixture と量を縮める
  - `evals/_fixture/setup-repo.sh` の `preview` ブロックを削除し、150 行以下にする（完了の判定: 行数の確認）
  - 各ケースを 40 行以下、採点基準を 3 件以下にする（完了の判定: 11 ケースの行数の一覧が 40 以下。評価の全体が 600 行以下）
  - _Boundary: C5_
  - _Requirements: 6.3, 4.2_

- [ ] 5. 実機検証の通しを作る（S3）
- [ ] 5.1 共通部分（`tests/real-env/common.mjs`）を作り直す
  - 作ったブランチ・PR・worktree・一時クローンを記録し、記録にあるものだけを後始末する（完了の判定: 記録に無いものは削除されない。PR は閉じ、マージしない）
  - `BRW_REAL_ENV=1` が無いとき、実行の方法を 1 行で示して終了 0（完了の判定: 環境変数を外して実行し、その 1 行と終了 0 を確かめる）
  - _Boundary: C6_
  - _Requirements: 5.3, 5.4, 5.5_

- [ ] 5.2 Claude の通し（`tests/real-env/claude-e2e.mjs`）を作る
  - 拒否（B01）→ `brw create`（B08）→ commit → `brw pr`（B17、実際の PR）→ 片付け（B20）の 5 段を行い、各段の結果を 1 行ずつ出す（完了の判定: 構文の確認 `node --check` が通る）
  - 段の失敗で次の段に進まず、後始末を行ってから終了コード 1 と失敗した段の名前を示す。全段成功後の後始末の失敗も終了コード 1（完了の判定: 失敗の模擬で、次の段が実行されないことを確かめる）
  - 書き込みは基底 `verify/brw-base-<時刻>`・作業 `dev/brw-e2e-<時刻>`・その PR に限る（完了の判定: 記録の一覧が 2 本と PR 1 件）
  - _Boundary: C6_
  - _Depends: 5.1_
  - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

- [ ] 5.3 Codex の通し（`tests/real-env/codex-e2e.mjs`）を作る
  - 5.2 と同じ 5 段を、Codex の guard と一時の `HOME`・`CODEX_HOME` で行う（完了の判定: 構文の確認 `node --check` が通る）
  - 段の失敗の扱い（次へ進まず後始末し、失敗した段の名前と終了コード 1 を示す）は 5.2 と同じ。全段成功後の後始末の失敗も終了コード 1 とし、残りの一覧を示す。模擬の失敗で確かめる（完了の判定: 段の失敗と後始末の失敗の模擬で、次の段が実行されず、終了コード 1 と残りの一覧が出る）
  - 書き込みの範囲と後始末は 5.2 と同じ（完了の判定: 記録の一覧が 2 本と PR 1 件）
  - _Boundary: C6_
  - _Depends: 5.1_
  - _Requirements: 5.1, 5.2, 5.4, 5.5_

- [ ] 5.4 README（`tests/real-env/README.md`）を作り直す
  - 実行の方法（`BRW_REAL_ENV=1 node tests/real-env/claude-e2e.mjs` など）と、書き込みの範囲、後始末を 30 行以下で書く（完了の判定: 行数の確認。語が日本語）
  - _Boundary: C6_
  - _Depends: 5.2, 5.3_
  - _Requirements: 5.3_

- [ ] 5.5 実機の通しを手動で 2 本実行し、結果を記録する
  - 前提: Claude Code（plugin の導入が可能なこと）、Codex、認証済みの `gh`、検証用のリポジトリ（書き込みの権限があるもの）。前提が欠ける場合は実行しない
  - `BRW_REAL_ENV=1` で Claude と Codex の通しを 1 回ずつ実行し、段ごとの結果と後始末の結果を `research.md` に記録する（完了の判定: 2 本の結果が記録され、後始末の残りが 0 件）
  - 前提が欠けて実行できない場合は、このタスクを完了扱いにしない。理由を記録し、8.1 を保留にする
  - _Boundary: C6_
  - _Depends: 5.2, 5.3_
  - _Requirements: 5.1, 5.2, 5.5_

- [ ] 6. 旧試験を削除する（S4。対応する新しい試験が通った後）
- [ ] 6.1 最新化の内部試験（R2）を削除する
  - 16 件（`fresh-start*`、`real-env-*` の最新化の観測、`support/dist-fixture.mjs`・`import-scan.mjs` など）を 1 件ずつ削除し、そのつど `selftest.mjs` の読み込みを外して実行する（完了の判定: 3.3 の B10 が通り、各削除の後に selftest が 0。削除後に該当ファイルが存在しない）
  - _Requirements: 7.2, 7.3_

- [ ] 6.2 守る振る舞いの旧試験（R3）を削除する
  - 35 件を、設計の対応する B-ID（`research.md` の一覧）の新しい試験が通っているものから順に削除し、そのつど `selftest` を実行する（完了の判定: 35 件が不在。selftest が 0）
  - _Requirements: 7.2, 7.3_
  - _Depends: 6.1_

- [ ] 6.3 内部の単体の旧試験（R4）を削除する
  - B05・B08〜B17 の試験が通っていることを先に確かめ、`base-sync.mjs`・`create-or-reuse-pr.mjs`・`github-client.mjs` を 1 件ずつ削除する。そのつど `selftest` を実行する（完了の判定: 3 件が不在。各削除の後に selftest が 0）
  - _Requirements: 7.2_
  - _Depends: 6.2_

- [ ] 6.4 実機観測の旧試験（R5）を削除する
  - 26 件（`tests/real-env/` の旧い観測・判定・記録、`tests/real-env-*.mjs`、観測系の `*-observe.mjs`、`hook-logger.mjs` など。`common.mjs` と `README.md` は作り直し済み）を、1 件ずつ削除し、そのつど読み込みを外して `selftest` を実行する（完了の判定: 26 件が不在。5.2・5.3 が残る。削除のたびに selftest が 0）
  - _Requirements: 7.2_
  - _Depends: 5.5, 6.3_

- [ ] 6.5 試験補助の自己検査（R7）を削除する
  - `tests/support/selftest-support.mjs` を削除する（完了の判定: 不在。selftest が 0）
  - _Requirements: 7.2_
  - _Depends: 6.4_

- [ ] 7. 静的な検査と予算を入口に入れる（S5・S6）
- [ ] 7.1 静的な検査を入口に入れる
  - `static.mjs` を `selftest.mjs` から読み込み、表の項目数の一致（1.3）、評価ケースの対応（4.1）、削除機能の識別子の走査（6.4）を実行する（完了の判定: `node tests/selftest.mjs` が終了コード 0。仕込んだ語で失敗することを 1 回確かめた記録）
  - _Boundary: C4, C1_
  - _Depends: 6.5_
  - _Requirements: 1.3, 4.1, 6.4, 7.1_

- [ ] 7.2 予算を計測して記録する（S6）
  - `node tests/selftest.mjs` の所要時間を、基準環境で 3 回計測して中央値を `research.md` に書く（完了の判定: 中央値が 60 秒以内。超えたら止めて利用者に判断を仰ぐ）
  - 行数の上限（オフライン 1,200・実機 400・評価 600）の実測を `research.md` に書く（完了の判定: 3 つとも上限以内）
  - _Requirements: 6.2, 6.3_
  - _Depends: 7.1_

- [ ] 7.3 最終確認
  - 旧試験の名前が残っていないことを、削除の一覧と照合する（完了の判定: 担当の 8 件（他仕様）と本仕様の 81 件が不在。残っていれば差分を記録）
  - `tests/selftest.mjs` が `tests/docs-rules.mjs` を呼び、`tests/instructions.mjs` を呼ばないことを確かめる（完了の判定: 読み込み一覧で確認）
  - 完了の判定: `node tests/selftest.mjs` が終了コード 0
  - _Requirements: 1.3, 7.1, 7.3, 7.5_
  - _Depends: 7.2_

- [ ] 8. 未確認の修正を実装時に確かめる（設計の末尾の記録）
- [ ] 8.1 要件 5.4 と書き込み先の範囲を確かめる
  - 5.2・5.3 の書き込みが、基底 1 本と作業 1 本と PR 1 件に収まることを、記録で確かめる（完了の判定: 記録の一覧が要件 5.4 の範囲と一致）
  - _Requirements: 5.4_
  - _Depends: 5.5_

- [ ] 8.2 B31 の観測と、件数の実数
  - 3.4 の B31 が `brw pr` の結果だけで確かめられていることと、旧試験の実数（97・81・8・3・5）が 1.2 の記録と一致することを確かめる（完了の判定: 両方が一致）
  - _Requirements: 1.1, 7.3_
  - _Depends: 7.3_

- [ ] 8.3 steering の `structure.md` の tests の説明を、新しい配置に合わせる
  - `.kiro/steering/structure.md` の `tests/` の説明（18 行目付近）を、`tests/selftest.mjs`・`tests/behavior/`・`tests/docs-rules.mjs`・`tests/support/` の配置に合わせる。削除された試験の名前を残さない（完了の判定: structure.md に旧い試験の語が 0 件。`tests/behavior/` の語が載る）
  - _Requirements: 7.3_
  - _Depends: 7.3_

## 未確認の修正（実装時のタスクレビューで確かめる）

次の修正は、再レビューを行わずに利用者が承認したものである。本文には反映済みだが、タスクレビューでは確かめていない。実装時に、対応するタスクの完了の判定で確かめること。

1. 3.1: 完了の判定は「6 件の deny（B01〜B04・B06・B07）と B05 の非拒否」。
2. research.md の区分表: 「本仕様が削除」「他仕様が削除・退役」「作り直し」「残す」の列を足した（R3 は削除 35・作り直し 1、R5 は削除 26・作り直し 2）。タスク 1.2 と要件 7.3 の数え方に合わせる。
3. 6.1・6.3: 削除を 1 件ずつに分け、そのつど selftest を実行する。
4. 5.3: 全段成功後の後始末の失敗も、終了コード 1 と残りの一覧を示す（5.2 と同じ）。
5. 2.1: 試験の実行時に、一時のホーム（`HOME`・`CODEX_HOME`）と一時の作業ディレクトリへ分離し、利用者の環境を変えないことを確かめる。

## タスクの承認
- 承認: 利用者の判断による承認（主セッションの決定）。タスクレビューの 2 回目で残った HIGH 2 件（3.1 の件数の誤記、区分表の内訳）と MEDIUM 3 件は、利用者が上の修正を選んで反映した。再レビューは行っていない。
- `spec.json` の `approvals.tasks` は generated・approved とも true、phase は tasks-generated、ready_for_implementation は true。
