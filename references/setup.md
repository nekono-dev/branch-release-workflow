# 導入

このリポジトリは Claude Code のプラグインで、スキルと、commit・push を判定する PreToolUse フックを含む。プラグインを有効にすれば、リポジトリへスキルをコピーする必要はない。フックは宣言ファイルの無いリポジトリでは何もしない（リポジトリの設定で有効にしている場合を除く）ので、自分の環境ではどのリポジトリで有効にしてもよい。要件は Node.js 22 以上と git で、外部パッケージは使わない。

## 1. 宣言ファイルを作り、リポジトリに登録する（必須）

導入では、必ず宣言ファイルを作って commit する。宣言はリポジトリの中にあるものだけが判定に使われるため、手元に置いただけでは CI・クラウドセッション・ほかの人の clone から見えず、運用が効かない。リポジトリの設定でプラグインを有効にしたのに宣言が無いと、フックは commit・push をすべて拒否する。

1. 次の値を利用者に確認する。推測で埋めない。各キーは `references/config.md`。
   - 作業ブランチの命名（例: `dev/*`）と、分岐元（例: `develop`。リポジトリに無ければ作るか別のブランチにするか確認する）
   - 保護ブランチ（本番デプロイが走るブランチ。例: `main`）
2. `assets/config.example.json` を元に、本体の作業ツリーへ `.branch-release-workflow.json` を書く。
3. `brw create <名前>`（例: `add-branch-release-workflow`）で導入用の作業ブランチを作る。宣言は分岐元にまだ無いので、新しい worktree（`<本体>/.worktree/<alias>`）へ移る。導入先では `.worktree/` を無視する設定（`.gitignore` に `/.worktree/`）を追加する（BRW は書き換えず、無視されていないと作成・再開の成功後に警告する）。旧置き場（`.claude/worktrees/`）の worktree が残っているときは、SKILL.md の「worktree の配置先と旧置き場」の手順で手で移す。
4. その worktree で `brw check` を実行し、workflow との整合を確かめる（未登録の宣言は ERROR になる。commit 後に消える）。
5. 宣言を commit する。リポジトリ単位でプラグインを有効にする場合（下の 2 章）は、`.claude/settings.json` も同じ commit に入れる。
6. push し、分岐元へ取り込む（プルリクエストなど、リポジトリの流れに従う）。取り込まれるまでは、ほかのブランチでは宣言が見えない。

作業ブランチの push は許可なしで行う運用なので、切り出し元と保護ブランチへの取り込みがリモート側の関門になる。GitHub のブランチ保護（直接 push の禁止、PR とレビューの必須化）で守ることを利用者に勧める。

## 2. プラグインを有効にする

どれか 1 つでよい。settings.json を変える場合は、変更内容を利用者に示して承認を得てから書く（フックの追加は Claude の動作を変えるため）。

### リポジトリで有効にする（チーム・クラウドセッション向け）

リポジトリの `.claude/settings.json` に入れ、宣言ファイルと同じ commit に入れる（1 章の 5）。リポジトリを開いた人に、このプラグインの導入が案内される。

```json
{
  "extraKnownMarketplaces": {
    "nekono-dev": { "source": { "source": "github", "repo": "nekono-dev/branch-release-workflow" } }
  },
  "enabledPlugins": { "branch-release-workflow@nekono-dev": true }
}
```

### 自分の環境で有効にする

```
/plugin install branch-release-workflow --marketplace nekono-dev/branch-release-workflow
```

更新は `claude plugin update branch-release-workflow@nekono-dev`。

### CI で使う

GitHub Actions の `anthropics/claude-code-action` では入力で指定する。

```yaml
- uses: anthropics/claude-code-action@v1
  with:
    plugin_marketplaces: https://github.com/nekono-dev/branch-release-workflow.git
    plugins: branch-release-workflow@nekono-dev
    branch_prefix: dev/      # 宣言の作業ブランチに合わせる（下記）
    base_branch: develop     # 宣言の baseBranch
```

それ以外の CI では、clone したディレクトリを `--plugin-dir` で読み込む。

```sh
git clone --depth 1 https://github.com/nekono-dev/branch-release-workflow.git "$RUNNER_TEMP/brw"
claude -p "..." --plugin-dir "$RUNNER_TEMP/brw"
```

CI は checkout したリポジトリの宣言で判定するので、宣言が登録済みであることが前提になる。CI が作るブランチも宣言に合わせる。合わないとフックが commit を拒否する。

- claude-code-action では、`branch_prefix` を作業ブランチの接頭辞（例: `dev/`）に、`base_branch` を宣言の `baseBranch`（例: `develop`）にするのが簡単。既定の `claude/...` は `dev/*` に合わない。作られる名前（例: `dev/issue-12-20261025-0930`）が `namePattern` と `maxNameLength` に収まるかも確かめる。
- 接頭辞を変えられない CI では、そのパターン（例: `claude/**`）を `workBranches` に加える。

### 開発中の版を試す

```sh
claude --plugin-dir <このリポジトリの clone>
```

## 3. 確認する

- `brw check` が ERROR を出さないこと（宣言が登録されている）
- 保護ブランチ上で `git commit` を試み、フックに拒否されること
- `brw create <名前>` で作業ブランチと worktree ができること
- フックが使えない環境（未導入・未信頼の Codex など）では、応答を終える前に `brw guard --finish` を実行する必要がある（終了前の確認は SKILL.md の「作業の区切りと終了前の確認」）。フックのある環境では Stop のフックが同じ判定で止める。

### PR のマージ（利用者の端末）

取り込み先で手順が分かれる（SKILL.md の 3 章「PR のマージ（取り込み先ごと）」）。
- **分岐元向けの PR**: 利用者が自分の端末で `brw pr-merge <PR 番号>` を実行する。対話端末が必要（標準入力・標準出力が端末）。Claude Code の `!` での実行は端末判定を満たさない可能性があるため、別の端末で実行する。
- **保護ブランチ向けの PR**: `brw pr-merge` は拒否する。リポジトリのマージ条件を満たす利用者が GitHub 上でマージする。
- **トークン**: `brw pr-merge` を実行できるトークン（`GH_TOKEN`・`GITHUB_TOKEN`・`gh auth login` の保存済みログイン）は利用者のものに限る。エージェントの環境にマージ権限のあるトークンを渡さない。
- **迂回の限界**: 端末判定は協調的な誤用の防止であり、疑似端末などによる迂回を防ぐ強制ではない。迂回を許さない保証は GitHub 側のマージ権限が与える。
- **マージ条件**: 必須チェック・レビューは GitHub 側の設定が決める。条件を満たさないと GitHub が 405 で拒否し、`brw pr-merge` は理由を表示する。
- **状態**: 状態ファイルや作業の記録を作らず、ブランチを削除しない（片付けは `brw finish`）。

### 分岐元から保護ブランチへの PR（分岐元のチェックアウト）

分岐元のチェックアウトで行う。対象は `baseBranch`・`baseBranches` の恒常的な分岐元で、保護ブランチに該当しないもの。`brw pr-template` が出す記入指示に従って本文を記入してから、`brw pr` を `--title "<タイトル>"` を付けて実行する。`brw pr` は 3 段（取り込み → 作成 → 報告）だけを行い、作業の記録・別コミット・片付けは行わない。手順の詳細は SKILL.md の 3 章。受け付けられない組（開発ブランチ間など）は、GitHub 上での作成か `brw merge` になる（同じ 3 章）。

### 公開後の続きの作業（再開）

- 片付けた作業ブランチの続きは、新しい作業ブランチを作らず `brw resume <ブランチ>` で再開する。作業場所が無いときはリモートから作り直される。
- `brw resume`（引数なし）で、再開できる作業ブランチの一覧を出す。
- 既定は最大 20 件で、`brw resume --all` で全件を表示できる。
- 片付けた後、再開の記録は本体に書けたときに残る。書けなかったときは警告だけが出て片付けは完了する。この記録が無い（または古い）と、フックの案内の対象にならないことがあり、一覧でも公開の記録つきの先頭に並ばないことがある。そのときも `brw resume <ブランチ>` で再開できる。
- 次の入力では、同じセッションで公開して片付けた記録のうち、記録から 24 時間以内で、作業場所が無くリモートにあるものについて、フックが再開の案内を文脈として渡す。
- 作業場所の中でセッションを開始した場合は、削除後にフックが動かないことがあり、動けば案内が返る。動くことは保証しないので、そのときは `brw resume`（引数なし）の一覧と手順書で再開する。新しい作業なら無視してよい。
- 再開した作業場所で `brw pr` を実行すると、同じ head のオープンな PR が 1 件あり、取り込み先が同じで、draft でないときは既存の PR が再利用される。
- 取り込み先が違う・複数ある・draft・照合できないときは止まり、理由が表示される。
- 閉じた PR は再利用されず、新しく作られうる。

## 4. フックを導入する（brw setup）

```sh
brw setup                   # フックを登録し、登録の内容を検査する（GitHub へは通信しない）
```

`brw setup` は次の順に進める。

1. フックを導入する。Codex は導入先の `.codex/hooks.json` に登録する（同じ登録の再実行は変更なし）。Claude は同梱の登録を検査する。

## 5. 状態を確かめる（brw check）

```sh
brw check                    # 宣言の整合とフックの稼働（経路ごと）を表示する
brw check --branches-only    # 宣言と分岐の整合だけ（フックは表示しない）
```

| 終了コード | 意味 |
|---|---|
| 0 | 問題なし |
| 1 | 宣言・整合の誤り |
| 2 | 使い方の誤り |

フックの状態（`active`・`not-installed`・`untrusted`・`unsupported`・`conflict`・`unverifiable`）は経路ごとに表示し、終了コードには含めない。対応していない経路（クラウドの実行環境、ツールが別経路の書き込み、対話シェルの命令など）の限界も一覧で示す。

## 6. 旧パスの宣言を移行する

`.claude/branch-release-workflow.json` だけのリポジトリは、次で新しいパスへ移す。

```sh
brw setup --migrate                        # 変更点を表示してから .branch-release-workflow.json を作る
brw setup --migrate --keep-confirm push    # push も確認を求める（既定では省く）
```

- 旧パスの内容と明示した値（`false` など）は保つ。旧パスは残すので、内容を確認して commit したあと `git rm` で削除する。
- 新しい既定値では、`autoApprove` を省いた項目の確認を省く（旧版は確認を求めていた）。移行の差分にこの変更点が出るので、従来どおり確認を求めたい項目は `--keep-confirm` で明示する。
- 新旧の宣言の内容が違うときは上書きせず、どちらを使うかを利用者に決めてもらう。

## 7. 復旧

- 特定の作業で push や PR を止める: `brw work restrict --work <作業 ID> --no-push`（または `--no-pr`）。記録した禁止は外せない。
- 宣言の確認省略を止める: 宣言の `autoApprove` の該当キーを `false` にして commit する。
- Codex のフックを外す: `.codex/hooks.json` から `agent-hooks.mjs` を指す BRW の定義だけを取り除く（ほかの定義は残す）。Claude はプラグインを無効化する。
- 導入をやり直す: `brw setup` を再実行する。

## 8. 開始時の最新化（導入と配布の運用）

`brw create`・名前つきの `brw resume` は、開始時に BRW 自身の版を確かめ、古ければ自動で更新してから同じ引数で続ける。この確認を省く手段（環境変数・オプション・設定）は無い。

- この機能を持たない古い版は、最初の一度だけ手で更新する。Claude プラグインは `claude plugin update branch-release-workflow@nekono-dev`、git の clone は `git -C <導入先> pull --ff-only`。
- 配布の版を上げるのはリリースのとき。Claude プラグインの最新は `.claude-plugin/plugin.json` の `version` で判定されるため、版を上げなくても最新かどうかは判定できるが、更新は入れ直しに頼ることになるため、リリースのたびに上げる。
- 中止の語 7 種と次の手順は `SKILL.md` の「開始時の最新化」の表にある。

## Codex

同じリポジトリを外部へ clone し、Codex の探索先からリンクする。Claude の hooks は Codex に自動導入されない。

```sh
git clone https://github.com/nekono-dev/branch-release-workflow.git ~/.local/share/branch-release-workflow
node ~/.local/share/branch-release-workflow/scripts/install-codex.mjs --repo /path/to/repo
```

`--repo` で導入先リポジトリの `.codex/hooks.json` に BRW のフックを登録する（既存の定義は保持し、同じ登録の再実行は変更なしで終わる）。登録後、Codex で `/hooks` から信頼を承認する。登録元や衝突を解決できなければ対象の箇所を表示して止まる。

linked worktree では、Codex（0.167 で実機確認）は**親（本体）チェックアウトの `.codex/hooks.json` を読む**が、worktree 自身に `.codex/` ディレクトリがあるときだけである（空でもよい。worktree 側の hooks.json の中身は読まれず、登録と信頼は親に結び付く）。`.codex/` が無い worktree では、親が登録済みでもフックは届かない。`brw create`・`brw resume` は、親に BRW の登録があるとき新しい worktree に `.codex/` を作って有効化する（共通の `info/exclude` に `.codex/` を足し、未追跡として現れないようにする。`info/exclude` は親チェックアウトと全 worktree で共有されるため、この除外は親にも及び、親の `.codex/`（hooks.json など）も未追跡として表示されなくなる）。`install-codex.mjs --repo <worktree>` も同じ有効化を行い、同じ共通の `info/exclude` に `.codex/` を追記する。手作業で作った worktree は `install-codex.mjs --repo <その worktree>` で有効化する。診断（`brw check`）は、`.codex/` の無い worktree を `worktree-not-registered`（未導入）と表示する。

更新は `git -C ~/.local/share/branch-release-workflow pull --ff-only`。検証済みの版に固定する運用では、そのコミットを fetch / checkout する。リンク先は同じ clone なので、コピーし直す必要はない。プロジェクト単位なら `--skills-dir /path/to/project/.agents/skills` を指定し、生成されたリンクを .gitignore に入れる。別の導入先が既にある場合は上書きしない。

新規 clone / worktree / クラウド環境でもセットアップを実行する。AGENTS.md には共有宣言のパス、セットアップ手順、commit・push の前に `brw guard "実際のコマンド"` を実行することを書く。skill が見つからなければセットアップ後に再読み込みするか、外部 clone の SKILL.md を直接読む。

宣言の正本は `.branch-release-workflow.json`。旧 `.claude/branch-release-workflow.json` だけのリポジトリも利用できる。旧版の Claude プラグインと併用するときは、旧パスを `../.branch-release-workflow.json` へのシンボリックリンクにし、値を二重管理しない。

Codex の探索先とシンボリックリンク対応: https://learn.chatgpt.com/docs/build-skills
