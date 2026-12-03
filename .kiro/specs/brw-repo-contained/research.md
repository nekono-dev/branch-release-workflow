# 調査ログ: brw-repo-contained

## 調査の範囲

種別: 既存の仕組みの拡張（導入の形・フック登録・`brw` の呼び方）。軽い調査（light discovery）に、実機の確認（PoC）を足した。

## 実機の確認（PoC）

環境: Codex CLI 0.172.0（`codex exec`、読み取り専用、2026-11-30）。使い捨てのリポジトリで行い、確認後に削除した。

| # | 確かめたこと | 結果 | 設計への含意 |
|---|---|---|---|
| P1 | `<repo>/.agents/skills/<名前>/SKILL.md` に置いた実ファイルを Codex が skill として読むか | 読む | skill の実ファイルを導入先にコミットできる |
| P2 | `.agents/skills/` の中のシンボリックリンクで、導入先内（コミット対象外のディレクトリ）を指すものを読むか | 読む（リンクが生きているとき） | 同上。ただし P4 を参照 |
| P3 | 導入先の外を指すシンボリックリンクを読むか | 読む | 外を指すリンクは可能だが、移植性がないため採らない（要件 1・2） |
| P4 | 上の「コミット対象外のディレクトリを指すリンク」をコミットし、linked worktree を作ったとき | worktree ではコミット対象外のディレクトリが無く、リンクが切れる。skill は見つからない（実ファイルの skill だけが見える） | skill（手順書）は、リンクではなく実ファイルとしてコミットする必要がある（要件 4.2 の「同梱」の根拠） |

既に別の仕様・実機で確認済みの事項（再確認しない）:
- フックの登録で `$(git rev-parse --show-toplevel)/...` による頂点からの相対の解決が使えること（cc-sdd-bootstrap の `.codex/hooks.json` が同じ形で動いている）。
- linked worktree では、worktree に `.codex/` があるときだけ親の登録が読まれること（`hook-install.mjs` の注記）。

## 設計上の発見

- 取得物の置き場に、BRW が既に管理している `<本体>/.worktree/.brw/`（`placement.mjs` の `BRW_DIR`。`.worktree/` は無視の設定の対象で、無視されていない場合の警告も既にある）を使える。linked worktree からも `<本体>` を指して共有でき、worktree ごとに取得し直さずに済む。新しい無視の設定は要らない。
- `brw-fresh-start` の git の戦略（clone の判定・ff-only の更新・未コミットの変更の保護）は、そのまま取得物に使える。版の固定をしない方針（要件 5）とも合う。
- コミットする入口は、取得物が無い最初の呼び出しで動く必要があるため、依存なしの単独のファイル 1 本にする。

## 設計判断

| 判断 | 採用 | 退けた案と理由 |
|---|---|---|
| 取得物の置き場 | `<本体>/.worktree/.brw/runtime/`（git clone、浅い取得） | `.git` の中: 無視の設定は要らないが、BRW が既に `.worktree/.brw/` を持つので置き場を増やさない。submodule: linked worktree・クラウドで初期化の手作業が増える |
| コミットする入口 | `.agent-hooks/branch-release-workflow/launch.mjs`（1 本、依存なし） | 全スクリプトの同梱: 容量・版のずれ・改変の検出が重い |
| skill（手順書） | `.agents/skills/branch-release-workflow/` に実ファイルとしてコミット（同梱） | リンク: P4 のとおり linked worktree で切れる |
| `brw` の呼び方 | `node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw <サブコマンド>`。起動側が環境変数で案内の文面へ渡す | PATH 上の起動スクリプト: 参照先が消えると壊れる |
| 取得できないとき | 入口が、`git`・`gh` を含む Bash の操作だけを拒否し、それ以外は通す | 全操作の拒否: セッションが使えなくなる。全許可: 保護が黙って外れる（要件 4.1 に反する） |
| 版 | 固定しない。最新の版を使い、更新は `brw-fresh-start` の git の戦略 | 版の記録と固定: 利用者が不要と判断した |
| 移行 | 持たない。旧配置の検出と、承認後の片付けだけ | 登録の自動移行: 利用者が不要と判断した |

## 一般化・組み込みか自作かの判断・単純化

- 一般化: 要件 4・5・9 の「食い違いの検出」は、同じ部品（`install-check.mjs`）が、取得物・同梱物・Claude の登録の版と内容を比べる 1 つの仕組みで満たす。
- 組み込みか自作か: 取得と更新は、新しい仕組みを作らず、`brw-fresh-start` の git の戦略と、標準の git の clone を使う。
- 単純化: 版の記録・版の固定・移行の仕組みは作らない。同梱するのは、入口 1 本と skill の実ファイルだけに限る。

## リスク

- 初回のフック呼び出しで取得（clone）を行うため、フックの時間制限に収まるか。入口は取得に上限の時間を設け、超えたら拒否側に倒して案内する。実測は実装時の検証に回す。
- 同梱した skill（手順書）と、取得物の最新のスクリプトが食い違う。`install-check.mjs` が内容の写しの食い違いを検出し、`brw setup` の再実行を案内する。
- `brw-core-slim` が `agent-hooks.mjs`・`setup-cli.mjs`・`hook-install.mjs` を変更するため、実装はその後に行う（ロードマップの順序）。

---

# ギャップ分析（2026-12-01、`brw-prune` のマージ後の `main` を対象）

調査は読み取りだけで行った（`/kiro-validate-gap`）。情報の整理であり、実装の決定ではない。上の「実機の確認（PoC）」の結果は再確認していない。

## 現状の要約
- 実装は旧方式のまま。ホーム配下へのリンク（`scripts/install-codex.mjs:23-33`）、絶対パスのフック登録（`scripts/hook-install.mjs:46`、見分ける正規表現 `MANAGED_RE` は `:36`）、絶対パスの `BRW_RUN`（`scripts/brw-cmd.mjs:12-15`）。
- 設計書が前提とする新部品は、まだ 1 つも無い: `launch.mjs`、`install-repo.mjs`、`install-check.mjs`、`legacy-clean.mjs`、`vendor.json`、`setup --skills-dir`、`setup --clean-legacy --yes`、`BRW_RUN` の環境変数での差し替え。
- 流用できるもの: `strategy-git.mjs`（clone の確認と ff-only の更新。root を引数で受ける）、`brw-fresh.mjs` の `brwRoot()`・`brwProfile(root)`、`placement.mjs` の `BRW_DIR`・`bodyDirOf`・`ignoreStatus`・`ignoreWarning`、`hook-install.mjs` の `registrationSourceOf`・`activateWorktree`・`mergeCodexHooks`。

## 要件ごとの充足

| 要件 | 状態 | 根拠 | 差分 |
|---|---|---|---|
| 1.1・1.2 | 未 | `install-codex.mjs:23,25`（リンク先と既定がホーム配下） | 導入先内の実ファイル配置、既定の変更 |
| 1.3 | 未 | 入口と初回取得が無い。フックは clone の絶対パスに依存（`hook-install.mjs:46`） | 入口と取得 |
| 1.4 | 未 | `setup-cli.mjs` の完了の出力は 1 行のみ | 同梱の範囲・利用者の作業の出力 |
| 2.1・2.2 | 未 | `hook-install.mjs:46`、`install-codex.mjs:42`。`tests/hook-install.mjs:96` が絶対形を固定 | 相対形へ |
| 2.3 | 充足（既存） | `hook-install.mjs:92-131`（`registrationSourceOf`・`activateWorktree`）、`:243-248` | 流用 |
| 2.4・9.2・9.3・7.4・6.4・4.4・4.5・5.3 | 未 | `checkInstall` が無い | `install-check.mjs` を作る |
| 3.1 | 部分 | 置き場は `placement.mjs:12,20`。`.gitignore:2` の `/.worktree/` で無視済み | 取得物の配置は未実装 |
| 3.2・3.3・4.1・4.2 | 未 | 入口 1 本の概念・取得のコード・取得不能時のフォールバックが無い。`agent-hooks.mjs:38` の `TOOLS_RE` は再利用できる | 作成 |
| 3.4・3.5 | 部分 | `ignoreStatus`・`ignoreWarning`（`placement.mjs:186-200`）は create・resume の警告にだけ接続 | 検査の経路に接続 |
| 5.1 | 部分 | `strategy-git.mjs` は fetch と ff-only の更新。`clone --depth 1` の作成が無い | 作成を足す |
| 5.2 | 充足（既存） | `brw-fresh.mjs:73`。対象は `brwRoot()`（`:20`）。`brwProfile(root)` は root を差し替えられる | 取得物を対象にするには root の指定が要る |
| 6.1・6.2 | 未 | `BRW_RUN` は clone の絶対パス固定。`brw-cmd.mjs` に環境変数の参照が無い。案内は `BRW_RUN` を使う（`agent-hooks.mjs:649,666,872-873,967` ほか） | 環境変数での差し替え |
| 7.1・7.2・7.3 | 未・部分 | `.agents/skills/branch-release-workflow/` が無い。`install-codex.mjs:23` は既定でホームへリンク。`setup-cli.mjs` は `--skills-dir` 非対応 | 同梱コピー、既定の変更 |
| 8.1 | 未 | 登録は絶対パス | 相対形 |
| 8.2・8.4・9.4 | 充足 | `mergeCodexHooks`（`:152-193`）、`untrusted` の扱い（`:267`）、`hooks/hooks.json` は変更不要 | — |
| 8.3 | 部分 | 旧定義の置換は実装済み（`:178-181`）。ただし `MANAGED_RE`（`:36`）が絶対形のみ一致 | 新形への移行の土台が無い |
| 9.1 | 部分 | Claude は `CLAUDE_PLUGIN_ROOT`、Codex は clone の `agent-hooks.mjs`。版の一致の検査が無い | — |
| 10.1〜10.4 | 未 | `legacy-clean.mjs` が無い。`~/.local/bin/brw` を作る・検出するコードがリポジトリに無い | 作成 |

## 設計との食い違い・見落とし（重要度順）

1. **【最重要】信頼判定が、設計の入口の形を通さない。** `agent-hooks.mjs:126-128` の `isTrustedCli` は「2 語目の実体が `brw.mjs`」であることを要求し、`prCall`（`:218-225`）・`publishCall`（`:193-200`）・`workCallOf`（`:768-774`）が使う。設計の `node "$(git rev-parse …)/launch.mjs" brw …` では 2 語目が `launch.mjs`・3 語目が `brw` になり、認識されない。さらに `scanWords`（`:76-110`）は `$` を含む語を解析不能として扱うため、`$(…)` を含む形は解析の段階で弾かれる。結果として、公開・PR・作業の記録の信頼済みの経路（確認省略を含む）が、入口経由の呼び出しでは働かない。設計は `agent-hooks.mjs` を「入出力だけ」の依存としか書いておらず、この変更が抜けている。
2. `MANAGED_RE`（`hook-install.mjs:36`）は `/` 始まりの絶対パス専用。設計の登録形（引用符と `$(…)` を含む）は一致せず、再実行で新旧 2 件が並ぶ（`:187-190` は衝突を報告しつつ追加する）。
3. `installCodexHooks` の引数（`:225`）、`codexCommand`（`:46`）、診断の probe（`hook-diagnose.mjs:303`）は、すべて絶対パスを前提にしている。設計の `InstallRepoResult.hooks` の状態名 `"unchanged"` は現行に無い（現行は `registered`）。
4. `stale-launcher`（`hook-diagnose.mjs:165`）は、同じ定義の絶対パスが違うときだけ判定する。相対形では意味が変わる。`tests/hook-diagnose.mjs:226-228` がこの規則を固定している。
5. `BRW_RUN` の環境変数化は未実装。`agent-hooks`・`branch-gate`・`operation-decision` が import 時に値を読むため、入口が転送の前に環境変数を渡す前提を設計に明記する必要がある。
6. `setup` 系（導入・検査・片付け・`--skills-dir`・`--clean-legacy --yes`）は `setup-cli.mjs` に無い。`runSetup` の `pluginRoot` は実行中の clone（`:13,23`）で、そのパスが絶対形で登録される。
7. 設計の「取得物の置き場」と「本体の解決」の関数は `placement.mjs` に無い。解決の式は `hook-install.mjs:92-102` と `work-remainder.mjs` の `mainWorktreeOf` にあり、依存なしの入口では複製が必要になる。
8. 取得物を `.worktree/.brw/` の中に置くと、`agent-hooks.mjs:138-151` の `bodyFileOk` が取得物の中のファイルを `--body-file` として許可しうる。`cleanup.mjs:149-151` は `<alias>.md` だけを消すので、取得物は消えない（確認済み）。
9. 設計の「同梱する skill の実ファイル」は現行に無い。コピー元（ルートの `SKILL.md`・`references/`）とコピー先の二重管理が生じる。
10. `references/setup.md`・`README.md:20`・`SKILL.md:45` は `install-codex.mjs` を前提にしている（`brw-entry-unify` の対象）。

## 絶対パスを出力・埋め込む箇所
- 登録: `hook-install.mjs:46`（`codexCommand`）→ コミット対象の `.codex/hooks.json`。`hook-diagnose.mjs:300-303` は probe 用。
- `BRW_RUN`（`brw-cmd.mjs:12,15`）経由: `agent-hooks.mjs:649,666,872-873,967`、`operation-decision.mjs:31-33,50,57,109`、`branch-gate.mjs:207,224,331,503,520,528,550` ほか、`pr-flow.mjs:275`。
- `BRW_CLI` の直書き: `branch-gate.mjs:66`、`agent-hooks.mjs:35,647`。
- 出力: `install-codex.mjs:34`、`brw-fresh.mjs:36`（`git -C <絶対パス> pull --ff-only`）。

## 絶対パス形を固定している試験
`tests/hook-install.mjs:96,222-251,312-313`、`tests/hook-diagnose.mjs:226-228,238`、`tests/pr-flow.mjs:224,272`、`tests/user-prompt-submit.mjs:243,328,420,430,498`、`tests/resume-observe.mjs:59-61`、`tests/decision.mjs:647,677,698`、`tests/agent-hooks.mjs:278`（`BRW_RUN` の長さ境界）、`tests/branch-gate.mjs:15,33,84,109`、`tests/selftest.mjs:168`、`tests/real-env/hosts.mjs:29,33`、`tests/real-env/resume-observe.mjs:111`。

## 複雑さ: L
新規 4 ファイル、既存 5〜6 ファイルの改修（`hook-install`・`hook-diagnose`・`setup-cli`・`brw-cmd`・`agent-hooks` の信頼判定・`placement`）、試験 10 件超の書き換え。信頼判定の変更は公開・PR・作業の記録に波及する。

## 設計の見直しが必要な点（選択肢のみ）
- **信頼判定（食い違い 1）**: (A) 入口の形（`launch.mjs … brw …`）を信頼判定と `scanWords` が認識するよう、`agent-hooks.mjs` を広げる。(B) 案内の実行形を、取得物の `brw.mjs` の実体を指す形にし、信頼判定は変えない（ただし利用者固有の絶対パスが案内に出る。要件 6.2 と衝突しうる）。(C) 入口が `$(…)` を使わない形（導入先の頂点からの相対パスだけ）で呼べるようにする（cwd が頂点でない場合に困る）。
- 設計は (A) を前提にしていると読めるが、`brw-core-slim` が判定器とフックの入口を作り直すため、(A) の変更は `brw-core-slim` の完了後の形に合わせて行う必要がある。

## Research Needed
1. 信頼判定の方針の決定（上の A・B・C）。
2. 旧 `~/.local/bin/brw` の中身（生成コードがリポジトリに無く、BRW のものと確認する規則が決められない）。
3. 相対形の登録で、linked worktree の入口が実機で動くか（cc-sdd 形は稼働を確認済みだが、BRW の入口では未確認）。
4. 初回の `clone --depth 1` が、フックの時間制限に収まるか。
5. `stale-launcher` の新しい判定規則（相対形と旧絶対形が共存したとき）。
6. 登録の文字列を変えたとき、Codex の承認が再要求されるか。
7. 浅い clone での `strategy-git` の fetch・ff-only の動作。

## タスク 6.2 の実測（2026-12-03）

- `BRW_REAL_ENV=1 node tests/real-env/repo-contained.mjs` を Codex CLI 0.172.0 で実行した。実際の `brw setup` 後に作った新しい clone と linked worktree の双方で、Codex が同梱した `SKILL.md` を検出し、親 checkout のフック設定を各作業場所から 1 件読み込んだ。
- Codex の `UserPromptSubmit` で、ローカルの配布元から浅く取得して応答するまで 153 ミリ秒だった。Codex が通知した当該フックの制限時間は 600 秒。入口の取得上限は 3 秒を維持した。
- 計測は使い捨ての HOME・CODEX_HOME とローカルの配布元を使った。通信を経由する配布元の取得時間は計測範囲外。
