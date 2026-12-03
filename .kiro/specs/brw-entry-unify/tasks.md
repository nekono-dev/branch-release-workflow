# 実装計画

凡例: `(P)` は並行して実行できるタスク（ファイルが重ならず、依存もない）。`_Boundary:_` は設計のコンポーネント名（C1 共有本体、C2 入口資料、C3 参照資料、C4 移行資料、C5 説明文、C6 検査、C7 steering 同期）。

前提: 本仕様の実装は、`brw-prune`、`brw-core-slim`、[brw-repo-contained](../brw-repo-contained/design.md) が完了した後に始める。コマンドの一覧（9 件）、案内の形、削除の表、中止の語は、完了した上流の実装を正本として確かめる。上流の決定が変わったら、手順書より先に設計の「利用者の判断」を見直す。

各大項目の完了の判定には、保護ブランチの拒否・作成・再開・公開・片付けの回帰確認（`node tests/selftest.mjs` が通ること）を含める。文書を書き換えている途中でも、`tests/selftest.mjs` からの呼び出しを壊さないよう、旧い試験（`tests/instructions.mjs`）の退役は 4.1 にまとめる。

- [ ] 1. 実装の前の基準を記録する
- [x] 1.1 現行の手順書と検査の基準を記録する
  - `SKILL.md` の行数（242 行）と大きさ（約 42 KB）、`references/` と `README.md` の行数を記録する
  - `node tests/selftest.mjs` の終了コードと、失敗している試験の一覧を記録する（完了の判定: 記録が完了の報告に残り、4.2 の結果と比べられる）
  - 削除された語（`brw url`・`--ruleset`・`BRW_SETUP_GH_TOKEN` など）の現行の出現箇所を `git grep` で記録する（完了の判定: 出現箇所の一覧が 6.1 で減っていることを確かめる基準になる）
  - _Boundary: C6_
  - _Requirements: 9.2_

- [ ] 2. 手順書の検査を作る（まだ `selftest.mjs` からは呼ばない）
- [x] 2.1 検査の土台を作る（文書の読み込み、規則の抽出）
  - `tests/docs-rules.mjs` を新規に作り、対象の集合（`SKILL.md`・`references/*.md`・`README.md`・`.claude-plugin/*.json` の説明文）を読み込む。コードブロックと表を、散文の検査から外す。`<a id="…"></a>` の識別子とリンク（`](…#…)`）を抽出する（完了の判定: 関数 `checkDocs(root)` が `{ ok, failures }` を返し、対象の集合の件数を試験で確かめられる）
  - Node.js の標準モジュールだけを使い、外部パッケージを入れない（完了の判定: `import` が `node:` の標準モジュールだけ）
  - _Boundary: C6_
  - _Requirements: 1.1, 9.5_

- [x] 2.2 規則の重複を検出する（P 以外。2.1 の後）
  - 識別子の重複（`rule-id-duplicate`）、リンク先の不在（`rule-link-broken`）、12 語の連続の重複（`text-duplicate`。`install-claude.md` と `install-codex.md` の組は対象外）を検出する（完了の判定: 同じ識別子を 2 箇所に置いた合成の文書で `rule-id-duplicate` が出る。12 語が 2 つのファイルにある合成の文書で `text-duplicate` が出る）
  - _Boundary: C6_
  - _Depends: 2.1_
  - _Requirements: 1.1, 1.4, 9.1, 9.5_

- [x] 2.3 禁止語・コマンド・行数・言語・入口語を検査する
  - 禁止語（`removed-term`。移行資料だけを例外にする）、`brw <語>` の一覧（`unknown-command`）、行数（`budget-over`: `SKILL.md` 120 行かつ 10 KB、`references/*.md` 150 行）を検出する（完了の判定: 合成の文書で、禁止語を `commands` 表に足したとき、121 行目を足したとき、未知のサブコマンドを書いたときに、それぞれの code が出る）
  - 英語の手順書の日本語（`japanese-in-procedure`）、`SKILL.md` の入口語（`entry-term-in-shared`）、出力の文言の引用（`output-quoted`）、言語の規則の 1 か所化（`language-rule-repeated`）を検出する（完了の判定: 各 code の合成の例で失敗し、現行の英語の節では失敗しない）
  - _Boundary: C6_
  - _Depends: 2.1_
  - _Requirements: 2.2, 2.3, 2.4, 3.3, 4.1, 4.2, 6.4, 8.6, 9.2, 9.3, 9.4, 9.6, 9.7_

- [x] 2.4 中止の語と入口の見出しの一致を検査する
  - `scripts/fresh-start/` の定義から中止の語の 7 件を読み取り、`references/recovery.md` の `stop-words` 表の語と比べる（`stop-word-mismatch`）。入口資料 2 本の `##` 見出しの並びを比べる（`entry-heading-order`）（完了の判定: 表の語を 1 つ消すと `stop-word-mismatch`、見出しの順序を入れ替えると `entry-heading-order` が出る）
  - 定義の場所は `scripts/` を読むだけで、変更しない
  - _Boundary: C6_
  - _Depends: 2.1_
  - _Requirements: 3.4, 7.1, 7.4_

- [x] 2.5 検査の変異試験を作る
  - 各 code について、通る入力と失敗する入力の対を、合成の文書（一時ディレクトリに作った最小の文書の集合）で作る試験を `tests/docs-rules.mjs` に置く。`runDocsRulesChecks()` を export する（完了の判定: 試験が 2.2〜2.4 の全 code を 1 件ずつ含み、合成の文書の対がすべて期待どおりに通る・失敗する。現行の文書は、書き換えの後の 6.1 で検査する）
  - _Boundary: C6_
  - _Depends: 2.2, 2.3, 2.4_
  - _Requirements: 9.1–9.8_

- [ ] 3. 参照資料と移行資料を英語で書く（3.1〜3.3 は並行できる）
- [ ] 3.1 (P) 移行資料 `references/migration.md` を作る
  - 節の順に、宣言の移し方、削除された宣言の項目の除去、`.claude/worktrees/` から `.worktree/` への移動、Codex のフック定義の入れ直し（入口資料へのリンク）、プラグインの更新（入口資料へのリンク）、削除されたコマンドの対応表、導入済み Ruleset の外し方を英語で書く（完了の判定: 対応表の旧い形が `brw-core-slim` の削除の表と 1 行ずつ対応し、Ruleset の節に `brw-pr-squash`・管理者による削除・環境変数の除去・`brw check --ruleset` が使えないことが書かれている）
  - _Boundary: C4_
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_
  - _Blocked: C4 の旧コマンド表と C6 の unknown-command が衝突する。廃止コマンドすべてが代替を案内するとする C4 の記述も現行 CLI と一致しない。_

- [ ] 3.2 (P) 宣言の項目の資料 `references/config.md` を英語にする
  - 宣言の項目を英語の表（項目、型、既定値、意味）で書き、`preview`・`deploy` を書かない。対象の項目は `brw-core-slim` の要件 5.3 の一覧（残す項目の持ち主）を参照し、項目名はここに写さない。確認の省略と PR のマージの規則は `SKILL.md` へのリンクにし、写さない（完了の判定: 日本語の文字が 0、`preview`・`deploy`・`brw pr-template` が 0、`brw-core-slim` の要件 5.3 の一覧の項目がすべて載る）
  - _Boundary: C3_
  - _Requirements: 6.4_
  - _Blocked: 旧文面を消すと 5.2 まで残る instructions 試験が失敗する。旧試験を置き換える順序の判断が必要。_

- [x] 3.3 (P) 中止の語と復旧の資料 `references/recovery.md` を作る
  - `stop-words` 表（語、意味、次の手順）と、`restore` の節（特定の作業の push・PR の禁止の記録、宣言の確認省略を止める方法、フックを外す方法）を英語で書く。手動の更新は入口資料へのリンクにする（完了の判定: 表に 7 語が載り、2.4 の一致の検査が通る。手動の更新の手順が入口資料以外に無い）
  - _Boundary: C3_
  - _Requirements: 7.1, 7.2, 7.3_

- [x] 3.4 (P) Claude の入口資料 `references/install-claude.md` を作る
  - 導入、有効化、更新、確認、外し方の順の `##` 見出しで、プラグインの導入、リポジトリでの有効化、CI での利用、更新（`claude plugin update`）、フックの確認、`EnterWorktree` の承認と注意を英語で書く（完了の判定: 見出しの並びが 2.4 の検査の基準と一致する。`install-codex.md` と見出しの順が同じ）
  - 宣言の作成と commit は `SKILL.md` の `declaration-source` へのリンクにする
  - _Boundary: C2_
  - _Requirements: 3.2, 3.4, 6.1, 7.2_

- [x] 3.5 (P) Codex の入口資料 `references/install-codex.md` を作る
  - 導入、有効化、更新、確認、外し方の順の `##` 見出しで、`brw setup`、導入先内の入口・skill・相対フック登録、初回取得の通信と `/hooks` での信頼、明示的な `--skills-dir`、linked worktree への反映、取得物と同梱資料の更新、AGENTS.md に入れる 1 行（導入先の入口から `brw guard` を実行）、フック定義の外し方と承認後の旧配置の撤去を英語で書く（完了の判定: 見出しの並びが `install-claude.md` と一致し、AGENTS.md の 1 行が書かれている）
  - _Boundary: C2_
  - _Requirements: 3.2, 3.4, 6.2, 7.2_

- [ ] 4. 共有本体 `SKILL.md` を作り直す（3.1〜3.5 の後。4.1〜4.4 は順に行い、4.5 は 4.1 の後に並行できる）
- [ ] 4.1 `SKILL.md` の冒頭、言語の規則、文書の対応表、コマンドの表を書く
  - frontmatter の `description` を英語にし、冒頭で対象（宣言があるリポジトリ）と `brw` の呼び方を書く。`language` の節に言語の規則を 1 回だけ書く（手順は英語、出力は `brw-core-slim` の日本語で、文面は写さない）。文書の対応表（資料と正本）と、`commands` の表（9 件と主な引数）を書く（完了の判定: 9 件の表が `brw-core-slim` の一覧と一致し、対応表が設計の表と一致する。`language` の語は本節だけに現れる）
  - _Boundary: C1_
  - _Depends: 3.1, 3.2, 3.3, 3.4, 3.5_
  - _Requirements: 1.2, 1.3, 2.1, 2.2, 2.3, 4.1, 4.4_

- [ ] 4.2 `SKILL.md` の規則（直接作業の禁止、区切りの commit・push、終了前の確認、`.worktree/` の配置）を書く
  - `protected-branch`（直接作業の禁止、`brw create` の使用、両入口で素のブランチ作成が拒否され書き換えられないこと）、`commit-boundary`（区切りごとの commit・push、push 禁止時の扱い、失敗の報告）、`guard-finish`（終了前の `brw guard --finish`）、`worktree-placement`（`.worktree/`、利用者が `/.worktree/` を無視する設定、BRW は書かない）を書く。各規則は見出しに `<a id="…"></a>` を 1 回だけ置く（完了の判定: 検査の `rule-id-duplicate` が 0 件。入口固有の語が無い）
  - _Boundary: C1_
  - _Depends: 4.1_
  - _Requirements: 1.1, 5.1, 5.2, 5.3, 5.8, 3.3_

- [ ] 4.3 `SKILL.md` の公開、マージ、片付けと再開、基底の更新、非対話、宣言の節を書く
  - `publish`（`brw pr` の完了申告、`--dry-run`、`--confirmed` は利用者の端末だけ、再実行で PR が重複しない、直接の PR 作成の拒否）、`merge-per-target`（取り込み先ごとのマージ、エージェントの禁止、マージ権限のあるトークンを渡さない）、`cleanup`・`resume`（片付けの条件、公開後の続きは `brw resume`、新しい作業は `brw create`）、`sync-base`（`--ff-only` の更新、許可される取り込み、拒否される形の要点。細かい判定は `brw-core-slim` が持つ）、`non-interactive`（CI・クラウドの読み替え）、`declaration-source`（宣言が正本、導入の必須、対象外）を英語で書く（完了の判定: 各規則の見出しに `<a id="…"></a>` が 1 回ずつ。`SKILL.md` の行数が 120 行以下、10 KB 以下（検査の `budget-over` が通る））
  - _Boundary: C1_
  - _Depends: 4.2_
  - _Requirements: 4.3, 5.4, 5.5, 5.6, 5.7, 5.9, 5.10, 5.11, 6.3_

- [ ] 4.4 `SKILL.md` に旧版・削除された語・古い入口の語が無いことを確かめて直す
  - 削除された語（`brw publish`・`brw pr-template`・`brw url`・`--ruleset`・`.claude/branch-release-workflow.json` など）と、入口固有の語が `SKILL.md` に無いことを検査で確かめる。残っていれば、移行資料へのリンクに置き換える（完了の判定: `checkDocs` の `removed-term` と `entry-term-in-shared` が `SKILL.md` で 0 件）
  - _Boundary: C1_
  - _Depends: 4.3_
  - _Requirements: 3.3, 4.2, 5.11, 8.6_

- [ ] 4.5 (P) `README.md` と説明文（plugin と marketplace）を直す
  - `README.md` は日本語のまま、入口の説明、構成、開発の手順だけを書き、規則を書かず `SKILL.md` にリンクする。`plugin.json` と `marketplace.json` の `description` からプレビューの語を外し、残る機能の説明にする。版番号（`version`）は変えない（完了の判定: 説明文に「プレビュー」が 0、`version` が変わっていない、`README.md` から規則の段落が消えている）
  - _Boundary: C5_
  - _Depends: 4.1_
  - _Requirements: 2.5, 10.4_

- [ ] 5. 旧い試験と旧い資料を外し、検査を接続する
- [ ] 5.1 旧い資料 `references/setup.md` を削除し、参照を直す
  - 4.1〜4.3 と 3.1〜3.5 の内容が移ったことを確かめてから `references/setup.md` を削除する。`scripts/`・`tests/` の中で、`setup.md` や旧い節へのリンクを読んでいる箇所を、新しい資料（入口資料・`recovery.md`・`migration.md`）に向ける（完了の判定: `git grep "references/setup.md"` が 0 件。`scripts/` に変更が無い。変更が必要なら、テストの文字列の参照だけを直す）
  - _Boundary: C2, C3_
  - _Depends: 3.1, 3.3, 3.4, 3.5, 4.3_
  - _Requirements: 3.1, 8.1_

- [ ] 5.2 旧い文の一致の試験 `tests/instructions.mjs` を退役し、`tests/docs-rules.mjs` を `selftest.mjs` に接続する
  - `tests/selftest.mjs` から `tests/instructions.mjs` の呼び出しを外し、ファイルを削除する。`tests/docs-rules.mjs` の `runDocsRulesChecks()` を呼ぶ（完了の判定: `node tests/selftest.mjs` が通り、出力に `docs-rules` の結果が出る。`tests/instructions.mjs` が存在しない）
  - `tests/body-docs.mjs` の検査を `tests/docs-rules.mjs` へ統合し、selftest の呼び出しとファイルを削除する（完了の判定: `tests/body-docs.mjs` が存在せず、`node tests/selftest.mjs` が通る）
  - _Boundary: C6_
  - _Depends: 2.5, 5.1_
  - _Requirements: 9.8_

- [ ] 6. 完了の確認
- [ ] 6.1 手順書の検査が 0 件の失敗で通ることを確かめる
  - `checkDocs` を実際の文書の集合で実行し、失敗が 0 件であることを確かめる。`git grep` で 1.1 の削除された語の出現箇所を比べ、残るのは移行資料の表と Ruleset の節だけであることを確かめる（完了の判定: 検査の失敗が 0 件、1.1 の基準との差が移行資料だけに残る）
  - _Boundary: C6_
  - _Depends: 5.2_
  - _Requirements: 1.4, 4.2, 8.6, 9.1–9.8_

- [ ] 6.2 守る振る舞いと非回帰を確かめる
  - `git diff --stat -- scripts/ hooks/` が空であることを確かめる。`node tests/selftest.mjs` の結果が、1.1 の基準と比べて、手順書の試験の増減だけであることを確かめる（完了の判定: `scripts/` と `hooks/hooks.json` に差分が無い。保護ブランチの拒否・作成・再開・公開・片付けの試験が通る）
  - _Boundary: C6_
  - _Depends: 6.1_
  - _Requirements: 10.1, 10.2_

- [ ] 6.3 コマンドの表と移行の対応表を上流と目で比べる
  - `SKILL.md` の `commands` の表と `brw-core-slim` の 9 件の一覧、`migration.md` の対応表と `brw-core-slim` の削除の表を比べ、差があれば手順書を直す。`brw-core-slim` 側に差があれば、利用者の判断 D5・D6・D7 として報告する（完了の判定: 差が 0 件、または差が利用者の判断として報告されている）
  - _Boundary: C1, C4_
  - _Depends: 6.1_
  - _Requirements: 4.1, 8.2, 8.5_

- [ ] 6.4 steering の 3 ファイルを残る機能に合わせる
  - `.kiro/steering/product.md`・`tech.md`・`structure.md` から、プレビュー・配備・Ruleset の説明と、削除されたコマンドの語（`hook`・`render-wrangler` など）を取り除き、残る機能（9 件のコマンド、フック、`guard`、判定器）の説明に合わせる。`roadmap.md` と `commit-push.md` は変えない（完了の判定: 3 ファイルに `preview`・`deploy`・`Cloudflare`・`ruleset`・`brw url` の語が 0。`tech.md` の `hook` の記述が 9 件の一覧と一致）
  - _Boundary: C7_
  - _Depends: 6.2_
  - _Requirements: 10.3_

## タスク計画のレビュー記録

- 網羅の確認: 要件 1.1〜10.4 のすべてに、少なくとも 1 件のタスクが対応する（機械的な照合。要件 5.11 は 4.4 に加えた）。
- 実行可能性の確認: 各サブタスクに完了の判定を書き、`_Depends:_` と `(P)` は、ファイルの重なりと依存の関係に合わせた（`(P)` は 3.1〜3.5 と 4.5 のみ）。
- タスクグラフの健全性レビュー（モード: `inline`。主セッションの指示により、独立したサブエージェントは使わない）: 結果は PASS。隠れた前提は、上流（`brw-prune`・`brw-core-slim`）の完了を前提として前提の節に書いた。境界の重なりは、5.1 が `scripts/`・`tests/` の参照を直す点だけで、完了の判定に「`scripts/` に差分が無い」を含めて抑えた。

## Implementation Notes

- 1.1 と 2.1〜2.5、3.3〜3.5 を完了した。変更前の自己テストは 4,037 アサーション成功、219.75 秒。導入資料と復旧資料の追加後は一時 HOME で再実行し、終了コード 0、4,043 アサーション成功、218.08 秒。増えた 6 件は旧文書検査が新しい資料 3 本を確認する分。新しい検査の合成文書は別に 18 アサーション成功した。
- 3.1 は、移行表への旧コマンド記載と未知コマンド検査の扱いを決める必要がある。旧コマンド欄だけを検査対象から外し、新しいコマンド欄の検査は適用する案。現行 CLI では `merge`、`setup --migrate`、`check --ruleset` の終了コードはいずれも 2。`merge` は代替を案内し、後者 2 件は使い方を案内する。移行資料の推奨手順と、各 CLI が実際に返す案内を一致するところまで確認する。
- 3.2 は、旧い日本語の文面を消す試験を一時コピーで行うと `tests/instructions.mjs` で 12 件増えて失敗した。共有資料の書き換え、残すべき文書検査の引き継ぎ、旧資料と旧検査の退役、新検査への接続を、自己テストが通る同じ切り替えにまとめる案。冒頭の 4.1 と個別タスク 5.2 の退役時点の差も揃える。
- 新規資料の未解決リンクは 3 件。両導入資料の `SKILL.md#declaration-source` と、復旧資料の `migration.md#retired-policy` が残る。見出し順と中止コードは一致を確認した。
- 文書検査は現時点で 630 行。下流の [試験再構成の設計](../brw-test-rebuild/design.md) ではこの検査を 250 行と見積もっている。下流のオフライン試験全体の上限 1,200 行へ収めるには、検査の圧縮または内訳の再検討が必要。
- 実装は cc-sdd の `cc_sdd_implement` を使用した。Claude Code が週間利用上限に達していたため、タスクごとのレビューは指揮役がインラインで実施した。
