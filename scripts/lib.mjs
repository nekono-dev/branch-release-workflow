// 共通処理: 宣言ファイルの読み込み・検証、ブランチ判定、workflow の走査。
// 外部依存なし（Node 標準ライブラリのみ）。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_REL = ".branch-release-workflow.json";
// 旧パス。認識しない（brw-core-slim 5.6・U2）。旧パスだけの宣言は legacyOnlyDeclaration で検出して書き込みを止める
export const LEGACY_CONFIG_REL = ".claude/branch-release-workflow.json";
// 宣言は新しいパスだけを読む
export const configRel = () => CONFIG_REL;
// 旧パスだけの宣言がある（新しいパスが無く、旧パスがある）。真のとき Git・GitHub の書き込みを止める（要件 5.6）
export const legacyOnlyDeclaration = (root) => !existsSync(join(root, CONFIG_REL)) && existsSync(join(root, LEGACY_CONFIG_REL));
// 旧パスだけのときの案内（結論・補足・次に実行する 1 件。render と brw check が共通で使う）
export const LEGACY_CONCLUSION = `旧パス ${LEGACY_CONFIG_REL} の宣言だけがあるため、Git・GitHub の書き込みを止めます`;
export const LEGACY_REASON = "旧パスの宣言は認識しません。新しいパスへ移して commit すると、書き込みが使えるようになります（内容は変えずに移すだけです）";
export const LEGACY_MOVE_COMMAND = `git mv ${LEGACY_CONFIG_REL} ${CONFIG_REL}`;
export const SETTINGS_REL = ".claude/settings.json";
export const PLUGIN_NAME = "branch-release-workflow";

export function git(cwd, ...args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function repoRoot(cwd) {
  return git(cwd, "rev-parse", "--show-toplevel");
}

// リポジトリの .claude/settings.json がこのプラグインを有効にしているか。有効にしていれば導入済みのリポジトリとみなす
export function enabledInRepo(root) {
  const path = join(root, SETTINGS_REL);
  if (!existsSync(path)) return false;
  try {
    const plugins = JSON.parse(readFileSync(path, "utf8")).enabledPlugins ?? {};
    return Object.entries(plugins).some(([id, on]) => on && id.split("@")[0] === PLUGIN_NAME);
  } catch {
    return false;
  }
}

// 宣言ファイルが現在の commit に含まれているか。含まれていなければ、CI やほかの clone からは宣言が見えない
export const configCommitted = (root) => git(root, "cat-file", "-e", `HEAD:${configRel(root)}`) !== null;

// 宣言ファイルが現在の commit と同じ内容か（登録済みで、作業ツリーで書き換えていない）。
// 確認を省く判断は、登録された宣言だけに基づかせる（作業中に書き換えた宣言で自分に許可を与えないため）
export const configMatchesHead = (root) => configCommitted(root) && git(root, "diff", "--quiet", "HEAD", "--", configRel(root)) !== null;

// glob（* は "/" を除く任意文字列、** は "/" を含む任意文字列）を正規表現へ変換する
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export const matchesAny = (globs, branch) => globs.some((g) => globToRegExp(g).test(branch));

// 認識する宣言の項目（要件 5.3）。これ以外の項目（削除された機能の項目・旧い形）は黙って無視する（判定・既定値・案内に使わない）
export const RECOGNIZED_KEYS = ["workBranches", "protectedBranches", "baseBranch", "baseBranches", "namePattern", "maxNameLength", "autoApprove", "afterPublish", "pullRequest"];
// 認識する下位の項目（入れ子の項目）。これ以外の下位キーも黙って無視する
const AUTO_APPROVE_KEYS = ["push", "pullRequest", "commit"];
const AFTER_PUBLISH_KEYS = ["cleanup"];
const PULL_REQUEST_KEYS = ["language"];
const isPlainObject = (o) => typeof o === "object" && o !== null && !Array.isArray(o);
// オブジェクトから、指定したキーだけを取り出す（存在するものだけ）
const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// 宣言ファイルを読み込む。無ければ { config: null }、不正なら { error } を返す。
// error は 1 行（理由が複数あるときは「、」で連ねる）
export function loadConfig(root) {
  const rel = configRel(root);
  const path = join(root, rel);
  if (!existsSync(path)) return { config: null, path };
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { error: `${rel} の JSON が不正です: ${e.message}`, path };
  }
  const errors = validateConfig(raw);
  if (errors.length) return { error: `${rel} が不正です: ${errors.join("、")}`, path };
  return { config: normalizeConfig(raw), path };
}

export const PR_LANGUAGES = ["ja", "en"];

export function validateConfig(c) {
  const errs = [];
  const strArr = (k) => {
    if (!Array.isArray(c[k]) || c[k].some((s) => typeof s !== "string" || !s)) errs.push(`${k} は文字列の配列にしてください`);
  };
  if (typeof c !== "object" || c === null || Array.isArray(c)) return ["ルートはオブジェクトにしてください"];
  strArr("workBranches");
  strArr("protectedBranches");
  if (Array.isArray(c.workBranches) && c.workBranches.length === 0) errs.push("workBranches は1つ以上必要です");
  if (c.baseBranch !== undefined && typeof c.baseBranch !== "string") errs.push("baseBranch は文字列にしてください");
  // 恒常的な分岐元の固定名（パターンは書けない）
  if (c.baseBranches !== undefined && (!Array.isArray(c.baseBranches) || c.baseBranches.some((s) => typeof s !== "string" || !s || /[*?[\]]/.test(s))))
    errs.push("baseBranches は固定のブランチ名（パターン不可）の文字列の配列にしてください");
  if (c.namePattern !== undefined) {
    try {
      new RegExp(c.namePattern);
    } catch {
      errs.push("namePattern が正規表現として不正です");
    }
  }
  // 命名の上限文字数は 1 以上の整数（既存の上限は無い。使用箇所は命名の検査と表示だけ）
  if (c.maxNameLength !== undefined && (!Number.isInteger(c.maxNameLength) || c.maxNameLength < 1)) errs.push("maxNameLength は 1 以上の整数にしてください");
  // 認識しない項目（下位も含む）は不正にせず、判定に使わない（要件 5.2）
  if (c.autoApprove !== undefined) {
    const a = c.autoApprove;
    if (typeof a !== "object" || a === null || Array.isArray(a)) errs.push("autoApprove はオブジェクトにしてください（push・pullRequest・commit）");
    else for (const [k, v] of Object.entries(a)) {
      if (!AUTO_APPROVE_KEYS.includes(k)) continue;
      if (typeof v !== "boolean") errs.push(`autoApprove.${k} は true / false にしてください`);
    }
  }
  // PR 作成後の片付け（brw-pr-handoff）。省略は有効、false の明示だけが無効
  if (c.afterPublish !== undefined) {
    const a = c.afterPublish;
    if (typeof a !== "object" || a === null || Array.isArray(a)) errs.push("afterPublish はオブジェクトにしてください（cleanup）");
    else for (const [k, v] of Object.entries(a)) {
      if (!AFTER_PUBLISH_KEYS.includes(k)) continue;
      if (typeof v !== "boolean") errs.push("afterPublish.cleanup は true / false にしてください");
    }
  }
  // PR 本文の言語。省略は日本語
  if (c.pullRequest !== undefined) {
    const a = c.pullRequest;
    if (typeof a !== "object" || a === null || Array.isArray(a)) errs.push("pullRequest はオブジェクトにしてください（language）");
    else for (const [k, v] of Object.entries(a)) {
      if (!PULL_REQUEST_KEYS.includes(k)) continue;
      if (!PR_LANGUAGES.includes(v)) errs.push(`pullRequest.language は ${PR_LANGUAGES.join(" / ")} のいずれかにしてください`);
    }
  }
  return errs;
}

export function normalizeConfig(c) {
  // 認識する項目だけを取り出す。認識しない項目は展開（...kept）の前に除き、結果にも判定にも残さない
  const kept = Object.fromEntries(RECOGNIZED_KEYS.filter((k) => k in c).map((k) => [k, c[k]]));
  // 確認省略は認識する下位キー（push・pullRequest・commit）だけを残す。未知の下位キーは結果から落とす（6.1）
  if (isPlainObject(kept.autoApprove)) kept.autoApprove = pickKeys(kept.autoApprove, AUTO_APPROVE_KEYS);
  // 片付けは省略時に有効（false の明示だけが無効）、PR 本文の言語は省略時に日本語
  const afterPublish = { cleanup: c.afterPublish?.cleanup !== false };
  const pullRequest = { language: c.pullRequest?.language ?? "ja" };
  const n = { baseBranch: "develop", maxNameLength: 54, ...kept, afterPublish, pullRequest };
  // 恒常的な分岐元は baseBranch と固定名の baseBranches だけ（一時的な brwBase は含めない）
  return { ...n, permanentBases: [...new Set([n.baseBranch, ...(c.baseBranches ?? [])])] };
}

// 登録済みの宣言で、項目ごとの確認省略の既定値を決める。未指定は有効、明示的な false は維持する。
// 未登録・編集中の宣言（registered が偽）は確認を省略しない
export const autoApproveOf = (config, registered) => {
  const a = config.autoApprove ?? {};
  return { push: registered === true && a.push !== false, pullRequest: registered === true && a.pullRequest !== false, commit: registered === true && a.commit !== false };
};

// 作業ブランチの切り出し元。create が記録した brwBase を優先し、無ければ宣言の baseBranch（公開と片付けで共用）
export const branchBase = (cwd, config, branch) => git(cwd, "config", `branch.${branch}.brwBase`) || config.baseBranch;

// 'refs/heads/' を除いた短いブランチ名にする
export const shortRef = (r) => r.replace(/^refs\/heads\//, "").replace(/^\+/, "");

export function currentBranch(cwd) {
  const b = git(cwd, "branch", "--show-current");
  return b || null; // detached HEAD は null
}

// ブランチの判定。戻り値: { decision: "allow"|"deny"|"ask", reason }
export function judgeBranch(config, branch) {
  if (!branch) return { decision: "ask", reason: "ブランチを特定できません（detached HEAD など）。" };
  if (matchesAny(config.protectedBranches ?? [], branch))
    return { decision: "deny", reason: `'${branch}' は保護ブランチです。作業ブランチ（${config.workBranches.join(", ")}）で作業してください。` };
  if (matchesAny(config.workBranches, branch)) return { decision: "allow", reason: `'${branch}' は作業ブランチです。` };
  return { decision: "deny", reason: `'${branch}' は宣言（workBranches: ${config.workBranches.join(", ")}）に無いブランチです。作業ブランチへ切り替えてください。` };
}

// ブランチの分類。戻り値: "protected" | "base" | "development" | "undeclared"
// 保護対象を最優先し、次に恒常的な分岐元。開発ブランチは workBranches に一致し命名規則を満たすものだけ
export function classifyBranch(config, branch) {
  if (!branch) return "undeclared";
  if (matchesAny(config.protectedBranches ?? [], branch)) return "protected";
  if ((config.permanentBases ?? [config.baseBranch]).includes(branch)) return "base";
  if (matchesAny(config.workBranches, branch) && !checkName(config, branch)) return "development";
  return "undeclared";
}

// ブランチ名 → alias（DNS ラベルになるため "/" を "-" に置き換える）
export const aliasOf = (branch) => branch.replace(/\//g, "-");

// worktree の一覧（git worktree list --porcelain）。先頭が本体の作業ツリー。戻り値: { path, branch|null }[]
export function worktrees(cwd) {
  const out = [];
  for (const block of (git(cwd, "worktree", "list", "--porcelain") ?? "").split(/\n\n+/)) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (path) out.push({ path, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null });
  }
  return out;
}

// 作業ブランチ名（dev/XXXX の XXXX 部分）が命名規則に合うか
export function checkName(config, branch) {
  if (config.namePattern && !new RegExp(config.namePattern).test(branch)) return `'${branch}' は namePattern（${config.namePattern}）に合いません。`;
  if (branch.length > config.maxNameLength) return `'${branch}' は ${config.maxNameLength} 文字を超えています（${branch.length}文字）。`;
  return null;
}

// ---- workflow 走査 -------------------------------------------------------

/** 資格情報らしい値（URL の資格情報・GitHub トークン様の値）だけを伏せる。空白や長さは変えない。 */
export function redactSecrets(text) {
  return String(text ?? "")
    .replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@]+@/g, "$1***@")
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, "***");
}

/** 理由や応答に出す文字列。資格情報らしい値を伏せ、空白を詰めて長さを制限する。 */
export function sanitize(text) {
  return redactSecrets(text).replace(/\s+/g, " ").trim().slice(0, 500);
}

// on.push.branches を簡易的に取り出す（flow / block 形式に対応。YAML 完全対応ではない）
export function parsePushBranches(text) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, "").replace(/^#.*$/, ""));
  const indentOf = (l) => l.match(/^ */)[0].length;
  const unq = (s) => s.trim().replace(/^["']|["']$/g, "");
  const flow = (s) => s.replace(/^\[|\]$/g, "").split(",").map(unq).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^(on|"on"|'on'):\s*(.*)$/.test(lines[i])) continue;
    const inline = lines[i].replace(/^[^:]+:\s*/, "").trim();
    if (inline.startsWith("[") || /^\w+$/.test(inline)) {
      if (inline === "push" || inline.replace(/[\[\]\s]/g, "").split(",").includes("push")) out.push({ any: true });
      return out;
    }
    // on: 配下の push: を探す
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === "") continue;
      if (indentOf(lines[j]) === 0) break;
      const m = lines[j].match(/^(\s+)push:\s*(.*)$/);
      if (!m) continue;
      const pushIndent = m[1].length;
      let hasTags = false;
      for (let k = j + 1; k < lines.length && (lines[k].trim() === "" || indentOf(lines[k]) > pushIndent); k++)
        if (/^\s+tags(-ignore)?:/.test(lines[k])) hasTags = true;
      for (let k = j + 1; k < lines.length; k++) {
        if (lines[k].trim() === "") continue;
        if (indentOf(lines[k]) <= pushIndent) break;
        const bm = lines[k].match(/^\s+branches:\s*(.*)$/);
        if (!bm) continue;
        const bIndent = indentOf(lines[k]);
        out.length = 0;
        if (bm[1].trim().startsWith("[")) out.push(...flow(bm[1]).map((b) => ({ glob: b })));
        else
          for (let n = k + 1; n < lines.length; n++) {
            if (lines[n].trim() === "") continue;
            const lm = lines[n].match(/^(\s+)-\s*(.+)$/);
            if (!lm || lm[1].length < bIndent) break;
            out.push({ glob: unq(lm[2]) });
          }
        return out;
      }
      if (hasTags) return out; // tags のみの指定はブランチ push ではない
      out.push({ any: true });
      return out; // branches 指定なし = 全ブランチ
    }
    return out;
  }
  return out;
}

export function scanWorkflows(root) {
  const dir = join(root, ".github/workflows");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => {
      const text = readFileSync(join(dir, f), "utf8");
      return { file: `.github/workflows/${f}`, text, push: parsePushBranches(text) };
    });
}

// 宣言の workBranches / protectedBranches に含まれないのに push で CI が走るブランチ指定を返す
export function undeclaredCiBranches(config, workflows) {
  const declared = [...config.workBranches, ...(config.protectedBranches ?? [])];
  const findings = [];
  for (const w of workflows)
    for (const p of w.push) {
      if (p.any) findings.push({ file: w.file, glob: "(全ブランチ)" });
      else if (!declared.includes(p.glob) && !declared.some((d) => globToRegExp(p.glob).test(d.replace(/\*+/g, "x"))))
        findings.push({ file: w.file, glob: p.glob });
    }
  return findings;
}
