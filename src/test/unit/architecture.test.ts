import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

// The layering the specs require, checked on the source's own import graph so
// a violation fails the unit suite rather than waiting for a bundle build:
//
//   engines (pure) ← toolkit (typed operations, injected I/O) ← front ends
//                                                   (src/cli, agent tools, VS Code)

const SRC = path.resolve(__dirname, '../../../src');

/** Every production source file, relative to `src/` with forward slashes. */
function sourceFiles(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) { return entry.name === 'test' ? [] : sourceFiles(abs); }
    return entry.name.endsWith('.ts') ? [path.relative(SRC, abs).split(path.sep).join('/')] : [];
  });
}

/** The module specifiers a file imports: static, dynamic and `require`d. */
function specifiers(file: string): string[] {
  const text = fs.readFileSync(path.join(SRC, file), 'utf-8');
  const found: string[] = [];
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) { found.push(match[1]); }
  return found;
}

const FILES = sourceFiles();

/** A relative specifier resolved to a file in `FILES`, or undefined for a package. */
function resolveLocal(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) { return undefined; }
  const base = path.posix.join(path.posix.dirname(from), specifier);
  return [`${base}.ts`, `${base}/index.ts`].find(candidate => FILES.includes(candidate));
}

/** `entry` plus every local module it imports, directly or transitively. */
function reachableFrom(entry: string): string[] {
  const seen = new Set<string>([entry]);
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    for (const specifier of specifiers(file)) {
      const target = resolveLocal(file, specifier);
      if (target && !seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  return [...seen];
}

const importsVscode = (file: string): boolean => specifiers(file).includes('vscode');
const inCli = (file: string): boolean => file.startsWith('cli/');
const inToolkit = (file: string): boolean => file.startsWith('toolkit/');

suite('[F27-NFR-01] the CLI never imports vscode, directly or transitively', () => {
  test('the import graph is read correctly', () => {
    assert.ok(FILES.includes('cli/bin.ts') && FILES.includes('toolkit/commands.ts') && FILES.includes('extension.ts'));
    assert.ok(importsVscode('extension.ts'), 'a vscode import must be detectable');
    assert.ok(reachableFrom('cli/bin.ts').includes('ajvFactory.ts'), 'transitive imports must be followed');
  });

  test('nothing reachable from the binary imports vscode', () => {
    assert.deepStrictEqual(reachableFrom('cli/bin.ts').filter(importsVscode), []);
  });
});

suite('[F27-NFR-04] the command line is a front end, not a library', () => {
  test('no module outside src/cli imports from it', () => {
    const offenders = FILES.filter(file => !inCli(file))
      .filter(file => specifiers(file).some(s => { const target = resolveLocal(file, s); return !!target && inCli(target); }));
    assert.deepStrictEqual(offenders, []);
  });

  test('the toolkit knows no front end: not the command line, the tool table, or vscode', () => {
    const toolkit = FILES.filter(inToolkit);
    assert.ok(toolkit.length >= 3);
    for (const file of toolkit) {
      const reachable = reachableFrom(file);
      assert.deepStrictEqual(reachable.filter(inCli), [], `${file} reaches the command line`);
      assert.ok(!reachable.includes('agentTools.ts'), `${file} reaches the agent tool table`);
      assert.deepStrictEqual(reachable.filter(importsVscode), [], `${file} reaches vscode`);
    }
  });

  test('the command line reaches the engines only through the toolkit', () => {
    const allowed = (target: string): boolean => inCli(target) || inToolkit(target)
      || target === 'agentTools.ts'
      // Option values the parser validates before building a request.
      || target === 'typeGenerator.ts' || target === 'draftMigration.ts';
    for (const file of FILES.filter(inCli)) {
      const direct = specifiers(file).map(s => resolveLocal(file, s)).filter((t): t is string => !!t);
      assert.deepStrictEqual(direct.filter(t => !allowed(t)), [], `${file} bypasses the toolkit`);
    }
  });
});

suite('[F33-NFR-01] the agent tool table is vscode-free', () => {
  test('nothing reachable from agentTools imports vscode', () => {
    assert.deepStrictEqual(reachableFrom('agentTools.ts').filter(importsVscode), []);
  });
});
