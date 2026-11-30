# 宣言ファイル `.branch-release-workflow.json`

リポジトリのルートに置き、commit して登録する（CI やほかの clone も同じ宣言で判定するため。`brw check` は未登録を ERROR にする）。記入例は `assets/config.example.json`。不正な宣言は `brw` の各サブコマンドがエラーとして報告し、フックは commit・push のたびに確認を求める。

| キー | 内容 |
|---|---|
| `workBranches` | 作業ブランチの glob の配列（`*` は `/` を除く任意の文字列、`**` は `/` を含む）。必須で 1 件以上 |
| `protectedBranches` | 本番向けなど、直接作業を禁止するブランチの glob の配列。`workBranches` より先に判定する |
| `baseBranch` | 作業ブランチの分岐元。既定は `develop` |
| `namePattern` | 作業ブランチ名（接頭辞を含むブランチ名全体）の正規表現 |
| `maxNameLength` | 作業ブランチ名の最大文字数。既定は 54（ホスト名が DNS ラベルの 63 文字に収まるように） |
| `autoApprove` | 省略可。確認を省く作業ブランチ運用の操作。省略した項目は有効、明示的な `false` だけが無効（下の「作業ブランチ運用の操作の確認の省略」） |
| `afterPublish.cleanup` | 省略可。PR を作成した後に、その作業の worktree・ローカルブランチ・作業状態を片付けるか。省略は有効、`false` の明示だけが無効（無効のときは何も削除せず、手動の片付け `brw finish` を案内する） |
| `pullRequest.language` | 省略可。`brw pr-template` が出す PR 本文の雛形の言語（`ja` / `en`）。省略は `ja`。リポジトリの `.github/PULL_REQUEST_TEMPLATE.md` があればそれを優先する |

宣言に `preview`・`deploy` の項目が残っていても読み捨てるだけで、エラーにもならず動作にも影響しない（`brw check` が読み捨ての旨を WARN で示す。宣言から削除する）。

`brw create` が新しいブランチに付ける接頭辞は、`workBranches` のうち最初の `xxx/*` 形式のもの（例: `dev/*` → `dev/`）。

旧 `.claude/branch-release-workflow.json` だけの構成も利用できる。両方が存在すればルートの正本を優先する。旧版と併用する場合は旧パスを正本へのシンボリックリンクにして値を共有する。新しいパスへ移すには `brw setup --migrate` を使う（旧パスの内容と明示した値を保ち、旧パスは残す）。

## フックの判定

| 状況 | 判定 |
|---|---|
| 宣言ファイルが無い | 判定しない（運用の対象外） |
| 宣言ファイルが無いが、`.claude/settings.json` の `enabledPlugins` でこのプラグインを有効にしている | 拒否（導入の途中なので、宣言を作って登録するまで止める） |
| 宣言が不正 | 確認を求める |
| `protectedBranches` に一致 | 拒否 |
| `workBranches` に一致 | 許可 |
| どちらにも一致しない | 拒否 |
| ブランチを特定できない（detached HEAD）、`--all` / `--mirror` | 確認を求める |

push は送り先の引数（`HEAD:main`、`refs/heads/...` など）から実際に更新されるブランチを求めて判定する。CI などで使うブランチ（`claude/**` など）も作業ブランチとして扱いたいときは、`workBranches` に加える。

## 作業ブランチ運用の操作の確認の省略（`autoApprove`）

作業ブランチ運用では、作業ブランチへの commit と push、および作業ブランチから切り出し元（`baseBranch`）への PR の作成は、利用者の許可なしで行ってよい。`autoApprove` を登録すると、これをエージェントへの指示ではなく設定として許可する。フックが `permissionDecision: "allow"` を返し、Claude Code は確認なしで実行する。settings.json の `permissions.deny` に書いた拒否ルールはこれより優先される。

```json
"autoApprove": { "push": true, "pullRequest": true, "commit": true }
```

既定値は有効である。`autoApprove` を省くか、キーを省いた項目は確認を省く（上の例の `"autoApprove": { "push": true, "pullRequest": true, "commit": true }` は省略できる同じ既定値を明示したもの）。確認を求めたい項目だけ `false` を明示する（例: `"autoApprove": { "pullRequest": false }`）。無効化を取り消すには、その `false` を削除して commit する。旧版（旧パスの宣言）は未指定を確認が必要と扱っていたため、旧パスの宣言を移行するときは `brw setup --migrate` が変更点を表示する（[導入手順の移行](setup.md#6-旧パスの宣言を移行する)）。

| キー | 対象 |
| --- | --- |
| `push` | 作業ブランチへの `git push` |
| `pullRequest` | 作業ブランチから切り出し元への `gh pr create --base <baseBranch>` |
| `commit` | 開発ブランチへの通常の `git commit`。既定は有効、明示的な `false` だけが無効 |

`commit` の確認省略は、宣言が登録済みで、作業ツリーの宣言が `HEAD` と一致するときに効く。対象は、開発ブランチへの通常の commit と、`git add`・commit・push だけを `&&` で連ねた形（SKILL.md の「作業の区切りと終了前の確認」の手順）である。次は確認を省かず、通常の確認に回す。`--amend`・`--no-verify`、設定の上書き（`git -c`）、環境変数の前置、メッセージに展開（`$(…)`・バッククォートなど）を含む commit、`--fixup`・`--squash`・`-C`・`-t`・`-e` を伴うもの。

許可はコマンド全体に効くため、次のどれかに当たるコマンドは確認を省かず、通常の確認に回す（拒否はしない）。

- 確認を省く形（先頭の任意の `cd <dir>` に続く単独の `git push`・`gh pr create` などの操作、または先頭の任意の `cd <dir>`、`git add`（`-A`・`-u`・`--all`・`-N`・`-v` とパスだけ）、通常の commit、`git push` の区間だけを `&&` で連ねたもの。`gh pr create` は `&&` の連結に含めない）以外の形（`git add -f` などの他のオプション、引用符の外の `;`・`||`・`&`・括弧、`tail`/`head` 以外へのパイプ、ファイルへのリダイレクト、引用符の外か二重引用符の中の `$`・`` ` ``・`\`）。PR の本文に展開が要るときは `--body-file` を使う
- 環境変数の前置や `git -c` を伴うもの
- 強制（`-f`・`--force*`・`+refspec`）・削除（`--delete`・`:branch`）・タグ・`--all`・`--mirror`・`--no-verify`
- 送り先に保護ブランチや宣言外のブランチを含む push
- `remote.<名前>.push` が設定されているリポジトリ、送り先を省き `push.default` が `simple`・`current` 以外か追跡先が別名の push
- `--base` が `baseBranch` でないか省いた PR、取り込み元が作業ブランチでない PR、`-R`（他のリポジトリ）・`--web` を伴う PR
- 宣言が未登録か、作業ツリーで `HEAD` から書き換えたもの（作業中に自分で許可を足せないようにする）

エージェントによる `gh pr merge`・GitHub の API・MCP のマージ・自動マージの予約は常に拒否される（確認ではなく拒否）。分岐元向けは利用者が自分の端末で `brw pr-merge` を実行する。`brw pr-merge` も `autoApprove` の対象外で、利用者が自分の端末で実行する。詳しくは SKILL.md の 4 章と `references/setup.md` の「PR のマージ（利用者の端末）」。

`autoApprove.push: false` は、push の確認省略を無効にする設定である。push はフックの通常の承認に任せる。さらに、区切りの push の指示と応答の終了時の未 push の案内では、push の禁止として扱い、commit までにとどめて未 push を報告する（未コミットの変更の案内は残る）。

分岐元（`baseBranch`）から保護ブランチへの PR は、`brw pr` で作る。`autoApprove.push: false` のときは、この PR も通常の承認に回る（`brw pr` が承認を求めたら、案内された `--confirmed` の全文を利用者が自分の端末で実行する）。手順は SKILL.md の 4 章の「分岐元から保護ブランチへの PR」。

### 基底の更新・取り込みの確認の省略

次の取り込みは、`autoApprove` のキーとは別に、宣言が登録済みで作業ツリーの宣言が `HEAD` と一致するときに確認を省く。未登録・編集中のときは省かず、通常の承認に任せる。手順は SKILL.md の「基底ブランチへの追従」。

- 基底・保護ブランチの fast-forward 更新: `git pull --ff-only origin <基底>`、基底を確認していない作業ツリーでの `git fetch origin <基底>:<基底>`、確認中の作業ツリーを指す `git -C <その作業ツリー> pull --ff-only origin <基底>`
- 開発ブランチへの基底・保護ブランチの取り込み: `git merge origin/<基底>`、`git pull origin <基底>`

対象外（拒否される。確認の省略以前に実行できない）のは、リベース（`--rebase`、`pull.rebase` などの設定）、基底の更新での `--ff-only` の無い `git pull`・`--no-ff`・`--squash`・`+` 付きの更新、分岐した merge、`origin` 以外のリモートや手元の別ブランチからの取り込み。取り込み元の指定がない操作（`git merge --abort` など）は確認を省かない。`git pull origin <元>:<先>` の形の pull は、手元のブランチを書き換えうるため、取り込み元が開発ブランチでも許可しない。fast-forward にならない分岐は git が止める。`pull`・`fetch` は取得前に判定するので、分岐は事前には確かめない（診断の限界 `sync-ff-unverified`）。
