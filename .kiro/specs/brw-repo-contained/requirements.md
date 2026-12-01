# 要件定義書

## Introduction

BRW（branch-release-workflow。作業ブランチ運用を強制するフックと CLI の一式）を Codex と `brw` コマンドで使うとき、BRW の実体への参照が、導入先リポジトリの外（利用者のホーム配下）に染み出している。BRW 本体の clone は `~/.local/share/` に、Codex の skill 探索先へのリンクは `~/.agents/skills/` に、`brw` の起動スクリプトは `~/.local/bin/` に置かれる。さらに、導入先にコミットされる `.codex/hooks.json` に、利用者のホームを含む絶対パスが入る。別の clone・別の利用者・クラウド環境ではそのパスが無く、フックが動かない。

本仕様は、BRW の skill・`brw` コマンド・フックの実体と参照を、導入先リポジトリの中で完結させる要件を定める。Codex と `brw` コマンドが対象で、Claude Code のプラグイン方式そのもの（プラグインの置き場）は変えない。既に旧い配置で導入された導入先を、新しい配置へ移す要件も含む。

経緯と利用者の決定は [brief.md](brief.md) と、ロードマップ `.kiro/steering/roadmap.md` の「Phase 3」に記録している。

## Boundary Context

- **In scope**:
  - 導入先リポジトリの中での BRW の持ち方（実体の置き場、コミットするもの・しないもの、取得できないときの扱い）。
  - `brw` コマンドの呼び方、`.codex/hooks.json` の登録の書式、Codex の skill 探索への載せ方。
  - 既定でホーム配下へリンクを作る導入手順の見直し。
  - Claude 側の登録との整合の検出（二重登録・版のずれ）。
  - 旧い配置（ホーム配下の clone・リンク・起動スクリプト）の検出と片付け。移行そのもの（登録の自動の書き換えなど）は持たず、BRW は初回の導入として扱う。
  - リポジトリ内で完結できない部分が残るときの、範囲・理由・利用者の作業の明記。
- **Out of scope**:
  - Claude Code のプラグイン方式そのもの（プラグインのキャッシュの場所・更新の仕組み）。
  - cc-sdd-bootstrap 側の仕組み（BRW 固有の仕組みを持たない方針は変えない）。
  - 最新化の確認と更新の振る舞い（`brw-fresh-start`）。本仕様は、更新の対象がどこにあるかを決めるだけである。
  - 入口資料の文面（`brw-entry-unify`）。本仕様が方式を決め、入口資料はその方式で書かれる。
  - 導入・更新の変更を、作業ブランチ → 分岐元への PR で入れる流れ（`brw-install-flow`。保留中）。
- **Adjacent expectations**:
  - `brw-core-slim`（上流）: `brw` コマンドの一覧と、判定器・フックの入口が 1 本にそろっていること。本仕様はその 1 本の入口を、リポジトリの中から呼べるようにする。
  - `brw-entry-unify`（下流・未実装）: `references/install-codex.md` の前提（導入先の外の clone と `install-codex`）を、本仕様の方式に合わせて書き直す。
  - `brw-fresh-start`（下流・実装済みの仕様）: Codex が参照する clone の更新を、本仕様の置き場に合わせて書き換える。
  - `brw-test-rebuild`（下流）: 新しい配置と呼び方を、検証の対象に含める。
  - 外部の動作（Codex の skill 探索・シンボリックリンクの扱い・フックの読み込み・linked worktree での `.codex/` の扱い）は、一次資料または実機で確かめてから、設計で採用する。

## 用語

- **導入先**: BRW を使うリポジトリ。
- **取得物**: BRW 本体のスクリプト一式のうち、導入先の中で、コミット対象外のディレクトリに取得して持つもの。
- **入口**: 導入先にコミットされる、取得物を呼び出すための最小のファイル群。取得物がまだ無い・古いとき、取得を行う役目も持つ。
- **同梱**: 取得物に頼らず、導入先にコミットして持つ BRW のファイル。取得物を使えない場面のためだけに、必要な範囲に限って持つ。
- **利用者固有の絶対パス**: 利用者のホームや、ある 1 台のマシンにしかないパス（例: `/home/<利用者>/...`）。
- **旧配置**: ホーム配下の BRW の clone、skill 探索先へのリンク、`brw` の起動スクリプト、絶対パスで clone を指す登録。

## Requirements

### Requirement 1: 導入先の中で完結する

**Objective:** As a 導入先のリポジトリを使う開発者, I want BRW の実体と参照が導入先のディレクトリの中だけにあること, so that ホーム配下を汚さず、リポジトリを渡すだけで同じ構成になる

#### Acceptance Criteria
1. The BRW shall 導入先の skill・`brw` コマンド・フックの実体と参照を、導入先リポジトリのディレクトリの中に置く。
2. The BRW shall ホーム配下（`~/.local`・`~/.agents` など、導入先の外）への配置を、導入の必須の手順にしない。
3. When 新しい clone・linked worktree・クラウド環境で導入先を開いたとき, the BRW shall 利用者の追加の手作業なしに、同じ構成で動く。
4. If 導入先の中だけでは完結できない部分が残るとき, then the BRW shall その範囲・理由・利用者が負う作業を、導入の手順書に明記する。

### Requirement 2: コミットするものに利用者固有の絶対パスを含めない

**Objective:** As a 導入先のリポジトリを使う開発者, I want コミットされるファイルがどのマシンでも通用すること, so that ほかの利用者・環境で壊れた登録が配られない

#### Acceptance Criteria
1. The BRW shall 導入先にコミットされるファイル（`.codex/hooks.json` を含む）に、利用者固有の絶対パスを書かない。
2. The BRW shall フックの登録と `brw` の呼び出しを、導入先リポジトリの頂点からの位置で解決できる形で書く。
3. While 導入先が linked worktree で開かれているとき, the BRW shall 親のチェックアウトの登録を、その worktree から同じ結果で使えるようにする。
4. If コミットされるファイルに利用者固有の絶対パスが含まれているとき, then the BRW shall 導入の確認でそれを検出し、該当のファイルと場所を示す。

### Requirement 3: 取得物と入口

**Objective:** As a 導入先の保守者, I want BRW の本体を必要なときに導入先の中へ取得し、コミットするのは最小の入口だけにすること, so that 導入先の履歴と容量を BRW 本体で膨らませずに済む

#### Acceptance Criteria
1. The BRW shall 取得物を、導入先の中のコミット対象外のディレクトリに置く。
2. The BRW shall 導入先にコミットするものを、取得物を呼び出すための入口に限る。ただし、Requirement 4 の同梱は除く。
3. When 取得物が無いとき, the 入口 shall 取得元の最新の版を取得してから、呼ばれた操作を実行する。
4. The 取得物 shall 導入先のリポジトリにコミットされないよう、無視の設定が導入先で有効であることを導入の確認で確かめる。
5. If 無視の設定が無いとき, then the BRW shall 設定を黙って書き換えず、追加すべき内容を案内する。

### Requirement 4: 取得できない場面の扱いと同梱

**Objective:** As a クラウドセッションやオフライン環境の利用者, I want 取得できない場面でも、保護ブランチへの直接の commit・push の拒否が効くこと, so that 環境の都合で保護が外れない

#### Acceptance Criteria
1. If 取得物が無く、取得もできないとき, then the BRW shall 操作を黙って許可せず、取得できない理由と利用者が行う手順を案内する。
2. Where 取得物を使えない場面（例: セッションの開始前に取得できない、取得元に届かない）で必要になる部分があるとき, the BRW shall その部分に限って導入先に同梱する。
3. The BRW shall 同梱する範囲を、取得物を使えない具体的な場面ごとに示し、その場面が実際に起きることを根拠として設計に記録する。
4. The BRW shall 同梱するファイルが、取得物の同じ部分と同じ版であることを検出できるようにする。
5. If 同梱するファイルが取得物と食い違うとき, then the BRW shall 食い違いを報告し、更新の手順を案内する。

### Requirement 5: 最新の版を使う

**Objective:** As a 導入先の利用者, I want 最新の BRW が使われ、手元の改変に気づけること, so that 古い版や改変された取得物のまま運用が続かない

#### Acceptance Criteria
1. When 取得物を取得するとき, the BRW shall 取得元の最新の版を取得する。版の固定は求めない。
2. The BRW shall 取得物の最新化の確認と更新を、`brw-fresh-start` の仕組みで行い、本仕様は更新の対象の場所だけを与える。
3. If 取得物が取得元の内容と異なる（改変されている）とき, then the BRW shall 操作を黙って続けず、その事実と、取得し直す手順を案内する。

### Requirement 6: `brw` コマンドの呼び方

**Objective:** As a エージェント, I want `brw` を、PATH に頼らずリポジトリの中から確実に呼べること, so that 起動スクリプトの参照先が消えても壊れない

#### Acceptance Criteria
1. The BRW shall `brw` の全コマンドを、PATH 上の起動スクリプトに依存せず、導入先リポジトリの中のファイルから呼べるようにする。
2. The BRW shall 手順書と、拒否・案内の出力が示す `brw` のコマンドを、1. の呼び方に合わせて書く。
3. When 導入先リポジトリの中のどのディレクトリ（linked worktree を含む）から呼んだとき, the BRW shall 同じ結果でコマンドを実行する。
4. If 旧い PATH 上の起動スクリプトが、存在しない参照先を指しているとき, then the BRW shall 導入の確認でそれを検出し、外す手順を案内する。
5. When エージェントが入口経由の `brw` の呼び出し（公開・PR・作業の開始と再開）を実行したとき, the BRW shall 取得物の `brw` を直接呼ぶ場合と同じ「信頼済みの呼び出し」として扱い、確認省略と作業の記録の結び付けを同じ条件で行う。
6. The BRW shall 入口の呼び出しを信頼する条件を、実行中の BRW 自身の入口の原本と内容が一致するものに限り、それ以外の形（任意のシェルの展開を含む文）は信頼しない。

### Requirement 7: Codex の skill 探索

**Objective:** As a Codex の利用者, I want Codex が導入先の中の skill を読むこと, so that ホーム配下のリンクなしで BRW の手順書が使える

#### Acceptance Criteria
1. The BRW shall Codex が読む skill を、導入先の中の探索先に、Codex が読める形で置く。
2. The BRW shall 導入手順の既定の動作で、導入先の外（ホーム配下）に skill のリンクを作らない。
3. Where 利用者が導入先の外の探索先を明示して指定したとき, the BRW shall その指定に従い、導入先の中の配置と矛盾しないことを案内する。
4. If skill が導入先の中の探索先に見つからない、または Codex が読めない形であるとき, then the BRW shall 導入の確認でそれを検出し、直す手順を案内する。

### Requirement 8: フックの登録

**Objective:** As a 導入先の保守者, I want フックの登録が利用者や環境に依らず動き、既存の登録と共存すること, so that 登録をコミットして配れる

#### Acceptance Criteria
1. When 導入を実行したとき, the BRW shall 導入先の `.codex/hooks.json` に BRW のフックを、Requirement 2 の書式で登録する。
2. The BRW shall 既存のほかの定義を保ち、同じ登録の再実行では変更を出さない。
3. If 旧い書式（利用者固有の絶対パス）の BRW の登録があるとき, then the BRW shall それを新しい書式へ置き換える手順を示す。
4. While フックが Codex で未承認のとき, the BRW shall 承認を代行せず、承認が必要であることと、その操作を案内する。

### Requirement 9: Claude 側との整合

**Objective:** As a Claude と Codex の両方で BRW を使う利用者, I want 二つの入口が食い違わないこと, so that どちらで作業しても同じ判定になる

#### Acceptance Criteria
1. The BRW shall Claude の入口と Codex の入口が、同じ版の同じ判定を使うようにする。
2. If Claude の登録と Codex の登録が、異なる版・異なる実体を指しているとき, then the BRW shall 食い違いを検出し、そろえる手順を案内する。
3. If 同じ入口に BRW が二重に登録されているとき, then the BRW shall それを検出し、片方を外す手順を案内する。
4. The BRW shall Claude のプラグイン方式（プラグインのキャッシュの場所・更新の仕組み）を変えない。

### Requirement 10: 旧配置の片付け

**Objective:** As a 旧い方式で BRW を入れた利用者, I want ホーム配下に残った旧い配置を検出して片付けられること, so that 導入先の外に古い BRW が残らない

BRW の導入は初回の導入として扱う。登録や設定を新しい方式へ自動で書き換える移行は、本仕様の範囲外とし、手順書が膨らまない範囲に収める。

#### Acceptance Criteria
1. When 片付けを実行したとき, the BRW shall 旧配置（ホーム配下の clone・skill 探索先へのリンク・`brw` の起動スクリプト）があるかを調べ、見つかったものを一覧で示す。
2. The BRW shall 導入先の外にある旧配置を、利用者に示して承認を得てからだけ外す。承認なしに削除しない。
3. If 旧配置に、BRW のものと確認できないファイルやリンクが含まれているとき, then the BRW shall それを外さず、理由を示して残す。
4. When 片付けが終わったとき, the BRW shall 旧配置が残っていないこと、または残っているものとその理由を報告する。
