# 最新化の汎用部品（scripts/fresh-start/）の手引き

この部品は、実行中の製品が古くないかを確かめ、古ければ更新してから同じ引数で起動し直す流れを持つ。製品名・固有のパス・固有の文言は持たない。製品は、プロファイル（宣言）と戦略（導入の形ごとの判定と更新）を渡すだけで、この流れを使える。

## 複製の方法

- `scripts/fresh-start/` のディレクトリごと、製品の `scripts/` 配下にコピーする。
- 部品のファイルが import してよいのは、Node.js の標準モジュール（`node:` で始まるもの）と、同じディレクトリのファイル（`./` で始まる相対パス）だけ。`../` で外に出る import、製品の他のファイルへの import は持たない（閉じた部品）。
- 製品側は、プロファイルを組み立て、`ensureFresh(profile, argv)` の `kind` で続行の可否を決める（使い方は下の「結果と続行の判断」）。

## プロファイル

`ensureFresh` と `runFreshStart` に渡す宣言。

| 項目 | 必須 | 意味 |
|---|---|---|
| `name` | 必須（空でない文字列） | 案内に出す表示名 |
| `root` | 必須（空でない文字列） | 実行中の製品の導入先（実体のパス） |
| `entry` | 必須（空でない文字列） | `root` からの起動スクリプトの相対パス。更新後に、これを同じ引数で起動し直す |
| `manualUpdate` | 必須（関数） | `manualUpdate(strategyId)` は、手動で更新する手順（文字列の配列）を返す。`strategyId` が分からないとき（空の文字列）は、すべての形の手順を返す |
| `strategies` | 必須（空でない配列） | 戦略の配列。`matches(root)` が真になるちょうど 1 つが使われる。既定の戦略は無い。省略・空の配列は invalid-profile で中止し、項目名 `strategies` を示す。どの戦略にも合わなければ unknown-form で中止する |
| `checkMs` | 任意（既定 10000） | 最新の確認（配布元への問い合わせ）の上限（ミリ秒） |
| `updateMs` | 任意（既定 180000） | 排他を取った後の更新全体の上限（ミリ秒）。要確認の印の上限時間にも使う |
| `lockWaitMs` | 任意（既定 30000） | 排他を取るまでの待ち時間の上限（ミリ秒） |

`checkProfile(profile)` で必須項目を検査できる。欠けていれば invalid-profile で中止する。

## 結果と続行の判断

`ensureFresh(profile, argv, deps)` は、結果を次のどれかの形で返す（`kind` で判定する）。

- `{ kind: "fresh" }`: 最新。元の処理を続けてよい。
- `{ kind: "restarted", exitCode }`: 古いと分かり、更新して起動し直した。更新後の `entry` を、同じ引数（`argv`）・同じ入出力で子として起動し、その子の終了コードが `exitCode`。子に元の処理を委ねた。親は元の処理を続けてはいけない（重複して実行しない）。
- `{ kind: "abort", code, reason, next }`: 中止。元の処理を行わない。

結果は次の 3 つ（最新で続行・更新して起動し直す・中止）。

製品側の使い方（呼び出し側がそのまま書ける形）:

```js
import { ensureFresh, formatAbort, ABORT_EXIT_CODE } from "./fresh-start/core.mjs";

const out = await ensureFresh(profile, argv);
if (out.kind === "fresh") {
  // 最新: ここから元の処理を続ける
} else if (out.kind === "restarted") {
  // 起動し直した子が、同じ引数で元の処理を済ませている。親はここで終わり、続きを行わない
  process.exitCode = out.exitCode;
} else {
  // 中止: 案内を標準エラーに出し、元の処理を行わずに終わる
  process.stderr.write(formatAbort(out));
  process.exitCode = ABORT_EXIT_CODE;
}
```

`runFreshStart(profile, argv, deps)` は、案内の出力と終了コードの計算をまとめて行う便利関数。ただし戻り値は終了コードだけで、「続けてよいか」は表さない。最新（0）と、起動し直した子が成功（0）は、同じ 0 になる。続けてよいかを決める処理では使わず、`ensureFresh` の `kind` を使う。

製品の接着部の実例（`ensureFresh` の結果を `proceed` と `exitCode` の組に包み、`proceed` が真のときだけ元の処理を続ける形）は、製品の側で書く。この部品の中には、製品ごとの接着を置かない。

## 中止の理由の語（7 種）

| 語 | 意味 | 次の手順（既定） |
|---|---|---|
| `invalid-profile` | 必須項目が欠けている、または型が違う | プロファイルの項目を設定する |
| `unknown-form` | どの戦略にも合わない（複数に合う場合も含む） | 手動の手順（`manualUpdate` が返すもの）を行う。対応している導入の形は、注入された戦略の id（`strategies` の `id`）だけを示す |
| `unknown-current` | 現在の版を判定できない（記録が読めない・形式が違う・コミットが無い） | 手動の手順を行う |
| `unknown-latest` | 最新を取得できない（配布元に届かない・期限切れ） | 通信を確かめて、もう一度実行する（手動の手順は含めない） |
| `update-failed` | 更新が失敗した（コマンドの失敗・期限切れ・git の拒否） | 理由を見て原因を直し、手動の手順を行う |
| `update-not-effective` | 更新したが、今回の実行にはまだ反映されていない | もう一度実行する。起動し直した後もなお古いときは、繰り返さずに中止する |
| `restart-unavailable` | 更新後の起動スクリプト（`entry`）が見つからない | 手動の手順を行い、もう一度実行する |

既定の「次の手順」の文言は `core.mjs` が持つ。手動の手順（`manualUpdate` が返す内容）は製品が決める。

## 戦略の差し込み方

戦略は、次の形のオブジェクト（Strategy）。

- `id`（文字列）: 案内に出す名前。
- `matches(root)`: 導入先 `root` がこの戦略の形なら真を返す。同期で判定する。
- `check({ root, deadline })`: 最新の確認。`deadline` は絶対時刻（ミリ秒）。結果は次のどちらか。
  - `{ ok: true, value: { fresh, current, latest, plan } }`: `fresh` は最新かどうか、`current`・`latest` は版、`plan` は更新に渡す確認結果。
  - `{ ok: false, code, detail }`: `code` は `timeout`・`unreachable`・`unsupported`・`invalid` のいずれか。`timeout` と `unreachable` は unknown-latest、`invalid` は unknown-current、`unsupported` は unknown-form で中止する。
- `update({ root, latest, plan, deadline, entry })`: 更新。結果は次のどちらか。
  - `{ ok: true, restartRoot }`: 起動し直す場所（更新後の導入先のパス）。
  - `{ ok: false, code, detail, next, state, interrupted? }`: `code` は `failed` または `not-effective`。`state` は `unchanged`・`changed-usable`・`unusable`・`unknown` のいずれか。`interrupted: true` は期限切れ・強制終了を表す。このとき状態は必ず `unknown` になり、要確認の印を残す。

任意の項目（戦略が持つ場合）: `afterUpdateNotice`（文字列）。更新の後に、導入の形に固有の注意を 1 行出す。部品は戦略の `id` で判定せず、この文字列を出すだけ。

同梱の戦略（そのまま使える。製品が書き換える必要は無い）:

- git の clone 向け: `makeGitStrategy(run, { entry })`。既定の `gitStrategy` も同じ。
- Claude プラグイン向け: `makeClaudePluginStrategy(run, { cwd, claude, entry })`。`claude` は実行するコマンド名（既定は `claude`）、`cwd` は実行元のカレントディレクトリ（既定は `process.cwd()`）。既定の `claudePluginStrategy` も同じ。

`run` は `proc.mjs` の `runBounded` と同じ形の関数（`{ cmd, args, cwd, env, deadline }` を受け、`{ status, stdout, stderr, timedOut, signal, error, exited }` を返す）。戦略の `check` と `update` の外部コマンドは、この `run` で実行する。例外として、git 戦略の `matches` は同期の判定のため `spawnSync` を直接使う（`matches` は非同期にできない契約のため）。

## 起動し直しの仕組みと制限

- 起動し直した子には、環境変数 `FRESH_START_RESTARTED=1` を付ける。子がこの印を見て、まだ古いと分かると、更新を繰り返さず `update-not-effective` で中止する。
- この印は確認を省く効果を持たない。最新でも確認は行われる。
- 確認を省く手段（環境変数・オプション・設定）は、この部品にも製品側にも作らない。

## 排他と印

- 更新は排他（ロック）の中で行う。排他を待つのは `lockWaitMs` まで。古い排他は `updateMs` を過ぎてから取り直す。
- 最初の確認は古かったが、排他を待つ間に別の実行が更新を終えていた場合は、古い版のまま続けず、更新後の導入先で起動し直す（更新はしない）。確認の結果の `installRoot` が、起動し直す導入先になる。
- 期限切れ・強制終了で終わった更新は、要確認の印を残す。上限時間（`updateMs`）が過ぎるまでは、他の実行は更新を始めず中止する。
