# 調査ログ: brw-entry-unify

## 実装前の基準（task 1.1、2026-12-03）

測定対象は親指定の worktree の `HEAD`（`a99c6357709db7d2c2b2c909d462b1eeb6122e45`）。コミット `2508dce` から `a99c635` までの差分は `.kiro/specs/brw-test-rebuild/research.md` のみである（`git diff --name-only 2508dce..a99c635`）。この測定でも機能ツリーに変更はない。

### 文書の行数とバイト数

以下は `wc -l` と `wc -c` の実測値。バイト数はファイル単位で示す。

| ファイル | 行数 | バイト数 |
|---|---:|---:|
| `SKILL.md` | 220 | 39,633 |
| `README.md` | 44 | 2,992 |
| `references/config.md` | 77 | 10,094 |
| `references/setup.md` | 181 | 16,578 |

再現コマンド: `wc -l SKILL.md README.md references/*.md; wc -c SKILL.md README.md references/*.md`。この基準では `SKILL.md` は要件の既述値（242 行・約 42 KB）とは異なる。

### 削除語の出現箇所

要件 9.2／設計 C6 の禁止語一覧を、大文字小文字を区別せず文書対象だけに検索した。再現コマンド:

```sh
git grep -n -i -E 'brw url|gen-workflow|render-wrangler|wrangler-config|brw cleanup|brw hook|brw merge|brw pr-template|brw publish|brw pause|work plan|--branch-only|--merged|--migrate|--keep-confirm|--ruleset|BRW_SETUP_GH_TOKEN|BRW_WORK_GH_TOKEN|brw-pr-squash|\.claude/branch-release-workflow\.json|\.claude/worktrees|preview|deploy|cloudflare|wrangler|providers|ruleset' HEAD -- 'SKILL.md' 'README.md' 'references/*.md' '.claude-plugin/*.json'
```

該当するパス（行番号付き一致数）:

| パス | 一致行数 | 行番号 |
|---|---:|---|
| `README.md` | 1 | 18 |
| `SKILL.md` | 20 | 8, 22, 54, 57, 89, 94, 104, 105, 110, 118, 122, 152, 159, 160, 170, 171, 172, 174, 178, 180 |
| `references/config.md` | 4 | 14, 16, 20, 44 |
| `references/setup.md` | 7 | 13, 95, 136, 139, 140, 144, 179 |

`.claude-plugin/plugin.json` と `.claude-plugin/marketplace.json` は該当なし。この検索は `SKILL.md`・`README.md`・`references/*.md`・`.claude-plugin/*.json` に限定しており、`scripts/`・`tests/`・`evals/` 等は基準に含めていない。

### 自己テストの基準

同一の作業ツリーで、一時の HOME と CODEX_HOME を使い、BRW_NO_GH=1 を設定して BRW_REAL_ENV を外し、`node tests/selftest.mjs` を実行した。終了コード 0、4,037 アサーション成功、失敗なし、219.75 秒。前回の [ギャップ分析](../brw-test-rebuild/research.md) の成功件数と一致した。

---

# ギャップ分析（2026-12-01、`brw-prune` のマージ後の `main` を対象）

調査は読み取りだけで行った（`/kiro-validate-gap`）。情報の整理であり、実装の決定ではない。

## 現状の要約
- 手順書は `SKILL.md`（221 行、日本語中心）、`references/setup.md`（181 行）、`references/config.md`（78 行）の 3 本だけ。仕様が求める `install-claude.md`・`install-codex.md`・`recovery.md`・移行資料は無い。Codex の導入は `references/setup.md:162-181` の節にある。
- 英語化、規則の 1 か所化、入口資料の分離、移行資料、検査（`docs-rules.mjs`）は、いずれも未着手。
- 要件書の「`SKILL.md` は 242 行・約 42 KB」は現状（221 行）と合わない。`brw-prune` で減った後の数値に、要件書を合わせる必要がある（バイト数は未計測）。
- 上流の状態の不整合: `roadmap.md` は `brw-core-slim`・`brw-repo-contained` を `[x]` にしているが、これは「仕様を作った」の意味で、両方とも実装は未着手（`tasks.md` は全件未完）。

## 要件ごとの充足

| 要件 | 状態 | 根拠 | 差分 |
|---|---|---|---|
| 1.1・1.3 正本は 1 か所・対応表 | 不足 | 同じ規則が `SKILL.md:20・30・208`、`config.md:24-31`、`setup.md:79` にある。`SKILL.md:216-220` は読み先の 3 件だけ | 正本の対応表と識別子が無い |
| 1.4・9.1 重複の検出 | 不足 | 検査なし | 新設 |
| 2.1〜2.4・9.6 英語化 | 不足 | 日本語を含む行は `SKILL.md` 148/221 | 全面的に英語へ |
| 2.5 README・plugin.json は日本語 | 充足 | `README.md` 全体、`plugin.json:5` | — |
| 3.1 Claude と Codex で同じ本体・CLI | 部分 | `SKILL.md:43-46`、`setup.md:162-181` | 本体は 1 本 |
| 3.2〜3.4 入口の違いは入口資料だけ | 不足 | 入口の内容が `SKILL.md:41-46・86-96` にある。入口資料は無い | 入口資料を作り、入口語を除く |
| 4.1 9 件のコマンドの表 | 不足 | 表が無い。`scripts/brw.mjs:2-24` の usage は 17 形 | `brw-core-slim` 待ち |
| 4.2・8.6 削除語を移行以外に書かない | 不足 | `merge` は `SKILL.md:152・172`。`setup --migrate` は `README.md:18`、`setup.md:139-140`、`config.md:20・44` | 語の除去 |
| 4.3・4.4 流れの順・内部手順をコマンド名で書かない | 部分・不足 | `SKILL.md:49-183`、`:178-180`（work start・ready・plan・publish など） | 利用者に見える結果だけにする |
| 5.1〜5.3 保護・作成拒否・区切り・guard | 部分 | 正本は `SKILL.md:20・28-39`。`SKILL.md:88` は Claude 側で「置き換えて実行」と書き、`brw-core-slim` の「両入口とも書き換えない」と食い違う | 書き直し |
| 5.4〜5.8 公開・マージ・片付け・再開・`.worktree` の無視 | 部分 | `SKILL.md:112-183` ほか。`--dry-run` の記載が無い | 重複の整理（下表） |
| 5.9〜5.11 対象外・非対話・Ruleset | 充足 | `SKILL.md:8・212・195-202`。Ruleset の語は手順書に 0 件 | — |
| 6.1・6.2 `install-claude.md`・`install-codex.md` | 不足 | 内容は `setup.md:1-43・76-81・162-181` に散在。Codex の前提は `brw-repo-contained` が未反映（`setup.md:166-168`） | 作成。`install-codex.md` は `brw-repo-contained` 待ち |
| 6.3 宣言の必須 commit を 1 か所に | 部分 | `SKILL.md:203-212` と `setup.md:5-16` の両方 | 重複 |
| 6.4 宣言項目の一覧 | 部分 | `config.md:5-14`。`config.md:16` に preview・deploy が残る | 修正 |
| 7.1〜7.4 中止の語 7 種・手動更新・復旧 | 不足 | 表は `SKILL.md:66-74` にあり、語は `scripts/fresh-start/core.mjs`・`scripts/brw-fresh.mjs` と一致。手動更新は `SKILL.md:77-78` と `setup.md:43・158` に重複 | `recovery.md` を作る。語の一致は定義と突き合わせる検査にする（現状の `tests/fresh-start-brw.mjs:363-365` は行の有無だけ） |
| 8.1〜8.5 移行資料 | 不足 | 旧パスの移行は `setup.md:134-145`、`config.md:20`、`SKILL.md:8・104-111` に散在 | 移行資料を作る |
| 9.2〜9.5・9.7 削除語・コマンド一覧・行数・リンク・入口語の検査 | 不足 | 検査なし。行数は `SKILL.md` 221（上限 120）、`setup.md` 181（上限 150）。削除語の残存: `config.md:16`、`README.md:18`、`evals/registers-config-on-setup/prompt.md:8`・`case.yaml:4`、`evals/_fixture/setup-repo.sh:39` | 新設 |
| 9.8・9.9 試験の統合 | 不足 | `tests/instructions.mjs`（671 行）は `selftest.mjs:50・529`、`tests/body-docs.mjs` は `selftest.mjs:19・442` から呼ばれる | `docs-rules.mjs` を作り、置き換える |
| 10.1 `scripts/` 不変 | 充足 | 本仕様の制約 | — |
| 10.2 守る振る舞いの試験が通る | 未確認 | 調査では実行できない | 実装時に実行 |
| 10.3・10.4 steering・plugin.json | 部分・充足 | `tech.md:20` に preview・deploy が残る。`plugin.json:5` は問題なし | steering の語の全件確認（`brw merge`・`setup --migrate` も） |

## 実測
- 行数: `SKILL.md` 221、`setup.md` 181、`config.md` 78、`README.md` 45、`plugin.json` 10。バイト数は未計測。
- 日本語を含む行: `SKILL.md` 148/221（67%）、`setup.md` 90/181（50%）、`config.md` 48/78（62%）、`README.md` 22/45（49%）。
- 重複の例:
  1. PR のマージ規則: `SKILL.md:163-168` ↔ `setup.md:85-91` ↔ `config.md:64`
  2. 公開後の再開の文: `SKILL.md:133・135` ↔ `setup.md:105・107`（ほぼ同じ文）
  3. 終了前の確認 `brw guard --finish`: `SKILL.md:39` ↔ `setup.md:81`
  4. 手動更新のコマンド: `SKILL.md:77-78` ↔ `setup.md:43・158`
  5. 分岐元の更新の許可・拒否リスト: `SKILL.md:142-151` ↔ `config.md:70-78`

## 既存の試験（文書内容を見るもの）
- `tests/instructions.mjs`（671 行）: 文の成立・変異版・禁止語・評価の構成。文言の完全一致に依存し、書き直しで大量に壊れる。
- `tests/body-docs.mjs`: 旧置き場の言及と `plugin.json` の版。
- `tests/fresh-start-brw.mjs:359-367・548-557`: 7 語・手動更新・確認省略の語。

## 制約・再利用できるもの
- `scripts/` は変更できない（10.1）。7 語の定義（`scripts/fresh-start/core.mjs`・`scripts/brw-fresh.mjs`）とコマンドの usage（`scripts/brw.mjs:2-24`）は、検査が直接参照できる正本。
- `instructions.mjs` の `sectionOf`・`itemOf`・`sentenceOf`・`mutate` は流用できる。ただし重複検出は文の一致を見る新しい処理が要る。
- 上流が未完のため、9 件の一覧・削除の表・終了コード 2 の正本はまだ無い（4.1・8.2・8.5）。ロードマップのとおり、`brw-core-slim` の完了から本仕様の完了までは手順書が削除済みコマンドを案内するため、同じリリースにまとめる。

## 選択肢（情報のみ）
- 重複の検出: (A) 規則に識別子のマーカーを付けて検出する、(B) 文を正規化して比べる。(A) は要件 1.4 の「同じ正本の識別子」に合い、(B) は文言の変更に強い。

## 複雑さ: L
221 行の日本語の手順を、英語で 120 行・10KB 以内へ再配分する作業が大きい。新規資料 4 本、既存 2 本の作り直し、検査の新設、671 行の試験の置き換えがある。上流 2 件が未完で、正本が未確定。

## Research Needed
1. `brw-core-slim` の 9 件の一覧・削除の表・案内の形の確定（`tasks.md` 40 件が未着手）。
2. `brw-repo-contained` の完了後に、`setup.md:162-181` の Codex の前提を書き換える。
3. 10.2 の試験を実行して、現状の失敗を確かめる。
4. `SKILL.md` の実バイト数を計測し、10KB の判定の基準を決める。
5. steering の削除語を全件確認する（`brw merge`・`setup --migrate` など）。
