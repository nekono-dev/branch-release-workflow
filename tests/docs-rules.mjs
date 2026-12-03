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
  const range = sectionRange(skill, "language");

  for (const doc of docs) {
    for (const match of doc.text.matchAll(/\bJapanese\b/gi)) {
      const line = lineNumberAt(doc.text, match.index);
      if (doc.file !== "SKILL.md" || !range || line < range.startLine || line >= range.endLine) {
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

const ENTRY_GUIDES = ["references/install-claude.md", "references/install-codex.md"];
const ABORT_CODES_FILE = "scripts/fresh-start/core.mjs";
const RECOVERY_FILE = "references/recovery.md";

function splitTableCells(text) {
  let row = text.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

function sectionRange(doc, anchorId) {
  const anchor = doc.ids.find(({ id }) => id === anchorId);
  if (!anchor) return null;
  const headings = doc.prose.flatMap(({ line, text }) => {
    const match = text.match(/^\s{0,3}(#{1,6})\s+/);
    return match && line >= anchor.line ? [{ line, level: match[1].length }] : [];
  });
  const start = headings[0];
  return start && { startLine: start.line, endLine: headings.find(({ line, level }) => line > start.line && level <= start.level)?.line ?? Infinity };
}

const reportStopWordMismatch = (failures, line, detail) => failures.push(failure("stop-word-mismatch", RECOVERY_FILE, line, detail));

function staticAbortCodes(source) {
  const declaration = source.match(/\b(?:export\s+)?const\s+ABORT_CODES\s*=\s*\[([\s\S]*?)\]\s*;/);
  return declaration ? [...declaration[1].matchAll(/(["'])([a-z][a-z0-9-]*)\1/g)].map((match) => match[2]) : null;
}

function checkStopWords(root, docs, failures) {
  const recovery = docs.find((doc) => doc.file === RECOVERY_FILE);
  if (!recovery) return failures.push(failure("file-missing", RECOVERY_FILE, null, "Required recovery document is missing"));

  let expected;
  try { expected = staticAbortCodes(readFileSync(path.join(root, ABORT_CODES_FILE), "utf8")); }
  catch (error) { return failures.push(failure("file-missing", ABORT_CODES_FILE, null, `Unable to read abort-code source: ${error.message}`)); }
  if (!expected) return reportStopWordMismatch(failures, null, "Could not find the static ABORT_CODES array");
  if (expected.length !== 7 || new Set(expected).size !== 7) {
    reportStopWordMismatch(failures, null, "ABORT_CODES must contain seven distinct codes");
  }
  const range = sectionRange(recovery, "stop-words");
  if (!range) return reportStopWordMismatch(failures, null, 'Missing anchored "stop-words" section');

  const documented = recovery.tables.flatMap((row) => {
    if (row.line < range.startLine || row.line >= range.endLine || isTableDelimiter(row.text)) return [];
    const match = (splitTableCells(row.text)[0] ?? "").match(/^`?([a-z][a-z0-9-]*)`?$/);
    return match ? [{ code: match[1], line: row.line }] : [];
  });
  const expectedSet = new Set(expected);
  const documentedSet = new Set(documented.map(({ code }) => code));
  const seen = new Set();
  for (const entry of documented) {
    if (seen.has(entry.code)) reportStopWordMismatch(failures, entry.line, `Duplicate stop-word code "${entry.code}"`);
    seen.add(entry.code);
    if (!expectedSet.has(entry.code)) reportStopWordMismatch(failures, entry.line, `Unknown stop-word code "${entry.code}"`);
  }
  for (const code of expectedSet) if (!documentedSet.has(code)) reportStopWordMismatch(failures, null, `Missing stop-word code "${code}"`);
}

function checkEntryHeadingOrder(docs, failures) {
  const guides = ENTRY_GUIDES.map((file) => docs.find((doc) => doc.file === file));
  for (const [index, guide] of guides.entries()) {
    if (!guide) failures.push(failure("file-missing", ENTRY_GUIDES[index], null, "Required installation guide is missing"));
  }
  if (guides.some((guide) => !guide)) return;

  const headings = guides.map(({ prose }) => prose.flatMap(({ text }) => {
    const match = text.match(/^\s{0,3}##\s+(.+?)\s*#*\s*$/);
    return match ? [match[1].replace(/`([^`]*)`/g, "$1").replace(/\s+/g, " ").trim()] : [];
  }));
  const [claude, codex] = headings;
  if (claude.length !== 5 || codex.length !== 5) {
    failures.push(failure("entry-heading-order", ENTRY_GUIDES[0], null, `Expected five level-two headings; found ${claude.length} and ${codex.length}`));
    return;
  }
  if (claude.join("\n").toLocaleLowerCase() !== codex.join("\n").toLocaleLowerCase()) {
    failures.push(failure("entry-heading-order", ENTRY_GUIDES[1], null, "The five level-two headings differ in order"));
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
  checkStopWords(root, docs, failures);
  checkEntryHeadingOrder(docs, failures);
  return { ok: failures.length === 0, failures };
}
