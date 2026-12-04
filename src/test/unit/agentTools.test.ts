import * as assert from 'assert';
import fc from 'fast-check';

const {
  AGENT_TOOLS,
  findTool,
  isFailureCode,
  invokeAgentTool,
  toToolResult,
} = require('../../toolkit/agentTools');
const { runCli } = require('../../cli/cli');

interface Descriptor {
  name: string;
  description: string;
  inputSchema: { type: string; properties: Record<string, unknown>; required?: string[] };
  run(input: Record<string, unknown>, io: unknown): unknown;
}

const tools = AGENT_TOOLS as Descriptor[];

const PERSON = JSON.stringify({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['name'],
  properties: { name: { type: 'string', description: 'Full name.' }, age: { type: 'integer' } },
});

const FILES: Record<string, string> = {
  '/w/s.json': PERSON,
  '/w/a.json': JSON.stringify({ name: 'Ada', age: 36 }),
  '/w/b.json': JSON.stringify({ name: 'Grace' }),
  '/w/bad.json': JSON.stringify({ age: 'old' }),
  '/w/old.json': JSON.stringify({ type: 'object', properties: { a: { type: 'string' } } }),
  '/w/new.json': JSON.stringify({ type: 'object', required: ['a'], properties: { a: { type: 'string' } } }),
  '/w/root.json': JSON.stringify({ type: 'object', properties: { owner: { $ref: './s.json' } } }),
  '/w/p.schema.test.json': JSON.stringify({ schema: './s.json', valid: [{ name: 'minimal', instance: { name: 'Ada' } }] }),
};

/** In-memory I/O over FILES that records what was asked of it. */
function makeIO(files: Record<string, string> = FILES) {
  const reads: string[] = [];
  const walks: string[] = [];
  return {
    reads,
    walks,
    cwd: '/w',
    version: '9.9.9',
    readFile(absPath: string): string {
      reads.push(absPath);
      if (!(absPath in files)) { throw new Error(`ENOENT: ${absPath}`); }
      return files[absPath];
    },
    async fetchText(url: string): Promise<string> { throw new Error(`HTTP 404 ${url}`); },
    walk(dir: string): string[] {
      walks.push(dir);
      return Object.keys(files);
    },
  };
}

/** Assert a tool answers exactly as the equivalent `jstk` invocation does. */
async function assertSameAsCli(name: string, input: Record<string, unknown>, argv: string[]): Promise<void> {
  const cli = await runCli(argv, makeIO());
  const result = await invokeAgentTool(name, input, makeIO());
  assert.strictEqual(result.text, cli.stdout || cli.stderr, `${name} differs from jstk ${argv.join(' ')}`);
  assert.strictEqual(result.isError, isFailureCode(cli.code));
  assert.ok(cli.code === 0 || cli.code === 1, `fixture for ${name} should produce an answer, got exit ${cli.code}: ${cli.stderr}`);
}

suite('[F33-FR-01] AGENT_TOOLS — one descriptor table', () => {
  test('every descriptor is complete and well-formed', () => {
    for (const descriptor of tools) {
      assert.match(descriptor.name, /^jsonschema_[a-z]+$/, `${descriptor.name} is not a stable tool id`);
      assert.ok(descriptor.description.length > 40, `${descriptor.name} needs a description a model can choose on`);
      assert.strictEqual(descriptor.inputSchema.type, 'object');
      assert.ok(descriptor.inputSchema.properties, `${descriptor.name} declares no input properties`);
      assert.strictEqual(typeof descriptor.run, 'function');
    }
  });

  test('tool names are unique', () => {
    assert.strictEqual(new Set(tools.map(t => t.name)).size, tools.length);
  });

  test('every declared required key exists in properties', () => {
    for (const descriptor of tools) {
      for (const key of descriptor.inputSchema.required ?? []) {
        assert.ok(key in descriptor.inputSchema.properties, `${descriptor.name}: required "${key}" is not declared`);
      }
    }
  });
});

suite('[F33-FR-03] AGENT_TOOLS — the initial tool set', () => {
  test('covers validate, lint, diff, bundle, infer, sample, coverage and test', () => {
    assert.deepStrictEqual(tools.map(t => t.name).sort(), [
      'jsonschema_bundle',
      'jsonschema_coverage',
      'jsonschema_diff',
      'jsonschema_infer',
      'jsonschema_lint',
      'jsonschema_sample',
      'jsonschema_test',
      'jsonschema_validate',
    ]);
  });

  test('findTool returns undefined for an unknown name', () => {
    assert.strictEqual(findTool('nope'), undefined);
  });
});

suite('[F33-FR-02] tools answer exactly as their jstk subcommand does', () => {
  test('validate matches jstk validate --json, for a valid and an invalid document', async () => {
    await assertSameAsCli('jsonschema_validate', { dataFile: 'a.json', schemaFile: 's.json' },
      ['validate', 'a.json', '--schema', 's.json', '--json']);
    await assertSameAsCli('jsonschema_validate', { dataFile: 'bad.json', schemaFile: 's.json' },
      ['validate', 'bad.json', '--schema', 's.json', '--json']);
  });

  test('lint matches jstk lint --json', async () => {
    await assertSameAsCli('jsonschema_lint', { schemaFile: 's.json' }, ['lint', 's.json', '--json']);
  });

  test('diff asks for the compatibility verdict, and honours strict', async () => {
    await assertSameAsCli('jsonschema_diff', { oldSchemaFile: 'old.json', newSchemaFile: 'new.json' },
      ['diff', 'old.json', 'new.json', '--check', '--json']);
    await assertSameAsCli('jsonschema_diff', { oldSchemaFile: 'old.json', newSchemaFile: 'new.json', strict: true },
      ['diff', 'old.json', 'new.json', '--check', '--strict', '--json']);
  });

  test('bundle honours the dereference flag', async () => {
    await assertSameAsCli('jsonschema_bundle', { schemaFile: 'root.json' }, ['bundle', 'root.json']);
    await assertSameAsCli('jsonschema_bundle', { schemaFile: 'root.json', dereference: true },
      ['bundle', 'root.json', '--dereference']);
  });

  test('infer passes an optional draft through', async () => {
    await assertSameAsCli('jsonschema_infer', { dataFile: 'a.json' }, ['infer', 'a.json']);
    await assertSameAsCli('jsonschema_infer', { dataFile: 'a.json', draft: 'draft-07' },
      ['infer', 'a.json', '--to', 'draft-07']);
  });

  test('sample matches jstk sample', async () => {
    await assertSameAsCli('jsonschema_sample', { schemaFile: 's.json' }, ['sample', 's.json']);
  });

  test('coverage accepts several data files, and a bare string', async () => {
    await assertSameAsCli('jsonschema_coverage', { dataFiles: ['a.json', 'b.json'], schemaFile: 's.json' },
      ['coverage', 'a.json', 'b.json', '--schema', 's.json', '--json']);
    await assertSameAsCli('jsonschema_coverage', { dataFiles: 'b.json', schemaFile: 's.json' },
      ['coverage', 'b.json', '--schema', 's.json', '--json']);
  });

  test('test matches jstk test --json', async () => {
    await assertSameAsCli('jsonschema_test', { suiteFiles: ['p.schema.test.json'] },
      ['test', 'p.schema.test.json', '--json']);
  });

  test('a list drops non-string and blank entries', async () => {
    await assertSameAsCli('jsonschema_coverage', { dataFiles: ['a.json', '', 7, null, 'b.json'], schemaFile: 's.json' },
      ['coverage', 'a.json', 'b.json', '--schema', 's.json', '--json']);
  });

  test('missing required input is an error naming the field', async () => {
    const missing = await invokeAgentTool('jsonschema_validate', { dataFile: 'a.json' }, makeIO());
    assert.deepStrictEqual(missing, { text: 'jsonschema_validate: "schemaFile" is required.', isError: true });
    assert.match((await invokeAgentTool('jsonschema_coverage', { dataFiles: [], schemaFile: 's.json' }, makeIO())).text, /dataFiles/);
    assert.match((await invokeAgentTool('jsonschema_test', { suiteFiles: [] }, makeIO())).text, /suiteFiles/);
  });

  test('blank and non-string values count as missing', async () => {
    assert.match((await invokeAgentTool('jsonschema_lint', { schemaFile: '   ' }, makeIO())).text, /"schemaFile" is required/);
    assert.match((await invokeAgentTool('jsonschema_lint', { schemaFile: 42 }, makeIO())).text, /"schemaFile" is required/);
  });

  test('a draft the toolkit cannot target is an input error listing the ones it can', async () => {
    const result = await invokeAgentTool('jsonschema_infer', { dataFile: 'a.json', draft: 'draft-03' }, makeIO());
    assert.deepStrictEqual(result, {
      text: 'jsonschema_infer: "draft" must be one of 2020-12, 2019-09, draft-07.',
      isError: true,
    });
  });
});

suite('[F33-FR-19] tool input is data, never command-line syntax', () => {
  test('a file argument that looks like an option is still a file name', async () => {
    const io = makeIO();
    const result = await invokeAgentTool('jsonschema_validate', { dataFile: '--workspace', schemaFile: 's.json' }, io);
    assert.strictEqual(result.isError, true);
    assert.match(result.text, /Cannot read file: --workspace/);
    assert.deepStrictEqual(io.walks, [], 'the input must not switch the tool into a directory scan');
  });

  test('an option-shaped entry in a file list is read as a file', async () => {
    const io = makeIO();
    const result = await invokeAgentTool('jsonschema_coverage', { dataFiles: ['--schema=/w/old.json'], schemaFile: 's.json' }, io);
    assert.strictEqual(result.isError, true);
    assert.match(result.text, /Cannot read or parse --schema=\/w\/old\.json/);
    assert.ok(!io.reads.includes('/w/old.json'), 'the input must not redirect the schema');
  });

  test('no tool input reaches a directory scan or the network', async () => {
    const optionLike = fc.constantFrom('--workspace', '--json', '--strict', '--help', '-h', '--', '--schema', '--to=draft-07');
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...tools.map(t => t.name)), fc.array(optionLike, { minLength: 1, maxLength: 3 }), async (name, values) => {
        const io = makeIO();
        const input: Record<string, unknown> = {
          dataFile: values[0], schemaFile: values[0], oldSchemaFile: values[0], newSchemaFile: values[0],
          dataFiles: values, suiteFiles: values,
        };
        const result = await invokeAgentTool(name, input, io);
        assert.strictEqual(result.isError, true, `${name} treated ${values[0]} as something other than a missing file`);
        assert.deepStrictEqual(io.walks, []);
      }),
      { numRuns: 60 },
    );
  });
});

suite('[F33-FR-12] isFailureCode — a finding is an answer, not an error', () => {
  test('0 and 1 are answers; everything else is a failure', () => {
    assert.strictEqual(isFailureCode(0), false);
    assert.strictEqual(isFailureCode(1), false, 'exit 1 means "found something", which is the answer');
    for (const code of [2, 64, 65, 70]) {
      assert.strictEqual(isFailureCode(code), true, `exit ${code} is a failure`);
    }
  });
});

suite('[F33-FR-04][F33-FR-05][F33-FR-06][F33-NFR-01][F33-NFR-03] invokeAgentTool — totality', () => {
  test('runs the tool through the injected reader and returns its output', async () => {
    const io = makeIO();
    const result = await invokeAgentTool('jsonschema_lint', { schemaFile: 's.json' }, io);
    assert.deepStrictEqual(io.reads, ['/w/s.json']);
    assert.strictEqual(result.isError, false);
    assert.ok(Array.isArray(JSON.parse(result.text).findings));
  });

  test('a finding (exit 1) is returned as a result, not an error', async () => {
    const result = await invokeAgentTool('jsonschema_diff', { oldSchemaFile: 'old.json', newSchemaFile: 'new.json' }, makeIO());
    assert.strictEqual(result.isError, false);
    assert.strictEqual(JSON.parse(result.text).exitCode, 1);
  });

  test('a data failure is flagged as an error', async () => {
    const result = await invokeAgentTool('jsonschema_lint', { schemaFile: 'missing.json' }, makeIO());
    assert.strictEqual(result.isError, true);
    assert.match(result.text, /Cannot read file/);
  });

  test('an unknown tool is reported, not thrown', async () => {
    const result = await invokeAgentTool('nope', {}, makeIO());
    assert.strictEqual(result.isError, true);
    assert.match(result.text, /Unknown tool/);
  });

  test('bad input is reported, not thrown, and nothing is read', async () => {
    const io = makeIO();
    const result = await invokeAgentTool('jsonschema_validate', {}, io);
    assert.strictEqual(result.isError, true);
    assert.match(result.text, /dataFile/);
    assert.strictEqual(io.reads.length, 0, 'no I/O happens for bad input');
  });

  test('an internal failure is reported, not propagated', async () => {
    const io = { ...makeIO(), get cwd(): string { throw new Error('boom'); } };
    const result = await invokeAgentTool('jsonschema_lint', { schemaFile: 's.json' }, io);
    assert.deepStrictEqual(result, { text: 'jsonschema_lint failed: boom', isError: true });
  });

  test('missing input is treated as an empty object', async () => {
    const result = await invokeAgentTool('jsonschema_lint', undefined as never, makeIO());
    assert.strictEqual(result.isError, true);
  });

  test('a report is preferred to diagnostics, and empty output is said to be empty', () => {
    assert.deepStrictEqual(toToolResult({ stdout: 'report', stderr: 'notes', code: 0 }), { text: 'report', isError: false });
    assert.deepStrictEqual(toToolResult({ stdout: '', stderr: 'notes', code: 65 }), { text: 'notes', isError: true });
    assert.strictEqual(toToolResult({ stdout: '', stderr: '', code: 0 }).text, '(no output)');
  });

  test('never throws for arbitrary tool names and inputs', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.dictionary(fc.string(), fc.jsonValue()), async (name, input) => {
        await invokeAgentTool(name, input as Record<string, unknown>, makeIO());
        return true;
      }),
      { numRuns: 100 },
    );
  });
});
