import * as assert from 'assert';
import { globToRegExp, isGlob, splitGlobBase } from '../../core/glob';
import { renderGithub, renderJunit, renderSarif } from '../../toolkit/reportFormats';

const { runCli, EXIT } = require('../../cli/cli');

/** In-memory CliIO, mirroring cli.test.ts's harness. */
function makeIO(files: Record<string, string>, cwd = '/w') {
  return {
    cwd,
    version: '9.9.9',
    readFile(absPath: string): string {
      if (!(absPath in files)) { throw new Error(`ENOENT: ${absPath}`); }
      return files[absPath];
    },
    async fetchText(url: string): Promise<string> { throw new Error(`HTTP 404 ${url}`); },
    walk(dir: string): string[] {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      return Object.keys(files).filter((p) => p.startsWith(prefix));
    },
  };
}

const SCHEMA = JSON.stringify({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['name'],
  properties: { name: { type: 'string' } },
});

const FILES: Record<string, string> = {
  '/w/schema.json': SCHEMA,
  '/w/data/a.json': '{"name":"Ada"}',
  '/w/data/b.json': '{\n  "name": 1\n}',
  '/w/data/deep/c.json': '{"name":"Cy"}',
  '/w/data/deep/d.yaml': 'name: Di\n',
  '/w/data/notes.txt': 'not data',
  '/w/schemas/clean.json': JSON.stringify({
    $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'https://x/s.json', title: 'S',
    description: 'a well-formed schema', type: 'object', additionalProperties: false, properties: {},
  }),
  '/w/schemas/odd.json': '{ "type": "object", "notAKeyword": 1 }',
};

suite('[F27-FR-21] glob patterns', () => {
  const matches = (glob: string, p: string): boolean => globToRegExp(glob).test(p);

  test('*, ? and {a,b} stay within one segment', () => {
    assert.ok(matches('*.json', 'a.json'));
    assert.ok(!matches('*.json', 'dir/a.json'));
    assert.ok(matches('?.json', 'a.json') && !matches('?.json', 'ab.json'));
    assert.ok(matches('*.{json,yaml}', 'a.yaml') && matches('*.{json,yaml}', 'a.json') && !matches('*.{json,yaml}', 'a.yml'));
    assert.ok(matches('{a,{b,c}}.json', 'c.json'), 'nested alternatives');
  });

  test('** matches any number of segments, none included', () => {
    assert.ok(matches('**/*.json', 'a.json'));
    assert.ok(matches('**/*.json', 'x/y/a.json'));
    assert.ok(matches('a/**/b.json', 'a/b.json'));
    assert.ok(matches('a/**', 'a/x/y'));
    assert.ok(!matches('a/**/b.json', 'ab.json'));
  });

  test('everything else is literal', () => {
    assert.ok(matches('a.json', 'a.json') && !matches('a.json', 'abjson'));
    assert.ok(matches('x{a.json', 'x{a.json'), 'an unbalanced brace is literal');
    assert.ok(matches('(1)+[2].json', '(1)+[2].json'));
  });

  test('the walk starts at the leading segments without glob syntax', () => {
    assert.deepStrictEqual(splitGlobBase('data/**/*.json'), { base: 'data', rest: '**/*.json' });
    assert.deepStrictEqual(splitGlobBase('*.json'), { base: '.', rest: '*.json' });
    assert.deepStrictEqual(splitGlobBase('/abs/*.json'), { base: '/abs', rest: '*.json' });
    assert.ok(isGlob('a/*.json') && !isGlob('a/b.json'));
  });

  test('validate takes several files and globs, reports each file then a summary', async () => {
    const r = await runCli(['validate', 'data/**/*.{json,yaml}', 'data/a.json', '--schema', 'schema.json'], makeIO(FILES));
    assert.strictEqual(r.code, EXIT.finding, 'the most severe outcome: one file has a finding');
    assert.match(r.stdout, /✓ data\/a\.json is valid/, 'several files: each named by its path');
    assert.match(r.stdout, /validation error in data\/b\.json/);
    assert.match(r.stdout, /✓ data\/deep\/c\.json is valid/);
    assert.match(r.stdout, /✓ data\/deep\/d\.yaml is valid/);
    assert.match(r.stdout, /4 files: 3 passed, 1 with findings\./, 'data/a.json is matched once');
    assert.doesNotMatch(r.stdout, /notes/);
  });

  test('files sharing a base name stay apart in the report', async () => {
    const io = makeIO({ ...FILES, '/w/data/deep/a.json': '{"name":2}' });
    const r = await runCli(['validate', 'data/**/a.json', '--schema', 'schema.json'], io);
    assert.match(r.stdout, /✓ data\/a\.json is valid/);
    assert.match(r.stdout, /validation error in data\/deep\/a\.json/);
    const l = await runCli(['lint', 'schemas/*.json'], makeIO(FILES));
    assert.match(l.stdout, /✓ schemas\/clean\.json: no schema-quality findings/);
    assert.match(l.stdout, /schemas\/odd\.json: \d+ finding/);
  });

  test('an unreadable file is a data error that outranks findings', async () => {
    const r = await runCli(['validate', 'data/*.json', 'missing.json', '--schema', 'schema.json'], makeIO(FILES));
    assert.strictEqual(r.code, EXIT.data);
    assert.match(r.stderr, /Cannot read file: missing\.json/);
    assert.match(r.stdout, /3 files: 1 passed, 1 with findings, 1 could not be checked\./);
  });

  test('a pattern that matches nothing is a usage error', async () => {
    const r = await runCli(['validate', 'data/*.toml', '--schema', 'schema.json'], makeIO(FILES));
    assert.strictEqual(r.code, EXIT.usage);
    assert.match(r.stderr, /No file matches data\/\*\.toml/);
    const l = await runCli(['lint', 'nowhere/**/*.json'], makeIO(FILES));
    assert.strictEqual(l.code, EXIT.usage);
  });

  test('lint takes several files and globs', async () => {
    const r = await runCli(['lint', './schemas/*.json'], makeIO(FILES));
    assert.strictEqual(r.code, EXIT.finding);
    assert.match(r.stdout, /clean\.json: no schema-quality findings/);
    assert.match(r.stdout, /odd\.json: \d+ finding/);
    assert.match(r.stdout, /2 files: 1 passed, 1 with findings\./);
  });

  test('--json reports every file and the summary', async () => {
    const r = await runCli(['lint', 'schemas/*.json', '--json'], makeIO(FILES));
    const parsed = JSON.parse(r.stdout);
    assert.strictEqual(parsed.exitCode, EXIT.finding);
    assert.deepStrictEqual(parsed.files.map((f: { file: string }) => f.file), ['schemas/clean.json', 'schemas/odd.json']);
    assert.deepStrictEqual(parsed.summary, { files: 2, passed: 1, withFindings: 1, unreadable: 0 });
    const v = JSON.parse((await runCli(['validate', 'data/*.json', 'nope.json', '--schema', 'schema.json', '--json'], makeIO(FILES))).stdout);
    assert.deepStrictEqual(v.files.find((f: { file: string }) => f.file === 'nope.json'), { file: 'nope.json', error: 'Cannot read file: nope.json' });
  });

  test('only the command line expands globs: the toolkit takes a file name as written', async () => {
    const toolkit = require('../../toolkit/commands');
    const io = makeIO({ ...FILES, '/w/data/[x]*.json': '{"name":"literal"}' });
    let walked = 0;
    const counted = { ...io, walk: (d: string) => { walked++; return io.walk(d); } };
    const r = await toolkit.validate({ dataFile: 'data/*.json', schema: 'schema.json', json: true }, counted);
    assert.strictEqual(r.code, EXIT.data, 'no file is literally named data/*.json');
    const l = toolkit.lint({ schemaFile: 'schemas/{clean,odd}.json', json: true }, counted);
    assert.strictEqual(l.code, EXIT.data);
    assert.strictEqual(walked, 0, 'no directory was scanned');
  });

  test('a single file reports exactly as before', async () => {
    const r = await runCli(['validate', 'data/a.json', '--schema', 'schema.json', '--json'], makeIO(FILES));
    assert.deepStrictEqual(JSON.parse(r.stdout), { valid: true, issues: [], exitCode: 0 });
  });
});

suite('[F27-FR-22] CI-native report formats', () => {
  test('github writes one workflow command per finding', async () => {
    const r = await runCli(['validate', 'data/*.json', '--schema', 'schema.json', '--format', 'github'], makeIO(FILES));
    assert.strictEqual(r.code, EXIT.finding);
    assert.strictEqual(r.stdout, '::error file=data/b.json,line=2,title=validation-error::/name: must be string\n');
    const l = await runCli(['lint', 'schemas/odd.json', '--format=github'], makeIO(FILES));
    assert.match(l.stdout, /^::warning file=schemas\/odd\.json,line=1,title=no-unknown-keywords::/m);
    assert.match(l.stdout, /^::notice /m, 'info findings are notices');
  });

  test('github escapes what the workflow-command syntax reserves', () => {
    const out = renderGithub([{ file: 'a,b:c.json', findings: [{ message: '50%\nnext', level: 'error' }] }]);
    assert.strictEqual(out, '::error file=a%2Cb%3Ac.json::50%25%0Anext\n');
    assert.strictEqual(renderGithub([{ file: 'x.json', findings: [], error: 'Cannot read' }]), '::error file=x.json::Cannot read\n');
    assert.strictEqual(renderGithub([]), '');
  });

  test('sarif writes a SARIF 2.1.0 log with one result per finding', async () => {
    const r = await runCli(['lint', 'schemas/*.json', '--format', 'sarif'], makeIO(FILES));
    assert.strictEqual(r.code, EXIT.finding, 'the exit code does not depend on the format');
    const log = JSON.parse(r.stdout);
    assert.strictEqual(log.version, '2.1.0');
    const run = log.runs[0];
    assert.strictEqual(run.tool.driver.name, 'jstk');
    const lint = JSON.parse((await runCli(['lint', 'schemas/*.json', '--json'], makeIO(FILES))).stdout);
    const total = lint.files.reduce((n: number, f: { findings: unknown[] }) => n + f.findings.length, 0);
    assert.strictEqual(run.results.length, total);
    const unknown = run.results.find((x: { ruleId: string }) => x.ruleId === 'no-unknown-keywords');
    assert.strictEqual(unknown.level, 'warning');
    assert.strictEqual(unknown.locations[0].physicalLocation.artifactLocation.uri, 'schemas/odd.json');
    assert.strictEqual(unknown.locations[0].physicalLocation.region.startLine, 1);
    assert.ok(run.tool.driver.rules.some((rule: { id: string }) => rule.id === 'no-unknown-keywords'));
    const unreadable = JSON.parse(renderSarif([{ file: 'x.json', findings: [], error: 'gone' }], 'validate')).runs[0].results[0];
    assert.deepStrictEqual(unreadable, {
      ruleId: 'unreadable-file', level: 'error', message: { text: 'gone' },
      locations: [{ physicalLocation: { artifactLocation: { uri: 'x.json' } } }],
    });
  });

  test('every SARIF result names its rule, as code scanning requires', async () => {
    const v = JSON.parse((await runCli(['validate', 'data/*.json', 'gone.json', '--schema', 'schema.json', '--format', 'sarif'], makeIO(FILES))).stdout);
    const results = v.runs[0].results as Array<{ ruleId?: string }>;
    assert.deepStrictEqual([...new Set(results.map((x) => x.ruleId))].sort(), ['unreadable-file', 'validation-error']);
    assert.deepStrictEqual(v.runs[0].tool.driver.rules.map((x: { id: string }) => x.id), ['unreadable-file', 'validation-error']);
  });

  test('junit writes one test case per file', async () => {
    const r = await runCli(['validate', 'data/*.json', 'gone.json', '--schema', 'schema.json', '--format', 'junit'], makeIO(FILES));
    assert.strictEqual(r.code, EXIT.data);
    assert.match(r.stdout, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
    assert.match(r.stdout, /<testsuite name="jstk validate" tests="3" failures="1" errors="1">/);
    assert.match(r.stdout, /<testcase name="data\/a\.json" classname="data\/a\.json"\/>/);
    assert.match(r.stdout, /<failure message="1 finding">line 2: \[validation-error\] \/name: must be string<\/failure>/);
    assert.match(r.stdout, /<error message="Cannot read file: gone\.json"\/>/);
    assert.match(r.stderr, /Cannot read file: gone\.json/, 'a data error still goes to stderr');
  });

  test('junit escapes XML and keeps notes out of failures', () => {
    const xml = renderJunit([{ file: 'a<b>.json', findings: [{ message: 'say "hi" & \'bye\'\u0001', level: 'note', ruleId: 'r' }] }], 'lint');
    assert.match(xml, /name="a&lt;b&gt;\.json"/);
    assert.match(xml, /<system-out>\[r\] say &quot;hi&quot; &amp; &apos;bye&apos;<\/system-out>/);
    assert.match(xml, /failures="0" errors="0"/);
  });

  test('test reports one test case per suite case', async () => {
    const files = {
      '/w/person.schema.json': SCHEMA,
      '/w/p.schema.test.json': JSON.stringify({
        schema: './person.schema.json',
        valid: [{ name: 'has name', instance: { name: 'Ada' } }, { name: 'no name', instance: {} }],
      }),
    };
    const r = await runCli(['test', 'p.schema.test.json', '--format', 'junit'], makeIO(files));
    assert.strictEqual(r.code, EXIT.finding);
    assert.match(r.stdout, /tests="2" failures="1"/);
    assert.match(r.stdout, /<testcase name="has name" classname="p\.schema\.test\.json"\/>/);
    assert.match(r.stdout, /<testcase name="no name" classname="p\.schema\.test\.json">/);
    const g = await runCli(['test', 'p.schema.test.json', '--format', 'github'], makeIO(files));
    assert.match(g.stdout, /^::error file=p\.schema\.test\.json,title=failing-case::no name: /);
  });

  test('diff --check reports breaking changes as errors', async () => {
    const v1 = JSON.stringify({ type: 'object', properties: { id: { type: ['string', 'number'] } } });
    const v2 = JSON.stringify({ type: 'object', required: ['id'], properties: { id: { type: 'string' } } });
    const io = makeIO({ '/w/v1.json': v1, '/w/v2.json': v2 });
    const r = await runCli(['diff', 'v1.json', 'v2.json', '--check', '--format', 'sarif'], io);
    assert.strictEqual(r.code, EXIT.finding);
    const results = JSON.parse(r.stdout).runs[0].results;
    assert.ok(results.length > 0 && results.every((x: { level: string; ruleId: string }) => x.level === 'error' && x.ruleId === 'breaking'));
    assert.strictEqual(results[0].locations[0].physicalLocation.artifactLocation.uri, 'v2.json');
    const plain = await runCli(['diff', 'v1.json', 'v2.json', '--format', 'github'], io);
    assert.strictEqual(plain.code, EXIT.usage, 'a CI format needs --check');
    const json = await runCli(['diff', 'v1.json', 'v2.json', '--format', 'json'], io);
    assert.strictEqual(JSON.parse(json.stdout).exitCode, EXIT.ok);
  });

  test('validate --workspace speaks the formats too', async () => {
    const files = {
      '/w/s.json': SCHEMA,
      '/w/x.json': JSON.stringify({ $schema: './s.json', name: 2 }),
    };
    const r = await runCli(['validate', '.', '--workspace', '--format', 'github'], makeIO(files));
    assert.strictEqual(r.code, EXIT.finding);
    assert.match(r.stdout, /^::error file=x\.json(,line=\d+)?,title=validation-error::/);
  });

  test('an unknown format, or --json beside another, is a usage error', async () => {
    const bad = await runCli(['lint', 'schemas/odd.json', '--format', 'xml'], makeIO(FILES));
    assert.strictEqual(bad.code, EXIT.usage);
    assert.match(bad.stderr, /--format must be one of <text \| json \| github \| sarif \| junit>/);
    const both = await runCli(['lint', 'schemas/odd.json', '--format', 'sarif', '--json'], makeIO(FILES));
    assert.strictEqual(both.code, EXIT.usage);
    const alias = await runCli(['lint', 'schemas/odd.json', '--format', 'json', '--json'], makeIO(FILES));
    assert.strictEqual(JSON.parse(alias.stdout).exitCode, EXIT.finding, '--json is the alias of --format json');
    const other = await runCli(['bundle', 'schema.json', '--format', 'json'], makeIO(FILES));
    assert.strictEqual(other.code, EXIT.usage, 'only the checking commands take --format');
  });
});
