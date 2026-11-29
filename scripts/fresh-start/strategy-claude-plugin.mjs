// Claude プラグインの戦略（汎用部品。配布の形が Claude のプラグインの導入のもの）。Node 標準モジュールのみ。製品名を持たない（設計: strategy-claude-plugin.mjs）。
// 5.1: matches（配布の形の判定）と check（最新の判定）。update と状態の判定は 5.2。
//
// 導入の記録（<設定>/plugins/installed_plugins.json、version: 2）と取得先の一覧（<設定>/plugins/known_marketplaces.json）を読む。
// <設定> は導入先のパス（<設定>/plugins/cache/<マーケットプレイス>/<プラグイン>/<版>）から求める（CLAUDE_CONFIG_DIR には依存しない）。
//
// check の流れ:
//   1. 導入の記録から、installPath の実体が導入先に一致する導入（候補）を集める。
//   2. 実行元の導入を 1 件に決める（順に試し、候補が 1 件に決まった時点で止める）:
//      実行元の作業ツリーの最上位（rev-parse --show-toplevel）に一致する project 単位 → 本体の作業ツリー（worktree list の先頭）に一致する project 単位 → user 単位。
//      どれも決まらなければ invalid（候補の scope・projectPath を示す）。決まった導入（候補が 1 件だけの場合を含む）が local・managed なら unsupported（自動更新の対象外）。
//   3. 選んだ導入の必須項目（version の非空の文字列、gitCommitSha の 40 桁の SHA）を検証する。欠落・形式違いは invalid。
//   4. 取得先: source が github（ref などの他のキーが無い）なら https://github.com/<repo>.git、git（ref などが無い）なら url。その他・ref つきは unsupported。
//   5. git ls-remote <取得先> HEAD の先頭の SHA を最新とし、現在の版と比べる。
//
// 外部コマンドは proc.mjs の runBounded で実行し、全ての呼び出しは同じ絶対時刻の期限（deadline）を共有する。
// 失敗は Probe の形 { ok: false, code, detail }（code: timeout・unreachable・invalid・unsupported）で返す。

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { runBounded } from "./proc.mjs";

const SHA = /^[0-9a-f]{40}$/;
const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const fail = (code, detail) => ({ ok: false, code, detail });
const firstLine = (s) => (s ?? "").split("\n").find((l) => l.trim() !== "") ?? "";
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

// 期限切れ・強制終了（timedOut、exited: false、signal による終了）は、時刻に関係なく中断として扱う（git 戦略と同じ規則）
const broke = (r) => r.timedOut === true || r.exited === false || (r.signal !== null && r.signal !== undefined);

/**
 * 導入先のパスから <設定> を求める。導入先が <設定>/plugins/cache/<マーケットプレイス>/<プラグイン>/<版> の形のときだけ。
 * 形が違えば null。実体（realpath）で判定する。
 */
export function configDirOf(root) {
  let p;
  try {
    p = real(root);
    if (!statSync(p).isDirectory()) return null;
  } catch {
    return null;
  }
  const seg = p.split(sep);
  const n = seg.length;
  if (n < 6) return null;
  const [pluginsDir, cacheDir, mkt, plugin, version] = seg.slice(n - 5);
  if (pluginsDir !== "plugins" || cacheDir !== "cache" || !mkt || !plugin || !version) return null;
  const cfg = seg.slice(0, n - 5).join(sep);
  return cfg === "" ? sep : cfg;
}

/** 導入先の形の判定（同期）。キャッシュの形で、導入の記録（installed_plugins.json）があるとき true。 */
export function matches(root) {
  const cfg = configDirOf(root);
  return cfg !== null && existsSync(join(cfg, "plugins", "installed_plugins.json"));
}

function readJson(path) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (e) {
    return { ok: false, detail: e instanceof SyntaxError ? "JSON の形式が違います" : "ファイルを読めません" };
  }
}

/** 候補の説明（案内に示す）。 */
const describe = (c) => `scope=${c.scope}${typeof c.projectPath === "string" ? ` projectPath=${c.projectPath}` : ""}`;

/**
 * 戦略を作る。run は runBounded と同じ形の関数（試験で差し替えられる）。
 * options.cwd は実行元のカレントディレクトリ（省略時は process.cwd()）。実行元の導入を決めるときに使う。
 */
export function makeClaudePluginStrategy(run = runBounded, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const g = (dir, args, deadline) => run({ cmd: "git", args, cwd: dir, deadline });

  /** 実行元の作業ツリーの最上位と、本体の作業ツリー（worktree list の先頭）。読めないものは null。 */
  async function locate(deadline) {
    const top = await g(cwd, ["rev-parse", "--show-toplevel"], deadline);
    if (broke(top)) return { expired: true };
    const wt = await g(cwd, ["worktree", "list", "--porcelain"], deadline);
    if (broke(wt)) return { expired: true };
    const topPath = top.status === 0 ? top.stdout.trim() : null;
    const first = wt.status === 0 ? wt.stdout.split("\n").find((l) => l.startsWith("worktree ")) : undefined;
    const mainPath = first ? first.slice("worktree ".length) : null;
    return { top: topPath, main: mainPath };
  }

  async function check({ root, deadline }) {
    const cfg = configDirOf(root);
    if (cfg === null) return fail("unsupported", "導入先が Claude プラグインの形ではありません");

    const rec = readJson(join(cfg, "plugins", "installed_plugins.json"));
    if (!rec.ok) return fail("invalid", `導入の記録を読めません（${rec.detail}）`);
    const r = rec.value;
    if (!isObj(r) || r.version !== 2 || !isObj(r.plugins)) return fail("invalid", "導入の記録の形式が違います（version: 2 ではありません）");

    // 1. 候補: installPath の実体が導入先に一致する導入
    const me = real(root);
    const cands = [];
    for (const [key, list] of Object.entries(r.plugins)) {
      if (!Array.isArray(list)) return fail("invalid", "導入の記録の形式が違います（導入の一覧ではありません）");
      const at = key.lastIndexOf("@");
      for (const e of list) {
        if (!isObj(e) || typeof e.installPath !== "string" || real(e.installPath) !== me) continue;
        if (at <= 0) return fail("invalid", `導入の記録の名前の形式が違います（${key}）`);
        cands.push({ ...e, key, plugin: key.slice(0, at), marketplace: key.slice(at + 1) });
      }
    }
    if (cands.length === 0) return fail("invalid", "導入の記録に、この導入先の候補がありません（導入先を一意に決められません）");

    // 2. 実行元の導入を 1 件に決める
    const loc = await locate(deadline);
    if (loc.expired) return fail("timeout", "実行元の確認が期限を過ぎました");
    const stages = [];
    if (loc.top) stages.push({ label: "実行元の作業ツリーの最上位", list: cands.filter((c) => c.scope === "project" && typeof c.projectPath === "string" && real(c.projectPath) === real(loc.top)) });
    if (loc.main && loc.main !== loc.top) stages.push({ label: "本体の作業ツリー", list: cands.filter((c) => c.scope === "project" && typeof c.projectPath === "string" && real(c.projectPath) === real(loc.main)) });
    stages.push({ label: "ユーザー単位", list: cands.filter((c) => c.scope === "user") });
    let chosen = null;
    for (const st of stages) {
      if (st.list.length === 1) {
        chosen = st.list[0];
        break;
      }
      if (st.list.length > 1) return fail("invalid", `導入先を一意に決められません（${st.label} に候補が ${st.list.length} 件: ${st.list.map(describe).join("、")}）`);
    }
    if (chosen === null) {
      // 候補が 1 件だけで、その scope が local・managed なら対象外（決まった導入が対象外）。それ以外は決まらない（候補の一覧を示す）
      if (cands.length === 1 && (cands[0].scope === "local" || cands[0].scope === "managed")) return fail("unsupported", `自動更新の対象外の導入です（scope が ${cands[0].scope}）`);
      return fail("invalid", `導入先を一意に決められません（候補: ${cands.map(describe).join("、")}）`);
    }
    if (typeof chosen.version !== "string" || chosen.version === "") return fail("invalid", "導入の記録の version が無い、または形式が違います");
    if (chosen.scope === "project" && typeof chosen.projectPath !== "string") return fail("invalid", "導入の記録に projectPath がありません");
    if (typeof chosen.gitCommitSha !== "string" || !SHA.test(chosen.gitCommitSha)) return fail("invalid", "導入の記録の gitCommitSha が無い、または形式が違います");

    // 3. 取得先
    const km = readJson(join(cfg, "plugins", "known_marketplaces.json"));
    if (!km.ok) return fail("invalid", `取得先の一覧を読めません（${km.detail}）`);
    const mk = isObj(km.value) ? km.value[chosen.marketplace] : undefined;
    if (!isObj(mk) || !isObj(mk.source)) return fail("invalid", `マーケットプレイス ${chosen.marketplace} の取得先を読めません`);
    const src = mk.source;
    const allowed = src.source === "github" ? ["source", "repo"] : src.source === "git" ? ["source", "url"] : null;
    if (allowed === null) return fail("unsupported", `取得先の種類（${String(src.source)}）は自動更新の対象外です`);
    if (Object.keys(src).some((k) => !allowed.includes(k))) return fail("unsupported", "取得先に ref などの指定があるため、自動更新の対象外です");
    let url;
    if (src.source === "github") {
      if (typeof src.repo !== "string" || !GITHUB_REPO.test(src.repo)) return fail("invalid", "github の取得先の repo の形式が違います");
      url = `https://github.com/${src.repo}.git`;
    } else {
      if (typeof src.url !== "string" || src.url === "") return fail("invalid", "git の取得先の url が無いか、形式が違います");
      url = src.url;
    }

    // 4. 最新: 取得先の HEAD の SHA。
    //    利用者の git 設定を使う（GIT_CONFIG_GLOBAL は消さない）: Claude 自身もマーケットプレイスを利用者の git 設定（認証・URL の書き換えを含む）で取得するため、
    //    最新の判定も同じ設定にそろえる。これは tasks.md の「利用者の環境設定に左右されない呼び出し」から意図的に外れる判断（認証を通すため）。
    //    ただし利用者のフックなどの副作用は避ける（core.hooksPath=/dev/null は維持する）。
    const ls = await g(root, ["-c", "core.hooksPath=/dev/null", "ls-remote", url, "HEAD"], deadline);
    if (broke(ls)) return fail("timeout", "取得先の最新を取得できませんでした（期限切れ）");
    if (ls.status !== 0) return fail("unreachable", firstLine(ls.stderr) || "取得先に届きません");
    let latest = null;
    for (const line of ls.stdout.split("\n")) {
      const m = /^([0-9a-f]{40})\tHEAD$/.exec(line);
      if (m) latest = m[1];
    }
    if (latest === null) return fail("invalid", "取得先の先端の SHA を読み取れません");

    return {
      ok: true,
      value: {
        fresh: latest === chosen.gitCommitSha,
        current: chosen.gitCommitSha,
        latest,
        plan: {
          scope: chosen.scope,
          projectPath: typeof chosen.projectPath === "string" ? chosen.projectPath : undefined,
          installPath: chosen.installPath,
          plugin: chosen.plugin,
          marketplace: chosen.marketplace,
          source: url,
          version: chosen.version,
        },
      },
    };
  }

  return { id: "claude-plugin", matches: (root) => matches(root), check };
}

/** 既定の戦略（実際の runBounded・実行元は process.cwd()）。 */
export const claudePluginStrategy = makeClaudePluginStrategy();
