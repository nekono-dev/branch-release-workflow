import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const REQUIRED_FILES = [
  "SKILL.md",
  "README.md",
  ".claude-plugin/plugin.json",
  ".claude-plugin/marketplace.json",
];

function failure(code, file, line, detail) {
  return { code, file, line, detail };
}

function isTableDelimiter(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
}

function isTableRow(line) {
  return line.includes("|") && line.trim() !== "";
}

/** Parse Markdown while retaining source line numbers for later rule checks. */
export function parseMarkdown(source, lineOffset = 0) {
  const lines = String(source).split(/\r?\n/);
  const fenced = new Set();
  const code = [];
  let fence = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      fenced.add(index);
      code.push({ line: index + 1 + lineOffset, text: line });
      const closingFence = line.match(/^\s{0,3}(`{3,}|~{3,})[ \t]*$/);
      if (closingFence && closingFence[1][0] === fence.char && closingFence[1].length >= fence.length) {
        fence = null;
      }
    } else if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      fenced.add(index);
      code.push({ line: index + 1 + lineOffset, text: line });
    }
  }

  const tableRows = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    if (fenced.has(index)) continue;
    if (!isTableDelimiter(lines[index])) continue;
    tableRows.add(index);
    for (let cursor = index - 1; cursor >= 0 && !fenced.has(cursor) && isTableRow(lines[cursor]); cursor -= 1) {
      tableRows.add(cursor);
    }
    for (let cursor = index + 1; cursor < lines.length && !fenced.has(cursor) && isTableRow(lines[cursor]); cursor += 1) {
      tableRows.add(cursor);
    }
  }

  const prose = [];
  const tables = [];
  const links = [];
  const ids = [];
  const linkPattern = /\]\(\s*(?:<([^>]+)>|([^\s)]+))/g;
  for (let index = 0; index < lines.length; index += 1) {
    if (fenced.has(index)) continue;
    const entry = { line: index + 1 + lineOffset, text: lines[index] };
    if (tableRows.has(index)) tables.push(entry);
    else prose.push(entry);
    for (const match of entry.text.matchAll(linkPattern)) {
      links.push({ target: match[1] ?? match[2], line: entry.line });
    }
    for (const match of entry.text.matchAll(/<a\s+id\s*=\s*(["'])(.*?)\1\s*>\s*<\/a\s*>/gi)) {
      ids.push({ id: match[2], line: entry.line });
    }
  }

  return { prose, tables, code, links, ids };
}

function readDocument(root, relativePath, failures, { descriptionOnly = false } = {}) {
  const fullPath = path.join(root, relativePath);
  let source;
  try {
    source = readFileSync(fullPath, "utf8");
  } catch (error) {
    failures.push(failure("file-missing", relativePath, null, `Unable to read file: ${error.message}`));
    return null;
  }

  let descriptions = null;
  if (descriptionOnly) {
    try {
      const data = JSON.parse(source);
      descriptions = [];
      const visit = (value) => {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
          if (key === "description" && typeof child === "string") descriptions.push(child);
          else visit(child);
        }
      };
      visit(data);
      if (descriptions.length === 0) {
        failures.push(failure("file-missing", relativePath, null, "JSON document has no string description"));
        return null;
      }
    } catch (error) {
      failures.push(failure("file-missing", relativePath, null, `Unable to read description: ${error.message}`));
      return null;
    }
  }

  if (!descriptionOnly) return { file: relativePath, text: source, ...parseMarkdown(source) };

  const descriptionLines = [];
  for (const match of source.matchAll(/["']description["']\s*:/g)) {
    const line = source.slice(0, match.index).split(/\r?\n/).length;
    descriptionLines.push(line);
  }
  const parsed = descriptions.map((text, index) => parseMarkdown(text, (descriptionLines[index] ?? 1) - 1));
  return {
    file: relativePath,
    text: descriptions.join("\n"),
    prose: parsed.flatMap((item) => item.prose),
    tables: parsed.flatMap((item) => item.tables),
    code: parsed.flatMap((item) => item.code),
    links: parsed.flatMap((item) => item.links),
    ids: parsed.flatMap((item) => item.ids),
  };
}

/** Collect the current documentation corpus without evaluating documentation rules. */
export function collectDocs(root) {
  const failures = [];
  const files = [...REQUIRED_FILES];
  try {
    files.push(...readdirSync(path.join(root, "references"), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => path.posix.join("references", entry.name)));
  } catch (error) {
    failures.push(failure("file-missing", "references/", null, `Unable to list reference documents: ${error.message}`));
  }

  try {
    files.push(...readdirSync(path.join(root, ".claude-plugin"), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => path.posix.join(".claude-plugin", entry.name))
      .filter((file) => !REQUIRED_FILES.includes(file)));
  } catch (error) {
    failures.push(failure("file-missing", ".claude-plugin/", null, `Unable to list plugin descriptions: ${error.message}`));
  }

  const docs = [];
  for (const file of [...new Set(files)].sort()) {
    const doc = readDocument(root, file, failures, { descriptionOnly: file.startsWith(".claude-plugin/") });
    if (doc) docs.push(doc);
  }
  return { docs, failures };
}

function checkDuplicateIds(docs, failures) {
  const seen = new Map();
  for (const doc of docs) {
    for (const anchor of doc.ids) {
      const first = seen.get(anchor.id);
      if (first) {
        failures.push(failure(
          "rule-id-duplicate",
          doc.file,
          anchor.line,
          `Anchor "${anchor.id}" also appears in ${first.file}:${first.line}`,
        ));
      } else {
        seen.set(anchor.id, { file: doc.file, line: anchor.line });
      }
    }
  }
}

function checkLinks(root, docs, failures) {
  const anchorsByFile = new Map(docs.map((doc) => {
    const anchors = new Set(doc.ids.map(({ id }) => id));
    const headingCounts = new Map();
    for (const { text } of doc.prose) {
      const heading = text.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
      if (!heading) continue;
      const base = heading[1]
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/<[^>]*>/g, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, "")
        .trim()
        .replace(/\s+/g, "-");
      if (!base) continue;
      const count = headingCounts.get(base) ?? 0;
      headingCounts.set(base, count + 1);
      anchors.add(count === 0 ? base : `${base}-${count}`);
    }
    return [doc.file, anchors];
  }));
  for (const doc of docs) {
    for (const link of doc.links) {
      const target = link.target.trim();
      if (!target || /^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith("//")) continue;

      const hashAt = target.indexOf("#");
      const beforeFragment = hashAt < 0 ? target : target.slice(0, hashAt);
      const queryAt = beforeFragment.indexOf("?");
      const rawPath = queryAt < 0 ? beforeFragment : beforeFragment.slice(0, queryAt);
      const rawAnchor = hashAt < 0 ? "" : target.slice(hashAt + 1).split("?", 1)[0];
      let targetPath;
      let anchor;
      try {
        targetPath = decodeURIComponent(rawPath);
        anchor = decodeURIComponent(rawAnchor);
      } catch {
        failures.push(failure("rule-link-broken", doc.file, link.line, `Invalid local link: ${target}`));
        continue;
      }
      const resolvedPath = path.resolve(root, path.dirname(doc.file), targetPath || path.basename(doc.file));
      const relativeTarget = path.relative(root, resolvedPath);
      let exists = relativeTarget !== ".." && !relativeTarget.startsWith(`..${path.sep}`);
      try {
        if (exists) statSync(resolvedPath);
      } catch {
        exists = false;
      }
      if (!exists) {
        failures.push(failure("rule-link-broken", doc.file, link.line, `Missing local target: ${target}`));
        continue;
      }

      const markdownTarget = !targetPath || /\.md$/i.test(targetPath);
      if (anchor && markdownTarget) {
        const anchorFile = targetPath ? path.posix.normalize(path.posix.join(path.posix.dirname(doc.file), targetPath)) : doc.file;
        if (!anchorsByFile.get(anchorFile)?.has(anchor)) {
          failures.push(failure("rule-link-broken", doc.file, link.line, `Missing anchor "${anchor}" in ${anchorFile}`));
        }
      }
    }
  }
}

const INSTALL_PAIR = new Set(["references/install-claude.md", "references/install-codex.md"]);

function isInstallPair(left, right) {
  return left !== right && INSTALL_PAIR.has(left) && INSTALL_PAIR.has(right);
}

function normalizedWords(text) {
  const prose = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`[^`]*`/g, " ");
  return (prose.toLowerCase().match(/[a-z]+(?:['’][a-z]+)*/g) ?? []);
}

function checkDuplicateText(docs, failures) {
  const occurrences = new Map();
  for (const doc of docs) {
    let run = [];
    let previousLine = null;
    const filePhrases = new Map();
    const flush = () => {
      for (let index = 0; index + 12 <= run.length; index += 1) {
        const window = run.slice(index, index + 12);
        const phrase = window.map(({ word }) => word).join(" ");
        if (!filePhrases.has(phrase)) filePhrases.set(phrase, window[0].line);
      }
      run = [];
      previousLine = null;
    };

    for (const entry of doc.prose) {
      if (!entry.text.trim() || (previousLine !== null && entry.line !== previousLine + 1)) flush();
      if (!entry.text.trim()) continue;
      const words = normalizedWords(entry.text);
      if (words.length === 0) {
        flush();
        continue;
      }
      run.push(...words.map((word) => ({ word, line: entry.line })));
      previousLine = entry.line;
    }
    flush();
    for (const [phrase, line] of filePhrases) {
      const entries = occurrences.get(phrase) ?? [];
      const prior = entries.find((entry) => !isInstallPair(entry.file, doc.file));
      if (prior) {
        failures.push(failure("text-duplicate", doc.file, line, `12-word phrase also appears in ${prior.file}:${prior.line}: "${phrase}"`));
      }
      entries.push({ file: doc.file, line });
      occurrences.set(phrase, entries);
    }
  }
}

const REMOVED_TERMS = [
  "brw url", "gen-workflow", "render-wrangler", "wrangler-config", "brw cleanup",
  "brw hook", "brw merge", "brw pr-template", "brw publish", "brw pause", "work plan",
  "--branch-only", "--merged", "--migrate", "--keep-confirm", "--ruleset",
  "BRW_SETUP_GH_TOKEN", "BRW_WORK_GH_TOKEN", "brw-pr-squash",
  ".claude/branch-release-workflow.json", ".claude/worktrees", "preview", "deploy",
  "cloudflare", "wrangler", "providers", "ruleset",
];

const VALID_COMMANDS = new Set([
  "create", "resume", "work", "pr", "finish", "pr-merge", "check", "setup", "guard",
]);
const VALID_WORK_COMMANDS = new Set(["start", "list", "resume", "restrict", "pause", "ready"]);
const ENTRY_TERMS = ["plugin", "--skills-dir", "/hooks", "EnterWorktree", "claude plugin"];
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

function wordPattern(term) {
  const body = term.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, "iu");
}

function lineNumberAt(text, index) {
  return text.slice(0, index).split(/\r?\n/).length;
}

function checkLanguageRule(docs, failures) {
  const skill = docs.find((doc) => doc.file === "SKILL.md");
  if (!skill) return;
  const lines = skill.text.split(/\r?\n/);
  const anchor = skill.ids.find(({ id }) => id === "language");
  let headingLine = anchor ? lines.findIndex((line, index) => index + 1 >= anchor.line && /^\s{0,3}#{1,6}\s+/.test(line)) : -1;
  const heading = headingLine >= 0 ? lines[headingLine].match(/^\s{0,3}(#{1,6})\s+/) : null;
  let sectionEnd = -1;
  if (heading) {
    sectionEnd = lines.length;
    for (let index = headingLine + 1; index < lines.length; index += 1) {
      const next = lines[index].match(/^\s{0,3}(#{1,6})\s+/);
      if (next && next[1].length <= heading[1].length) { sectionEnd = index; break; }
    }
  }

  for (const doc of docs) {
    for (const match of doc.text.matchAll(/\bJapanese\b/gi)) {
      const line = lineNumberAt(doc.text, match.index);
      if (doc.file !== "SKILL.md" || headingLine < 0 || line - 1 < headingLine || line - 1 >= sectionEnd) {
        failures.push(failure("language-rule-repeated", doc.file, line, 'Language rule mentioning "Japanese" must stay in the anchored language section of SKILL.md'));
      }
    }
  }
}

function commandOccurrences(doc) {
  const occurrences = [];
  const seen = new Set();
  const add = (line, value) => {
    const commandPattern = /(?:^|\s|[$>])brw\s+([a-z][a-z0-9-]*)\b/gi;
    for (const match of value.matchAll(commandPattern)) {
      const command = match[1].toLowerCase();
      const tail = value.slice(match.index + match[0].length).trim();
      const next = tail.match(/^([a-z][a-z0-9-]*)\b/i)?.[1]?.toLowerCase() ?? "";
      const key = `${line}:${command}:${next}`;
      if (seen.has(key)) continue;
      seen.add(key);
      occurrences.push({ line, command, tail });
    }
  };
  const contexts = [...doc.prose, ...doc.tables, ...doc.code];
  const renderedLines = new Set([...doc.tables, ...doc.code].map(({ line }) => line));
  for (const { line, text } of contexts) {
    if (renderedLines.has(line)) add(line, text);
    for (const match of text.matchAll(/`([^`]+)`/g)) add(line, match[1]);
    const bare = text.replace(/^\s*(?:(?:[-*+]\s+)|(?:\d+[.)]\s+)|(?:>\s*))+/, "").trimStart();
    if (/^(?:\$\s*)?brw\s+/i.test(bare)) add(line, bare);
  }
  return occurrences;
}

function checkUnknownCommands(docs, failures) {
  for (const doc of docs) {
    for (const occurrence of commandOccurrences(doc)) {
      if (!VALID_COMMANDS.has(occurrence.command)) {
        failures.push(failure("unknown-command", doc.file, occurrence.line, `Unknown brw subcommand "${occurrence.command}"`));
      } else if (occurrence.command === "work") {
        const next = occurrence.tail.match(/^([a-z][a-z0-9-]*)\b/i)?.[1]?.toLowerCase();
        if (next && !VALID_WORK_COMMANDS.has(next)) {
          failures.push(failure("unknown-command", doc.file, occurrence.line, `Unknown brw work subcommand "${next}"`));
        }
      }
    }
  }
}

/** Check the documentation collection and evaluate rules that depend on multiple documents. */
export function checkDocs(root) {
  const { docs, failures } = collectDocs(root);
  checkDuplicateIds(docs, failures);
  checkLinks(root, docs, failures);
  checkDuplicateText(docs, failures);
  for (const doc of docs) {
    const lines = doc.text.split(/\r?\n/);
    if (doc.file !== "references/migration.md") {
      for (const term of REMOVED_TERMS) {
        const pattern = wordPattern(term);
        lines.forEach((line, index) => {
          if (pattern.test(line)) failures.push(failure("removed-term", doc.file, index + 1, `Removed term "${term}" appears in documentation`));
        });
      }
    }
    if (doc.file === "SKILL.md" || /^references\/.*\.md$/.test(doc.file)) {
      const lineLimit = doc.file === "SKILL.md" ? 120 : 150;
      // Match wc -l: an unterminated final line is not counted.
      const lineCount = (doc.text.match(/\n/g) ?? []).length;
      const byteCount = Buffer.byteLength(doc.text, "utf8");
      const budget = [lineCount > lineLimit && `${lineCount} lines (limit ${lineLimit})`, doc.file === "SKILL.md" && byteCount > 10240 && `${byteCount} bytes (limit 10240)`].filter(Boolean);
      if (budget.length) failures.push(failure("budget-over", doc.file, null, `Document exceeds budget: ${budget.join(", ")}`));
      lines.forEach((line, index) => {
        if (JAPANESE.test(line)) failures.push(failure("japanese-in-procedure", doc.file, index + 1, "Japanese text appears in an English procedure"));
      });
      if (doc.file === "SKILL.md") {
        for (const term of ENTRY_TERMS) {
          const pattern = wordPattern(term);
          lines.forEach((line, index) => {
            if (pattern.test(line)) failures.push(failure("entry-term-in-shared", doc.file, index + 1, `Entry-specific term "${term}" appears in SKILL.md`));
          });
        }
      }
      for (const entry of doc.code) {
        if (JAPANESE.test(entry.text)) failures.push(failure("output-quoted", doc.file, entry.line, "Japanese output text appears in a code block"));
      }
    }
    checkUnknownCommands([doc], failures);
  }
  checkLanguageRule(docs, failures);
  return { ok: failures.length === 0, failures };
}
