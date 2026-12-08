#!/usr/bin/env node
// F26 — headless backward-compatibility gate for CI. Compares two schema files
// with F15's classifier and F26's verdict, prints a verdict-led report, and
// exits 0 (compatible) / 1 (breaking) / 2 (strict "unknown"). It reuses the
// compiled extension modules under out/ (no duplicated logic, no vscode import).
// The `schema:compat` npm script builds those first, so run:
//   npm run schema:compat -- <old> <new> [--strict] [--deep] [--json]
// --deep resolves each side's external $refs beside its own file first
// (F26-FR-13), so the comparison itself still reads nothing.
//
// Usage errors and unreadable/unparseable files exit with a distinct non-zero
// code (64 usage, 65 data) so a pipeline can tell them from a verdict.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const load = (m) => require(path.join(here, '..', 'out', m));

/** How long a remote $ref may take to answer under --deep. */
const FETCH_TIMEOUT_MS = 30_000;

const USAGE =
  'Usage: npm run schema:compat -- <old-schema> <new-schema> [--strict] [--deep] [--json]\n' +
  '  Exit: 0 backward-compatible, 1 breaking, 2 strict-mode compatibility unknown.';

function fail(code, message) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function languageIdFor(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.yaml' || ext === '.yml') { return 'yaml'; }
  if (ext === '.jsonc') { return 'jsonc'; }
  return 'json';
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  const strict = argv.includes('--strict');
  const json = argv.includes('--json');
  const deep = argv.includes('--deep');
  const positionals = argv.filter((a) => !a.startsWith('--') && a !== '-h');
  if (positionals.length < 2) {
    fail(64, `Expected two schema files.\n${USAGE}`);
  }
  const [oldPath, newPath] = positionals;

  let diffSchemas, parseSchemaText, compat, deepDiffSchemas, createRefResolver, isRemoteUrl;
  try {
    ({ diffSchemas } = load('core/schemaDiff.js'));
    ({ parseSchemaText } = load('core/schemaPointer.js'));
    compat = load('core/schemaCompat.js');
    ({ deepDiffSchemas } = load('core/deepDiff.js'));
    ({ createRefResolver, isRemoteUrl } = load('core/refTargets.js'));
  } catch (e) {
    fail(65, `Could not load compiled modules from out/ — run \`npm run compile-tests\` first.\n${(e && e.message) || e}`);
  }

  const parseFile = (file) => {
    let text;
    try {
      text = readFileSync(file, 'utf-8');
    } catch {
      fail(65, `Cannot read file: ${file}`);
    }
    const parsed = parseSchemaText(text, languageIdFor(file));
    if (parsed === undefined) { fail(65, `Cannot parse schema: ${file}`); }
    return parsed;
  };

  const oldSchema = parseFile(oldPath);
  const newSchema = parseFile(newPath);

  // The F14 resolver: relative refs from disk, remote ones over the network.
  const side = (file, schema) => {
    const rootId = path.resolve(file);
    const resolve = createRefResolver(rootId, async (id) => {
      let text;
      if (isRemoteUrl(id)) {
        // A remote $ref that never answers must not hang the check.
        const response = await fetch(id, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!response.ok) { throw new Error(`HTTP ${response.status} ${id}`); }
        text = await response.text();
      } else {
        text = readFileSync(id, 'utf-8');
      }
      return { id, schema: parseSchemaText(text, languageIdFor(id)) ?? {} };
    });
    return { schema, rootId, resolve };
  };
  let entries;
  try {
    entries = deep
      ? await deepDiffSchemas(side(oldPath, oldSchema), side(newPath, newSchema))
      : diffSchemas(oldSchema, newSchema);
  } catch (e) {
    fail(65, `Cannot resolve the schemas' references: ${(e && e.message) || e}`);
  }
  const verdict = compat.compatibilityVerdict(entries, { strict });
  const exitCode = compat.verdictExitCode(verdict);
  const header = `${path.basename(newPath)} vs ${path.basename(oldPath)}`;

  if (json) {
    process.stdout.write(`${JSON.stringify({ verdict, exitCode, header }, null, 2)}\n`);
  } else {
    process.stdout.write(`${compat.renderCompatReport(entries, header, { strict })}\n`);
  }
  process.exit(exitCode);
}

await main();
