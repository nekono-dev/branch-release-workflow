# 設計書

## Overview

BRW（branch-release-workflow）の判定・案内・コマンドを、守る振る舞いだけを残す最小の核に作り直す。現状は判定の経路が 2 つあり（Claude のフックは `agent-hooks.mjs`、Codex の `guard` は一部を `brw.mjs` の旧経路 `judgeCommand` で判定）、案内の文面も 3 系統に分かれている。本設計は、判定を `decide.mjs` の 1 本にまとめ、フックと `guard` がそれを呼ぶ形にする。案内は `guidance.mjs` の 1 つの関数で、「結論 1 行・次に実行する 1 コマンド・補足」の形に統一する。コマンドは最上位 14 件から 9 件に減らす。

**Purpose**: 判定の食い違いを無くし、拒否の後にそのまま実行できる 1 手を示すことで、やり直しを減らす。
**Users**: BRW を使う開発者、Claude Code と Codex のエージェント、BRW を知らない呼び出し側。
**Impact**: 判定・案内・コマンドの表面が変わる。旧い形のコマンドと宣言の項目は認識しない（破壊的変更、要件 4.6・4.7・5.1）。

### Goals
- 操作の可否を決める判定が 1 つだけ存在し、フックと `guard` が同じ結果を返す（要件 2）。
- 拒否・案内・確認の出力が 1 つの整形関数を通り、3 行以内・日本語・次の 1 コマンドを持つ（要件 3）。
- 通常の流れを `create`・`resume`・`work`・`pr`・`finish` で足りるようにする（要件 4.1）。
- 補助手順は、守る振る舞いに対応づけられたものだけを残す（要件 6）。

### Non-Goals
- 入口（Claude の plugin 導入、Codex の導入、フックの信頼の登録、クラウド・CI での導入）の変更（要件 7.3）。
- `SKILL.md`・`AGENTS.md`・`references/` の文章の書き直し、旧い形から新しい形への変換手順の文書化（`brw-entry-unify`）。
- 試験の作り直し（`brw-test-rebuild`）。本仕様は非回帰と、削除したコマンドの試験の置き換えまたは記録だけを行う（要件 7.2）。
- `brw-install-flow` の作成（保留）。

## Boundary Commitments

### This Spec Owns
- 判定器 `scripts/decide.mjs` の入出力（Decision の形と判定の規則の束ね）。
- 案内の書式 `scripts/guidance.mjs` と、その出力の形。
- 最上位コマンドとサブコマンドの一覧と引数（`scripts/brw.mjs` のディスパッチ）。
- 公開の計画と承認の照合（`pr --dry-run` と `pr --confirmed` の契約）。
- 宣言ファイルの認識する項目（`scripts/lib.mjs` の検証と既定値）と、旧パス・旧い項目の扱い。
- 補助手順（`resume-record`・`carry`・`tidy`・`work-remainder`、内部モジュールの `cleanup.mjs`）を残す判断と、その根拠。`brw cleanup` は公開コマンドにしない。
- 削除する旧経路（`brw.mjs` の `judgeCommand` 系、`hook` サブコマンド、`merge` サブコマンド、`setup --migrate`）。

### Out of Boundary
- 操作の取り出し（`operation-policy.mjs`）、GitHub の書き込み経路の識別（`github-operations.mjs`）、規則の本体（`operation-decision.mjs`）の内部の規則。これらは既存の振る舞いを変えない（規則の移動と束ねだけを行う）。ただし U3 で `guard` が取り込みの拒否を使うことになるのは、規則の変更ではなく入口の接続の変更である。
- 手順書の文章、旧パスの宣言の変換手順（`brw-entry-unify`）、plugin や Codex の導入手順、フックの登録（`hooks/hooks.json`）の中身。
- 守る振る舞いの中身（保護ブランチの拒否、作成、再開、公開、片付け）の判断基準の変更。

### Allowed Dependencies
- `decide.mjs` → `operation-policy.mjs`・`operation-decision.mjs`・`branch-gate.mjs`（`gatherFacts`・`planGate`）・`remote-url.mjs`・`placement.mjs`・`lib.mjs`・`publish.mjs`（計画の保存と照合のための状態ファイル）。
- `guidance.mjs` → `brw-cmd.mjs`（BRW の実行形）と `lib.mjs`（`sanitize`・`redactSecrets`）の 2 件のみ。判定器・ホストの入口に依存しない。
- `agent-hooks.mjs`・`brw.mjs`（`guard`）→ `decide.mjs`・`guidance.mjs`。
- `pr`・`finish`・`create`・`resume` → `publish*.mjs`・`cleanup.mjs`・`carry.mjs`・`tidy.mjs`・`resume-record.mjs`・`brw-fresh.mjs`。
- 依存の向き: `operation-policy` → `operation-decision` → `decide` → （`agent-hooks`・`brw.mjs guard`）。逆向きの依存を作らない。

### Revalidation Triggers
- Decision の形（verdict の種類、`code`、`guidance` の項目）の変更。
- 最上位コマンド・サブコマンドの名前と必須引数の変更。
- 公開の計画の照合項目の変更（U1 の契約）。
- 宣言ファイルの認識する項目と、旧パスの検出の変更。
- 案内の書式（3 行・次のコマンドの位置）の変更。`brw-entry-unify` が手順書に書く内容に影響する。
- 補助手順の追加・削除。

## Architecture

### Existing Architecture Analysis
- 判定の既存の部品は、取り出し（`operation-policy.mjs`）、規則（`operation-decision.mjs`）、作成の計画（`branch-gate.mjs` の `planGate`）、ホストの形（`agent-hooks.mjs`）に分かれている。規則は既に 1 か所にあるが、入口ごとに束ねる処理が違う。
- 旧経路 `brw.mjs judgeCommand`・`pushTargets`・`autoApprovable`・`hook` は、現行のフックに使われない。`guard` の commit・push の判定だけが使っている。
- 案内の定数は `operation-decision.mjs`（`ALT_*`）、`branch-gate.mjs`（`guidance()`）、`agent-hooks.mjs` に分散している。

### Architecture Pattern & Boundary Map

```mermaid
graph TD
  Hooks[agent-hooks.mjs 入口: Claude フックと Codex フック] --> Decide[decide.mjs 判定器]
  Guard[brw.mjs guard] --> Decide
  Decide --> Policy[operation-policy.mjs 取り出し]
  Decide --> Rules[operation-decision.mjs 規則]
  Decide --> Plan[branch-gate.mjs 作成の計画]
  Decide --> Guidance[guidance.mjs 案内の書式]
  Hooks --> Guidance
  Guard --> Guidance
  CLI[brw.mjs サブコマンド] --> Create[create・resume]
  CLI --> Publish[pr・work]
  CLI --> Finish[finish]
  Publish --> Tidy[tidy.mjs]
  Publish --> Cleanup[cleanup.mjs]
  Finish --> Cleanup
  Create --> Carry[carry.mjs]
  Create --> Fresh[brw-fresh.mjs 最新化]
  Hooks --> Remainder[work-remainder.mjs]
  Hooks --> Resume[resume-record.mjs]
```

- 判定の束ね（`decide.mjs`）と書式（`guidance.mjs`）を新設し、入口（フック・`guard`）はホストの形の変換だけを行う。
- 守る振る舞いに直接関係しない経路（旧 `judgeCommand`・`hook`・`merge`・`pause`・`publish` の別コマンド・`setup --migrate`）は削除する。
- Steering との整合: `tech.md` の「フックと `guard` は同じブランチ判定を使う」を、この設計で初めて実現する。`structure.md` の「判定と操作は `scripts/` に集約」を維持する。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| CLI / Runtime | Node.js 22 以上（ネイティブ ESM） | 判定器・案内・コマンド | 既存のまま。外部依存を増やさない |
| Git / GitHub | Git、必要に応じて `gh` | 判定の入力、公開 | 既存のまま |

## File Structure Plan

### Directory Structure
```
scripts/
├── decide.mjs          # 新設: 判定器の束ね。Decision を返す（唯一の判定経路）
├── guidance.mjs        # 新設: 案内の書式。render(案内) → 3 行以内の日本語
├── agent-hooks.mjs     # 変更: ホストの入出力の変換のみ（判定の本体を decide.mjs へ移す）
├── brw.mjs             # 変更: ディスパッチ表の縮小、guard を decide に接続、旧経路を削除
├── operation-decision.mjs  # 変更: ALT_* の案内の定数を guidance.mjs へ移す（規則は変えない）
├── branch-gate.mjs     # 変更: guidance() を guidance.mjs へ移す（planGate・gatherFacts は変えない）
├── lib.mjs             # 変更: 宣言の認識する項目、旧パスの検出
├── setup-cli.mjs       # 変更: --migrate と --keep-confirm を削除
├── pr-flow.mjs         # 変更: pr が計画・承認の照合・公開を行う。--template・--dry-run を受ける
├── publish-cli.mjs     # 変更: 公開の別コマンドを外し、内部関数として残す
├── publish.mjs         # 変更: 計画の保存（状態ファイル内）と照合の関数を追加
├── publish-pr.mjs      # 変更なし（内部の PR 作成・再利用）
├── pr-template.mjs     # 変更なし（pr --template から呼ぶ）
├── cleanup.mjs         # 変更なし（finish と pr が使う）
├── carry.mjs / resume-record.mjs / work-remainder.mjs / tidy.mjs   # 変更なし（補助手順）
└── brw-fresh.mjs / fresh-start/   # 変更なし（作成・再開の前段の最新化）
```

### Modified Files
- `scripts/agent-hooks.mjs` — `judgeBash`・`gateJudge`・`restrictionsFor` の判定本体を `decide.mjs` に移し、ホストの応答の変換（`responseOf`）と PostToolUse・Stop だけを残す。`responseOf` の書き換え（`updatedInput`）の分岐は削除する（U5）。
- `scripts/brw.mjs` — 旧経路（`judgeCommand`・`pushTargets`・`autoApprovable`・`hook`・`merge` 関数）を削除。`guard` を `decide` に接続。ディスパッチ表を 9 件に。冒頭コメントを書き換える。
- `scripts/operation-decision.mjs` — `ALT_*` の定数を `guidance.mjs` の引数として渡す形に移す。
- `scripts/branch-gate.mjs` — `guidance()` を `guidance.mjs` へ移す。
- `scripts/lib.mjs` — 宣言の検証で、認識する項目を絞る。旧パスだけの宣言の検出を追加する（U2）。
- `scripts/setup-cli.mjs` — `setup --migrate` と `--keep-confirm` の削除（`runMigrate` を含む）。
- `scripts/pr-flow.mjs` — `pr` の内部処理（計画の作成、計画と実行時の内容の照合、push と PR の作成・再利用）。`--template` で `pr-template` の出力を行う。`--dry-run` で計画だけを表示する。
- `scripts/publish-cli.mjs` — `cmdPlan`・`cmdPublish` を外部のディスパッチから外し、`pr` から呼ぶ内部関数にする。`cmdReady`・`cmdPause` は `work` の下に残す。
- `scripts/publish.mjs` — 計画の保存と照合の関数を追加する（U1 の契約）。
- `tests/*.mjs`（`selftest.mjs` の読み込み先を含む） — 削除したコマンドを呼ぶ試験を置き換えるか記録する（要件 7.2）。試験の作り直しは `brw-test-rebuild`。

### Deleted Files
- 旧経路の判定と `hook` 関数、`merge` 関数は `brw.mjs` の中の削除。別ファイルの削除は無い。
- `setup --migrate` の実装（`setup-cli.mjs` の `runMigrate`）は削除する。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 保護ブランチへの直接 commit・push を拒否 | C1 decide | Decision.deny | 判定の流れ |
| 1.2 | 素の git での作成を拒否し、実行できる `brw create` の 1 件を案内する（書き換えは行わない） | C1, C2 | Decision.deny（案内つき） | 作成の拒否 |
| 1.3 | `brw create <名前>` で作業ブランチと worktree を作成 | C5, C6 | create | 作成 |
| 1.4 | `brw resume <ブランチ>` で作業場所を再開 | C5, C6 | resume | 再開 |
| 1.5 | `brw pr` で push と PR の作成・再利用 | C5, C7 | pr | 公開 |
| 1.6 | PR 後の自動片付けと `finish` | C7 | finish, pr | 片付け |
| 1.7 | 宣言が無いリポジトリは通常操作を通す（旧パスだけの宣言を除く。U2） | C1, C9 | Decision.pass | 判定の流れ |
| 1.8 | 対象を確定できないとき止め、理由と 1 件のコマンドを示す | C1, C2 | Decision.deny・ask | 判定の流れ |
| 2.1 | 判定を 1 つの判定器だけで行う | C1 | decide | 判定の流れ |
| 2.2 | フックと `guard` が同じ判定の結果と案内を返す | C1, C3, C4 | decide, responseOf | 判定の流れ |
| 2.3 | 判定器以外の判定の経路を持たない | C1, C3, C5 | — | 旧経路の削除 |
| 2.4 | 取り出しを入力側、規則を判定器に置く | C1 | operation-policy | 判定の流れ |
| 2.5 | 対象を確定できないとき操作を止める | C1 | Decision.deny | 判定の流れ |
| 2.6 | 確認省略（autoApprove）の判定も判定器が行う | C1 | Decision.allow | 判定の流れ |
| 2.7 | 規則の変更をフックと `guard` へ同時に反映する | C1, C3, C4 | decide | 判定の流れ |
| 3.1 | 1 行目に何が起きたかを日本語で示す | C2 | guidance.render | 案内 |
| 3.2 | 2 行目にそのまま実行できる 1 件のコマンドを示す | C2 | guidance.render | 案内 |
| 3.3 | 利用者の端末での操作は 1 件のコマンドで示す | C2, C5 | guidance.render | 案内 |
| 3.4 | 1 件で示せないときは `brw check` を示す | C2 | guidance.render | 案内 |
| 3.5 | 2 件以上の選択肢を並べない | C2 | guidance.render | 案内 |
| 3.6 | 出力は 3 行以内、詳細は求められたときだけ | C2 | guidance.render | 案内 |
| 3.7 | 出力の整形は 1 か所の関数で作る | C2, C3, C4 | guidance.render | 案内 |
| 3.8 | 本文は日本語（コマンド名・パス・ブランチ名は例外） | C2 | guidance.render | 案内 |
| 4.1 | 通常の流れを `create`・`resume`・`work`・`pr`・`finish` で行う | C5 | CLI | 通常の流れ |
| 4.2 | 補助として `guard`・`check`・`setup`・`pr-merge` を残す | C4, C5 | CLI | — |
| 4.3 | `pr` を公開の唯一の入口にし、雛形は `pr --template` | C5, C7 | pr | 公開 |
| 4.4 | 作業の状態は `work` の下に集める | C5 | work start・resume・restrict・ready・pause | 作業の状態 |
| 4.5 | 引数は必須と必要時の任意に限り、任意は理由を示したものだけ | C5 | 引数の表 | — |
| 4.6 | `merge`・`hook`・`setup --migrate` をコマンドまたは手段として残さない | C5 | 削除の表 | 旧経路の削除 |
| 4.7 | 削除したコマンドは終了コード 2 と代わりの 1 件を示す | C5 | dispatch | — |
| 5.1 | 認識する項目だけを認識し、旧い項目は認識しない | C9 | 宣言の項目 | — |
| 5.2 | 認識しない項目は判定に使わず、不正にしない。旧い項目の通知は出さない | C9 | 宣言の項目 | — |
| 5.3 | 残す項目は判定・確認省略・片付け・言語に限る | C9 | 宣言の項目 | — |
| 5.4 | 値が不正な項目は判定を行わず 1 行で示す | C9 | check | — |
| 5.5 | 更新手順は `brw-entry-unify` が書く | — | Migration（後述） | — |
| 5.6 | 旧パスの宣言だけがあるとき、Git・GitHub の書き込みを拒否し、`brw check` を示す（U2） | C1, C9 | Decision.deny | 判定の流れ |
| 6.1 | 再開の記録（`resume-record`）を残す | C8 | resume-record | 再開 |
| 6.2 | 作業外の変更の分離（`tidy`）を残す | C7, C8 | tidy | 公開 |
| 6.3 | 応答終了時の残りの確認（`work-remainder`）を残す | C8 | guard --finish, Stop | 終了時 |
| 6.4 | 片付けの内部モジュール `cleanup.mjs` を、宣言の `afterPublish.cleanup` とともに残す（公開コマンド `brw cleanup` は持たない） | C7 | cleanup | 片付け |
| 6.5 | 守る振る舞いに対応しない補助手順は残さない | C8 | 補助手順の表 | — |
| 6.6 | `create --carry` を作成の一部として残す | C6 | carry | 作成 |
| 7.1 | 守る振る舞いの結果を変えない（U3 の guard の取り込み判定を除く） | C1, C5, C6, C7 | — | 非回帰 |
| 7.2 | 削除したコマンドを呼ぶ試験は置き換えか記録する | — | tests | 非回帰 |
| 7.3 | 入口（plugin・Codex の導入）の手順を変えない | C3 | — | 境界 |
| 7.4 | 完了時点で守る振る舞いが動き続ける | C1, C5, C6, C7 | — | 非回帰 |
| 7.5 | 手順書の文章を完了条件に含めない | — | — | 境界 |

## Components and Interfaces

| Component | Layer | Intent | Req Coverage | Key Dependencies | Contracts |
|-----------|-------|--------|--------------|------------------|-----------|
| 判定器（C1 `decide.mjs`） | 判定 | 操作の可否を 1 つの経路で決める | 1.1, 1.2, 1.7, 1.8, 2.1–2.7, 5.6 | operation-policy (P0), operation-decision (P0), branch-gate (P0), lib (P0) | Service |
| 案内の書式（C2 `guidance.mjs`） | 出力 | 拒否・案内・確認の文面を 1 つの形にする | 3.1–3.8 | brw-cmd (P1) | Service |
| ホストの入口（C3 `agent-hooks.mjs`） | 入口 | Claude と Codex のフックの入出力を Decision に変換する | 2.2, 7.3 | decide (P0), guidance (P0) | API, Event |
| guard（C4 `brw.mjs guard`） | 入口 | Codex 向けの判定の表示と終了コード | 2.2, 4.2 | decide (P0), guidance (P0) | API |
| CLI の表面（C5 `brw.mjs`） | CLI | 9 件のサブコマンドと引数 | 4.1–4.7 | 各サブコマンド (P0) | API |
| 作成・再開（C6） | 操作 | `create`・`resume` の作業場所の作成 | 1.2–1.4, 6.6 | brw-fresh (P0), carry (P1) | Service |
| 公開・片付け（C7） | 操作 | `work`・`pr`・`finish` | 1.5, 1.6, 6.2, 6.4 | publish-cli (P0), publish (P0), tidy (P1), cleanup (P0) | Service |
| 補助手順（C8） | 補助 | 再開の記録、残りの確認 | 6.1, 6.3, 6.5 | resume-record, work-remainder | Service |
| 宣言（C9 `lib.mjs`） | 設定 | 認識する項目の検証、旧パスの検出（旧い項目の通知は持たない） | 5.1–5.4, 5.6 | — | Service |

### 判定器（C1 `scripts/decide.mjs`）

| Field | Detail |
|-------|--------|
| Intent | 操作・宣言・作業の状態から、Decision を 1 つ決める。フックと `guard` の唯一の経路 |
| Requirements | 1.1, 1.2, 1.7, 1.8, 2.1–2.7, 5.6 |

**Responsibilities & Constraints**
- 入力: `{ command 或いは MCP の呼び出し, cwd, host 種別 }`。出力: Decision。
- 取り出し（`classifyCommand`・`classifyMcpCall`）→ 規則（`evaluateAll`）→ 作成の計画（`planGate`）の順に呼ぶ。この 3 段は既存のものを使い、順序を変えない。
- ホストによって判定を変えない。Claude と Codex の違いは、応答の形（C3）にだけ持つ。書き換えは行わない（U5）。
- 判定できないとき（対象の確定不能、例外）は止める側（deny または ask）に倒す（要件 1.8, 2.5）。
- 宣言が無く、旧パスの宣言だけがあるリポジトリでは、Git・GitHub の書き込み（commit・push・作成・再開・PR 作成）を deny とし、code を `legacy-declaration` にする（要件 5.6、U2）。読み取りの操作は通す。
- 利用者が `brw` のサブコマンドを直接実行する場合も同じ検査を通す。`create`・`resume`・`pr`・`work ready`・`finish`・`pr-merge` は、副作用（ブランチ・worktree・状態ファイル・remote への書き込み）の前に、C9 の `legacyOnlyDeclaration(root)` を呼ぶ。真のときは何も作らず、`check` の 1 件を示して終了コード 1 にする（要件 5.6）。

**Decision の形（契約）**

```text
Decision {
  verdict: "allow" | "ask" | "deny" | "pass"
  code: string                 // 判定理由の識別子（ホスト間で比べる主な手がかり）
  guidance: Guidance | null    // deny・ask のときだけ（C2 の入力の形）
  reason: string               // ホストの応答に出す文面。guidance があれば C2 の render と同じ文字列（ホスト間の同値の確認に使う）
}
```
- `allow` は確認省略の対象（宣言の `autoApprove` で、適合が確認できるもの）。`ask` は Claude の PreToolUse だけが返す確認要求で、Codex と `guard` では `deny` と同じく止める。
- `pass` は BRW として止めない（ホストの通常の承認に任せる）。
- 素のブランチ作成（`git switch -c`・`git checkout -b`）は `deny` とし、`guidance.command` に `brw create <名前>` を入れる。名前は試みたコマンドから取り出し、宣言の `namePattern` に合うときだけ使う。取り出せないか合わないときは `brw check` を入れる（プレースホルダを含むコマンドにしない）。
- `EnterWorktree` の判定（既存の `judgeEnterWorktree` の契約を維持する）: 新しい worktree の作成は `deny` とし、`brw create` の 1 件を案内する。配置先（`<本体>/.worktree/` の配下）にあり、ブランチが宣言の開発ブランチとして検証できた既存 worktree への移動は `allow` とする。検証できない移動（配置先の外、ブランチが不明、宣言に無いブランチ）は `deny` とし、`brw check` の 1 件を示す。

**Dependencies**
- Inbound: C3 `agent-hooks.mjs`、C4 `guard`（P0）
- Outbound: `operation-policy.mjs`・`operation-decision.mjs`・`branch-gate.mjs`・`lib.mjs`・`publish.mjs`（P0）

**Contracts**: Service [x]

### 案内の書式（C2 `scripts/guidance.mjs`）

| Field | Detail |
|-------|--------|
| Intent | 案内の 1 件を、3 行以内の日本語の文面にする |
| Requirements | 3.1–3.8 |

**Responsibilities & Constraints**
- 入力: `{ line: 結論の 1 行, command: 次に実行する 1 件（BRW の実行形を含む絶対形）または null, reason?: 補足の 1 行 }`。
- 出力の形（3 行以内）:

```text
[branch-release-workflow] 保護ブランチ main へ直接 commit はできません。
次に実行: node '/…/scripts/brw.mjs' create feature-x
理由: 作業は作業ブランチと worktree で行います。
```

- 2 行目のコマンドは、そのまま実行できる形でなければならない（`<名前>` などのプレースホルダを含まない）。名前が取り出せないときは、コマンドを `brw check` にする（要件 3.4）。
- 選択肢を 2 件以上並べない（要件 3.5）。代替が複数あるときも 1 件を選ぶ。
- 英語の文を含めない（コマンド名・パス・ブランチ名は例外。見出しと判定の記号は識別子として英語のままでよい）。
- `command` が無い・実行できない形（プレースホルダ・改行）のときは、例外にせず `brw check` の 1 件にする。結論・補足・コマンドは、既存の `sanitize`・`redactSecrets`（`lib.mjs`）を通し、資格情報の伏せ字と長さの上限を保つ（依存は `brw-cmd.mjs`（BRW の実行形）と `lib.mjs` の 2 件。移行元の `guidance()` の保護を落とさない）。
- フック経路の文字数の上限（reason の連結の切り詰め）に収まるよう、本文は 1 行ずつ短く保つ。

**Contracts**: Service [x]

### ホストの入口（C3 `scripts/agent-hooks.mjs`）と guard（C4）

- `agent-hooks.mjs` は、`HOST_EVENTS`、`responseOf`（Decision をホストの応答に変換）、PostToolUse（作業 ID の関連付け）、Stop（残りの確認）だけを持つ。判定の本体は C1 へ移す（要件 2.1, 2.3）。
- `responseOf` は入口ごとの変換表に従う（確認省略の入口の違いを明記する）。書き換え（`updatedInput`）は持たない（U5）。

| Decision.verdict | Claude（PreToolUse） | Codex（PermissionRequest） | guard（終了コード） |
|---|---|---|---|
| `deny` | `permissionDecision: "deny"`、案内を理由に入れる | `decision.behavior: "deny"`、案内を message に入れる | 案内を表示し、終了コード 1 |
| `ask` | `permissionDecision: "ask"` | 返さない（ホストの通常の承認に任せる。`deny` と同じく止める場合は `deny` に変換する） | 案内を表示し、終了コード 1 |
| `allow`（確認省略） | `permissionDecision: "allow"`（PreToolUse で確認省略を返す） | `decision.behavior: "allow"` | 終了コード 0 |
| `pass` | 返さない | 返さない | 終了コード 0 |

- 両入口の確認省略（`allow`）は、同じ判定の結果から、上の表の形で返すこと。検証は実装時に行う（「未確認の修正」を参照）。
- セッションの記録と再開の案内（現行の振る舞いを維持する。要件 6.1）:
  - 所有先: イベントの受け口と判定の結果の応答は `agent-hooks.mjs`。記録の読み書きは `resume-record.mjs`（`writeSessionHint`・`attachSession`・`resumableFor`）。`agent-hooks.mjs` は `resume-record.mjs` の関数を呼ぶだけで、記録の形を持たない。
  - 呼び出し順と条件:
    1. `UserPromptSubmit`（読み取りのみ）: `resumableFor` で、直前の公開の後に片付けられた作業の再開案内を出すかを判定する。書き込みは行わない。
    2. `PostToolUse`（Bash）で `work start`・`work resume` が成功したとき: `writeSessionHint` で、作業 ID とセッションの対応を記録する。
    3. `PostToolUse`（Bash）で `pr` が成功したとき: `attachSession` で、公開した作業ブランチ・PR の URL・セッションを再開の記録に残す（公開前ではなく公開成功後）。
    4. `Stop`: 未 push の残りを `work-remainder` で判定し、案内する（書き込みは行わない）。
  - 公開前のセッション記録は、`work start`・`work resume` の成功時（手順 2）に行う。`pr` の前には新しい記録を作らない。
- `guard`（`brw.mjs`）は `decide` を呼び、結果を C2 で表示する。`deny`・`ask` のときは案内を表示して終了コード 1、`allow`・`pass` のときは終了コード 0 とする。`guard` も取り込みの判定を `decide` に従って行い、フックと同じ結果を返す（U3）。`guard --finish` は `work-remainder` を Stop と同じ判定で使う（要件 4.2）。

### CLI の表面（C5 `scripts/brw.mjs`）

**サブコマンドの一覧（最終形 9 件）**

| サブコマンド | 必須の引数 | 任意の引数（理由） | 旧い形からの扱い |
|---|---|---|---|
| `create <名前>` | 名前 | `--base <ブランチ>`（分岐元。既定は宣言の `baseBranch`。U4 で残す）、`--carry`（未コミットの変更を移す。`brw-branch-gate` の要件 1 を守るため） | `--branch-only` は削除（核の流れに無い） |
| `resume [<ブランチ>]` | なし（引数なしは一覧） | なし | 残す（`brw-pr-handoff` 要件 7） |
| `work start` | なし | なし | 残す |
| `work list` | なし | なし | 新設（作業 ID が複数のときの一覧と詳細の案内先。U1 の作業 ID の選択規則）。作業 ID の自動選択はしない |
| `work resume --work <id>` | `--work` | なし | 残す |
| `work restrict --work <id> --no-push\|--no-pr` | `--work`、制限 | なし | 残す（利用者の指示による制限を記録する。`brw-enforcement` 2.6） |
| `work pause --work <id> --reason <理由>` | `--work`、`--reason` | なし | `pause` を `work pause` に統合 |
| `work ready --work <id> --completion <申告> --verification <要約>` | 申告・要約、作業 ID | `--target`（取り込み先）、`--failed`（検証未通過の記録） | 残す（要件 4.4）。完了の申告を記録する |
| `pr` | 完了の申告が記録済みであること | `--work <id>`（作業 ID。現在の worktree のブランチから 1 つに特定できないときに必要）、`--title`・`--body-file`（本文）、`--template`（雛形を出す）、`--dry-run`（計画だけ表示して保存）、`--confirmed`（利用者の端末での承認。U1 の照合を行う） | `publish`・`work plan`・`pr-template` を統合 |
| `finish [<ブランチ>]` | 省略時は現在のブランチ | `--base <切り出し元>`（U4 で残す） | `--merged` は削除（1 件ずつ実行する） |
| `pr-merge <PR 番号>` | PR 番号 | なし | 残す（利用者の端末で実行。`brw-enforcement` 3.4） |
| `check [--branches-only]` | なし | `--branches-only` | `--ruleset` は削除済み（`brw-prune`）。旧パスの案内を出す（要件 5.6）。旧い項目の通知は出さない（要件 5.2。`brw-prune` が足した `ignored`・`DROPPED_KEYS` と `check` の 1 行は、この仕様で削除する） |
| `setup` | なし | なし | `--migrate`・`--keep-confirm` は削除（U2） |
| `guard "<コマンド>"` / `guard --finish` | コマンド、または `--finish` | なし | 残す。判定は C1 を使う |

**削除するサブコマンド（旧い形）**

| 旧コマンド | 扱い | 代わりの 1 件 |
|---|---|---|
| `hook` | 削除。フックの入口は `scripts/agent-hooks.mjs` だけ | フックの登録の中で使う（`agent-hooks.mjs claude PreToolUse`） |
| `merge <取り込み元>` | 削除。開発ブランチ間の取り込みは判定器が許可する素の `git merge` で行う（`brw-enforcement` 3.1、`sync-base-branch` 2.1） | `git merge <取り込み元>` |
| `pr-template` | 削除。`pr --template` に統合 | `pr --template` |
| `publish` | 削除。`pr` が内部で行う | `pr --confirmed`（利用者の端末） |
| `pause` | 削除。`work pause` に統合 | `work pause --work <id> --reason …` |
| `work plan` | 削除。計画の表示は `pr --dry-run` に統合 | `pr --dry-run` |
| `setup --migrate` | 削除（U2）。旧パスの移行は行わない。変換手順は `brw-entry-unify` が書く | `check`（旧い形の案内を出す） |

- 削除したコマンドを呼んだときは、終了コード 2 と、代わりの 1 件を 1 行で示す（要件 4.7）。
- 最上位の件数は 14 件（`brw-prune` 後）から 9 件になる。`guard`・`check`・`setup`・`pr-merge` を補助として残す（要件 4.2）。

### 作成・再開（C6）と公開・片付け（C7）

- `create`・`resume` の前段は `brw-fresh.mjs`（最新化の確認、失敗時は中止）を呼ぶ。この順序を変えない（`brw-fresh-start` の要件 1・3）。
- 配置先は `<本体>/.worktree/`（`brw-branch-gate` の要件 7）。
- `work ready` が完了の申告を記録する。`pr` は、記録された申告を前提に、以下の公開の契約（U1）に従って行う。同じ引数で再実行したときは既存の PR を再利用し、重複させない（`brw-enforcement` 2.7）。
- `finish` は、取り込み済みの作業ブランチの worktree と作業ブランチを片付ける（`cleanup.mjs`）。

**公開の計画と照合の契約（U1）**

1. **計画の作成と保存（`pr --dry-run`、および `pr` のうち承認が要るときの前段）**: 計画を作り、作業 ID の状態ファイル（`publish.mjs` の `stateFileOf` が指すファイル、リポジトリ内の BRW の作業状態）の `plans` に保存する。保存する項目は次のとおり。
   - 照合項目（この項目から計画 ID を作る。計画 ID は、これらを正規化した JSON の SHA-256 の先頭 16 桁）:
     - `workId`（作業 ID）
     - `branch`（作業ブランチ名）
     - `headSha`（HEAD のコミットの完全な SHA）
     - `pushUrl`（送り先のリモートの URL を `remote-url.mjs` で正規化したもの。認証情報を含む URL は計画を作らず止める）
     - `pushBranch`（送り先のブランチ名）
     - `repoId`（PR 作成先の GitHub リポジトリの不変な数値 ID。取得できないときは計画を作らず止める）
     - `base`（PR の基底ブランチ名）
     - `targetClass`（取り込み先の分類。`protected` か `base`）
     - `title`（タイトル）
     - `bodySha256`（本文ファイルの SHA-256。本文が無いときは空文字列の SHA-256）
   - 照合の対象外の項目（保存のみ。照合しない）: `createdAt`（作成時刻）と、計画の状態（未使用・使用済み）。
   - 保存の単位: 同じ作業 ID の計画は、最新の 1 件だけを有効とする。新しい計画を作ると、古い計画は無効になる。
   - `--dry-run` は計画を表示して保存まで行う。remote への書き込み（push・PR 作成）は行わない。
2. **承認の照合（`pr --confirmed`）**: `--confirmed` は利用者の対話端末（`stdinIsTTY`）からだけ受け付ける（既存の判定を維持）。作業 ID の選択規則: 現在の worktree のブランチに対応する作業 ID を 1 つだけ特定できるときに限り、その作業 ID の有効な計画（最新の 1 件）を対象にする。作業 ID が 0 件または 2 件以上のとき、作業 ID を自動選択せず、`--work <id>` を要求して止める。案内は次のとおり。0 件のときは、再開できる作業の一覧を出す `brw resume` の 1 件。2 件以上のときは、作業の一覧と詳細（ID・ブランチ・作成時刻・完了の申告の有無）を表示する 1 コマンド（`brw work list`、引数なし）を案内する。利用者がその一覧から対象の ID を明示で選んだ後に、`pr --dry-run --work <id>` で計画を作る（計画は利用者の明示選択の後にだけ作る）。実行時に、照合項目を同じ方法で再計算して比べる。`pushUrl`・`repoId`・`headSha`・`branch` は、実行直前に改めて取得し直して比べる（PR 作成のための既存の GitHub の照会を、repoId の確認に使う）。
   - すべて一致すれば、その計画で push と PR の作成・再利用を行い、計画を使用済みにして再利用できないようにする。
   - 1 つでも一致しなければ、何も実行せず、差のある項目名を表示して終了コード 1 とし、案内は 1 件（`pr --dry-run` の再実行）にする。
   - 有効な計画が無い、または使用済みのときも、実行せず `pr --dry-run` の 1 件を示す。
   - (a) 実行直前の再検証（既存の `verifyPlan` を流用し、版の照合キーを次の 4 つに固定する。計画の発行時に版を保存し、実行時に取り直して比べる）:
     - `declaration`: 宣言の内容。旧パスだけの状態（`legacy-declaration`）の有無も、この版に含める。
     - `restrictions`: 作業の禁止（`work restrict` の `--no-push`・`--no-pr`）。
     - `ready`: 公開の準備（`work ready` の完了の申告）。
     - `destination`: push 先（`pushUrl` と `pushBranch`）。
     いずれかの版が変わっていれば、`<キー>-changed` の理由で計画を失効させ、実行せず、`pr --dry-run` の 1 件を示す（既存の `verifyPlan` と同じ扱い）。
   - (b) 排他と固定（既存の作業状態ファイルの状態ロック `update` と `acquire` を流用する）: 次の順で行う。
     1. 状態ロックの内で、`verifyPlan`（(a) の再検証を含む）と照合項目（`headSha`・`repoId`・`branch` など）を確認する。確認が通れば、計画を `consumed`（使用済み）に変え、`started.push` に承認した `headSha` を記録する（既存の `pushLocked` の (3) と同じ記録の仕方）。この時点で、計画は使用済みになる。
     2. ロックを解いた後の push は、記録した `headSha` を refspec に固定して行う。HEAD が動いていても、承認していない SHA は送らない（強制・削除・glob は使わない）。
     3. PR の作成・再利用は、記録した `headSha` と `repoId` を使う。遠隔の head の確認を次の 2 回行う。
        - 3a. PR の作成・再利用の直前: 遠隔の作業ブランチの head が `headSha` と一致しなければ、PR を作らず停止し、一致しないことと遠隔の head の値を報告する（計画は consumed のまま）。
        - 3b. PR の作成・再利用の直後: 遠隔の head を再確認する。一致しなければ、作成・再利用した PR の番号と URL、ならびに一致しなかった事実を報告する。PR は取り消さず、利用者が確認する。
        - 保証範囲: 承認した `headSha` を、PR の作成・再利用の時点で遠隔の head が指していたことだけを保証する。その後に別の主体が遠隔ブランチを更新することは、BRW は防がない（既存の push 後の遠隔照合と同じ扱い）。
     4. 途中で失敗しても、計画は `consumed` のまま再利用させない。再実行は `pr --dry-run` からの計画のやり直しで行う（既存の結果記録と合わせる）。
     5. 同時実行: 2 つ目の `--confirmed` は (1) の状態ロックで待ち、`consumed` を見て `plan-not-found` で止まる。ロックの待ち時間を超えたときは `conflict` で止め、何も実行しない。
     6. 承認を要さない場合（上の 3）も、同じ (1) の状態ロックで計画を `consumed` にしてから実行する。
   - 照合の途中で、計画を作ったあとに別の作業ブランチが HEAD を進めたときは、`headSha` の不一致として止める。
3. **承認を要さない場合**: 宣言の `autoApprove` で確認省略の対象になる公開（作業ブランチへの通常の push と、作業ブランチから `baseBranch` への PR の作成）は、`pr` が計画を保存したうえで続けて実行する。判定は C1 が行い、照合は同じ項目で行う。
4. **承認が要るのに `--confirmed` が無い `pr`**: push と PR は行わず、計画を保存し、利用者が端末で実行する 1 件（`pr --confirmed …`）を案内する（要件 3.3）。
5. **照合の対象外**: 照合の項目以外（ログの文言など）は一致を要求しない。

## Data Models

- Decision（C1 の契約）と Guidance（C2 の入力）。永続化は無い。
- 公開の計画（U1）: 作業 ID の状態ファイルの `plans` の項目。項目は上の契約の 11 項目。状態ファイルは BRW の内部記録で、利用者の入力ではない。
- 宣言ファイル（JSON）の項目は要件 5.3 の一覧に限る（判定: `protectedBranches`・`baseBranch`・`baseBranches`・`workBranches`・`namePattern`・`maxNameLength`、確認省略: `autoApprove`、片付け: `afterPublish.cleanup`、言語: `pullRequest.language`）。この一覧は本仕様が持ち、`brw-entry-unify` はこれを参照する。

## Error Handling

### Error Strategy
- 判定の途中で例外が起きたら、Git・GitHub の操作（`git commit`・`git push`・`gh` の書き込み）だけは止める（既存の方針を維持。`decide.mjs` の内部で行う）。
- 宣言が読めない・不正なときは判定を行わず、`check` の案内を出す（要件 5.4）。
- 旧パスだけの宣言では、書き込みを deny にし、`check` の 1 件を示す（要件 5.6）。
- 削除したコマンドは、終了コード 2 と代わりの 1 件（要件 4.7）。
- 計画の照合で不一致のときは何も実行せず、終了コード 1 と再計画の 1 件を示す（U1）。

### Monitoring
- 判定の結果は `code` で識別する。新しい `code` を増やすときは `guidance` の文面も同時に更新する（Revalidation）。

## Testing Strategy

既存の試験は `brw-test-rebuild` で作り直す。本仕様は、次の非回帰の確認と、新しい契約の確認を完了の条件にする。

### Unit Tests
1. `guidance.render`: 出力が 3 行以内、2 行目が `次に実行:` で始まり、プレースホルダ（`<`・`>`）を含まない（要件 3.2, 3.4, 3.6）。
2. `decide` の同値性: 同じ操作・同じ宣言・同じ作業状態について、フックの応答と `guard` の出力の判定の `code` と終了コードが一致する（要件 2.2, U3）。
3. 旧経路の不在: `brw.mjs` が `judgeCommand`・`hook`・`merge` を公開せず、それらの呼び出しが終了コード 2 と代わりの 1 件を返す。`setup --migrate` も同様（要件 2.3, 4.6, 4.7）。
4. 宣言の認識: 旧い項目（`preview`・`deploy`）を含む宣言が不正にならず、判定に使われず、通知も出ない（要件 5.2）。旧パスだけの宣言で書き込みが deny となり、`check` の 1 件が示される（要件 5.6）。
5. 計画の照合: 保存した計画と、HEAD・送り先の URL・PR 作成先の repoId・基底・本文の SHA-256 のいずれかを変えた実行時の内容で、`--confirmed` が実行されず差のある項目名を示すこと（U1）。`createdAt` だけが変わった場合は一致とみなして実行すること。
5a. 計画の二重使用と固定: 同じ計画で 2 つの `--confirmed` を同時に実行したとき、実行されるのは 1 つだけで、もう 1 つは `plan-not-found` で止まること。push 後に HEAD を進めても、push と PR は承認した `headSha` を使うこと。宣言・work restrict・work ready の版のいずれかを変えたあとの `--confirmed` は `<キー>-changed` で止まること（U1 の (a)(b)）。
6. 旧パスの直接の検査: 旧パスだけの状態で `create`・`resume`・`pr`・`work ready`・`finish` を直接実行しても、ブランチ・worktree・状態ファイル・remote への書き込みが 1 つも起きず、終了コード 1 と `check` の 1 件が出ること（要件 5.6）。

### Integration Tests
1. 作成の拒否: 保護ブランチ上での素の `git switch -c feature-x` が、Claude と `guard` で同じ deny となり、案内の 2 行目が `brw create feature-x` になる（名前が `namePattern` に合う場合）。合わない場合は `brw check`（要件 1.2, 2.2, U5）。
2. 承認の境界: 承認が要る `pr` が、`--confirmed` なしでは push・PR を行わず計画を保存し、`--confirmed` 付きの再実行で照合が一致したときだけ実行されること（要件 1.5, 4.3, U1）。`pr --dry-run` の計画表示と、同じ引数の再実行で PR が増えないこと。
3. 片付け: PR 作成後の自動片付け（宣言の `cleanup` が有効なとき）と、`finish` の単独実行（要件 1.6）。
4. 応答終了: 未 push の作業ブランチで `guard --finish` が 1 件の `git push` を案内する（要件 6.3）。
5. 取り込み: `guard` と Claude のフックが、ff のみの基底の更新（許可）と `git pull --rebase origin main`（拒否）で同じ結果を返すこと（U3）。

### Regression（守る振る舞い）
- 保護ブランチへの直接の commit・push の拒否（要件 1.1）。
- 作業ブランチと worktree の作成（`<本体>/.worktree/`）と再開（要件 1.3, 1.4）。
- 宣言が無いリポジトリで通常の操作が通ること（要件 1.7）。
- 既存の試験のうち、削除したコマンドを呼ぶものは置き換えるか記録する（要件 7.2）。残りの試験が通ること。
- 公開後の再開案内（要件 6.1）: `pr` が成功して作業場所を片付けた後、同じセッションで続きの入力をすると、`UserPromptSubmit` が `brw resume <ブランチ>` の案内を 1 件出すこと。記録が 24 時間を過ぎたときや、作業場所が既にあるときは案内しないこと。

## Migration

- 旧い形（削除したコマンド、旧パスの宣言、削除した宣言の項目）は認識しない。宣言の旧い項目は黙って無視し、通知しない（要件 4.6, 4.7, 5.1, 5.2）。旧パスだけの宣言は書き込みを止め、`check` が案内する（要件 5.6）。
- 旧い形から新しい形へ移る手順（旧パスの宣言を新しいパスへ移すこと、旧い `setup --migrate` の代わりの手順を含む）は、`brw-entry-unify` が 1 か所に書く。本仕様は移行手順を書かない（要件 5.5）。

## 利用者の判断（確定）

以下は利用者が決定済み。本文と要件・対応表に反映した。

### U1: 公開は `pr` に統合し、`--confirmed` は利用者の端末の承認だけに残す
- 決定: `pr` に統合する。`--confirmed` は対話端末からの承認だけ。計画と実行時の内容を照合し、不一致なら止めて再確認を求める。`pr --dry-run` で計画を見せる。
- 契約: 上の「公開の計画と照合の契約（U1）」に従う（保存先、照合項目、不一致時の停止、使用済みの無効化）。

### U2: 旧パスの宣言は認識しない。`setup --migrate` は削除する
- 決定: 旧パス（`.claude/branch-release-workflow.json`）の宣言は認識しない。旧パスだけのリポジトリでは、Git・GitHub の書き込みを拒否し（`legacy-declaration`）、`check` の 1 件で案内する（要件 5.6）。`setup --migrate` は削除する。
- 変換手順の文書化は `brw-entry-unify` に引き継ぐ。

### U3: `guard` も `decide` の結果を使い、Claude のフックと同じ判定にする
- 決定: `guard` は `decide` の結果を使う。許可する取り込みの形（`--ff-only` の基底の更新、開発ブランチへの `origin/main` の取り込み）は両方で同じ。
- 捨てる要件: `sync-base-branch` 5.2（`guard` は取り込み・fetch を判定せず通す）は捨てる。要件の表（`requirements.md`）と本設計の Components に明記する。

### U4: `create --base` と `finish --base` は残す
- 決定: 削除しない。分岐元は既定で宣言の `baseBranch`、`--base` で指定できる。`finish --base` も残す。
- `--merged` は削除のまま（決定に含まれない）。

### U5: 素のブランチ作成は両入口で拒否し、実行できる 1 コマンドを案内する（書き換えは行わない）
- 決定: Claude と Codex の両方で、素の `git switch -c`・`git checkout -b` と、新しい worktree を作る `EnterWorktree` を拒否し、`brw create <名前>` の 1 件を案内する。書き換え（`updatedInput`）は行わない。既存の検証できた worktree への移動は、両入口で `allow` とする（C1 の `EnterWorktree` の判定）。
- 要件 1.2・2.2 と整合する（同じ操作に同じ結果と案内）。

## 未確認の修正（実装時のタスクレビューで確かめる）

以下の 3 件は、設計の再レビューを行わずに利用者が承認した修正である。本文には反映済みだが、レビューでは確かめていない。実装時のタスクレビューで、次の観点を確認すること。

1. **EnterWorktree の判定**（C1）: 新規作成は `deny`、配置先の中で、ブランチが宣言の開発ブランチとして検証できた既存 worktree への移動は `allow`。確認観点: 既存の `judgeEnterWorktree` の許可と一致するか（要件 1.4・7.1）。
2. **作業 ID が複数のときの扱い**（U1 の承認の照合）: ID を自動選択しない。`brw work list` で一覧と詳細を出し、利用者が明示で選んだ後に `pr --dry-run --work <id>` で計画を作る。確認観点: `work list` を CLI 表（C5）に追加し、9 件の最上位の数が変わらないこと。
3. **確認省略の入口ごとの変換**（C3 の変換表）: Claude は PreToolUse の `permissionDecision: "allow"`、Codex は PermissionRequest の `decision.behavior: "allow"`。`ask` は Codex に返さない。確認観点: 両入口の確認省略を、同じ判定から、表の形で返すこと。

## 設計の承認

- 承認の種類: 利用者の判断による承認。設計の再レビューは、利用者の指示により行わずに、上の 3 件を未確認の修正として記録した。
- 承認日: 2026-11-30（主セッションの指示）。
- 承認の範囲: 本設計書（design.md）の内容。ただし上の「未確認の修正」の 3 件は、実装時のタスクレビューで確かめる。

## Supporting References
- 調査の経緯と根拠は `research.md` を参照。
- 削除の経緯は `brw-prune`、判定の経緯は `brw-enforcement`・`sync-base-branch`、作成は `brw-branch-gate` を参照。
