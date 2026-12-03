# Roadmap

## Overview
BRW（branch-release-workflow。作業ブランチ運用を強制するフックと CLI の一式）に、次の 4 つの変更を入れる。

1. worktree（ブランチごとの作業用ディレクトリ）を作る・再開する前に、BRW 自身が最新であることを確かめる入口を設ける。
2. worktree の置き場を `<本体>/.claude/worktrees/` から `<本体>/.worktree/` に変える。Claude 以外のエージェント（Codex など）からも使える中立の場所にする。
3. `CLAUDE.md` が `.gitignore` に載っているのに差分に出る問題を直す。
4. BRW の導入・更新（`brw setup` と、プラグイン自体の更新）で導入先のリポジトリが変わるとき、その変更を、保護ブランチや分岐元へ直接 commit せず、作業ブランチ → 分岐元への PR で入れる流れにする。置き場の変更に伴う `.gitignore` への `.worktree/` の追記は、この導入・更新の commit に載せ、BRW は黙って書かず案内する。

## Approach Decision
- **Chosen**: 最新化の確認は新しい仕様 `brw-fresh-start`、導入・更新の流れは新しい仕様 `brw-install-flow` として切り出す。置き場の変更は既存の 2 仕様（`brw-branch-gate`・`brw-pr-handoff`）の更新として扱い、`CLAUDE.md` の追跡外しは仕様を作らず直接実装する。
- **Why**: 最新化は create / resume の前段という新しい責務なので、独立した仕様にすると境界が明確になる。置き場の変更は既存の配置の決まりの書き換えなので、新しい仕様にせず既存の仕様に反映するほうが重複しない。`CLAUDE.md` の件は設定と移動だけで、仕様にするほどの振る舞いの追加がない。
- **Rejected alternatives**:
  - 置き場の変更と最新化を 1 つの新仕様にまとめる案: 置き場の決まりが `brw-branch-gate` と二重管理になるため見送った。
  - `CLAUDE.md` の追跡外しだけ先に行う案: 利用者が全体を一度に進める選択をしたため採らなかった。
  - 導入・更新の流れを `brw-branch-gate` に含める案: 置き場の決まり（作業場所の判定）と、導入先の変更の入れ方（作業ブランチ・PR・`.gitignore` の案内）は責務が別のため、利用者が別の仕様にすることを選んだ。

## Scope
- **In**:
  - create / resume の前に BRW の最新化を確認し、最新化できないときは worktree を作らず中止する仕組み。
  - 最新化の確認を、BRW 以外の製品でも使える汎用の仕組み（共通のアーキテクチャ）として作ること。汎用の仕組みは利用者となる製品を知らず、BRW も他の製品を知らない。
  - worktree の置き場を `<本体>/.worktree/` に変更（旧置き場は認識しない）。これは `brw-branch-gate` の更新で、配置先の決まりをこの仕様が持つ。PR 本文置き場（`.brw/`）の `<本体>/.worktree/.brw/` への移動は、続けて `brw-pr-handoff` の更新で行う。このリポジトリの `.gitignore` には `.worktree/` を追加済み。
  - BRW の導入・更新（`brw setup` と、プラグイン自体の更新の後の案内）による導入先の変更を、作業ブランチ → 分岐元への PR で入れる流れ。`.gitignore` への `.worktree/` の追記は案内し、導入・更新の commit に載せる。
  - `CLAUDE.md` の追跡外し、独自の取り決め（作業の区切りの commit・push）の `.kiro/steering/` への移動。
- **Out**:
  - 旧置き場 `.claude/worktrees/` の既存 worktree の自動移行（利用者が手で移す）。

## Constraints
- 最新化に失敗したとき（オフラインなど）は、create / resume を中止し、理由と手順を案内する（利用者の決定）。
- 置き場は `.worktree`（単数形）に固定する（利用者の指定）。
- 外部の動作（Claude プラグインの更新の反映のされ方、Codex 側の clone の更新）に依存するため、`brw-fresh-start` は実機検証（PoC）が必要になる見込み。
- 導入先の `.gitignore` は BRW が黙って書き換えない。追記は案内し、導入・更新の commit に載せる（利用者の決定）。導入・更新の変更そのものを、作業ブランチ → 分岐元への PR で入れる（利用者の決定）。
- 配置先の決まりを具体的なパスで定めているのは `brw-branch-gate` だけで、`brw create` が実際に作る場所は、どの仕様の要件にも書かれていない。そのため、`brw-branch-gate` を配置先の決まりを持つ仕様として更新する。

## Boundary Strategy
- **Why this split**: 最新化（新しい責務）、置き場（既存の配置の決まり）、追跡外し（設定の修正）は、変更の理由もテストの対象も別。
- **Shared seams to watch**:
  - `brw create` / `brw resume` の入口は、最新化の確認（新仕様）と置き場の決定（既存仕様）の両方が通るため、順序（最新化 → 置き場の決定 → 作成）を設計で固定する。
  - フックの置き換えと拒否の判定は置き場を見ているため、置き場の変更で判定の対象が変わる。
  - `.brw/` の PR 本文の置き場は `brw-pr-handoff` が持つ。`brw-branch-gate` の実装の後、`brw-pr-handoff` の更新までの間は、PR 本文だけが旧置き場 `.claude/worktrees/.brw/` に残る。
  - `brw-install-flow` は、置き場の変更（`brw-branch-gate`）が先に入っていることを前提に、導入先の `.gitignore` の案内を持つ。

## Existing Spec Updates
- [x] brw-branch-gate -- worktree の配置先を `<本体>/.claude/worktrees/` から `<本体>/.worktree/` に変更する（`brw create`・`brw resume` が作る場所、置き換え・拒否・EnterWorktree の判定を含む）。配置先の決まりをこの仕様が持つため、範囲外としていた「配置先の変更」を範囲内にする。旧置き場は認識しない。Dependencies: none
- [x] brw-pr-handoff -- PR 本文の置き場 `.brw/` を `<本体>/.worktree/.brw/` に変更する。Dependencies: brw-branch-gate

## Direct Implementation Candidates
- [x] claude-md-untrack -- `CLAUDE.md` を追跡から外し（`git rm --cached`）、独自の取り決めを `.kiro/steering/` へ移す。追跡済みのファイルには `.gitignore` が効かないのが原因（導入コミット e1851ad で追跡対象になっていた）。設定の修正で振る舞いの追加がないため仕様にしない。
- [x] gitignore-worktree -- `.gitignore` に `.worktree/` を追加する。置き場の変更と同時に行う。
- [x] bootstrap-update-commit -- ステージ済みの導入物の更新を commit する。
- [x] discovery-notes-removal -- 作る決まりのない `.kiro/discovery-notes/` を削除し、取り決めと参照から外す（実装・設計に作る仕組みは無く、取り消す実装は不要）。

## Phase 2: BRW の簡略化（2026-11-30 再入場）

### 背景
BRW はコード量（`scripts/` 約 1.4 万行、`tests/`・`evals/` 約 3 万行）と複雑さが大きく、エージェントも人間も運用の流れに迷う。迷った結果、決まりに従うためのコマンドのやり直しが起き、トークンも増える。原因として利用者が挙げたのは、拒否メッセージ・案内文、`SKILL.md` などの手順書、コマンドの数と引数、フックの判定の細かさ。

### 方針（利用者の決定）
- **Chosen**: 最小核の作り直し。cc-sdd-bootstrap の簡略化（重複の削除と役割分担の見直し、手順の英語化＝考えるのは英語、出力だけ日本語）と同じやり方を BRW に当てる。
- **Rejected alternatives**: 段階削減（判定・案内文の重複が残り、混乱の根が残る）。別リポジトリでの新規作成（二重管理と移行コストが大きい）。
- **削ってよい機能**: プレビュー・配備（Cloudflare 等）、ruleset 関連、再開・片付けなどの周辺の補助手順（`resume-record`・`carry`・`tidy`・`work-remainder`）。ただし、周辺手順は削る前に、核の振る舞いに必要かを設計で確かめる。
- **Codex 対応**: 判定器・スクリプト・指示文は 1 本にそろえ、入口（Claude の skill の入れ方と Codex の skill の入れ方）の違いだけを残す。Claude 用フックと Codex 用 `guard` の二系統の維持はやめる。
- **互換性**: 破壊的変更を許す。古い形は認識せず、新しい版への更新手順を 1 か所に書く。
- **テスト**: 守る振る舞い（拒否・作成・公開・片付け）を先に決め、それを検証する少数のテストと評価ケースに作り直す。削る機能のテストは消す。
- **brw-install-flow**: 作り直しの後に要否を判断する（保留）。

### 共通の制約
- 手順書と指示文は英語で書き、利用者に見せる出力は日本語にする。`.kiro/` 配下の仕様書は日本語のまま。
- 保護ブランチ（`main`）には直接 commit・push せず、作業ブランチ → PR で入れる。
- `brw-core-slim` の完了から `brw-entry-unify` の完了までの間は、手順書（`SKILL.md`・`references/`）が削除済みのコマンドを案内する暫定の状態になる（`brw-core-slim` は手順書を直さないため）。この間は新しい手順書が出るまで、`brw-core-slim` の完了と `brw-entry-unify` の実装を同じリリースにまとめる。
- 各仕様の完了時点で、核の振る舞い（保護ブランチへの直接の commit・push の拒否、作成、公開、片付け）が動き続けること。途中の状態で壊れたまま残さない。

### 境界の考え方
- **Why this split**: 削除（独立した周辺機能）→ 核の再構成（判定器・コマンド・案内文）→ 文書と入口の統一 → 検証の作り直し、の順なら、各段階が前の結果だけを前提にでき、一度に全体を触らずに済む。
- **Shared seams to watch**: 削除でコマンドの表面が変わるため、`brw-core-slim` と衝突しないよう、`brw-prune` は周辺機能の削除に限る。核のコマンドは、プレビュー・配備・Ruleset に由来する行・分岐の切り離しだけを行い、それ以外には触れない。`brw-core-slim` が決める「コマンドの一覧と案内文の形」を、`brw-entry-unify`（手順書）と `brw-test-rebuild`（検証）が参照する。

## Specs (dependency order)
- [x] brw-fresh-start -- create / resume の前に BRW の最新化を確認し、失敗時は中止する。最新化の確認は、他の製品でも使える汎用の仕組みとして作る。Dependencies: brw-branch-gate
- [x] brw-prune -- プレビュー・配備（Cloudflare 等）・ruleset 関連の機能と、その試験・評価・資料を削除する。核のコマンドには触れない。Dependencies: none
- [x] brw-core-slim -- 判定器を 1 つにそろえ（フックと `guard` が同じ判定を呼ぶ）、コマンドの数と引数を減らし、拒否・案内の出力を「そのまま実行できる 1 コマンド」の形にそろえる。周辺の補助手順（`resume-record`・`carry`・`tidy`・`work-remainder`）は核に必要なものだけ残す。出力は日本語。Dependencies: brw-prune
- [x] brw-entry-unify -- `SKILL.md`・`references/`・導入手順（導入先の `AGENTS.md` に入れる 1 行の案内を含む）・フック／CLI の指示文を英語の手順に書き直して重複を削り（本リポジトリの `AGENTS.md` は追跡対象外なので対象にしない）、Claude と Codex で同じ内容を共有する。入口（skill の入れ方）の違いだけを残す。旧版からの移行手順を 1 か所に書く。Dependencies: brw-core-slim, brw-repo-contained
- [x] brw-test-rebuild -- 守る振る舞い（拒否・作成・公開・片付け）を検証する少数のテストと評価ケースに作り直し、旧テストを置き換える。Dependencies: brw-core-slim, brw-repo-contained, brw-entry-unify, brw-fresh-start（完了済み）

## Phase 3: 導入先リポジトリ内での完結（2026-11-30 再入場）

### 背景
BRW の Codex 向け skill・`brw` コマンド・フックの実体への参照が、導入先の外（`~/.local/share/`・`~/.agents/skills/`・`~/.local/bin/`）に染み出し、コミットされる `.codex/hooks.json` に利用者固有の絶対パスが入る。別の clone・利用者・クラウド環境でフックが動かない。cc-sdd-bootstrap 側で検出され、引き継ぎ文書が渡された（内容は `brw-repo-contained` の brief に取り込み済み）。

### 方針（利用者の決定）
- **Chosen**: BRW の実体は導入先内のコミット対象外ディレクトリに、必要なとき毎回取得する。取得のための最小の入口は、cc-sdd-bootstrap と同じ型で `.agent-hooks/` 配下に置いてコミットする。セッション開始前に読めないなどの不具合がある部分は `.agent-hooks/` 配下に vendor する（例外の範囲は PoC で確かめて設計で決める）。
- 新しい仕様 `brw-repo-contained` を作る。既存の `brw-entry-unify`・`brw-fresh-start` は、前提（導入先の外の clone）の書き換えだけを行う。
- 実装の順序は `brw-core-slim` の後、`brw-entry-unify` の前。

### 既存仕様の更新（前提の書き換えのみ）
- [ ] brw-entry-unify -- `references/install-codex.md` に、`brw setup` による導入先内の入口・同梱 skill・取得物の扱いを書く。Dependencies: brw-repo-contained
- [ ] brw-fresh-start -- Codex の更新対象を導入先内の `.worktree/.brw/runtime/` に合わせる。Dependencies: brw-repo-contained

### 新しい仕様
- [x] brw-repo-contained -- BRW の持ち方・`brw` の呼び方・フックの書式・Codex の skill 探索をリポジトリ内で完結させ、ホーム配下の旧配置を片付ける（移行は持たない）。Dependencies: brw-core-slim

### 実装順の変更
`brw-prune` → `brw-core-slim` → `brw-repo-contained` → `brw-entry-unify` → `brw-test-rebuild`。`brw-entry-unify` と `brw-test-rebuild` の Dependencies に `brw-repo-contained` を加える。

### 決定の記録（2026-12-01）
- 信頼判定は、入口の形（`node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw …`）を認識する方式（案 A）にする。信頼の条件は、入口のファイルの内容が、実行中の BRW 自身の原本と一致すること。`brw-repo-contained` の要件 6.5・6.6 とタスク 3.4。`npm run brw` を使う案は撤回した。
- `brw-core-slim` の要件 5.2 は「旧い項目の通知を出さない」に変更した（`brw-prune` が足した `ignored`・`check` の 1 行は 6.1 で削除）。要件 3.8 に、見出し・判定の記号は英語のままでよいと注記した。
- 表記: このファイルの `[x]` は「仕様（要件・設計・タスク）を作った」の意味で、実装済みではない。実装の進み具合は各仕様の `tasks.md` を見る。

## Deferred
- brw-install-flow -- BRW の導入・更新（`brw setup` と、プラグイン自体の更新の後の案内）で導入先が変わるとき、作業ブランチ → 分岐元への PR で入れる流れ。機能を足す仕様なので、簡略化の後に要否を判断する（利用者の決定）。仕様はまだ作っていない。
