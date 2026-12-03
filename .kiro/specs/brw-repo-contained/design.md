# 設計書: brw-repo-contained

## Overview

**Purpose**: Codex と `brw` コマンドで使う BRW の実体と参照を、導入先リポジトリの中で完結させる。ホーム配下（`~/.local`・`~/.agents`）への配置と、コミットされるファイルの中の利用者固有の絶対パスをなくす。

**Users**: BRW を導入した導入先の開発者・エージェント（Codex、`brw` を使う Claude を含む）と、導入先の保守者。

**Impact**: 次の 3 つを変える。
- 導入の形: 「導入先の外の clone ＋ `install-codex`」から、「導入先の中の入口 1 本 ＋ 取得物 ＋ 同梱した skill」へ。
- フック登録: `.codex/hooks.json` の絶対パスを、導入先の頂点からの相対の形へ。
- `brw` の呼び方: PATH 上の起動スクリプトから、導入先内の入口を通す形へ。

### Goals
- 新しい clone・linked worktree・クラウド環境で、追加の手作業なしに同じ構成で動く（要件 1.3）。
- コミットされるものは最小の入口と、skill の実ファイルだけにする（要件 3.2、4.2）。
- 取得できない場面でも、保護ブランチへの直接の commit・push の拒否が黙って外れない（要件 4.1）。

### Non-Goals
- Claude Code のプラグイン方式の変更（要件 9.4）。
- 最新化の確認と更新の振る舞い（`brw-fresh-start`）。本仕様は更新の対象の場所を与える。
- 版の固定と、登録の自動移行（利用者の決定）。

## Boundary Commitments

### This Spec Owns
- 導入先での BRW の配置: 取得物の置き場、コミットする入口 1 本、同梱する skill、同梱の記録。
- 入口（`launch.mjs`）の契約: 取得物の用意、呼び出しの転送、取得できないときの安全側の応答。
- フックの登録の書式（`.codex/hooks.json`）と、`brw` の呼び方（案内の文面に出る実行形）。
- 導入の検査（絶対パス・食い違い・二重登録・壊れた旧起動スクリプト）と、旧配置の検出・片付け。

### Out of Boundary
- 最新化の確認・更新・中止の流れ（`brw-fresh-start`）。本仕様は、取得物を git の戦略が扱える clone として置くだけ。
- 判定器・コマンドの一覧・案内の形（`brw-core-slim`）。
- 入口資料の文面（`brw-entry-unify`）。本仕様は方式を決め、資料はそれを書く。
- Claude のプラグインのキャッシュの場所と更新の仕組み。
- 旧い登録の自動の書き換え（移行）。

### Allowed Dependencies
- `brw-core-slim` の完了後の `agent-hooks.mjs`（フックの入出力と、信頼済みの呼び出しの認識）、`setup-cli.mjs`、`brw-cmd.mjs`。信頼済みの呼び出しの認識は、`brw-core-slim` が作る判定の入口に、本仕様が入口の形（TrustRecognition）を足す。
- `brw-fresh-start` の git の戦略（`scripts/fresh-start/strategy-git.mjs`）。取得物の最新化に使う。
- `placement.mjs`（`BRW_DIR`・`ignoreStatus`・`ignoreWarning`・本体の解決）。
- Node.js 22 以上と git（標準モジュールだけ）。入口は取得物が無い時点で動くため、取得物のコードを import しない。

### Revalidation Triggers
- 入口の呼び出しの形（`launch.mjs hook|brw`）の変更 → `brw-entry-unify`（入口資料）、`brw-test-rebuild`。
- 取得物の置き場（`.worktree/.brw/runtime/`）の変更 → `brw-fresh-start`（更新の対象）、`brw-branch-gate`（置き場の判定）。
- 同梱する範囲の変更 → `brw-entry-unify`（skill の正本の置き場）。
- フック登録の書式の変更 → `brw-core-slim`（フックの入口）、`brw-test-rebuild`。

## Architecture

### Existing Architecture Analysis
- `install-codex.mjs` は、clone の位置を基準に skill のリンクを `~/.agents/skills` へ作り、`hook-install.mjs` に clone 内の `agent-hooks.mjs` の実パスを渡して `.codex/hooks.json` へ絶対パスを書く。
- `hook-install.mjs` は、自分の定義を「`node '<絶対パス>/scripts/agent-hooks.mjs' codex <イベント>`」の全体一致で見分ける。`hook-diagnose.mjs` は、絶対パスの食い違いを `stale-launcher` として扱う。
- `brw-cmd.mjs` の `BRW_RUN` は、`brw.mjs` の絶対パスを実行形として案内の文面に埋め込む。
- `placement.mjs` が `.worktree/.brw/` と、`.worktree/` が無視されているかの確認・警告を既に持つ。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
  subgraph Committed[導入先にコミットされる]
    Hooks[.codex/hooks.json 相対の登録]
    Launch[.agent-hooks/branch-release-workflow/launch.mjs]
    Vendor[.agent-hooks/branch-release-workflow/vendor.json]
    Skill[.agents/skills/branch-release-workflow/ 実ファイル]
  end
  subgraph Local[導入先の中・コミット対象外]
    Runtime[.worktree/.brw/runtime/ BRW の clone]
  end
  Hooks --> Launch
  Skill -->|手順書が案内| Launch
  Launch -->|無ければ取得| Runtime
  Launch -->|転送| RunAgent[runtime scripts agent-hooks.mjs]
  Launch -->|転送| RunBrw[runtime scripts brw.mjs]
  Fresh[brw-fresh-start git の戦略] -->|最新化| Runtime
  Check[install-check.mjs] -->|比較| Vendor
  Check -->|比較| Runtime
```

- 選んだ形: 入口 1 本が、取得物を用意して転送する薄い起動部分。全スクリプトの同梱はしない。
- 境界: コミットするもの（入口・同梱 skill・登録）と、取得するもの（BRW 本体）を分ける。取得物は導入先のコミット対象外で、全 worktree が共有する。
- 維持するもの: 判定器・コマンドは取得物の中の既存のコード。`placement.mjs` の置き場と無視の警告。
- 新しい部品の理由: 入口は取得物が無い時点で動く必要がある（依存なし・単独）。検査と片付けは、導入先の外と内にまたがるため `setup` から分けて持つ。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| CLI / 入口 | Node.js 22 以上（標準モジュールのみ、ESM `.mjs`） | `launch.mjs`・検査・片付け | 外部パッケージなし（steering の方針） |
| 取得 | git（`clone --depth 1`） | 取得物の用意 | 更新は `brw-fresh-start` の git の戦略（ff-only） |
| 実行環境 | Codex CLI（PoC は 0.172.0）、Claude Code | skill 探索とフックの読み込み | 研究ログの P1〜P4 |

## File Structure Plan

### Directory Structure（導入先に作られるもの）
```
<導入先>/
├── .agent-hooks/branch-release-workflow/
│   ├── launch.mjs            # 入口。取得物を用意して hook / brw を転送する（単独・依存なし）
│   └── vendor.json           # 同梱の記録（取得元 URL、同梱した版と commit、各ファイルの内容のハッシュ）
├── .agents/skills/branch-release-workflow/
│   ├── SKILL.md              # 同梱した手順書（実ファイル）
│   └── references/           # 同梱した参照資料（実ファイル）
├── .codex/hooks.json         # 相対の登録（BRW の定義だけを管理し、ほかの定義は保つ）
└── .worktree/.brw/runtime/   # 取得物（git clone）。コミット対象外（`.worktree/` の無視の設定）
```

### BRW 本体側の変更（取得物に入るもの）
- `scripts/launcher/launch.mjs`（新規）— 導入先へコピーされる入口の原本。`ensureRuntime` を export し、直接実行時に転送する。
- `scripts/install-repo.mjs`（新規）— 導入先への書き込み（入口・同梱 skill・`vendor.json`・登録）。
- `scripts/install-check.mjs`（新規）— 導入の検査（要件 2.4・4.5・6.4・7.4・9.2・9.3）。
- `scripts/runtime-state.mjs`（新規）— 導入時と、リポジトリ内の取得物を最新化する前に、未コミットの変更を読み取り専用で確かめる。
- `scripts/legacy-clean.mjs`（新規）— 旧配置の検出と片付け（要件 10）。
- `scripts/hook-install.mjs`（変更）— 登録の書式を相対の形にし、旧い絶対パスの BRW の定義を新しい形へ置き換える。
- `scripts/setup-cli.mjs`（変更）— `setup` が `install-repo`・`install-check`・`--clean-legacy` を呼ぶ。
- `scripts/brw-cmd.mjs`（変更）— 環境変数 `BRW_RUN` があれば、それを実行形として使う。
- `scripts/install-codex.mjs`（削除）— `setup` に統合する。ホーム配下へリンクを作らない。
- `scripts/agent-hooks.mjs`（変更）— 信頼済みの呼び出しの認識に、入口の形を足す（TrustRecognition。下の「信頼判定」）。
- `scripts/hook-diagnose.mjs`（変更）— `stale-launcher` の判定を新しい書式に合わせる（実装時に現状の扱いを確かめて最小に直す）。

## System Flows

### 入口（launch.mjs）の流れ

```mermaid
flowchart TD
  A[呼び出し hook または brw] --> B{取得物がある}
  B -- はい --> F[BRW_RUN を設定して転送]
  B -- いいえ --> C[排他を取り一時の場所へ clone して置き換える]
  C --> D{成功}
  D -- はい --> F
  D -- いいえ --> E{hook の PreToolUse で git または gh を含む Bash か}
  E -- はい --> G[拒否 取得できない理由と手順を日本語で案内]
  E -- いいえ --> H[何も返さず通す hook 以外は非ゼロで終了し案内]
  F --> Z[転送先の標準出力と終了コードをそのまま返す]
```

- 排他は、同じ取得物を同時に取得させないための、ディレクトリの作成による単純な排他。取得は一時の場所へ行い、完了後に置き換える（途中の状態を残さない）。
- 取得に上限の時間を設ける。超えたときは失敗として扱う（フックの時間制限より短くする）。
- 取得できないときの安全側の判定は、`agent-hooks.mjs` と同じ前段の絞り込み（Bash の文に `git` または `gh` を含むか）だけを入口が持つ。それ以上の判定は取得物の仕事で、入口は持たない。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 実体と参照が導入先の中 | Launch, InstallRepo | 配置の表 | 入口の流れ |
| 1.2 | ホーム配下を必須にしない | InstallRepo（`install-codex` の削除） | `setup` | — |
| 1.3 | 追加の手作業なしで動く | Launch（初回の取得） | `ensureRuntime` | 入口の流れ |
| 1.4 | 完結できない範囲を明記 | InstallRepo（出力）、入口資料（`brw-entry-unify`） | `setup` の完了の出力 | — |
| 2.1 | 絶対パスを書かない | HookInstall, InstallRepo | 登録の書式 | — |
| 2.2 | 頂点からの相対で解決 | HookInstall, Launch | 登録の書式 | — |
| 2.3 | linked worktree で親の登録を使う | HookInstall（worktree 側の `.codex/` の有効化） | `installCodexHooks` | — |
| 2.4 | 絶対パスの検出 | InstallCheck | `checkInstall` | — |
| 3.1 | 取得物はコミット対象外 | Launch, `placement.mjs` | 取得物の置き場 | 入口の流れ |
| 3.2 | コミットは入口に限る（同梱は除く） | InstallRepo | 配置の表 | — |
| 3.3 | 無いとき最新を取得してから実行 | Launch | `ensureRuntime` | 入口の流れ |
| 3.4 | 無視の設定の確認 | InstallCheck（`ignoreStatus`） | `checkInstall` | — |
| 3.5 | 無いとき案内（書き換えない） | InstallCheck（`ignoreWarning`） | `checkInstall` | — |
| 4.1 | 取得できないとき黙って許可しない | Launch（安全側の応答） | Fallback Verdict | 入口の流れ |
| 4.2 | 使えない場面に限り同梱 | InstallRepo（同梱は入口と skill のみ） | 配置の表 | — |
| 4.3 | 同梱の範囲を場面ごとに記録 | 本書（同梱の根拠の表） | — | — |
| 4.4 | 同梱と取得物の同じ版の検出 | InstallCheck, `vendor.json` | ハッシュの比較 | — |
| 4.5 | 食い違いの報告と更新の案内 | InstallCheck | `checkInstall` | — |
| 5.1 | 最新の版を取得 | Launch（`clone --depth 1` の既定のブランチ） | `ensureRuntime` | 入口の流れ |
| 5.2 | 最新化は `brw-fresh-start` | `brw-fresh-start` の git の戦略（対象の場所を与える） | 取得物の置き場 | — |
| 5.3 | 改変の検出と案内 | InstallCheck（clone の未コミットの変更）、`brw-fresh-start` の保護 | `checkInstall` | — |
| 6.1 | PATH に依存せず呼べる | Launch | `launch.mjs brw` | — |
| 6.2 | 案内の実行形を合わせる | `brw-cmd.mjs`（`BRW_RUN`）、Launch（環境変数を設定） | 実行形の契約 | — |
| 6.3 | どのディレクトリからでも同じ | Launch（本体の解決） | `launch.mjs` | — |
| 6.4 | 壊れた旧起動スクリプトの検出 | InstallCheck, LegacyClean | `checkInstall` | — |
| 6.5 | 入口経由の呼び出しを信頼済みとして扱う | TrustRecognition | `isTrustedBrwCall` | — |
| 6.6 | 信頼の条件を原本と内容が一致するものに限る | TrustRecognition | `isTrustedBrwCall` | — |
| 7.1 | 導入先内の探索先に置く | InstallRepo | 配置の表 | — |
| 7.2 | 既定でホーム配下に作らない | InstallRepo | `setup` | — |
| 7.3 | 外の探索先を明示したときは従う | InstallRepo（`--skills-dir`） | `setup --skills-dir` | — |
| 7.4 | 見つからない・読めない形の検出 | InstallCheck | `checkInstall` | — |
| 8.1 | 相対の書式で登録 | HookInstall | `installCodexHooks` | — |
| 8.2 | 既存の定義を保ち、再実行は変更なし | HookInstall | `installCodexHooks` | — |
| 8.3 | 旧い絶対パスの定義を置き換える手順 | HookInstall（置き換えと報告） | `installCodexHooks` | — |
| 8.4 | 未承認の案内（代行しない） | HookInstall（既存の `untrusted` の出力を維持） | `installCodexHooks` | — |
| 9.1 | 同じ版の同じ判定 | Launch（Codex）、プラグイン（Claude）が同じ取得元 | — | — |
| 9.2 | 版・実体の食い違いの検出 | InstallCheck | `checkInstall` | — |
| 9.3 | 二重登録の検出 | InstallCheck | `checkInstall` | — |
| 9.4 | プラグイン方式を変えない | （変更しない） | — | — |
| 10.1 | 旧配置の検出と一覧 | LegacyClean | `detectLegacy` | — |
| 10.2 | 承認後だけ外す | LegacyClean（`--yes`） | `cleanLegacy` | — |
| 10.3 | BRW のものと確認できないものは残す | LegacyClean | `detectLegacy` | — |
| 10.4 | 片付け後の報告 | LegacyClean | `cleanLegacy` | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|--------------|--------|--------------|------------------|-----------|
| Launch | 導入先の入口 | 取得物を用意して転送し、取得できないとき安全側に応答 | 1.3, 2.2, 3.1, 3.3, 4.1, 5.1, 6.1–6.3, 9.1 | git (P0) | Service |
| InstallRepo | 導入 | 入口・同梱 skill・`vendor.json`・登録を導入先へ書く | 1.1, 1.2, 1.4, 3.2, 4.2, 7.1–7.3 | HookInstall (P0), Launch 原本 (P0) | Service |
| TrustRecognition | フックの判定 | 入口経由の `brw` の呼び出しを、信頼済みの呼び出しとして認識する | 6.5, 6.6 | `agent-hooks.mjs` (P0) | Service |
| HookInstall | 導入 | `.codex/hooks.json` の相対の登録・旧い定義の置き換え | 2.1–2.3, 8.1–8.4 | 既存の `hook-install.mjs` | Service |
| InstallCheck | 検査 | 導入の状態を検査して報告 | 2.4, 3.4, 3.5, 4.4, 4.5, 5.3, 6.4, 7.4, 9.2, 9.3 | `placement.mjs` (P0) | Service |
| LegacyClean | 片付け | ホーム配下の旧配置の検出と、承認後の撤去 | 6.4, 10.1–10.4 | なし | Service |

### 導入先の入口

#### Launch（`scripts/launcher/launch.mjs`、導入先では `.agent-hooks/branch-release-workflow/launch.mjs`）

| Field | Detail |
|-------|--------|
| Intent | 取得物を用意し、`hook` と `brw` の呼び出しを取得物へ転送する |
| Requirements | 1.3, 2.2, 3.1, 3.3, 4.1, 5.1, 6.1, 6.2, 6.3, 9.1 |

**Responsibilities & Constraints**
- 入口は 1 本で、標準モジュールだけで動く（取得物が無い時点でも動く）。
- 本体の位置は、自分のファイルの位置（導入先の頂点・linked worktree のどちらでも）から git の共通ディレクトリをたどって解決し、取得物を `<本体>/.worktree/.brw/runtime/` に置く。どの worktree からでも同じ取得物を使う。
- 転送先で `BRW_RUN` を設定する。値は、入口を `$(git rev-parse --show-toplevel)` からの相対で呼ぶ実行形（`node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw`）。利用者固有の絶対パスを案内の文面に出さない。
- 標準入力・標準出力・標準エラー・終了コードは、転送先のものをそのまま返す。

**Contracts**: Service [x]

```typescript
// 直接実行: node launch.mjs <"hook" <host> <event> | "brw" <サブコマンド...>>
interface RuntimeResult {
  status: "ready" | "fetched" | "unavailable";
  runtimeDir: string;          // <本体>/.worktree/.brw/runtime
  reason?: string;             // unavailable のときの理由（取得失敗・時間切れ）
}
export function ensureRuntime(opts: { repoDir: string; sourceUrl: string; timeoutMs: number }): Promise<RuntimeResult>;
```
- Preconditions: `repoDir` は git のリポジトリ（または linked worktree）。
- Postconditions: `ready` / `fetched` のとき `runtimeDir` に取得物があり、途中の状態は残らない。`unavailable` のとき `runtimeDir` は作られていない。
- Invariants: 取得物のコードは、取得に成功するまで一切 import しない。

**Fallback Verdict（取得できないとき）**
- `hook <host> PreToolUse` で、入力の Bash の文に `git` または `gh` を含むとき: 拒否の応答を、ホストごとの形で返す。1 行目は結論（取得物を取得できないため操作を止める）、2 行目は次の 1 件（`node ".../launch.mjs" brw check`）。
- 上記以外の hook の呼び出し: 何も返さず通す（応答なし）。
- `brw` の呼び出し: 非ゼロで終了し、同じ 2 行の案内を標準エラーへ出す。
- 文面は日本語で、`brw-core-slim` の案内の形に合わせる。

**Implementation Notes**
- Integration: 取得元の URL は、導入時に `vendor.json` へ記録し、入口が読む。ファイルが読めないときは既定の公式の取得元を使う。
- Validation: 取得の上限時間は、フックの時間制限より短くする（実測は検証で確かめる。研究ログのリスク）。
- Risks: 初回の呼び出しが取得で遅い。取得に失敗すると `git`・`gh` の操作が止まる（意図した安全側の動作）。

### フックの判定

#### TrustRecognition（`scripts/decide.mjs` と `scripts/agent-hooks.mjs` の変更）

| Field | Detail |
|-------|--------|
| Intent | 入口経由の `brw` の呼び出しを、「信頼済みの呼び出し」として認識する（利用者の決定: 案 A。2026-12-01） |
| Requirements | 6.5, 6.6 |

**背景**: 現在の信頼判定は、コマンドの 2 語目の実体が、フックを実行している BRW 自身の `brw.mjs` であることを要求する。入口の形（`node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw <サブコマンド> …`）は、2 語目が `launch.mjs`・3 語目が `brw` になり、さらに語の分解が `$` を含む語を解釈不能として弾くため、認識されない。認識されないと、公開・PR・作業の確認省略が効かず、作業の記録の結び付けも切れる（終了時の未 push の案内の土台）。

**Responsibilities & Constraints**
- 認識するのは、文字列として次の形に完全一致する呼び出しだけ: `node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" brw <サブコマンドと引数>`。`$(git rev-parse --show-toplevel)` の部分だけを特例とし、ほかの `$`・展開・区切りは、従来どおり解釈不能として扱う（任意のシェルの展開を許さない）。
- 認識したら、`$(git rev-parse --show-toplevel)` を呼び出し側の作業ディレクトリの頂点（フックが知る cwd からの解決）に置き換え、入口のファイルの実体を得る。
- **信頼の条件**: 入口のファイルの内容が、フックを実行している BRW 自身の `scripts/launcher/launch.mjs`（原本）と一致するときだけ信頼する。一致しなければ信頼しない（入口が書き換えられていても、確認省略には使えない）。
- 認識した後の扱い（`pr`・`work` の引数の検査、本文ファイルの許可など）は、直接 `brw.mjs` を呼ぶ場合と同じ処理に渡す。入口の形の認識は、「呼び出しの先頭の 3 語」の読み替えだけで、後続の規則は変えない。

**Contracts**: Service [x]

```typescript
// 戻り値: null（信頼済みの呼び出しではない）| { dir: string; rest: string[] }（rest は `brw` の後ろの語）
export function isTrustedBrwCall(command: string, cwd: string | null): { dir: string; rest: string[] } | null;
```
- Preconditions: `brw-core-slim` が作る判定の入口から呼ばれる。
- Postconditions: 従来の「`node <brw.mjs の実体> …`」の形の認識を変えない（両方の形を認識する）。
- Invariants: 入口の形以外の `$` を含む文は、従来どおり解釈不能のまま。

**Implementation Notes**
- 影響範囲: `prCall`・`brwPrCallOf`・`workCallOf` が使う信頼の確認。`brw-core-slim` の完了後の形に合わせて実装する（実装順序は `brw-core-slim` の後）。
- 試験: 入口の形が認識される、原本と内容が異なる入口は認識されない、`$(…)` を含む別の文は従来どおり解釈不能、従来の形が変わらない。

### 導入

#### InstallRepo（`scripts/install-repo.mjs`）

| Field | Detail |
|-------|--------|
| Intent | 導入先へ、入口・同梱 skill・`vendor.json`・フック登録を書く |
| Requirements | 1.1, 1.2, 1.4, 3.2, 4.2, 7.1, 7.2, 7.3 |

**Responsibilities & Constraints**
- 書くものは、入口（原本のコピー）、`.agents/skills/branch-release-workflow/` の実ファイル（`SKILL.md`・`references/`）、`vendor.json`、`.codex/hooks.json` の BRW の定義だけ。ほかのファイルは書かない。
- 取得物が無ければ `ensureRuntime` で用意する（`setup` を取得物の外から実行した場合）。
- ホーム配下には何も書かない。`--skills-dir <探索先>` が明示されたときだけ、その探索先へリンクを作る（旧 `install-codex` と同じ向き）。導入先の中の配置も作られていることを、出力で示す（要件 7.3）。
- 書き込みはコミットしない（コミット・PR は利用者の運用に任せる）。完了の出力で、同梱の範囲と、完結できない部分（Codex での信頼の承認、取得に必要なネットワーク）を示す（要件 1.4）。

**Contracts**: Service [x]

```typescript
interface InstallRepoOptions { repoDir: string; skillsDir?: string; sourceUrl: string; }
interface InstallRepoResult {
  written: string[];                 // 書いた導入先内のファイル
  hooks: "registered" | "untrusted" | "conflict" | "unsupported"; // 再実行で変更が無いときも "registered"（現行の状態名に合わせる）
  notes: string[];                   // 完結できない部分・案内
}
export function installRepo(opts: InstallRepoOptions): InstallRepoResult;
```
- Postconditions: 同じ入力での再実行は変更を出さない（内容が同じならファイルを書き換えない）。

**同梱の根拠（要件 4.3）**

| 同梱するもの | 取得物を使えない場面 | 根拠 |
|--------------|----------------------|------|
| `launch.mjs` | 取得物がまだ無い最初のフック呼び出し・新しい clone | 取得物を用意する役目を持つため、取得物には置けない |
| skill の実ファイル | セッション開始時の skill 探索、linked worktree | 研究ログ P4: コミット対象外を指すリンクは worktree で切れる。skill はセッション開始前に読まれる |
| `vendor.json` | 入口と検査 | 取得元・同梱の版・ハッシュを、取得物なしで読むため |

上記以外（判定器・コマンド・スクリプト・`assets/`）は同梱しない。

#### HookInstall（`scripts/hook-install.mjs` の変更）

- 登録するコマンドは `node "$(git rev-parse --show-toplevel)/.agent-hooks/branch-release-workflow/launch.mjs" hook codex <イベント>`。BRW の定義の見分けは、この形の全体一致と、旧い絶対パスの形（置き換えの対象）の 2 つ。利用者の類似コマンドは、従来どおり自分の定義とみなさない。
- 旧い絶対パスの BRW の定義が見つかったときは、新しい形へ置き換え、変更として報告する（要件 8.3）。
- `.codex/hooks.json` のほかの定義・linked worktree の `.codex/` の有効化・信頼の確認の案内（`untrusted`）は、現状の動作を保つ（要件 2.3, 8.2, 8.4）。

### 検査と片付け

#### InstallCheck（`scripts/install-check.mjs`）

| Field | Detail |
|-------|--------|
| Intent | 導入の状態を読み取りだけで検査し、直す手順を示す |
| Requirements | 2.4, 3.4, 3.5, 4.4, 4.5, 5.3, 6.4, 7.4, 9.2, 9.3 |

**Contracts**: Service [x]

```typescript
type Finding = { code: string; file?: string; message: string; fix: string };
export function checkInstall(opts: { repoDir: string; home: string }): { findings: Finding[] };
```

| 検査 | code | 内容 |
|------|------|------|
| コミットされるファイルの絶対パス | `absolute-path` | `.codex/hooks.json`・`.agent-hooks/branch-release-workflow/`・同梱 skill に、`/home/`・`/Users/` などの利用者固有のパスがある（要件 2.4） |
| 取得物の無視 | `runtime-not-ignored` | `.worktree/` が無視されていない。`placement.mjs` の `ignoreStatus`・`ignoreWarning` を使い、書き換えず追加すべき内容を案内（要件 3.4, 3.5） |
| 同梱の食い違い | `vendor-drift` | `vendor.json` のハッシュと、同梱ファイル・取得物の同じファイルの内容が合わない。`brw setup` の再実行を案内（要件 4.4, 4.5） |
| 取得物の改変 | `runtime-modified` | 取得物の clone に未コミットの変更がある。取り直す手順を案内（要件 5.3） |
| skill の探索 | `skill-missing` | 導入先の探索先に skill が無い、または実ファイルでない（要件 7.4） |
| 登録の食い違い・二重登録 | `registration-mismatch`・`registration-duplicate` | Claude のプラグインの版と取得物の版が異なる。同じホストに、プラグインと入口の両方が BRW のフックを登録している（要件 9.2, 9.3） |
| 壊れた旧起動スクリプト | `legacy-launcher-broken` | `~/.local/bin/brw` が、存在しない参照先を指す。`--clean-legacy` を案内（要件 6.4） |

#### LegacyClean（`scripts/legacy-clean.mjs`）

| Field | Detail |
|-------|--------|
| Intent | ホーム配下の旧配置を検出し、承認後にだけ外す |
| Requirements | 6.4, 10.1, 10.2, 10.3, 10.4 |

**Contracts**: Service [x]

```typescript
type LegacyItem = {
  path: string;
  kind: "clone" | "skill-link" | "launcher";
  brwOwned: boolean;       // BRW のものと確認できたか
  reason?: string;         // 確認できなかった理由
};
export function detectLegacy(opts: { home: string }): LegacyItem[];
export function cleanLegacy(opts: { home: string; approved: boolean }): { removed: string[]; kept: LegacyItem[] };
```
- 検出の対象: `~/.local/share/branch-release-workflow/`（取得元が BRW の clone）、`~/.agents/skills/branch-release-workflow`（BRW の clone を指すリンク）、`~/.local/bin/brw`（`brw.mjs` を参照する起動スクリプト）。
- `brwOwned` の確認は、clone は取得元の URL、リンクはリンク先が BRW の clone であること、起動スクリプトは中身が BRW の起動の形であること。確認できないものは `kept` に入れ、理由を示す（要件 10.3）。
- `approved` が偽のときは何も削除せず、一覧だけを返す（要件 10.1, 10.2）。真にするのは `brw setup --clean-legacy --yes` だけで、実行の前に利用者へ示して承認を得ることを、入口資料と案内の文面に書く。
- 削除後に、残っているものとその理由を報告する（要件 10.4）。

## Error Handling

### Error Strategy
- 取得できない（入口）: 上の Fallback Verdict。保護を黙って外さない。
- 書き込みの失敗（`setup`）: 書いたファイルの一覧と、失敗したファイルを示して非ゼロで終了する。部分的に書いた状態は、再実行で同じ結果になる（冪等）。
- 検査（`check`）: 検出は読み取りだけで、自動で直さない。各検出に直す 1 件のコマンドを添える。
- 片付け: `approved` が偽なら一覧だけ。確認できないファイルは外さない。

## Testing Strategy

### Unit Tests
- `ensureRuntime`: 取得物があるとき取得しない／無いとき取得して置く／失敗したとき取得物が作られず `unavailable`／並行の呼び出しで取得が 1 回だけ行われる（要件 1.3, 3.3, 5.1）。配布元はローカルの一時の bare リポジトリを使い、通信しない。
- Fallback Verdict: 取得できないとき、`git commit` を含む Bash の PreToolUse は両ホストの形で拒否され、`ls` は通る。`brw` は非ゼロで 2 行の案内を出す（要件 4.1）。
- `installCodexHooks`: 相対の形で登録される、既存の定義が保たれる、再実行は変更なし、旧い絶対パスの BRW の定義が置き換わる、類似の利用者のコマンドは触れない（要件 2.1, 8.1–8.3）。
- `checkInstall`: 絶対パス・無視の欠け・ハッシュの食い違い・取得物の改変・二重登録・壊れた旧起動スクリプトを、それぞれ 1 件ずつ再現して検出する（要件 2.4, 3.4, 4.4, 5.3, 6.4, 9.2, 9.3）。
- `detectLegacy`／`cleanLegacy`: 一時のホームに旧配置を作り、BRW のものは承認後だけ外れ、BRW のものと確認できないものは残る（要件 10.1–10.4）。

### Integration Tests
- 新しい clone ＋ linked worktree: `setup` 後に clone し直した導入先で、取得物が無い状態から `launch.mjs brw check` が取得して動き、worktree からも同じ取得物を使う（要件 1.3, 2.3, 6.3）。
- 案内の実行形: 取得物経由の `brw create` の拒否・案内に出る実行形が、利用者固有の絶対パスを含まず、そのまま実行できる（要件 6.1, 6.2）。
- 導入先の外に何も書かない: `setup` の前後でホーム配下（一時のホーム）に差分がない（要件 1.1, 1.2, 7.2）。

### E2E（実機の確認）
- Codex 0.172.0 で、導入先に同梱した skill が、新しい clone と linked worktree の両方で見つかる（要件 7.1。PoC P1・P4 の再現）。
- `BRW_REAL_ENV=1 node tests/real-env/repo-contained.mjs` で、実際のフックの制限時間と、ローカル配布元からの初回取得にかかった時間を測る。

## Security Considerations
- 入口は実行ファイルに記載した公式 URL から取得する。導入時に `vendor.json` へ同じ URL を記録し、導入の検査で照合する。
- 入口は取得物のコードを、取得に成功した後の転送先としてだけ実行する。拒否の判定を入口が自前で行うのは、取得できない場面の安全側の応答だけ。
- 片付けは、BRW のものと確認できないファイルを外さず、承認がなければ何も削除しない。

## Migration Strategy
移行は持たない（利用者の決定）。BRW の導入は初回の導入として扱い、旧配置は `brw setup --clean-legacy` で検出・片付けだけを行う。旧い絶対パスの BRW の登録は、`setup` の再実行で相対の形へ置き換わる（要件 8.3）。
