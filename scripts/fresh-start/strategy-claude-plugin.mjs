// Claude プラグインの戦略（汎用部品。配布の形が Claude のプラグインの導入のもの）。Node 標準モジュールのみ。製品名を持たない（設計: strategy-claude-plugin.mjs）。
// 5.1: matches（配布の形の判定）と check（最新の判定）。5.2: update（更新・入れ直し）と、失敗後の状態の判定。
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

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { runBounded } from "./proc.mjs";

const SHA = /^[0-9a-f]{40}$/;
const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const fail = (code, detail) => ({ ok: false, code, detail });
// シェルの引数として安全な文字だけなら引用しない。空白などを含むときは単一引用符で囲む（復旧の案内をそのまま実行できるように）
const SHELL_SAFE = /^[A-Za-z0-9_/.@:=+,-]+$/;
export function shellQuote(v) {
  return SHELL_SAFE.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`;
}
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

/** 導入先ディレクトリの内容の指紋（相対パスの並びと、各ファイルの内容の SHA-256 から作る SHA-256）。読めなければ null。 */
export function fingerprint(dir) {
  const lines = [];
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) lines.push(`L ${r} ${readlinkSync(p)}`);
      else if (st.isDirectory()) {
        lines.push(`D ${r}`);
        walk(p, r);
      } else lines.push(`F ${r} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
    }
  };
  try {
    walk(dir, "");
    return createHash("sha256").update(lines.join("\n")).digest("hex");
  } catch {
    return null;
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

  async function check({ root, deadline, identity }) {
    const cfg = configDirOf(root);
    if (cfg === null) return fail("unsupported", "導入先が Claude プラグインの形ではありません");

    const rec = readJson(join(cfg, "plugins", "installed_plugins.json"));
    if (!rec.ok) return fail("invalid", `導入の記録を読めません（${rec.detail}）`);
    const r = rec.value;
    if (!isObj(r) || r.version !== 2 || !isObj(r.plugins)) return fail("invalid", "導入の記録の形式が違います（version: 2 ではありません）");

    // 1. 候補: installPath の実体が導入先に一致する導入。識別情報（キー・scope・projectPath）が渡されたら、それに一致する導入の記録を優先して使う
    //    （排他を待つ間に別の実行が新しい版へ更新すると、installPath が変わり、root だけでは見つからないため）
    const me = real(root);
    const cands = [];
    const all = [];
    for (const [key, list] of Object.entries(r.plugins)) {
      if (!Array.isArray(list)) return fail("invalid", "導入の記録の形式が違います（導入の一覧ではありません）");
      const at = key.lastIndexOf("@");
      for (const e of list) {
        if (!isObj(e)) continue;
        const c = { ...e, key, plugin: at > 0 ? key.slice(0, at) : key, marketplace: at > 0 ? key.slice(at + 1) : "" };
        all.push(c);
        if (typeof e.installPath !== "string" || real(e.installPath) !== me) continue;
        if (at <= 0) return fail("invalid", `導入の記録の名前の形式が違います（${key}）`);
        cands.push(c);
      }
    }
    const byId = isObj(identity) && typeof identity.key === "string"
      ? all.filter((e) => e.key === identity.key && e.scope === identity.scope && (identity.scope !== "project" || e.projectPath === identity.projectPath))
      : [];
    let chosen = null;
    if (byId.length === 1 && typeof byId[0].installPath === "string") {
      chosen = byId[0];
    } else {
      if (cands.length === 0) return fail("invalid", "導入の記録に、この導入先の候補がありません（導入先を一意に決められません）");

      // 2. 実行元の導入を 1 件に決める
      const loc = await locate(deadline);
      if (loc.expired) return fail("timeout", "実行元の確認が期限を過ぎました");
      const stages = [];
      if (loc.top) stages.push({ label: "実行元の作業ツリーの最上位", list: cands.filter((c) => c.scope === "project" && typeof c.projectPath === "string" && real(c.projectPath) === real(loc.top)) });
      if (loc.main && loc.main !== loc.top) stages.push({ label: "本体の作業ツリー", list: cands.filter((c) => c.scope === "project" && typeof c.projectPath === "string" && real(c.projectPath) === real(loc.main)) });
      stages.push({ label: "ユーザー単位", list: cands.filter((c) => c.scope === "user") });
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
        installRoot: chosen.installPath,
        identity: { key: chosen.key, scope: chosen.scope, ...(chosen.scope === "project" ? { projectPath: chosen.projectPath } : {}) },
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

  // ---- 5.2: 更新・入れ直し ----
  const claudeCmd = options.claude ?? "claude";
  const flatten = (plugins) => {
    const out = [];
    for (const [key, list] of Object.entries(plugins)) {
      if (!Array.isArray(list)) return null;
      for (const e of list) if (isObj(e)) out.push({ ...e, key });
    }
    return out;
  };
  // 導入の同一性: キー（プラグイン@マーケットプレイス）・scope・（project のとき）projectPath
  const sameId = (e, id) => e.key === id.key && e.scope === id.scope && (id.scope !== "project" || e.projectPath === id.projectPath);

  /** 導入の記録と導入先の状態を読む（更新前の記録と、失敗後の読み直しに同じ方法を使う）。読めなければ null。 */
  function take(cfg, id, entryName) {
    const rec = readJson(join(cfg, "plugins", "installed_plugins.json"));
    if (!rec.ok || !isObj(rec.value) || rec.value.version !== 2 || !isObj(rec.value.plugins)) return null;
    const all = flatten(rec.value.plugins);
    if (all === null) return null;
    const mine = all.find((e) => sameId(e, id));
    const fp = fingerprint(id.installPath);
    return {
      mine,
      all,
      rec: mine ? { installPath: mine.installPath, version: mine.version, gitCommitSha: mine.gitCommitSha } : null,
      fp,
      entryOk: Boolean(entryName && fp !== null && existsSync(join(id.installPath, entryName))),
    };
  }

  /**
   * 失敗後の状態。入れ直しが始まっていなくて、導入の記録・指紋・起動スクリプトの有無がすべて更新前と一致すれば unchanged。
   * 入れ直しが始まった後は unchanged と言わない。残っていて起動スクリプトがあれば changed-usable、なければ unusable。
   */
  function judge(before, after, started, entryName) {
    // 比べられない（指紋を計算できない）ときは、入れ直しの前でも後でも unknown（設計: 比べられない・計算できないときは unknown）
    if (before.fp === null || after.fp === null) return "unknown";
    if (!started && JSON.stringify(before.rec) === JSON.stringify(after.rec) && before.fp === after.fp && before.entryOk === after.entryOk) return "unchanged";
    const clue = Boolean(after.mine && entryName && typeof after.mine.installPath === "string" && existsSync(join(after.mine.installPath, entryName)));
    return clue ? "changed-usable" : "unusable";
  }

  async function update({ root, latest, plan, deadline, entry }) {
    const entryName = entry ?? options.entry;
    const cfg = configDirOf(root);
    if (cfg === null) return { ok: false, code: "failed", detail: "導入先が Claude プラグインの形ではありません", next: [], state: "unknown" };
    const key = `${plan.plugin}@${plan.marketplace}`;
    const id = { ...plan, key };
    // 更新コマンドの実行場所: project は導入先のプロジェクト、user は導入の記録のあるディレクトリ（poc/design_01.md の 7）
    const cwdDir = plan.scope === "project" ? plan.projectPath : join(cfg, "plugins");
    const scopeArgs = ["--scope", plan.scope];
    // 判定対象の設定ディレクトリを CLAUDE_CONFIG_DIR で明示する（継承した環境が別の設定を指していても、同じ設定を更新する）
    const cli = (args) => run({ cmd: claudeCmd, args, cwd: cwdDir, env: { ...process.env, CLAUDE_CONFIG_DIR: cfg }, deadline });
    // 復旧の案内: 既定の設定ディレクトリと異なるときだけ CLAUDE_CONFIG_DIR を付ける。パスはシェル用に引用する
    const defaultCfg = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
    const envPrefix = real(defaultCfg) === cfg ? "" : `CLAUDE_CONFIG_DIR=${shellQuote(cfg)} `;
    const installCmd = `cd ${shellQuote(cwdDir)} && ${envPrefix}${claudeCmd} plugin install ${shellQuote(key)} --scope ${plan.scope}`;
    const recover = `復旧: ${installCmd}`;
    const confirm = `確認: ${claudeCmd} plugin list`;

    const before = take(cfg, id, entryName);
    if (before === null || before.fp === null) return { ok: false, code: "failed", detail: "更新前の状態を記録できません", next: [recover, confirm], state: "unknown" };

    let started = false; // 入れ直し（uninstall）が始まったか
    // unknown（期限切れ・読み直し失敗・比べられない）と unusable では、実行可能な復旧の install を示す
    const finish = (code, detail, extraNext = [], expired = false) => {
      if (expired) return { ok: false, code: "failed", detail: `${detail}（期限切れ・強制終了のため、状態を確定できません）`, next: [recover, confirm], state: "unknown", interrupted: true };
      const after = take(cfg, id, entryName);
      if (after === null) return { ok: false, code, detail, next: [recover, confirm], state: "unknown" };
      const state = judge(before, after, started, entryName);
      const next = [...extraNext];
      if (state === "unusable" || state === "unknown") next.push(recover);
      if (state !== "unchanged") next.push(confirm);
      return { ok: false, code, detail, next, state };
    };
    const reason = (r) => firstLine(r.stderr) || (r.error ? String(r.error.message ?? r.error) : `終了コード ${r.status}`);

    const mk = await cli(["plugin", "marketplace", "update", plan.marketplace]);
    if (broke(mk)) return finish("failed", "マーケットプレイスの更新が期限を過ぎました", [], true);
    if (mk.status !== 0) return finish("failed", `マーケットプレイスを更新できませんでした（${reason(mk)}）`);
    const up = await cli(["plugin", "update", key, ...scopeArgs, "--json"]);
    if (broke(up)) return finish("failed", "プラグインの更新が期限を過ぎました", [], true);
    if (up.status !== 0) return finish("failed", `プラグインを更新できませんでした（${reason(up)}）`);

    // 更新の後、記録を読み直す。最新と一致すれば成功（起動し直す場所は新しい installPath）
    let now = take(cfg, id, entryName);
    if (now === null) return finish("failed", "導入の記録を読み直せません");
    if (now.mine && now.mine.gitCommitSha === latest) return { ok: true, restartRoot: now.mine.installPath };

    // 版が同じで更新が効かなかった。入れ直す前に、更新後の記録で、選んだ導入の現在の installPath を他の導入が共有しているかを数える
    // 共有していれば入れ直さず、共有している導入の一覧つきで手動の手順を示す
    const shared = now.mine && typeof now.mine.installPath === "string" ? now.mine.installPath : null;
    const sharers = shared === null ? [] : now.all.filter((e) => typeof e.installPath === "string" && real(e.installPath) === real(shared) && !sameId(e, id));
    if (sharers.length > 0) {
      return finish("not-effective", "版が同じで更新が効きませんでした。同じ版のキャッシュを他の導入も使っているため、入れ直しません", [
        `手動の手順: 次の導入も同じ版のキャッシュを使っています（${sharers.map(describe).join("、")}）。各導入の実行場所で ${claudeCmd} plugin update ${key} --scope <scope> を実行するか、入れ直しを判断してください`,
      ]);
    }

    // 入れ直し: uninstall → install（同じ scope・同じ実行場所）
    started = true;
    const un = await cli(["plugin", "uninstall", key, ...scopeArgs]);
    if (broke(un)) return finish("failed", "入れ直し（uninstall）が期限を過ぎました", [], true);
    if (un.status !== 0) return finish("failed", `入れ直し（uninstall）に失敗しました（${reason(un)}）`);
    const ins = await cli(["plugin", "install", key, ...scopeArgs]);
    if (broke(ins)) return finish("failed", "入れ直し（install）が期限を過ぎました", [], true);
    if (ins.status !== 0) return finish("failed", `入れ直し（install）に失敗しました（${reason(ins)}）`);

    now = take(cfg, id, entryName);
    if (now === null) return finish("failed", "導入の記録を読み直せません");
    if (now.mine && now.mine.gitCommitSha === latest) return { ok: true, restartRoot: now.mine.installPath };
    return finish("not-effective", "入れ直しても、導入の版が最新になりませんでした");
  }

  return { id: "claude-plugin", matches: (root) => matches(root), check, update, afterUpdateNotice: "フック・スキルの定義の反映には Claude の再起動が必要です。" };
}

/** 既定の戦略（実際の runBounded・実行元は process.cwd()）。 */
export const claudePluginStrategy = makeClaudePluginStrategy();
