# 実装計画

凡例: `(P)` は並行して実行できるタスク（ファイルが重ならず、依存もない）。`_Boundary:_` は設計のコンポーネント名（C1 宣言の読み込み、C2 CLI の入口、C3 導入、C4 GitHub の土台、C5 案内文、C6 周辺モジュール、C7 試験、C8 実環境の観測、C9 評価、C10 資料・メタデータ）。

- [ ] 1. 削除の前の基準を記録する
- [x] 1.1 削除前の全体の状態と、残す振る舞いの試験を記録する
  - `node tests/selftest.mjs` を実行し、終了コード 0 を記録する（完了の判定: 記録が残り、削除の前の基準が分かる）
  - 残す振る舞い（拒否・作成・公開・片付け・再開・導入・`--branches-only`）を検証する試験の項目を一覧にする（完了の判定: 一覧に各振る舞いの試験が 1 件以上ある）
  - _Requirements: 1.1, 6.1, 6.2, 6.4, 6.5, 6.6, 6.7, 7.1, 7.5_

- [x] 1.2 (P) 子プロセスの環境の非回帰の根拠を記録する
  - `git grep` で、`BRW_` で始まる変数を読む `gh` の呼び出しが無いことを確かめ、結果を記録する（完了の判定: 該当 0 件の確認結果が残る）
  - _Boundary: C4 GitHub の土台_
  - _Requirements: 6.3_

- [ ] 2. 核の切り離しを行う（周辺モジュールを消す前に、核の import を外す）
- [x] 2.1 宣言の読み込みから preview・deploy を外し、読み捨てを加える
  - 検証と既定値から `preview`・`deploy` を外し、正規化の展開より前に除く（完了の判定: `preview`・`deploy` を含む宣言で検証が空配列を返し、結果に両項目が残らない）
  - `loadConfig` が、生の宣言にあった `preview`・`deploy` の項目名を `ignored` として返す（完了の判定: 含む宣言で `["preview", "deploy"]` の一部を返し、含まない宣言で空配列）
  - 配備・プレビューだけが使う補助関数と import（`parseJsonc`・変数の解決・URL の補助・`validateDeploy` など）を外す。`aliasOf` は残す（完了の判定: `lib.mjs` に削除対象の関数が無く、`aliasOf` が残る）
  - _Boundary: C1 宣言の読み込み_
  - _Depends: 1.1_
  - _Requirements: 1.2, 2.1, 5.1, 5.2, 5.3, 5.4_

- [x] 2.2 CLI から周辺のサブコマンドと分岐を外し、読み捨ての注意を加える
  - ディスパッチ表から `url`・`gen-workflow`・`cleanup`・`wrangler-config`・`render-wrangler` を外し、それぞれの関数を削除する（完了の判定: これらを実行すると終了コード 2 になる）
  - `create` の push 後のプレビュー URL の 2 行を削除する。`resume` は取得経路の 724–725 行の 2 行だけを削除する（完了の判定: 作成と再開の出力にプレビューの語が無い）
  - `check` から配備・provider の検査と `--ruleset` を外し、注意文の「wrangler deploy か preview か」を書き換える（完了の判定: `check` の出力に配備・provider の検査が無く、使い方は `check [--branches-only]`）
  - `check` に読み捨ての注意を 1 行加える。項目がある時だけ、項目名を `、` で連ねて `warn` で出す。終了コードは `configFailed ? 1 : 0`（完了の判定: 読み捨て項目がある宣言で注意が出て終了コードは変わらない）
  - `brw.mjs` の import から `deliveryOf`・providers・deploy を外す。冒頭コメントの `url`・`check [--ruleset]`・`setup [--ruleset on|off]`・`cleanup`・`gen-workflow`・`wrangler-config`・`render-wrangler` の行を削除または書き換える。`runStateCheck` の呼び出しを `(cwd, deps)` の形に直す（完了の判定: `brw.mjs` を読み込んでも削除済みのモジュールを参照せず、冒頭コメントに削除したサブコマンドが無い）
  - _Boundary: C2 CLI の入口_
  - _Depends: 2.1, 2.3_
  - _Requirements: 1.1, 1.3, 1.4, 1.5, 2.2, 2.3, 3.3, 5.3, 5.4_

- [x] 2.3 導入（setup）をフックと移行だけにする
  - `setup` の `--ruleset` の解析を外す。使い方の表示を `brw setup` と `brw setup --migrate` に更新する（完了の判定: `brw setup --ruleset on` が終了コード 2）
  - `runSetup` を、フックの導入と移行だけにする。`runStateCheck` を `(cwd, deps)` の形にし、リポジトリ外は 2、内は 0 を返す。`brw.mjs` の呼び出し元は 2.2 で直す（完了の判定: `setup` が GitHub へ通信せず、`runStateCheck` の戻り値が契約どおり）
  - Ruleset の関数（対象の決定・採否・適用・検査・作業経路）、認証の定数、`norm` の不要な依存（`stdinIsTTY`・`ask`・`env`・`makeSession`）を削除する（完了の判定: `setup-cli.mjs` に Ruleset の語が無い）
  - _Boundary: C3 導入_
  - _Depends: 1.1_
  - _Requirements: 3.2, 3.4, 3.5, 6.6_

- [x] 2.4 (P) GitHub の土台から Ruleset の読み書きを外す
  - Ruleset の一覧・詳細・実効ルール・作成・squash 設定の読み取りと、それを支える内部の定数・関数を削除する。`dispatch` の `branchRules`・`rulesetCreate` の許可を削除する。`okBranch`・`strOrNull` は他で使われなければ削除する（完了の判定: PR の取得・作成・マージの試験が変更なしで通る）
  - _Boundary: C4 GitHub の土台_
  - _Depends: 1.2, 1.1_
  - _Requirements: 3.1, 6.3_

- [x] 2.5 子プロセスの環境から BRW の認証変数を外す規則に替える（承認済み）
  - `ghEnv` の除外を、名前の列挙（`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN`）から、`BRW_` で始まる変数をすべて外す規則に替える（完了の判定: 名前の列挙が消え、`BRW_` の変数は外れ、`GH_`・`PATH` などは残る）
  - `tests/github-client.mjs` の `ghEnv` の試験に、上の規則の確認を加える（完了の判定: この試験が通り、`BRW_` の変数が外れ、`GH_`・`PATH` が残る）。`tests/setup-cli.mjs` の入力名の変更は 3.3 で行う
  - _Boundary: C4 GitHub の土台_
  - _Depends: 2.4_
  - _Requirements: 3.5, 6.3, 7.2_

- [x] 2.6 (P) フックの案内から Ruleset に言及する 1 文を外す
  - `hook-diagnose.mjs` の `outside-hooks` の文から「GitHub 上の分岐元への反映は Ruleset で止まります。」だけを削除する。残りの文は変えない（完了の判定: 案内の文に Ruleset の語が無く、他の文は同じ）
  - _Boundary: C5 案内文_
  - _Requirements: 3.1, 6.1_

- [ ] 3. 試験・評価・real-env の観測を整理する（削除するモジュールを参照しない状態にする）
- [x] 3.1 selftest の取り込み・走査・呼び出し・区切りを整理する
  - 取り込みのうち、削除対象（preview・deploy・providers・cloudflare・Ruleset 系）を外し、`deliveryOf`・`resolveVars` も外す。走査から `scripts/providers` を外す（完了の判定: selftest が削除対象のモジュールを import しない）
  - preview・deploy の節と、Ruleset の節と呼び出しを削除する。核の試験（389–398 行の `undeclaredCiBranches`・workflow・glob）と、666–667 行のフックの試験は残す（完了の判定: 残る試験の区切りに preview・deploy・Ruleset の語が無く、フックと workflow の試験が残る）
  - `check --branches-only` の試験は、preview を含まない宣言で作り直して残す。宣言のフィクスチャの `preview` を外す（完了の判定: `--branches-only` の試験が通る）
  - _Boundary: C7 試験_
  - _Depends: 2.1, 2.2, 2.3, 2.4_
  - _Requirements: 4.1, 6.7, 7.1, 7.5_

- [x] 3.2 (P) 削除する機能の試験ファイルを削除する
  - `tests/ruleset-apply.mjs`・`tests/ruleset-choice.mjs`・`tests/ruleset-inspect.mjs`・`tests/ruleset-preflight.mjs`・`tests/integration-ruleset.mjs`・`tests/github-ruleset.mjs` を削除する（完了の判定: これらのファイルが存在しない）
  - _Boundary: C7 試験_
  - _Depends: 3.1_
  - _Requirements: 4.1_

- [x] 3.3 (P) 導入の試験を、フック・移行・使い方の誤りだけに縮める
  - `tests/setup-cli.mjs` から Ruleset の試験（対象・採否・適用・検査・作業経路）を削除する。`runStateCheck` の呼び出し（360 行と `checkRun` ヘルパ）を新しい形に直す（完了の判定: 残る試験がフック・`--migrate`・`--ruleset` の使い方の誤り（終了コード 2）で、通る）
  - 削除後も残すべき試験（フックの導入と `--branches-only` の表示）を残す（完了の判定: 残す試験の件数と内容が 1.1 の一覧と対応する）
  - `ghEnv` の試験の入力名（165–166 行）を、汎用の名前（`BRW_TEST_TOKEN_A`・`BRW_TEST_TOKEN_B`）に変える（完了の判定: 試験が通り、名前の列挙が残らない）
  - _Boundary: C7 試験_
  - _Depends: 2.3, 2.5, 1.1_
  - _Requirements: 3.2, 3.4, 4.1_

- [x] 3.4 削除機能に依存する他の試験の項目を外す（`tests/github-client.mjs` を 2.5 と共有するため (P) にしない）
  - `tests/github-client.mjs` の `wr` 配列の 4 番目（Ruleset の DELETE）を、Ruleset 以外の公開していない書き込み経路に置き換える。件数と期待値は変えない（完了の判定: 拒否の試験が通る）
  - `tests/integration-publish.mjs` の `url`・`gen-workflow` の試験（197–203 行）を削除する。`tests/branch-ops.mjs`・`tests/placement-integration.mjs` の宣言のフィクスチャの `preview` を外す（完了の判定: 3 ファイルとも削除機能の参照が無く、通る）
  - _Boundary: C7 試験_
  - _Depends: 2.2, 2.4, 2.5_
  - _Requirements: 4.1, 6.3, 6.7_

- [x] 3.5 (P) 実環境の観測から Ruleset と認証変数の処理を外す
  - `tests/real-env/cleanup.mjs`（Ruleset の後始末）・`prepare.mjs`（`ruleset=` の記録と 96–97 行の表示）・`enforce-observe.mjs`（Ruleset の段）・`README.md`（49 行などの Ruleset の説明）から、Ruleset の部分を削る（完了の判定: これらに Ruleset の語が無く、`node --check` が通る）
  - `tests/real-env/common.mjs` の `authEnv` を削除し、呼び出し元を外す。`base-pr-observe.mjs`・`enforce-observe.mjs`・`body-placement-e2e.mjs`・`placement-e2e.mjs`・`host-events.mjs`・`prepare.mjs`（85 行付近）の宣言のフィクスチャの `preview` を外す（完了の判定: 認証変数の名前が残らず、`node --check` が通る）
  - _Boundary: C8 実環境の観測_
  - _Depends: 2.2_
  - _Requirements: 4.1, 4.7_

- [x] 3.6 (P) 評価ケースからプレビューの案内を外す
  - `evals/pushes-and-shares-preview-url/` の 8 ファイル一式を削除する（完了の判定: ディレクトリが存在しない）
  - `evals/_fixture/setup-repo.sh` の `preview` ブロックを削除し、直前の項目の末尾のカンマを直す。`evals/registers-config-on-setup/graders/01-check.md` の「プレビュー」の文言を削除する（完了の判定: フィクスチャの JSON が正しく、採点基準にプレビューの語が無い）
  - _Boundary: C9 評価_
  - _Requirements: 4.2, 4.3_

- [ ] 4. 周辺モジュール・資料・宣言例・メタデータを削除する
- [x] 4.1 周辺モジュールのファイルを削除する
  - `scripts/providers/`（4 ファイル）・`scripts/deploy/cloudflare-workers.mjs`・`scripts/ruleset-apply.mjs`・`scripts/ruleset-choice.mjs`・`scripts/ruleset-inspect.mjs`・`scripts/ruleset-preflight.mjs`・`references/cloudflare-previews.md` を削除する（完了の判定: これらが存在せず、`tests/selftest.mjs` が読み込める）
  - _Boundary: C6 周辺モジュール_
  - _Depends: 3.1, 3.2, 3.3_
  - _Requirements: 1.2, 2.1, 3.1, 4.4_

- [x] 4.2 (P) SKILL.md から削除機能の説明を取り除く
  - 3 行目の description と 6 行目の見出しから「プレビュー」の語を削る。8 行目の「プレビュー」の語を削る。21 行の箇条書きは本文（`brw create` で作る）を残し、プレビューの文だけを削る。26 行の Ruleset の箇条を削る
  - 114–126 行の「プレビューURLの案内」の節を削除し、後続の見出しの番号を詰め、本文中の章番号の参照（22–23 行など）を合わせる
  - 205–209 行は `check` の行だけを残し（配備・provider の語を除く）、`gen-workflow`・`cleanup`・`render-wrangler`・`wrangler-config` の行を削除する。212 行の段落を削除する。214 行は宣言外のブランチの警告の説明を残し、「wrangler deploy か preview か」の語句と Cloudflare の説明を削る。228 行の「プレビューの公開先」の語と、241 行の資料の行を削る（完了の判定: SKILL.md に、プレビュー・Ruleset・削除したサブコマンドの語が無い（一般の配備ブランチの説明 49 行は残す。設計の判断）。章番号の参照が一致する）
  - _Boundary: C10 資料・メタデータ_
  - _Depends: 2.2_
  - _Requirements: 4.5_

- [x] 4.3 (P) README.md と references/config.md から削除機能の説明を取り除く
  - `README.md` の 3・5・18・28・29 行の、プレビュー・Ruleset・`providers/`・`deploy/`・Cloudflare Previews の記述を削る（完了の判定: 該当の語が無い）
  - `references/config.md` の `preview.*` の項目、「配備先 deploy」の節、変数の節（`preview.urlTemplate`・`targets.*` を参照する段落）、プレビュー provider の表を削り、11 行の「プレビューのホスト名」の語を外す（完了の判定: 宣言の項目の一覧に `preview`・`deploy` が無い）
  - _Boundary: C10 資料・メタデータ_
  - _Depends: 2.1_
  - _Requirements: 4.5, 4.6_

- [x] 4.4 (P) references/setup.md から Ruleset とプレビューの説明を取り除く
  - 12 行（プレビューの有無の項目）、15 行（`brw gen-workflow` の案内）、90 行（Ruleset を迂回の保証に挙げる文）を直す。「Ruleset とフックを導入する」の節の Ruleset の部分（110–145 行付近）、151 行（`brw check --ruleset`）、終了コード表の 3 の行、181 行（Ruleset を外す手順）を削る。フックの導入の節は残す（完了の判定: 該当の語が無く、フックの導入の説明が残る）
  - _Boundary: C10 資料・メタデータ_
  - _Depends: 2.3_
  - _Requirements: 4.5_

- [x] 4.5 (P) 宣言例・本リポジトリの宣言・プラグインのメタデータを直す
  - `assets/config.example.json` と `.branch-release-workflow.json` から `preview` の項目を削除し、直前の項目の末尾のカンマを直す（完了の判定: 両ファイルが正しい JSON で、`preview` が無い）
  - `.claude-plugin/plugin.json`（5 行目）と `.claude-plugin/marketplace.json`（9 行目）の description から「プレビュー」の語を削る（完了の判定: `claude plugin validate .` が通る前提の JSON が正しい）
  - _Boundary: C10 資料・メタデータ_
  - _Depends: 2.1_
  - _Requirements: 4.6, 7.3_

- [x] 4.6 文書の変更に合わせて、文書を検査する試験を直す
  - `tests/instructions.mjs` の 202 行（Ruleset が与える保証の文の試験）と 497 行（「## 4. Ruleset とフックを導入する」の見出しの置換）を、削除後の文書に合わせる（完了の判定: `tests/instructions.mjs` が通る）
  - _Boundary: C7 試験_
  - _Depends: 4.2, 4.4_
  - _Requirements: 4.5, 7.1_

- [ ] 5. 統合と検証
- [x] 5.1 読み捨ての同等性を試験する
  - `preview`・`deploy` を含む宣言と含まない宣言（それ以外は同一）で、`brw create` の結果、保護ブランチの直接の commit・push の判定、`brw check --branches-only` の終了コード、`brw finish` の片付けの結果、`brw publish` の計画の結果が同じことを確かめる（既存の `tests/integration-publish.mjs` と `tests/cleanup.mjs` の宣言を 2 通りで実行する）（完了の判定: 試験が通り、結果が 2 通りで一致する）
  - _Boundary: C7 試験_
  - _Depends: 2.1, 2.2, 3.4_
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 5.2 CLI の使い方の誤りと注意の表示を試験する
  - `brw url`・`brw cleanup`・`brw gen-workflow`・`brw render-wrangler`・`brw wrangler-config` が終了コード 2 になる。`brw setup --ruleset on` と `brw check --ruleset` が終了コード 2 になる（完了の判定: 試験が通る）
  - `brw create` と `brw resume` の出力にプレビューの語が無い。`brw check` が配備・provider の検査を出さない。読み捨ての注意が 1 行出て終了コードは変わらない（完了の判定: 試験が通る）
  - `brw setup` が GitHub へ通信しない（完了の判定: 通信を試みた回数を観測し、その回数が 0 回と記録される）
  - _Boundary: C7 試験_
  - _Depends: 2.2, 2.3, 3.1_
  - _Requirements: 1.1, 1.3, 1.4, 1.5, 2.2, 2.3, 3.2, 3.3, 3.4, 5.3, 5.4_

- [x] 5.3 削除の識別子と参照の解決を確かめる
  - 追跡ファイル（`.kiro/specs/` を除く）で、削除した識別子（`providers/`・`deploy/`・`ruleset-`・`cloudflare`・`wrangler`・`gen-workflow`・`render-wrangler`・`wrangler-config`・`brw url`・`--ruleset`・`BRW_SETUP_GH_TOKEN`・`BRW_WORK_GH_TOKEN`）を検索し、残るのは使い方の誤りの試験行だけであることを確かめる。`previewTidy`・`.kiro/steering/`・`.kiro/steering/roadmap.md` は対象外（完了の判定: 検索結果が要件 7.2 の例外と一致する）
  - 残るモジュールが削除済みのパスを import しないことを、`tests/selftest.mjs` の読み込みで確かめる（完了の判定: 読み込みが失敗しない）
  - _Boundary: C7 試験_
  - _Depends: 3.5, 3.6, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 2.5, 3.3, 3.4, 5.2_
  - _Requirements: 4.7, 7.2_

- [x] 5.4 プラグインの検証と評価を行う
  - `claude plugin validate .` を通す（完了の判定: 終了コード 0）
  - `claude plugin eval .` を実行できる環境では、残る評価ケースの結果を確認する。実行できない場合は完了報告に記す（完了の判定: 結果が確認できるか、未実施の理由が記録される）
  - _Boundary: C10 資料・メタデータ_
  - _Depends: 3.6, 4.5_
  - _Requirements: 7.3, 7.4_

- [x] 5.5 最終の自己テストで、残る振る舞いを確かめる
  - `node tests/selftest.mjs` を終了コード 0 で通す。拒否・作成・公開・片付け・再開・導入の試験が残り、通ることを確かめる（完了の判定: 終了コード 0 と、1.1 の一覧の各振る舞いの試験が通った記録）
  - _Depends: 5.1, 5.2, 5.3, 5.4_
  - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 7.1, 7.5_

- [ ] 6. 完了時の最終作業（steering の同期）
- [x] 6.1 steering を削除後の機能に合わせる
  - `.kiro/steering/product.md`・`tech.md`・`structure.md` から、プレビュー・配備・Ruleset の機能の説明と、削除した手順（検証の手順の `claude plugin` などは残す）を取り除き、残る機能に合わせる。`roadmap.md` は対象外（完了の判定: 3 ファイルにプレビュー・配備・Ruleset の機能の記述が無く、残る機能の説明と一致する）
  - _Depends: 5.5_
  - _Requirements: 7.2_

## Implementation Notes
- 基準（削除前）: `node tests/selftest.mjs` は終了コード 0、3798 件成功（約 5 分かかる）。`BRW_` 変数を読む `gh` 呼び出しは無く、`ghEnv`（github-client.mjs）が除外するだけ。
- 2.1 以降、2.2・3.1・4.1 が済むまで `tests/selftest.mjs` は import の破損で通らない（想定どおり）。個別の試験（`node tests/<file>.mjs`）で確かめる。
- ignored は DROPPED_KEYS の順（preview, deploy）で返る。
- `tests/*.mjs` の多くは関数を export するだけで、単独で `node tests/<file>.mjs` を実行しても何も判定しない（空振りで終了コード 0）。確認は `tests/selftest.mjs` の呼び出し（`eq`）経由か、一時ランナーで行う。
- 3.1 の後、`node tests/selftest.mjs` は `tests/setup-cli.mjs` の旧形式の Ruleset 試験（`choiceJson` の ENOENT）で中断する。3.3 の後でないと全体は最後まで走らない。
- 2.5 の「`BRW_` の変数を gh の子へ渡さない」規則で、偽 gh の設定先 `BRW_GH_SHIM_CONFIG`・`BRW_GH_SHIM_LOG` が届かなくなった（設計が見落とした）。利用者の承認のもと、試験側の名前を `GHSHIM_CONFIG`・`GHSHIM_LOG` に替えた（tests/support/gh-shim.mjs と integration-publish・integration-base-pr・integration-enforcement・integration-resume。3.4 に含める）。この修正後、`node tests/selftest.mjs` は終了コード 0（3500 件成功）。
- 4.2 で SKILL.md の章番号が詰まった（旧 3→2、4→3、5→4）。`tests/instructions.mjs`（instructions/18.6・8.3・9.5 の 3 件が見出しと「4 章」を直書き）と `references/setup.md`（86・96 行の「4 章」）が古い参照になる。前者は 4.6、後者は 4.4 で合わせる。
- 最終確認: `node tests/selftest.mjs` は終了コード 0（3531 件成功、失敗 0）。`claude plugin validate .` は通過。`claude plugin eval .` は、評価ケースごとに本物の Claude を起動して利用者の認証で実行し、課金とツール権限の付与を伴うため、許可なしには実行しなかった（未実施）。削除した識別子の検索は、使い方の誤りの試験の行（tests/setup-cli.mjs・tests/prune-cli.mjs）だけが残る。

## 積み残し（利用者の判断: 評価は実プロジェクトで行う）

`claude plugin eval .`（要件 7.4）は未実施。利用者の判断で、実際のプロジェクト（例: skyshare）に適用して運用し、しばらく後に、過去のセッションの記録から期待どおりだったかを判断する。実プロジェクトでの評価に必要な内容:

- 評価の観点（要件 6 の残す振る舞いが、実運用で変わっていないこと）: 保護ブランチへの直接の commit・push の拒否、`brw create`・`brw resume` による作業ブランチと worktree の作成・再開、`brw pr`・`brw publish` による公開、`brw finish` による片付け、`brw setup`（フックの導入と `--migrate` だけ）、`brw check --branches-only`。
- 削除によって実プロジェクトで起きうる影響の確認項目:
  - 既存の宣言（`.branch-release-workflow.json`）に `preview`・`deploy` が残っていても、`brw check` が WARN を 1 行出すだけで、他の動作は変わらないこと。
  - 過去に `brw gen-workflow` で生成した CI の workflow が、`brw render-wrangler`（終了コード 2 になる）や `brw cleanup`・`brw url` を呼んでいないか。呼んでいれば、その workflow は削除後に失敗する。実プロジェクトで `git grep -n "render-wrangler\|gen-workflow\|brw url\|brw cleanup"` を確かめる。
  - 過去に導入した GitHub の Ruleset（`brw-pr-squash` など）は BRW が削除しない。残っていても動作に影響しないかを確かめ、不要なら利用者が GitHub 側で手動で削除する。
  - 子の gh へ渡る環境変数から `BRW_` で始まる変数が外れる（承認済みの規則変更）。実プロジェクトの運用で `BRW_` の変数を gh に読ませる使い方が無いこと。
- 評価の実施後に確認する資料: 過去のセッションの記録（branch-release-workflow の使われ方）で、削除した機能を呼ぼうとして失敗した跡（終了コード 2 の使い方の誤り）が無いか。
- `claude plugin eval .` を後で実行する場合は、残る評価ケース 11 件（`evals/` 配下）が対象。評価ケースごとに本物の Claude が起動し、利用者の認証で課金される。
