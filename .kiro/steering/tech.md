---
updated_at: 2026-11-20
---

# 技術スタック

## アーキテクチャ

`node scripts/brw.mjs <サブコマンド>` が共通の実行入口。Claude Code の Bash 用 PreToolUse フックは `hook` を呼び、Codex ではエージェントが `git commit`・`git push` の直前に `guard` を呼ぶ。どちらも同じブランチ判定を使い、Claude Code のフックは必要に応じて確認省略も判定する。

## 基盤

- Node.js 22 以上と Git を使う。JavaScript はネイティブ ESM（`.mjs`）で、Node.js 標準モジュールだけで実行できる。
- GitHub との連携（PR の取得・作成・マージ）には必要に応じて `gh` を使う。

## 実装上の判断

- 宣言の読み込み、検証、既定値の補完を共通化する。ルートの JSON を優先し、旧パスだけを使う既存リポジトリも扱う。
- 確認省略は、登録済みで作業ツリーの内容が HEAD と一致する宣言に基づく。対象は、送り先が作業ブランチだと確定できる通常の push と、作業ブランチから宣言の `baseBranch` への PR 作成。判定や副作用を変えるときは、CLI とフックの両方を確認する。
- 宣言の `preview`・`deploy` は削除済みの機能の項目で、検証せず読み捨てる。`brw check` が注意を 1 行出す（動作には影響しない）。

## 開発と検証

```sh
node tests/selftest.mjs
claude plugin validate .
claude plugin eval .
```

自己テストは一時 Git リポジトリで判定ロジックと CLI の振る舞いを検証する。プラグインの検証と、導入・作業・片付けなどのエージェント操作の評価には Claude Code のコマンドを使う。
