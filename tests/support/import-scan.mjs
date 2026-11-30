// 汎用部品（scripts/fresh-start/）の import を機械的に検査する走査（試験の支援。scripts/ には置かない）。
// コメントと文字列・正規表現を読み分けて、静的 import・export from・副作用 import・動的 import()・require() を抽出する。
// テンプレートリテラルの `${…}` の中身は、通常のコードとして同じ走査にかける（式の中の import・require も検出する）。
// 許可する指定: "node:" で始まるもの、または "./" で始まり ".." セグメントを含まず、解決先が rootDir の内側にある既存のファイル。
// 文字列リテラルでない動的指定（テンプレートの式・変数・連結）は、どれも違反として扱う。
import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

const REGEX_PRECEDERS = "(,=:[!&|?{};+-*%<>~^";
const REGEX_KEYWORDS = ["return", "typeof", "case", "do", "else", "in", "of", "yield", "await"];

/** 位置（0 始まり）から行番号（1 始まり）を求める関数を作る。 */
function makeLineOf(src) {
  const starts = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") starts.push(k + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** 直前のトークンから、ここで / が正規表現の始まりかを決める（割り算との区別）。 */
function regexAllowed(toks) {
  const last = toks[toks.length - 1];
  if (!last) return true;
  if (last.t === "punct") return REGEX_PRECEDERS.includes(last.v);
  if (last.t === "id") return REGEX_KEYWORDS.includes(last.v);
  return false;
}

/** 引用符の文字列（' または "）を読む。戻り値: 中身の値と、閉じ引用符の次の位置。 */
function readQuoted(src, start) {
  const q = src[start];
  const n = src.length;
  let j = start + 1;
  let value = "";
  while (j < n && src[j] !== q) {
    if (src[j] === "\\") { value += src[j + 1] ?? ""; j += 2; continue; }
    value += src[j];
    j++;
  }
  return { value, end: j + 1 };
}

/**
 * テンプレートリテラル（` で始まる）を読む。`${` の中は、通常のコードとして scan に渡す（再帰）。
 * 式を含まないテンプレートは 1 つの文字列トークン、式を含むものは tmpl（開始）・式のトークン・tmpl-end（終わり）にする。
 * 戻り値: 閉じ ` の次の位置。
 */
function scanTemplate(src, start, toks, lineOf) {
  const n = src.length;
  let j = start + 1;
  let lit = "";
  let dyn = false;
  while (j < n && src[j] !== "`") {
    if (src[j] === "\\") { lit += src[j + 1] ?? ""; j += 2; continue; }
    if (src[j] === "$" && src[j + 1] === "{") {
      if (!dyn) {
        dyn = true;
        toks.push({ t: "tmpl", v: "", line: lineOf(start) });
      }
      j = scan(src, j + 2, toks, lineOf, true);
      continue;
    }
    lit += src[j];
    j++;
  }
  if (dyn) toks.push({ t: "tmpl-end", v: "", line: lineOf(start) });
  else toks.push({ t: "str", v: lit, line: lineOf(start) });
  return j + 1;
}

/**
 * src の start から走査してトークンを toks に積む。inExpr が真のとき（テンプレートの `${` の中）は、
 * 対応しない } で止まり、その次の位置を返す。それ以外は末尾まで読んで末尾の位置を返す。
 */
function scan(src, start, toks, lineOf, inExpr) {
  const n = src.length;
  let i = start;
  let depth = 0;
  const push = (t, pos) => toks.push({ ...t, line: lineOf(pos) });
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      i = e === -1 ? n : e + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const { value, end } = readQuoted(src, i);
      push({ t: "str", v: value }, i);
      i = end;
      continue;
    }
    if (c === "`") {
      i = scanTemplate(src, i, toks, lineOf);
      continue;
    }
    if (c === "/" && regexAllowed(toks)) {
      let j = i + 1;
      let cls = false;
      while (j < n) {
        const d = src[j];
        if (d === "\\") { j += 2; continue; }
        if (d === "\n") break;
        if (d === "[") cls = true;
        else if (d === "]") cls = false;
        else if (d === "/" && !cls) break;
        j++;
      }
      push({ t: "regex", v: "" }, i);
      i = j + 1;
      while (i < n && /[A-Za-z]/.test(src[i])) i++;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      push({ t: "id", v: src.slice(i, j) }, i);
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < n && /[0-9A-Za-z_.]/.test(src[j])) j++;
      push({ t: "num", v: src.slice(i, j) }, i);
      i = j;
      continue;
    }
    if (inExpr && c === "{") { depth++; push({ t: "punct", v: c }, i); i++; continue; }
    if (inExpr && c === "}") {
      if (depth === 0) return i + 1;
      depth--;
      push({ t: "punct", v: c }, i);
      i++;
      continue;
    }
    push({ t: "punct", v: c }, i);
    i++;
  }
  return i;
}

/** ソースをトークン列にする（コメントは捨て、文字列・テンプレート・正規表現は 1 トークンにまとめ、テンプレートの式は通常のトークンとして含める）。 */
export function tokenize(src) {
  const toks = [];
  scan(src, 0, toks, makeLineOf(src), false);
  return toks;
}

/** 指定（import・export・require・動的 import の引数）を抽出する。文字列リテラルでない指定は nonLiteral として返す。 */
export function extractSpecs(src) {
  const toks = tokenize(src);
  const out = [];
  const isPunct = (t, v) => t && t.t === "punct" && t.v === v;
  const isId = (t, v) => t && t.t === "id" && t.v === v;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t !== "id") continue;
    // プロパティとしての名前（x.import・x.require）は対象外
    if (isPunct(toks[k - 1], ".")) continue;
    if (t.v === "import" || t.v === "require") {
      const nx = toks[k + 1];
      if (isPunct(nx, "(")) {
        const arg = toks[k + 2];
        const close = toks[k + 3];
        if (arg && arg.t === "str" && isPunct(close, ")")) out.push({ spec: arg.v, line: t.line, kind: t.v });
        else out.push({ spec: null, line: t.line, kind: t.v, nonLiteral: true });
        continue;
      }
      if (t.v === "import" && isPunct(nx, ".")) continue; // import.meta
      if (t.v === "import") {
        if (nx && nx.t === "str") { out.push({ spec: nx.v, line: t.line, kind: "import" }); continue; } // 副作用 import
        for (let m = k + 1; m < toks.length; m++) {
          if (isPunct(toks[m], ";")) break;
          if (isId(toks[m], "from")) {
            const s = toks[m + 1];
            if (s && s.t === "str") out.push({ spec: s.v, line: t.line, kind: "import" });
            else out.push({ spec: null, line: t.line, kind: "import", nonLiteral: true });
            break;
          }
        }
      }
      continue;
    }
    if (t.v === "export") {
      for (let m = k + 1; m < toks.length; m++) {
        if (isPunct(toks[m], ";")) break;
        if (isId(toks[m], "from")) {
          const s = toks[m + 1];
          if (s && s.t === "str") out.push({ spec: s.v, line: t.line, kind: "export" });
          else out.push({ spec: null, line: t.line, kind: "export", nonLiteral: true });
          break;
        }
      }
    }
  }
  return out;
}

/** 1 つの指定が許されるか（node: か、rootDir の内側の既存の ./ のファイル）。 */
export function specAllowed(spec, filePath, rootDir) {
  if (typeof spec !== "string") return false;
  if (spec.startsWith("node:")) return true;
  if (!spec.startsWith("./")) return false;
  if (spec.split("/").includes("..")) return false;
  const target = resolve(dirname(filePath), spec);
  const rel = relative(resolve(rootDir), target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  return existsSync(target) && statSync(target).isFile();
}

/**
 * 1 つのソースの違反を返す（純粋な判定。違反が無ければ空配列）。
 * 違反: 許されない指定、文字列リテラルでない動的指定（import()・require() の引数が式・変数）。
 */
export function findImportViolations(source, filePath, rootDir) {
  const out = [];
  for (const e of extractSpecs(source)) {
    const where = `${filePath}:${e.line}`;
    if (e.nonLiteral) {
      out.push(`${where}: ${e.kind} の指定が文字列リテラルでない（動的な指定）`);
      continue;
    }
    if (!specAllowed(e.spec, filePath, rootDir)) {
      out.push(`${where}: 許されない指定 ${JSON.stringify(e.spec)}（${e.kind}）`);
    }
  }
  return out;
}
