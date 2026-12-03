import { readdirSync, readFileSync } from "node:fs";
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

/** Check the documentation collection; later tasks add the rule evaluations. */
export function checkDocs(root) {
  const { failures } = collectDocs(root);
  return { ok: failures.length === 0, failures };
}
