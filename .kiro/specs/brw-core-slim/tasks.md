# 実装計画

凡例: `(P)` は並行して実行できるタスク（ファイルが重ならず、依存もない）。`_Boundary:_` は設計のコンポーネント名（C1 判定器、C2 案内、C3 ホストの入口、C4 guard、C5 CLI の表面、C6 作成・再開、C7 公開・片付け、C8 補助手順、C9 宣言）。

各大項目（2〜9）の完了の判定には、その段階に関係する守る振る舞い（拒否・作成・再開・公開・片付け）の回帰確認を含める。

- [x] 1. 実装の前の基準を記録する
- [x] 1.1 現行の判定・案内・コマンドの代表入力の表を記録する
  - `node tests/selftest.mjs` の終了コードと、失敗している試験の一覧を記録する
  - 代表入力（保護ブランチへの commit・push、素のブランチ作成、`brw create`・`resume`・`pr`、宣言の無いリポジトリ、autoApprove の対象の push）ごとに、宣言・状態・入力・現在の判定（拒否・通過・確認省略の別）を表にして残す（完了の判定: 表の各行に期待する判定が書かれ、11.1 で同じ表と比較できる）
  - _Requirements: 7.1, 7.4_

- [x] 1.2 守る振る舞いと、その検証の対応を一覧にする
  - 保護ブランチの拒否、作成、再開、公開、片付け、宣言の無いリポジトリの通過を、対応する試験の項目と結びつける（完了の判定: 一覧の各振る舞いに試験が 1 件以上ある）
  - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.6, 1.7_

- [x] 2. 案内の書式を 1 か所にする
- [x] 2.1 `guidance.mjs` の render を作る
  - 入力の `line`・`command`・`reason` から、3 行以内の文面を作る。2 行目は `次に実行:` で始め、プレースホルダ（`<`・`>`）を含むときは作らない（完了の判定: 単体の試験で、3 行以内・2 行目の形・プレースホルダ禁止を確認できる）
  - 利用者の端末で実行する操作は 1 件のコマンドとして示す。選択肢は 2 件以上並べない（完了の判定: 2 件の選択肢を入力しても 1 件の案内になる）
  - 文面は日本語にする（完了の判定: 英語の文が出力に含まれない）
  - `command` が無い（null・空・空配列）・プレースホルダや改行を含むときは、例外にせず、2 行目を `brw check` の 1 件（BRW の実行形を含む）にする。結論の `line` が空のときだけ例外にする（完了の判定: 無い・不正なコマンドで 2 行目が `次に実行: <BRW の実行形> check` になり、案内が消えない）
  - 結論・補足・コマンドは、既存の `sanitize`・`redactSecrets`（資格情報の伏せ字と、1 行あたりの長さの上限）を通す。移行元の案内（`branch-gate.mjs` の `guidance()`）が持っていた保護を落とさない（完了の判定: 資格情報を含む入力が伏せられ、上限を超える入力が切り詰められる）
  - _Boundary: C2 案内の書式_
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.8_

- [x] 2.2 既存の案内文を render の呼び出しに置き換え、全サブコマンドの拒否を共通の render に通す（新しい試験 `tests/guidance.mjs` の `runGuidanceChecks` を selftest に登録する。以降の実装タスクが足す単体試験も、そのタスクの中で selftest に登録する）
  - `operation-decision.mjs` の `ALT_*`、`branch-gate.mjs` の `guidance()`、`agent-hooks.mjs` の案内の文字列を、render の入力（結論・コマンド・補足）に移す（完了の判定: 案内の文字列が 3 か所に散らばっていない）
  - 全サブコマンド（`create`・`resume`・`work`・`pr`・`finish`・`pr-merge`・`check`・`setup`・`guard`）の拒否と案内が、共通の render を通ることを、代表的な拒否の出力で確認する（完了の判定: 各サブコマンドの代表的な拒否出力が、3 行以内で `次に実行:` の行を持つ）
  - _Boundary: C2 案内の書式_
  - _Depends: 2.1_
  - _Requirements: 3.7_

- [x] 3. 判定器を 1 本にする
- [x] 3.1 `decide.mjs` を作り、取り出し・規則・計画の順に呼ぶ（判定の本体と、それが依存する非公開の補助関数を `agent-hooks.mjs` から移す。4.1 から前倒し）
  - `classifyCommand`・`classifyMcpCall`、`evaluateAll`、`planGate` を、この順で呼ぶ Decision を返す。順序は変えない（完了の判定: 既存の判定の結果と、同じ入力で同じ verdict と code になる）
  - 同じ入力について、verdict・code・理由（reason）・案内（guidance の結論・コマンド・補足）の 4 つが、移動前のフックの判定（golden）と一致する（完了の判定: 試験で 4 つの比較が通る。code だけの比較では完了としない）。フックと `guard` の経路の同値は、`guard` を接続する 4.3 の後に 4.6 で試験する（2 つの経路の比較は 3.1 の範囲外）
  - 確認省略（autoApprove）の判定も、この経路で行う（完了の判定: 宣言の `autoApprove` は未指定なら有効で、`push: false` のときだけ確認省略が pass になる。`allow` と `pass` が、この宣言で変わる）
  - 判定の途中で例外が起きたら（内部エラーの異常時だけ）、Git と GitHub の操作をすべて止める（要件 2.5: 対象を確定できないときは止める側に倒す）。Git の読み取りでも、リポジトリの設定（外部 diff・textconv・fsmonitor・リモートヘルパー）で別プログラムを起動しうるため、コマンドの文字列だけでは「確実な読み取り」を保証できない。通すのは、書き込みも他の起動もしない無関係なコマンドの少数の許可形（`ls`・`pwd`・`cat`・`head`・`tail`・`wc`・`echo`・`node -v`）だけ。それ以外（`git`・`gh`・GitHub の MCP・展開・リダイレクト・間接の起動・読めない入力・EnterWorktree）は止め、理由と `brw check` の 1 件を示す（完了の判定: 例外を起こす入力で、`git status`・`git diff`・`git log`・`git ls-remote`・`gh pr view` を含むあらゆる `git`／`gh` の操作と、書き込み・別名・複合・間接実行（`make push`・`find . -exec ./deploy.sh +`・`xargs`・`awk`・`perl -e`・`./deploy.sh`・`npm run push`・`bash script.sh`・`python x.py`）・GitHub の MCP が deny になり、許可形の `ls`・`pwd`・`cat file`・`head -n 5 file`・`wc -l file`・`echo hi`・`node -v` だけが pass になる）
  - `agent-hooks.mjs` の判定の本体（`judgeBash`・`gateJudge`・`restrictionsFor`）と、それが依存する非公開の補助関数（`publishCall`・`prCall`・`prMergeCall`・`decidePublish`・`decidePrCall`・`prMergeDenial`・`plainOperation` 系・`trustedRemote`・`refMovingIn` ほか）を `decide.mjs` へ、動作を変えずに移す。`agent-hooks.mjs` は `decide.mjs` から読み込む（逆向きの依存を作らない）。既存の試験が `agent-hooks.mjs` から読み込む名前（`scanWords` など）は、再公開して壊さない（完了の判定: 移動の前後で、既存の全試験の結果が同じ。`decide.mjs` が `agent-hooks.mjs` を import しない）
  - _Boundary: C1 判定器_
  - _Depends: 2.1_
  - _Requirements: 2.1, 2.4, 2.5, 2.6_

- [x] 3.2 素のブランチ作成を deny にし、実行できる 1 件を案内する
  - `git switch -c`・`git checkout -b` を deny にし、名前が `namePattern` に合うときは `brw create <名前>`、合わないか取り出せないときは `brw check` を案内する（完了の判定: 名前ありのとき 2 行目が実在する名前の `brw create` になり、プレースホルダを含まない）
  - 書き換え（`updatedInput`）は行わない（完了の判定: 応答に書き換えの項目が無い）
  - 案内の `create` は、対象を移す構文（`cd`・`git -C`・複合コマンド・展開・解析できない形）を再現せず、「単独の `git switch -c <名前>`・`git checkout -b <名前>` で、今いる場所（フックの cwd・`guard` の cwd）が実在し、操作の対象と同じ場所と確認できるとき」だけ、今いる場所で実行する `brw create <名前>` を示す。それ以外（対象を移す構文・対象不明・今いる場所が不明）は、対象を確定できないとして 2 行目を `brw check` にする（要件 3.4）。理由は 1 行で、元の対象は確認していないことを示す（完了の判定: `cd a && git switch -c x`・`git -C a switch -c x`・複数の `-C`・シンボリックリンクと `..`・`CDPATH` ありの `cd a` はすべて `brw check`。通常の同じ場所は有効な `create`）
  - _Boundary: C1 判定器_
  - _Requirements: 1.2, 3.2, 3.4_

- [x] 3.3 `EnterWorktree` の判定を、新規と既存で分ける
  - 新しい worktree の作成は deny にし、`brw create` の 1 件を案内する（完了の判定: 新規の作成が deny になる）
  - 配置先（`<本体>/.worktree/` の配下）にあり、宣言の開発ブランチとして検証できた既存の worktree への移動は allow にする。検証できない移動は deny にし、`brw check` の 1 件を示す（完了の判定: 既存の検証済み worktree への移動が allow になり、配置先の外への移動が deny になる）
  - _Boundary: C1 判定器_
  - _Requirements: 1.4, 1.8_

- [x] 3.4 判定できないときは止める側に倒す
  - 対象のリポジトリ・ブランチ・送り先を確定できない操作を deny または ask にし、理由と 1 件のコマンドを示す（完了の判定: 確定できない入力で、通す判定にならない）
  - _Boundary: C1 判定器_
  - _Requirements: 1.8, 2.5_

- [x] 3.5 宣言の無いリポジトリを通す
  - 宣言も旧パスの宣言も無いリポジトリでは、pass とし案内を出さない（完了の判定: 宣言の無いリポジトリで commit・push が pass になり、出力が無い）
  - _Boundary: C1 判定器_
  - _Requirements: 1.7_

- [x] 4. ホストの入口と guard を判定器に接続する
- [x] 4.1 `agent-hooks.mjs` には、ホストの入出力の変換だけを残す
  - 判定の本体の移動は 3.1 で済んでいる。ここでは、`agent-hooks.mjs` にホストの入出力の変換（`responseOf`・`HOST_EVENTS`）と PostToolUse・Stop だけが残り、規則を持たないことを確かめ、判定の呼び出しを `decide` の結果の受け取りに整える（完了の判定: `agent-hooks.mjs` が規則を持たず、判定の結果を decide から受け取る）
  - 素の作成以外に残っている書き換えの経路（`git switch <既存の開発ブランチ>` の再開への置き換え、`git branch <名前>`、`git worktree add -b` の置き換え。`branch-gate.mjs` の rewrite・`planResume`・`successText`、`agent-hooks.mjs` の `responseOf` の `updatedInput` の分岐、`gate-host-no-rewrite`）を削除し、設計 U5・C3 に合わせて、deny と 1 件の案内（再開は `brw resume <ブランチ>`、作成は `brw create <名前>`、取り出せないときは `brw check`）にする。応答に `updatedInput` を出す経路が残らないことを試験する（完了の判定: Claude と Codex の応答に書き換えの項目が無く、`responseOf` が `updatedInput` を持たない。再開・`git branch`・`git worktree add -b` の各入力が deny と 1 件の案内になる）
  - _Boundary: C3 ホストの入口_
  - _Depends: 3.1_
  - _Requirements: 2.1, 2.3, 2.7, 7.3_

- [x] 4.2 確認省略を入口ごとの変換表で返す
  - Claude は PreToolUse の `permissionDecision: "allow"`、Codex は PermissionRequest の `decision.behavior: "allow"` で返す。`ask` は Claude だけが返し、Codex には返さない（完了の判定: 同じ判定から両入口の変換表の形で応答が出る）
  - _Boundary: C3 ホストの入口_
  - _Depends: 4.1_
  - _Requirements: 2.6_

- [x] 4.3 `guard` を判定器に接続し、終了コードを揃える
  - `guard` は `decide` の結果を使い、`deny`・`ask` で案内を表示して終了コード 1、`allow`・`pass` で 0 にする（完了の判定: 同じ入力で `guard` とフックの判定の code が一致する）
  - 取り込みと fetch の判定も、フックと同じ結果にする（完了の判定: `git pull --rebase origin main` が `guard` でも拒否される）
  - _Boundary: C4 guard_
  - _Depends: 3.1_
  - _Requirements: 2.2, 4.2_

- [x] 4.4 `guard --finish` で応答終了前の残りを確認する
  - `work-remainder` を Stop と同じ判定で使い、未 push の作業ブランチを 1 件の `git push` の案内で示す（完了の判定: 未 push の状態で終了コード 1 と 1 件の案内が出る）
  - _Boundary: C4 guard_
  - _Requirements: 6.3_

- [x] 4.5 旧経路を削除する
  - `brw.mjs` の `judgeCommand`・`pushTargets`・`autoApprovable`・`hook`、`merge` 関数を削除する（完了の判定: これらの名前がコードに残らない）
  - _Boundary: C5 CLI の表面_
  - _Depends: 4.3_
  - _Requirements: 2.3, 4.6_

- [x] 4.6 フックと guard の同値性を試験する
  - 同じ操作と同じ宣言について、フックの応答と guard の出力の verdict・code・理由・案内（結論・コマンド・補足）と終了コードが一致することを試験する。code と終了コードだけの比較では完了としない（完了の判定: 試験が通る）
  - 試験は最小限にとどめ、全体の再整理は `brw-test-rebuild` が行う
  - _Boundary: C1 判定器_
  - _Depends: 4.2, 4.3_
  - _Requirements: 2.2, 2.7_

- [x] 5. CLI の表面を 9 件にする
- [x] 5.1 ディスパッチ表を 9 件にし、削除したコマンドは終了コード 2 にする
  - 案内・補足に残る削除コマンドの参照（`brw merge`・`brw pr-template`・`brw publish`・`brw pause`・`work plan`）を、代わりのコマンドに差し替える。2.2 のレビューで見つかった場所: `operation-decision.mjs`（`ALT_MERGE`・`prFlowAlternative`・`:101`・`:117`・`:289`）、`publish-cli.mjs`（`:191`・`:269`・`:306`・`:316`・`:343`・`:359`・`:369`・`:376`）、`base-pr.mjs:130-133`、`pr-flow.mjs:125`、`brw.mjs:771`、`agent-hooks.mjs:863・864`（Stop の案内）（完了の判定: `scripts/` と `tests/` の案内・補足・試験の文言に、削除したコマンドの参照が残らない。削除したコマンドを呼ぶと終了コード 2 になる試験だけが例外）
  - 最上位の `guard`・`create`・`resume`・`work`・`pr`・`finish`・`pr-merge`・`check`・`setup` だけを残す（完了の判定: 一覧が 9 件）
  - 削除した `hook`・`merge`・`pr-template`・`publish`・`pause` を呼ぶと、終了コード 2 と代わりの 1 件を 1 行で示す（完了の判定: 各コマンドの試験で終了コードと案内を確認できる）
  - _Boundary: C5 CLI の表面_
  - _Depends: 5.3, 5.4_
  - _Requirements: 4.1, 4.2, 4.6, 4.7_

- [x] 5.2 引数の表に合わせて各コマンドを整える
  - `create` に `--base`・`--carry` を残し、`--branch-only` を削除する。`finish` に `--base` を残し、`--merged` を削除する（完了の判定: 削除した引数を渡すと使い方の誤りになる）
  - 新設の `work list` を追加する（引数なし、作業の一覧と詳細を出す）。作業 ID の自動選択はしない（完了の判定: `work list` の出力に作業 ID・ブランチ・作成時刻・完了の申告の有無が出る。最上位のコマンドは 9 件のまま）
  - _Boundary: C5 CLI の表面_
  - _Requirements: 4.4, 4.5_

- [x] 5.3 `work` の下に作業の状態を集める
  - `work start`・`resume`・`restrict`・`ready`・`pause`・`list` を `work` の下に置き、`pause` は `work pause` にする（完了の判定: `work` の 6 件で、`pause` が最上位に無い）
  - _Boundary: C5 CLI の表面_
  - _Requirements: 4.4_

- [x] 5.4 `pr` を公開の唯一の入口にする
  - `pr --template` で雛形を出し、`pr --dry-run` で計画を表示する。`publish`・`pr-template`・`work plan` を外部のコマンドから外す（完了の判定: 公開の入口が `pr` 1 件になる）
  - _Boundary: C5 CLI の表面_
  - _Requirements: 4.3_

- [x] 5.5 `setup --migrate` と `--keep-confirm` を削除する
  - `setup-cli.mjs` の `runMigrate` と引数を削除する（完了の判定: `setup --migrate` が使い方の誤りになる）
  - _Boundary: C5 CLI の表面_
  - _Requirements: 4.6_

- [x] 6. 宣言の認識と旧パスの扱い
- [x] 6.1 認識する項目を絞る（旧い項目は黙って無視する）
  - `protectedBranches`・`baseBranch`・`baseBranches`・`workBranches`・`namePattern`・`maxNameLength`・`autoApprove`・`afterPublish.cleanup`・`pullRequest.language` だけを認識する（認識する項目の持ち主はこの仕様。要件 5.3 の一覧と同じ）。`preview`・`deploy`・Ruleset の項目は認識しない。`brw-prune` が足した読み捨ての仕組み（`ignored`・`DROPPED_KEYS`）と、`check` の注意の 1 行は削除する（完了の判定: 旧い項目を含む宣言が不正にならず、判定にも使われず、`check` に旧い項目の通知が出ない。`lib.mjs` に `ignored`・`DROPPED_KEYS` が無い）
  - 認識しない項目があっても宣言を不正にしない。値が不正な項目は判定を行わず、不正を 1 行で示す（完了の判定: 不正な `cleanup` の値で判定が止まり、理由が 1 行で出る）
  - _Boundary: C9 宣言_
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 6.2 旧パスだけの宣言を拒否し、直接の実行も止める
  - `legacyOnlyDeclaration(root)` を作り、旧パスだけの宣言では Git・GitHub の書き込みを deny にする（完了の判定: 旧パスだけのリポジトリで commit・push が deny になり、`check` の 1 件が出る）
  - `create`・`resume`・`pr`・`work ready`・`finish` は、副作用の前にこの検査を呼ぶ。真のときは何も作らず終了コード 1 にする（完了の判定: 旧パスだけの状態で各コマンドを実行しても、ブランチ・worktree・状態ファイル・remote への書き込みが無い）
  - `brw check` が、旧パスだけの宣言を検出して、新しい形への更新手順（旧パスの宣言を新しいパスへ移す方法。`setup` の注意文の案内先）を示す。`setup` の旧パス注意文（`scripts/setup-cli.mjs`）が指す先をここで実在させる（完了の判定: 旧パスだけのリポジトリで `brw check` が更新手順を出し、`setup` の注意文の案内と一致する）
  - _Boundary: C9 宣言_
  - _Requirements: 5.6, 1.7_

- [x] 7. 作成と再開を整える
- [x] 7.1 `create` の引数を整え、持ち越しを残す
  - `create <名前> [--base <ブランチ>] [--carry]` の形にする。分岐元の既定は宣言の `baseBranch`（完了の判定: `--base` を省くと `baseBranch` から分岐し、`--carry` で未コミットの変更が移る）
  - 配置先は `<本体>/.worktree/` にする（完了の判定: 作成された worktree の場所が配置先になる）
  - _Boundary: C6 作成・再開_
  - _Requirements: 1.3, 4.5, 6.6_

- [x] 7.2 `resume` の順序を守る
  - 最新化の確認（`brw-fresh.mjs`）を、作成と再開の前段として、ブランチの判定より前に行う。失敗したら止め、何も作らない（完了の判定: 最新化が失敗した状態で、作業場所が作られない）
  - _Boundary: C6 作成・再開_
  - _Requirements: 1.4, 7.1_

- [x] 8. 公開の計画と承認の照合（U1）
- [x] 8.1 計画の保存と、照合項目の作成
  - `pr --dry-run` で計画を作り、作業状態ファイルの `plans` に保存する。照合項目（workId・branch・headSha・pushUrl・pushBranch・repoId・base・targetClass・title・bodySha256）から計画 ID を作る。createdAt は照合しない（完了の判定: 同じ内容の計画は同じ ID になり、createdAt だけが違う計画は一致する）
  - remote への書き込みは行わない（完了の判定: dry-run の前後で remote の ref が変わらない）
  - 恒常的な分岐元（`baseBranches`）の PR の経路（`base-pr.mjs`）も、同じ `pr --dry-run`・`--confirmed` の計画と照合を通す。5.4 の時点では分岐元の経路は `--dry-run` を受け付けず使い方の誤り（終了コード 2）になる（`--template` は雛形を出す）ため、この項で分岐元の計画の保存・照合・消費を実装する（完了の判定: 分岐元から `pr --dry-run` で計画が作られ、`--confirmed` が保存済みの計画を照合してから PR を作る。保存計画の無い承認は実行されない）
  - 試験は最小限にとどめ、全体の再整理は `brw-test-rebuild` が行う
  - _Boundary: C7 公開・片付け_
  - _Depends: 5.4_
  - _Requirements: 1.5, 3.3, 4.3_

- [x] 8.2 `--confirmed` の照合と失効
  - `--confirmed` は対話端末からだけ受け付ける。実行時に照合項目を再計算して比べ、差があれば何も実行せず、差の項目名と再計画の 1 件を示す（完了の判定: headSha を変えた後の `--confirmed` が実行されず、差の項目名が出る）
  - 宣言・作業の禁止・作業の準備・push 先の版のいずれかが変わったら、`<キー>-changed` の理由で計画を失効させる（完了の判定: work restrict を後から加えた後の `--confirmed` が止まる）
  - 作業 ID が 0 件のときは、ID を自動選択せず、`brw resume` の 1 件を示して止まる。2 件以上のときは、ID を自動選択せず、`work list` の 1 件を示して止まる。どちらの場合も計画を作らないことを試験する（完了の判定: 0 件では `brw resume` が、2 件以上では `work list` が示され、計画が作られない）
  - 2 件以上のときは、利用者が ID を明示で選んだ後にだけ `pr --dry-run --work <id>` で計画を作る（完了の判定: 明示選択の後に計画が作られる）
  - _Boundary: C7 公開・片付け_
  - _Depends: 8.1_
  - _Requirements: 1.5, 3.3_

- [x] 8.3 状態ロックで計画を消費し、headSha を固定する
  - 状態ロック（既存の `update` と `acquire`）の中で、計画を consumed にし、承認した headSha を `started.push` に記録する。push はその SHA を refspec に固定する（完了の判定: 2 つの `--confirmed` を同時に実行すると、片方だけが実行され、もう片方は `plan-not-found` で止まる）
  - 失敗しても、計画を再利用させない（完了の判定: 失敗後に同じ計画で再実行すると止まる）
  - _Boundary: C7 公開・片付け_
  - _Depends: 8.2_
  - _Requirements: 1.5, 7.4_

- [x] 8.4 PR の直前と直後に遠隔の head を確認する
  - PR の作成・再利用の直前に、遠隔の head が headSha と一致するか確認し、一致しなければ PR を作らず停止して報告する。直後にも確認し、不一致なら PR の番号と URL と不一致の事実を報告する（完了の判定: 直前の不一致で PR が作られない）
  - 公開が成功したとき、PR の URL を報告する。同じ引数で `pr` を再実行しても PR が増えず、既存の PR を再利用する（完了の判定: 再実行の前後で PR の数が同じで、URL が報告される）
  - _Boundary: C7 公開・片付け_
  - _Depends: 8.3_
  - _Requirements: 1.5_

- [x] 8.5 承認を要さない公開の経路
  - 宣言の autoApprove で確認省略の対象になる push と PR は、計画を保存してから同じ消費の手順で続けて実行する（完了の判定: autoApprove の対象の `pr` が `--confirmed` なしで完了し、対象外の `pr` は止まる）
  - _Boundary: C7 公開・片付け_
  - _Depends: 8.3_
  - _Requirements: 1.5, 2.6_

- [x] 8.6 承認が要る `pr` が、承認の前に公開しないことを確認する
  - `push` が確認省略の対象で `pullRequest` が対象外の宣言（`autoApprove: { push: true, pullRequest: false }`）のとき、`pr` は push も行わず、計画を保存して承認の案内で全体を止める（push の自動実行は、PR も自動のときだけ。完了の判定: この宣言で `--confirmed` なしの `pr` が remote の ref を変えない。既存の試験 `brw-pr-handoff/1.4`（push 済みからの PR 承認の続き）と `tests/pr-flow.mjs` の 8.5 の試験を合わせて更新する）
  - 承認が要る `pr` を `--confirmed` なしで実行したとき、計画を保存して承認の案内を示し、remote の ref と PR の数が変わらないこと（完了の判定: 実行の前後で remote の ref と PR の数が同じ）
  - 同じ作業で有効な計画は最新の 1 件だけであり、古い計画は `--confirmed` で使えないこと（完了の判定: 計画を 2 回作ると、古い計画 ID の `--confirmed` が `plan-not-found` で止まる）
  - 承認の照合と消費は、状態ロックの中で行われること（完了の判定: 同時の 2 つの `--confirmed` の試験で、公開が 1 回だけ起きる。8.3 と同じ試験で確認する）
  - _Boundary: C7 公開・片付け_
  - _Depends: 8.3_
  - _Requirements: 1.5, 3.3, 7.4_

- [x] 8.7 公開の後に片付ける
  - PR の作成が成功し、宣言の cleanup が有効なとき、worktree とローカルのブランチを片付ける。`finish` は取り込み済みの作業ブランチを片付ける（完了の判定: PR 後に worktree とローカルのブランチが消え、`finish` で取り込み済みの作業が消える）
  - _Boundary: C7 公開・片付け_
  - _Requirements: 1.6, 6.4_

- [x] 9. 補助手順を残す範囲に絞る
- [x] 9.1 残す補助手順の動作を確認する
  - `resume-record`・`tidy`・`work-remainder`・`carry` と、`cleanup` だけを残し、ほかの補助手順の参照を外す。`cleanup` は内部モジュール `cleanup.mjs` として残し、宣言の `afterPublish.cleanup` の項目とともに使う（公開コマンド `brw cleanup` は持たない）（完了の判定: 残す 5 件以外の補助手順が呼ばれない。`brw cleanup` が一覧に無い）
  - 作業内外の変更を含む状態で公開し、作業外の変更が作業の変更とは別のコミットになり（メッセージは `chore: 作業外の変更（ボーイスカウト）` で始まり、本文にファイルの一覧を持つ）、PR の本文の「作業外の変更」の節にファイルの一覧を載せられることを確認する（完了の判定: 作業のコミットと作業外のコミットが分かれ、作業のコミットの差分に作業外のファイルが無い。PR 全体の差分には両方のコミットが含まれる）
  - _Boundary: C8 補助手順_
  - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

- [x] 9.2 Stop と `guard --finish` の残り案内をそろえる
  - 公開後の自動再開通知の撤去と明示再開の挙動の更新は `brw-pr-handoff` 群 11 が扱う。9.2 では終了時の残り案内に対象を絞る。
  - Stop と `guard --finish` の残り案内（未 push だけの場合、未コミットの変更がある場合、その両方の場合）を、結論・次に実行する 1 件・理由の 3 行の形に整える。旧い案内（brw-enforcement 要件 2.9〜2.19）が持つ項目 — この作業の変更だけを扱い他の作業のものは報告して終了、秘密情報らしいファイルを commit しない、push の失敗時は成功した処理・未完了の処理・失敗理由を報告し変更が手元に残ることを示す、対象の worktree とブランチを示す、押し先は upstream の追跡先ブランチ名とリモートを確かめる — を失わない形にする（完了の判定: 3 つの場合のそれぞれで、案内が 3 行以内で 2 行目が 1 件のコマンドになり、上の項目が案内に残る。4.4 の記録と `4.4-full-attempt.patch`（~/.cache/cc-sdd-bootstrap-scratch/）の試行を参照）
  - _Boundary: C8 補助手順_
  - _Requirements: 3.1, 3.4, 3.5, 3.6, 3.7, 6.3, 7.1_

  - 検証: 自己テスト 4,037 件が成功。Claude Code の週次利用上限のためレビューはインラインで APPROVED。

- [x] 10. 旧い形の試験を整理する
- [x] 10.1 削除したコマンドを呼ぶ試験を置き換えるか記録し、残りの試験の成功を確かめる
  - 削除した `merge`・`hook`・`pr-template`・`publish`・`pause`・`setup --migrate` を呼ぶ試験と、`tests/agent-hooks.mjs` の「`brw guard` は取り込み・fetch を判定せず常に通す」の試験を、新しい形の試験に置き換えるか記録する（完了の判定: 試験の一覧で、旧い形の試験が残らないか記録されている）
  - 記録して除外した旧形式の試験は、selftest から外す（または新しい形に置き換える）。完了時点で selftest は終了コード 0 にする
  - あわせて、削除した `brw publish` を確認省略の対象として扱う判定（`scripts/decide.mjs` の `publishCall`・`PUBLISH_OPTS`）と、対応する試験（`tests/agent-hooks.mjs` の `publishCmd`、`tests/publish-cli.mjs` の 411 行付近、`tests/integration-publish.mjs` の試験専用の実行口 `tests/support/publish-stage-runner.mjs`）を、`pr --confirmed` の経路に置き換えるか撤去する（5.1 のレビューで見つかった後始末。完了の判定: `publishCall`・`PUBLISH_OPTS` がコードに残らない）
  - 記録した試験（置き換えか記録の対象）を除く、残りのすべての試験（`node tests/selftest.mjs` を含む）が成功する（完了の判定: 未除外の試験の失敗が 0 件。失敗の記録は調査用であり、完了の条件を満たすためには使わない）
  - _Requirements: 7.2_

- [x] 11. 非回帰と境界の確認
- [x] 11.1 守る振る舞いの結果が変わらないことを確認する
  - 保護ブランチの拒否、作成、再開、公開、片付け、宣言の無いリポジトリの通過を、1.1 の基準と比べる（完了の判定: 基準との差が、U3 の guard の取り込み判定と旧い形の削除だけである）
  - 1.1 の代表入力の表と同じ入力で判定を比べ、差が U3 の guard の取り込み判定と、旧い形の削除だけであることを確かめる（完了の判定: 表の各行で、差が許容された 2 種類に限られる）
  - _Depends: 4.6, 5.1, 6.2, 7.2, 8.7, 9.1, 9.2, 10.1_
  - _Requirements: 7.1, 7.4_

- [x] 11.2 入口の手順を変えないことを確認する
  - Claude の plugin の導入、Codex の導入、フックの信頼の登録、クラウド・CI での導入の、それぞれの経路の手順を確認し、入口の記述と振る舞いに変更が無いことを確かめる（完了の判定: 4 つの経路の確認記録が残り、差が無い）
  - _Depends: 4.1_
  - _Requirements: 7.3_

- [x] 11.3 手順書の文章を完了の条件にしない
  - `SKILL.md`・`AGENTS.md`・`references/` の文章の直しは本仕様の完了条件に含めず、`brw-entry-unify` に残す。更新手順は `brw-entry-unify` が 1 か所に書く。本仕様はその参照だけを残す。`SKILL.md`・`references/` は本仕様では意図的に更新しない。`brw-core-slim` の完了から `brw-entry-unify` の完了までは、手順書が削除済みのコマンドを案内する過渡の状態になる（roadmap「共通の制約」）。この間は `brw-core-slim` の完了と `brw-entry-unify` の実装を同じリリースにまとめる（完了の判定: 本仕様の完了の記録に手順書の文章と移行の手順の項目が無い。過渡の状態が記録されている）
  - _Requirements: 5.5, 7.5_

- [x] 12. 未確認の修正を実装時に確かめる
- [x] 12.1 `EnterWorktree` の判定を、既存の `judgeEnterWorktree` の許可と照合する
  - 次の 4 入力と期待する判定を試験する（完了の判定: 4 件すべてが期待どおり）。新規の作成は deny。配置先の中で開発ブランチとして検証できた既存 worktree への移動は allow。配置先の外への移動は deny。検証できない移動（ブランチが不明、宣言に無いブランチ）は deny で、`brw check` を示す
  - 既存の `judgeEnterWorktree` の許可と食い違う入力が無いことを比べる
  - 試験は最小限にとどめ、全体の再整理は `brw-test-rebuild` が行う
  - _Depends: 3.3_
  - _Requirements: 1.4, 7.1_

- [x] 12.2 作業 ID が複数のときの `work list` の案内を確かめる
  - `pr` が ID を自動選択せず、`work list` の 1 件を示すことを確認する。`work list` の一覧に作業 ID・ブランチ・作成時刻・準備状態が出ることを確認する。利用者が ID を明示で選ぶ前には計画を作らず、選んだ後に計画を作り、最上位のコマンドが 9 件のままであることを確かめる（完了の判定: 上の 4 つの確認がすべて通る）
  - _Depends: 5.2, 8.2_
  - _Requirements: 3.3, 4.4_

- [x] 12.3 確認省略の入口別変換を確かめる
  - Claude の PreToolUse と Codex の PermissionRequest で、同じ `allow` の判定が表どおりの形で返ることを確認する。同じ `ask` の判定について、Claude は `ask` を返し、Codex は `ask` を返さないことも試験する（完了の判定: 両入口の試験が通る）
  - _Depends: 4.2_
  - _Requirements: 2.6, 2.7_

## 未確認の修正（実装時のタスクレビューで確かめる）

次の修正は、再確認を行わずに利用者が承認したものである。本文には反映済みだが、レビューでは確かめていない。実装時に、対応するタスクの完了の判定で確かめること。

1. 8.2: 作業 ID が 0 件のときは `brw resume`、2 件以上のときは `work list`。どちらも計画を作らないことを試験する。
2. 1.1・11.1: 代表入力の表（宣言・状態・入力・期待する判定）を記録し、変更後に比べる。
3. 8.x: 公開成功時の PR URL の報告と、同じ引数の再実行で PR が増えないこと（8.4）。
4. 2〜9: 各大項目の完了の判定に、その段階の守る振る舞いの回帰確認を含める（冒頭の注記）。
5. 11.1: 依存に 6.2・9.1・9.2・10.1 を加えた。
6. 12.1: `EnterWorktree` の 4 入力（新規、検証済み既存、配置先の外、検証不能）と期待する判定。
7. 10.1: 完了の条件は、未除外の試験がすべて成功すること。失敗の記録は調査用。
8. 4.6・11.2・12.x: 依存の付け方（4.2・4.3、4.1、3.3・5.2・4.2 など）を、タスクの `_Depends:_` に反映した。
- 2026-12-01 の決定: 要件 5.2 は「旧い項目の通知を出さない」に変更した（利用者の決定）。要件 3.8 に、見出し・判定の記号は英語のままでよいと注記した。`brw-prune` が足した `ignored`・`DROPPED_KEYS`・`check` の 1 行は 6.1 で削除する。
- 1.1・1.2 の記録（2026-12-01）: 基準の自己テストの結果、代表入力 11 件の判定の表、守る振る舞いと試験の対応は `baseline.md` に残した。基準は終了コード 0・失敗 0 件。11.1 はこの表と比べる。
- 2.1 の記録（2026-12-01）: `render` は、使えないコマンド（無い・プレースホルダ・改行）を `brw check` の 1 件に置き換え、結論・補足・コマンドを `sanitize`・`redactSecrets` に通す。レビュー（2 回目）の任意の提案: 伏せ字が入ったコマンドは実行できない形になるため、`brw check` に落とすほうが要件 3.2 に整合する。2.2 で案内を移すときに、資格情報を含むコマンドを渡さない前提で扱い、必要なら `usableCommand` を直す。
- 2.2 の記録（2026-12-01）: 決定 — 案内は 3 行（見出し＋結論 / 次に実行 / 理由 1 行）、`作業場所:`・`BRW 案内:` の行は外す（`brw-branch-gate` 4 は要件 3 に統合）、2 手の案内は 1 件（`--carry` は理由で触れる）、使い方の誤り・成功・進捗は変えない。Stop の残り案内（`remainderGuidance`・`publishGuidance`）は 4.4・9.2 で扱う。削除予定のコマンドの参照の差し替えは 5.1 に追記した。
- 2.2 の任意の改善（レビュー）: (1) `guidance.mjs` にコメントを 1 行足す（呼び出し側はプレースホルダをクォートで包まない前提）。(2) `scripts/cleanup.mjs:57` の旧置き場の案内で、`finishBlocker` の戻り値に `next` を持たせ、2 行目を `git worktree move …` にする。どちらも、関連するタスクのついでに行ってよい。
- 3.1 の記録（2026-12-01）: 独立レビュー（Codex）が 3 回続けて、例外時の判定の別の抜け道を指摘した。原因調査（Codex）の結論: 「無関係」を禁止の列挙で見分ける方針が原因で、未知の操作を許可していた。確実な読み取りの許可リストだけを通し、それ以外を止める方式（案 A）に直す。要件 2.5（止める側に倒す）の範囲内で、人間の判断は不要。
- 3.1 の追記（2026-12-01）: 4 回目の独立レビューが、Git の設定依存（外部 diff・textconv・リモートヘルパー）で別プログラムが起動しうると指摘した。コマンドの文字列だけで Git の読み取りの安全性は保証できないため、例外時は `git`・`gh` をすべて止める方式に単純化した（要件 2.5 の安全側の原則の範囲内。タスクの旧い文面「読み取りは止まらない」は、Git の読み取りについては緩める）。例外は内部エラーの異常時に限られ、案内は理由と `brw check` の 1 件。
- 3.1 の追記 2（2026-12-01）: 6 回目の独立レビューが、例外時に `other-mcp`（識別できない MCP）と `Agent`・`Skill` などの委任系ツールが pass になる点を指摘した。例外時の方針を、ツールの種類にも一貫して適用する: 通すのは、読み取り専用の既知のツール（`Read`・`Glob`・`Grep`・`LS`・`TodoWrite`）と、Bash の少数の許可形だけ。それ以外のすべてのツール（MCP 全般、`Agent`・`Task`・`Skill`・`Write`・`Edit`・`NotebookEdit`・`WebFetch`・未知のツール）は止め、理由と `brw check` の 1 件を示す。例外は内部エラーの異常時に限る。
- 3.2 の記録（2026-12-01）: 素の `git switch -c`・`git checkout -b` は両入口で deny（コード `gate-plain-create`）にした。素の作成以外の書き換え（再開・`git branch`・`git worktree add -b`）は 3.2 の範囲外で、4.1 に廃止を追記した。独立レビュー（Codex）の指摘: 拒否の案内が、対象のディレクトリ（`cd <dir> &&`・`git -C <dir>`）を落とすと、別の場所で実行されうる。
- 3.2 の追記（2026-12-01）: 独立レビュー（Codex）が 3 回続けて、案内の対象ディレクトリの食い違い（対象を落とす／`..` とシンボリックリンク／伏せ字／`CDPATH`）を別々に指摘した。原因調査の結論: 「元のコマンドの `cd`・`-C` のシェルでの意味を再現して対象を確定する」方針が原因で、例外を足しても収束しない。対象を移す構文は再現せず `brw check` にする方針に直す（要件 3.4 の範囲内。人間の判断は不要）。`targetMatches`・`targetVerified` の再現処理は整理する。
- 3.2 の完了の記録（2026-12-01）: 独立レビュー 8 回（Codex）と原因調査 1 回を経た。教訓: (1) 案内の「対象ディレクトリ」を、元のコマンドの `cd`・`git -C` の意味を再現して確定する方針は収束しない。対象を移す構文は `brw check` にする。(2) `brw guard` は、フックと別の判定の入口（`denyOfCommand`）を持つため、フックだけを直すと抜けが出る。実装者が `env -C /other git switch -c` が `guard` を通る既存の不具合を見つけて直した。`guard` を `decide` に接続する 4.3 で、判定の入口を 1 つにする。4.3 の試験に、次の入力を入れること: `env -C /other git --work-tree /other switch -c dev/foo`・`env -C /other git --git-dir /other/.git switch -c dev/foo`・`git -c core.x=1 --work-tree /x checkout -b dev/foo`・`sudo git --work-tree /x switch -c dev/foo`、止めてはいけない入力 `git branch --list`・`git checkout main -- file`・`git worktree list`・`git switch dev/foo`。暫定の過剰拒否（`env -C /tmp git log --grep switch` が `guard` で止まる）は、4.3 の統一で解消を確認する。
- 3.3 の記録: 実装は 3.1・3.2 で条件を満たしており、試験の追記のみ。レビューの指摘「旧置き場（`.claude/worktrees`）の worktree への path は 2 行目が `git worktree move` で `brw check` ではない」は、旧置き場専用の拒否（`gate-enter-legacy`）で移動手順を出す既存の規則のため範囲外とし、変更しない。
- 3.4 の記録: 形を確定できない入力は、作業ディレクトリが宣言のある（壊れた宣言を含む）リポジトリのときだけ deny（`undecidableShape`）。JSON 不正・非オブジェクト・cwd 不明・宣言の無いリポジトリは、3.5 と enforcement 6.1 の契約どおり pass のまま。Git を起動できず `repoRoot` が null になる場合は未導入と区別できず pass になる（設計上の限界）。例外時の判定（`exceptionDecision`）は従来どおり形が不明なら deny。
- 3.5 の記録: 実装は既に満たしており、試験のみ追加。要件 1.7 の「導入していない」は、プラグイン設定も宣言も無い状態（`unmanaged`）を指す。プラグイン設定だけがあり宣言が無い状態（`setup-only`）は導入の途中として従来どおり止める（`declaration-missing`、変更しない）。cwd 無し・存在しない cwd の git・gh は 3.4 の方針で deny のまま。`brw guard "<コマンド>"` が出す `[allow] ` は既存の固定された出力で、3.5 の「出力が無い」はフック経路を指す。
- 4.1 の記録: 書き換え（再開・`git branch`・`git worktree add -b`）を廃止し、deny（`gate-resume`・`gate-branch-create`）と 1 件の案内にした。`git branch <名前>` の案内は `brw create <名前>`（ブランチだけを作る `--branch-only` は案内しない。利用者の判断が要るときは別途）。`tests/real-env/placement-e2e.mjs` の旧期待（`updatedInput`）は brw-test-rebuild で削除・統合される予定のため触らない。拒否の文面に残る旧語（「置き換えられません」など）の統一は 9.2 の案内の整理で行う。`proc` の期限の試験は負荷で一時的に落ちることがある（単独では通る）。
- 4.2 の記録: 実装は既に変換表どおりで、試験のみ追加。要件 2.6 の「フックと `guard` で同じ結果」の確認は 4.3 の完了時に行う。
- 4.3 の記録: `guard` は `decide("claude","PreToolUse",…)` の結果を使い、deny・ask は案内付きで終了コード 1、allow・pass は `[allow] `（固定形）で 0。`git pull --rebase origin main`・`git merge main`・`gh pr merge` は guard でも拒否される（旧 5.2 の「取り込みは判定しない」を U3 に合わせて改定）。旧 `judgeCommand` は `hook` コマンドが使うため 4.5 まで残す。4.6 の試験に、`ask` を返す操作（`git update-ref`）と宣言の無いリポジトリの例を含める。
- 4.4 の記録（逸脱）: `guard --finish` は、HEAD の時点で Stop と同じ残りの判定（`remainderGuidanceForCwd`）を使い、未 push があれば終了コード 1 になり、案内に `git push` の手順を含む。タスクの「1 件の案内」の形（3 行）に畳む試行を 5 回行ったが、旧い案内の項目（brw-enforcement 要件 2.9〜2.19: 秘密情報の注意、失敗時の報告項目、対象の表示、押し先の確認など）を 3 行に収めきれず、独立レビューが毎回それらの欠落を指摘した。案内の整形を 4.4 で行うのは範囲が大きすぎると判断し、コードを取り下げた（試行は `~/.cache/cc-sdd-bootstrap-scratch/4.4-full-attempt.patch` に残す）。整形は 9.2 で、未コミットがある場合と合わせて一度に行う。4.4 のコードの変更は無い。
- 4.5 の記録: `judgeCommand`・`pushTargets`・`autoApprovable`・`hook`・`merge` と、旧「フック用」節の補助関数を削除した。旧 autoApprovable の確認省略の試験は削除し、守る振る舞いは `decide` の試験に向け直した。`git push --no-verify` は確認省略の対象から外した（旧 autoApprovable と同じ。`PUSH_SAFE_FLAGS` から削除。以後は deny `unresolved`）。タグの push・宣言不正・`--all` の期待値は deny（decide の golden と同じ）。案内文の `brw merge` は `git merge <実在名>` または山括弧なしの文に直した。残件: `ALT_SYNC`・`ALT_PULL_PLAIN` の `<基底>`・`<その作業ツリー>` のプレースホルダ（5.1 で扱う）、SKILL.md 152・172 行と references/setup.md 95 行の `brw merge`（brw-entry-unify 4.3・4.4・5.1・5.2 で書き直し・退役）。
- 4.6 の記録: 同値性は、(1) 3 経路（Claude PreToolUse・Codex PreToolUse・Codex PermissionRequest）の `decide` の結果（code・verdict・理由・案内）の完全一致、(2) deny・ask の guard 出力（`[verdict] ` を除く）とフックの理由文の完全一致、(3) Codex の verdict と guard の終了コードの対応表、で固定した。allow の理由は、guard が従来どおり固定の `[allow] `（2.19 の固定、4.3 の決定）、フックは理由を返す、という非対称を契約とする。code は guard の出力に出ないため、decide の結果の比較で確かめる。不明な cwd の guard 側は試験できない（guard は自分の cwd を使う）。
- 順序の変更（5.1 の実装担当の指摘による）: 5.1 の差し替え先（`pr --template`・`pr --dry-run`・`work pause`）は 5.3・5.4 で作るため、実装の順序を 5.4 → 5.3 → 5.2 → 5.1 → 5.5 に入れ替える（5.1 に `_Depends: 5.3, 5.4_` を足した）。5.1 の完了時に、案内・試験の文言から削除したコマンドの参照を一括で消す。`tests/real-env/` の `brw pr-template` の参照は、brw-test-rebuild が実環境の試験を整理する（削除・統合）ため、この仕様では触らない。
- 5.4 の記録: `pr --template`（`pr-template` と同じ関数）・`pr --dry-run`（計画を作って保存・表示。push・PR は行わない）を実装し、`pr` の内部の計画は `runPlan` を直接呼ぶ形にした。`--confirmed` は入口で非対話端末を副作用より前に止める（分岐元・公開済み・開発ブランチの 3 経路で試験）。旧入口（`publish`・`pr-template`・`work plan`）は 5.1 で削除する。`pr --dry-run` は準備（`work ready`）を行わず、計画の保存は作業ごとに 1 件（`work.plan`）。`plans` 配列・consumed・照合項目の一式は 8.1〜8.3、分岐元の `--dry-run` は 8.1、複数作業の案内（`work list`）は 5.2・8.2 の担当。
- 5.2 の記録: `create --branch-only`・`finish --merged` を削除（使い方の誤り、終了コード 2）。`--base` は共通の `baseValueOf` で全件を副作用の前に検査する（値の欠落・空文字・`--` 始まり・異なる値の重複は終了コード 2）。`work list` を新設（この worktree の作業状態ファイルを読み、作業 ID・ブランチ・作成時刻・完了の申告の有無を出す。ID は自動選択しない）。`finish --merged` の一括片付けは無くなり、`brw finish <ブランチ>` を 1 件ずつ実行する（設計の削除の表どおり）。残件: SKILL.md の `--branch-only`・`--merged` の記述と `evals/cleans-up-merged-worktree/graders/01-check.md`（brw-entry-unify・brw-test-rebuild で書き換え）。
- 5.3 の記録: `work pause --work <id> --reason <理由>` を追加（旧 `pause` と同じ `cmdPause` を呼ぶ）。`work` の usage は start|resume|restrict|ready|pause|list の 6 件。最上位の `pause` と `work plan` は 5.1 で削除する（暫定で残す）。5.1 で、`publish-cli.mjs:395` の `brw pause` の案内と、旧入口を呼ぶ試験（`tests/publish-cli.mjs` の 157・159・421 行、`tests/integration-publish.mjs:219`）を `work pause` へ向け直す。
- 5.1 の記録: 最上位は guard・create・finish・resume・pr・check・setup・work・pr-merge の 9 件。削除した `hook`・`merge`・`pr-template`・`publish`・`pause` と `work plan` は終了コード 2 と代わりの 1 行を返す（ディスパッチ・削除案内の表とも `Object.hasOwn` で自分のプロパティだけを見る）。案内の参照は `pr --template`・`pr --dry-run`・`pr --confirmed`・`work pause`・素の `git merge` に差し替えた。承認の全文は `brw pr --confirmed --work <id>`。`ALT_SYNC`・`ALT_PULL_PLAIN` の名前のプレースホルダは除いた。残件（5.1 のレビューの提案）: `pr-flow.mjs` の完了申告不足時の補足と `decide.mjs` の `pr-merge` 拒否時の補足に、山括弧入りの実行例が残る（9.2 の案内の整理で具体的な文章にする）。`decide.mjs` の `publishCall`・`PUBLISH_OPTS` と試験専用の実行口 `tests/support/publish-stage-runner.mjs` は 10.1 で撤去する。
- 5.5 の記録: `setup --migrate`・`--keep-confirm` と `runMigrate`・`migrationOf`・`show`・`KEEP_CONFIRM` を削除（`setup` は引数を取らず、渡すと終了コード 2）。旧パス移行の試験 4 件は、`runMigrate` の動作だけを固定していたため削除した。`setup` の旧パス注意文は `brw check` を指す。`check` が旧パスの更新手順を出すのは 6.2（担当を追記）。README.md:18、references/setup.md:139・140・144、references/config.md:20・44 に `setup --migrate` の記述が残る（brw-entry-unify が書き換える）。
- 6.1 の記録: 認識する項目は 9 件（`protectedBranches`・`baseBranch`・`baseBranches`・`workBranches`・`namePattern`・`maxNameLength`・`autoApprove`・`afterPublish.cleanup`・`pullRequest.language`）。認識しない項目は、未知の上位キーも `autoApprove`・`afterPublish`・`pullRequest` の未知の下位キーも、不正にせず判定・既定値・案内にも使わない（`normalizeConfig` の結果にも残さない）。`ignored`・`DROPPED_KEYS` と `check` の注意の 1 行を削除した。決定: (1) 誤記した下位キー（`autoApprove.pushs`・`afterPublish.cleanups` など）は「キーが無い」のと同じ扱いで既定値になる（要件 5.2 の帰結。新しい危険は増えない）。(2) `autoApprove` の未知の下位キー（例: `merge`）も無視する。(3) `maxNameLength` は 1 以上の整数に限る（下限を新設。上限は設けない）。(4) 値が不正な認識項目は、複数あっても理由を 1 行にまとめて示す（「、」連結）。
- 6.2 の記録: 旧パス（`.claude/branch-release-workflow.json`）は読まない（`configRel` は常に新しいパス）。旧パスだけのリポジトリ（`legacyOnlyDeclaration`）では、Git・GitHub の書き込みを `legacy-declaration` で deny、`create`・`resume`（引数なしの一覧を含む）・`pr`・`work start`・`work ready`・`finish`・`pr-merge` は副作用の前に止めて終了コード 1、`check` は更新手順（`git mv .claude/branch-release-workflow.json .branch-release-workflow.json`）を 1 件示す。読み取りは通る。`setup` は旧パスだけのとき導入（フック登録）を行わず終了コード 1。`work pause`・`work resume`・`work restrict`・`work list` は宣言を読まず作業状態だけを扱うため検査しない（Git・GitHub への書き込みではない）。旧パスで導入済みの利用者は、新しいパスへ移すまで書き込みが止まる（移行手順書は brw-entry-unify で整合させる）。残件: 旧パスだけの回帰試験にブランチ作成・worktree 作成・PR 作成・log・diff・fetch・`pr-merge` を個別に足す（11.x の非回帰の試験で扱う）。
- 7.1 の記録: `create` の実装は 5.2 の整理で既に `create <名前> [--base <ブランチ>] [--carry]`・配置先 `<本体>/.worktree/`・`--carry` の移動を満たしていた。不足していた「`--base` 省略は宣言の baseBranch から、`--base` はその値から分岐する」の直接の試験を足した。提案（任意）: 宣言値を別名にして HEAD・宣言値・明示指定をそれぞれ異なるコミットにする（固定値・HEAD の誤実装も検出）。
- 7.2 の記録: `resume` の順序は既に設計どおり（旧パス検査 → 引数解析 → 最新化 → ブランチ判定 → fetch → worktree 作成）。不足していた試験（最新化の失敗時に作業場所・参照が作られないこと、保護ブランチの判定より前に最新化が止まること、知らせが先に出ること）を足した。提案（任意）: 試験の `dev/undeclared-zz` は宣言の `dev/*` に一致するため、宣言外の名前（例 `feature/zz`）にすると説明どおりのケースになる。出力順の検査は標準出力と標準エラーを同じストリームにまとめると直接検証できる。
- 8.1 の記録: 計画は状態ファイル直下の `plans` 配列に保存する（分岐元の計画は作業 ID を持たないため作業 ID は null。同じ作業・ブランチの有効な計画は 1 件。旧い `work.plan` は読まない）。計画 ID は 10 項目（workId・branch・headSha・pushUrl・pushBranch・repoId・base・targetClass・title・bodySha256）の辞書順キーの正規化 JSON（欠落は null）の SHA-256 の先頭 16 桁。pushUrl・title は原文を状態に残さないため SHA-256 で保存する。pushUrl は `git remote get-url --push` の値を `normalizePushUrl` で正規化（http・https の userinfo とコロンを含む userinfo は除く、ssh のユーザー名は残す、scp 形式は `ssh://` に直す、ポートは残す）。分岐元の経路（`base-pr.mjs`）にも `--dry-run` と計画の保存を入れ、承認が要る経路は案内の前に計画を保存する。分岐元の `--dry-run` は fetch とローカルの fast-forward を行う（remote への書き込みなし）。残件: 題名・本文ファイル無しの dry-run の計画に、後で題名・本文を変えて `--confirmed` しても止まらない（8.2 の再計算と比較で閉じる）、`consumed` への遷移（8.3）、分岐元の autoApprove の経路（8.5）。URL の `.git` 接尾辞・パスの大文字小文字は別 ID になりうる（許容）。
- 8.2 の記録: `--confirmed` の順序は「対話端末の確認 → 版の確認（宣言・禁止・準備・push 先。違えば `<キー>-changed` で計画を失効）→ GitHub で repoId を取り直す（失敗なら何も実行せず、元の引数を保持した `pr --confirmed` の 1 件）→ 10 項目の再計算と比較（差があれば項目名と `pr --dry-run` の 1 件）→ `checkPlan` → 公開」。分岐元（`base-pr.mjs`）も、取り込み（fetch・fast-forward）より前に、宣言と push 先の版・遠隔の分岐元の head（`ls-remote` で読むだけ）・repoId を保存計画と比べる（分岐元の計画に `versions: { declaration, destination }` を保存）。作業 ID は進行中（公開済み以外）の作業を数え、0 件は `brw resume`、2 件以上は `brw work list` の 1 件を示して計画を作らない（`--work <id>` の明示で計画を作れる）。版のキー名は `destination-changed`（design U1 の `destination` と一致）。表示用の `displayArgsOf` が明示された `--target` を保持する。残件（FYI）: 作業側の `expirePlan` の更新失敗を確認していない（失効の更新に失敗しても公開には進まないが、計画が有効のまま残る。8.3 の状態ロックの整理で扱う）。`pr --confirmed` の行は 500 字を超えると `brw check` に戻る。
- 8.3 の記録: `--confirmed` の照合に成功し実行に入る瞬間に、状態ロックの中で有効な計画を再確認し、計画を `consumed`（`consumedBy` は push・pr、`consumedAt`）にして、承認した headSha を `started.push`（`{at, oid, execution, planId}`）に記録する（HEAD が承認 headSha と一致するときだけ）。push は承認 SHA の refspec に固定。2 つの `--confirmed` の同時実行は片方だけが実行され、もう片方は `plan-not-found`。失敗後も計画は `consumed` のまま再利用できない（再実行は `pr --dry-run` の計画のやり直し）。同じ公開の続き（push 成功後の PR 段階、PR 承認待ちで止まった後の再実行で push を飛ばす）は、消費済みの計画でも許可する（`continuingPlanOf`: push 成功・`started.pr` 未開始が必須、PR の結果が失敗・禁止なら使えない）。分岐元は取り込みの後・PR 作成の前に `consumeBasePlan`（started の記録なし、`plan.consumedBy = "pr"`）。作業側 `expirePlan` の更新失敗は止める。残件（FYI）: 直接の API（`runPublishPr`）を CLI を経ずに呼ぶと、PR 段階が結果を記録せず停止した後に消費済み計画で再入でき、題名・本文を計画項目と照合しない（CLI は `pr-flow.mjs` で再照合するため到達しない。必要なら gate の停止も `started.pr` 相当で記録する）。分岐元の fast-forward 後・消費前の失敗は、ローカル更新済みで計画が有効のまま残る（案内は出る）。`--confirmed` の CLI 全体で push と PR が各 1 回以下であることの試験は 11.x で補う。
- 8.4 の記録: PR の作成・再利用の直前（再利用経路・作成経路の両方、GitHub への書き込みより前）に遠隔の head を読んで承認した headSha と比べ、一致しない（`remote-mismatch`）・読めない（`remote-unconfirmed-before`）なら PR を作らず止める（`started.pr` は記録済みで計画は `consumed` のまま。`pr --dry-run` からやり直す）。直後にも確認し、不一致（`remote-mismatch-after`）・読めない（`remote-unconfirmed-after`）なら PR は取り消さず番号・URL・事実を報告する（記録は failed・作業は pushed）。CLI は「遠隔の head: <値>」または「確認できませんでした」を出す。公開済みの作業への同じ引数の `pr`（`--confirmed` を含む）の再実行は `workForPlan` を通さず、記録済みの PR URL を報告して書き込みを行わない（`afterPublish.cleanup` が有効なら従来どおり片付ける）。残件: 分岐元（`base-pr.mjs`）の PR 経路には直前・直後の確認が無い（8.5 の分岐元の経路で扱う）、`cleanup: true` の公開済み再実行で非対話端末の `--confirmed` が片付け前に拒否されることの試験（11.x）。
- 8.5 の記録: 分岐元（`base-pr.mjs`）の autoApprove の対象は、PR の作成が必要なときに計画を保存→`consumeBasePlan` で消費→作成の順で `--confirmed` なしに完了する（既存 PR の再利用では計画を保存・消費しない）。分岐元の PR の作成・再利用にも遠隔 head の直前（`remoteHeadStop`）・直後の確認を入れた（作業ブランチ側と共有）。直前の不一致・確認不能は PR を作らず止め、直後の不一致は番号・URL・事実を報告して終了コード 1。作業ブランチ側の auto 経路は既存の実装で動いており、試験を追加した。確認省略の値の解決は `evaluateAll` の 1 か所。残件: `push` が対象で `pullRequest` が対象外のときに push だけ行われる挙動は design U1 の「承認が要る `pr` は push と PR を行わず停止」に反するため 8.6 で直す（8.6 に追記）。`tests/integration-base-pr.mjs` の `worksOf` が読み込み失敗で `-1` を返し `keptOf` が `> 0` で判定するため、状態ファイルが壊れていても「作業の記録なし」と判定しうる（読み込み失敗は試験失敗にする。11.x で補う）。
- 8.6 の記録: 計画に `approvalHeld`（通常の承認が要る操作の一覧）を保存し（計画 ID の 10 項目には入れない）、`--confirmed` なしの `pr` は、承認が要る操作が 1 つでもあれば push も PR も行わず、計画を保存して承認の案内で全体を止める（`autoApprove: { push: true, pullRequest: false }` でも push しない）。承認後の `--confirmed` で push と PR を一緒に行う（push 済みからの続きは 8.3 の `continuingPlanOf` の経路を維持）。同じ作業の有効な計画は最新の 1 件だけで、古い計画 ID は `plan-not-found`。同時の 2 つの `--confirmed` は 8.3 の試験で検査済み。決定: 確認省略の push が有効で PR が `work restrict` で「禁止」のときは、push してから PR 禁止で止まる（承認ではなく禁止の扱い。変えない）。`approvalHeld` を持たない旧い計画は空配列として扱う（新規の計画から新しい挙動）。残件: 公開 CLI 全体での競合・重複防止の試験（11.x）。
- 8.7 の記録: 実装は既に要件どおりで、不足の試験を 1 件足した。対応づけ: PR 後に worktree とローカルのブランチが消える = `tests/pr-flow.mjs` の `brw-pr-handoff/1.2`、cleanup 無効なら残る = `brw-pr-handoff/5.5`、安全確認で残る = `tests/cleanup.mjs` の `brw-pr-handoff/4.3・4.5`、`finish <ブランチ>` で取り込み済みが消え未取り込みは止まる = `tests/selftest.mjs` の `branch-guard/AC-8`・`brw-core-slim/8.7`（ローカルのブランチの有無）と `tests/branch-ops.mjs` の `branch-ops/7.1`。`afterPublish.cleanup` の既定は有効（`lib.mjs`: `cleanup !== false`）。この追加はコードの変更を伴わないため、独立レビューは行わず、1 行の検査として親が差分を確認した。
- 9.1 の記録: 補助手順は `resume-record`・`tidy`・`work-remainder`・`carry`・`cleanup`（内部モジュール）の 5 件で、削除すべき呼ばれていない補助手順は無かった（`base-sync`・`base-pr`・`publish-pr`・`pr-template`・`hook-*`・`install-codex` などは補助手順ではなく核・入口の部品）。`brw cleanup` は一覧に無く、呼ぶと終了コード 2（`tests/prune-cli.mjs`）。作業外の変更は別コミットになり、PR の本文の「作業外の変更」の節に一覧を載せられる（`tests/pr-flow.mjs` の 2.1・`tests/tidy.mjs` が直接検査）。決定（文言の訂正）: 9.1 と要件 6.2、`brw-test-rebuild` の B31 は「PR の差分に含まれない」と書いていたが、別コミットも作業ブランチに入るため PR 全体の差分には必ず含まれ、文字どおりには満たせない。守る振る舞いの出典である `brw-pr-handoff` の要件 2（別コミット・本文の節に一覧）に合わせ、「作業のコミットに混ざらない（作業のコミットの差分に作業外のファイルが無い）」に訂正した。残件: `install-codex.mjs` は README・`references/setup.md` が導入の入口として案内している（11.2 の対象）。

- 10.1 の記録: 廃止した `merge`・`hook`・`pr-template`・`publish`・`pause`・`setup --migrate`・`work plan` は CLI の終了コード 2 の試験を維持する。旧 `publish` の特別な確認省略と専用統合ランナーを除去し、確認省略しないこと、現行の `pr --confirmed` の承認制約、U3 の guard の取り込み判定を既存試験で確認した。旧統合の 3a〜3d は現行の内部 API または `pr` の試験で対応。3e（403 後の再試行）・3f（応答喪失後の再利用）は内部 API の試験を残し、実 CLI の再試行は brw-test-rebuild に引き継ぐ。3g（push 成功後に遠隔 ref が進んだ場合の再試行）も旧ランナーから除外し、同仕様に引き継ぐ。自己テスト 4,002 件成功。末尾の未使用テスト補助削除後も `BRW_NO_GH=1 node tests/integration-publish.mjs` が成功。Claude Code の利用上限のためレビューはインラインで APPROVED。

- 11.1 の記録: 基準の代表入力 11 行を同じコマンドで照合した。フック判定と guard の終了コードは 9 行で一致し、差は素の作成を拒否する U5 と guard が取り込みを拒否する U3 の 2 行。旧パスだけの main の書き込みは拒否を維持し、理由のみ旧形式廃止に追従。保護ブランチ拒否・作成・再開・公開・片付け・宣言なしの通過は自己テスト 4,002 件の該当行で確認。Claude Code の利用上限によりレビューはインラインで APPROVED。

- 11.2 の記録: 基準 fb28117 との差分と自己テストで 4 経路を確認。Claude のプラグイン定義・フック登録は差分なしで plugin validate 成功（既存警告あり）。Codex の導入スクリプト・通常の setup の登録経路は同じ。フックの信頼は登録・診断が基準と同じで、自己テストで確認済み。クラウド・CI は導入手順と設定に差分なし。実クラウドへの再導入は行わず、設定差分とローカル試験で照合した。インラインレビュー APPROVED。

- 11.3 の記録: 基準 fb28117 から SKILL.md と references/ に差分がないことを確認。AGENTS.md は追跡外で、Git 上の比較対象に含めない。旧 CLI の案内が残る過渡状態はロードマップに記録済み。手順の更新・移行案内は brw-entry-unify が扱い、同じリリースにまとめる。インラインレビュー APPROVED。

- 12.1 の記録: EnterWorktree の 4 条件を既存の判定関数と自己テストで照合した。新規作成は deny、配置先内で検証できる開発 worktree は pass（既存どおり拒否応答なし）、配置先外と判定不能は deny で brw check を案内する。3.3 の既存試験で要件を確認できたため追加試験は不要と判断。インラインレビュー APPROVED。

- 12.2 の記録: 複数の未公開作業 ID がある計画・承認経路で work list を案内し、指定前には計画を作らず、指定後に選択した計画を作ることを既存試験で確認。最上位 9 コマンドも既存試験で確認。複数行それぞれの ID・ブランチ・作成時刻・準備の有無を試験に追加し、CLI スイート 34 件成功。製品コードは変更せず、インラインレビュー APPROVED。

- 12.3 の記録: C3 の変換表を 4.2 の試験で確認。同じ allow は Claude の PreToolUse と Codex の PermissionRequest だけが返す。同じ ask は Claude だけが返し、Codex は応答しない。4.6 で guard を含む判定の対応も確認。インラインレビュー APPROVED。

## 最終検証（2026-12-02）

- 実行タスク 40 件すべて完了。受け入れ条件 47 件を実装と試験に対応づけ、判断待ちで保留したタスクはない。
- 最終の自己テストは 4,011 件成功。代表入力 11 件の比較では、承認済みの U3 と U5 のみ判定と終了コードが変わった。`node scripts/brw.mjs check --branches-only` は整合性の問題なし。Claude のプラグイン検証は既存の警告付きで成功した。
- 8.3〜8.6 の記録から、同じ計画の同時承認で push と PR 作成が各 1 回になること、片付けが有効でも公開済み作業への非対話の再承認は書き込み前に止まること、分岐元 PR の統合試験で壊れた作業状態を読み込み失敗として扱うことを追加検証した。
- 残作業は cc-sdd-bootstrap の指定に従い Codex の実装エージェントで進めた。Claude Code の利用上限により、今回のレビューは指揮役がインラインで行った。実クラウドへの再導入とリリース CI の実行は行っていない。
- 廃止した CLI を案内する手順書の更新は `brw-entry-unify` と同じリリースで行う。旧公開試験の実 CLI での再試行は 10.1 の記録どおり `brw-test-rebuild` に引き継ぐ。
