import * as assert from 'assert';
import { generateNegatives, negativeSuite, type NegativeCase } from '../../core/negativeSamples';
import { compileSchema } from '../../core/ajvFactory';
import { parseTestSuite, runTestSuite } from '../../core/schemaTests';

const D2020 = 'https://json-schema.org/draft/2020-12/schema';

function cases(schema: object, opts = {}): NegativeCase[] {
  const result = generateNegatives(schema, opts);
  assert.ok(result.ok, JSON.stringify(result));
  return result.cases;
}

/** Every case is invalid, and the validator names exactly its keyword (F16-FR-15). */
function assertIsolated(schema: object, list: NegativeCase[]): void {
  const validate = compileSchema(schema, { strict: false, allErrors: true, validateFormats: false });
  for (const c of list) {
    assert.strictEqual(validate(c.instance), false, c.name);
    assert.deepStrictEqual([...new Set(validate.errors!.map(e => e.keyword))], [c.keyword], c.name);
  }
}

const PERSON = {
  $schema: D2020,
  type: 'object',
  required: ['name', 'age', 'tags'],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 2, maxLength: 10, pattern: '^[a-z]+$' },
    age: { type: 'integer', minimum: 0, maximum: 150, multipleOf: 2 },
    kind: { enum: ['a', 'b'] },
    flag: { const: true },
    tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, uniqueItems: true },
  },
};

suite('[F16-FR-14] generateNegatives() — one broken constraint per case, labelled', () => {
  test('covers type, string, number, array and object keywords, each labelled with its location', () => {
    const list = cases(PERSON);
    const names = list.map(c => c.name);
    for (const expected of [
      'type at #/type',
      'additionalProperties at #/additionalProperties with "unexpectedProperty"',
      'required at #/required without "name"',
      'minLength at #/properties/name/minLength',
      'maxLength at #/properties/name/maxLength',
      'pattern at #/properties/name/pattern',
      'minimum at #/properties/age/minimum',
      'maximum at #/properties/age/maximum',
      'multipleOf at #/properties/age/multipleOf',
      'minItems at #/properties/tags/minItems',
      'maxItems at #/properties/tags/maxItems',
      'uniqueItems at #/properties/tags/uniqueItems',
      'type at #/properties/tags/items/type',
    ]) {
      assert.ok(names.includes(expected), `${expected} in ${names.join(' | ')}`);
    }
    const age = list.find(c => c.name === 'minimum at #/properties/age/minimum')!;
    assert.strictEqual(age.instancePath, '/age');
    assert.strictEqual(age.schemaPath, '#/properties/age/minimum');
    assertIsolated(PERSON, list);
  });

  test('breaks enum and const values present in the sample', () => {
    const schema = { $schema: D2020, type: 'object', required: ['k', 'c', 'n', 'b'], properties: {
      k: { enum: ['a', 'b'] }, c: { const: 'x' }, n: { enum: [1, 5] }, b: { const: false },
    } };
    const list = cases(schema);
    const byName = Object.fromEntries(list.map(c => [c.name, c.instance as Record<string, unknown>]));
    assert.strictEqual(byName['enum at #/properties/k/enum'].k, 'a-not-allowed');
    assert.strictEqual(byName['const at #/properties/c/const'].c, 'x-other');
    assert.strictEqual(byName['enum at #/properties/n/enum'].n, 6);
    assert.strictEqual(byName['const at #/properties/b/const'].b, true);
    assertIsolated(schema, list);
  });

  test('exclusive bounds, in both spellings', () => {
    const modern = { $schema: D2020, type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 10 };
    assert.deepStrictEqual(cases(modern).map(c => [c.name, c.instance]), [
      ['type at #/type', 'not a valid value'],
      ['exclusiveMinimum at #/exclusiveMinimum', 0],
      ['exclusiveMaximum at #/exclusiveMaximum', 10],
    ]);
    const draft4 = { $schema: 'http://json-schema.org/draft-04/schema#', type: 'number', minimum: 1, exclusiveMinimum: true, maximum: 5, exclusiveMaximum: true };
    const list = cases(draft4);
    assert.deepStrictEqual(list.map(c => [c.keyword, c.schemaPath, c.instance]).slice(1), [
      ['exclusiveMinimum', '#/minimum', 1],
      ['exclusiveMaximum', '#/maximum', 5],
    ]);
    assertIsolated(draft4, list);
  });

  test('minProperties and maxProperties, and fractional multipleOf', () => {
    const schema = { $schema: D2020, type: 'object', minProperties: 2, maxProperties: 2, properties: { a: { type: 'string' }, b: { type: 'string' } } };
    const list = cases(schema);
    assert.ok(list.some(c => c.keyword === 'minProperties'));
    assert.ok(list.some(c => c.keyword === 'maxProperties'));
    assertIsolated(schema, list);
    const fractional = { $schema: D2020, type: 'number', multipleOf: 0.5 };
    assert.ok(cases(fractional).some(c => c.keyword === 'multipleOf' && c.instance === 0.25));
  });

  test('follows a local $ref and labels the target location; tuple positions too', () => {
    const schema = { $schema: D2020, type: 'object', required: ['a', 't', 'u'], properties: {
      a: { $ref: '#/$defs/x' },
      t: { type: 'array', prefixItems: [{ type: 'integer' }] , minItems: 1 },
      u: { type: 'array', items: { type: 'string' }, minItems: 1 },
    }, $defs: { x: { type: 'string', minLength: 3 } } };
    const resolveRef = (ref: string) => (ref === '#/$defs/x' ? schema.$defs.x : undefined);
    const names = cases(schema, { resolveRef }).map(c => c.name);
    assert.ok(names.includes('minLength at #/$defs/x/minLength'));
    assert.ok(names.includes('type at #/properties/t/prefixItems/0/type'));
    assert.ok(names.includes('type at #/properties/u/items/type'));
  });
});

suite('[F16-FR-15] generateNegatives() — gated, skipped when not isolated, deterministic', () => {
  test('a break that trips another keyword is skipped and reported, never emitted', () => {
    const schema = { $schema: D2020, type: 'object', required: ['a'], minProperties: 1, properties: { a: { type: 'string', enum: ['x'] } } };
    const result = generateNegatives(schema);
    assert.ok(result.ok);
    assert.ok(!result.cases.some(c => c.keyword === 'required'));
    assert.ok(result.skipped.some(s => s.keyword === 'required' && /also breaks "minProperties"/.test(s.reason)));
    assert.ok(!result.cases.some(c => c.name === 'type at #/properties/a/type'), 'a wrong type also breaks enum');
    assertIsolated(schema, result.cases);
  });

  test('combinators, unsupported keywords, formats and unresolvable refs are reported as skipped', () => {
    const schema = { $schema: D2020, type: 'object', required: ['e'], properties: { e: { type: 'string', format: 'email' }, r: { $ref: 'other.json' } },
      allOf: [{ required: ['e'] }], contains: {}, dependentRequired: {} };
    const result = generateNegatives({ ...schema, properties: { e: schema.properties.e } });
    assert.ok(result.ok);
    const skipped = result.skipped.map(s => `${s.keyword}@${s.schemaPath}`);
    for (const k of ['allOf@#/allOf', 'contains@#/contains', 'dependentRequired@#/dependentRequired', 'format@#/properties/e/format']) {
      assert.ok(skipped.includes(k), `${k} in ${skipped.join(', ')}`);
    }
    const unresolved = generateNegatives({ $schema: D2020, type: 'object', required: ['r'], properties: { r: { $ref: '#/$defs/r' } }, $defs: { r: {} } });
    assert.ok(unresolved.ok);
    assert.ok(unresolved.skipped.some(s => s.keyword === '$ref' && /cannot resolve/.test(s.reason)));
  });

  test('an enum with no free value of its type is reported as skipped', () => {
    for (const values of [[{ a: 1 }], [null], [true, false]]) {
      const result = generateNegatives({ $schema: D2020, enum: values });
      assert.ok(result.ok);
      assert.ok(result.skipped.some(s => s.keyword === 'enum' && s.schemaPath === '#/enum'), JSON.stringify(values));
    }
  });

  test('a mutation that leaves the instance valid is skipped', () => {
    // `pattern: ".*"` accepts "!!", so the pattern break does not hold.
    const result = generateNegatives({ $schema: D2020, type: 'string', pattern: '.*' });
    assert.ok(result.ok);
    assert.ok(result.skipped.some(s => s.keyword === 'pattern' && /still valid/.test(s.reason)));
  });

  test('an unsatisfiable or uncompilable schema reports errors instead', () => {
    const bad = generateNegatives({ type: 'string', minLength: 5, maxLength: 2 });
    assert.strictEqual(bad.ok, false);
    const uncompilable = generateNegatives({ type: 'object', properties: { a: { $ref: '#/nope' } }, required: ['a'] }, { resolveRef: () => ({}) });
    assert.strictEqual(uncompilable.ok, false);
  });

  test('is deterministic', () => {
    assert.deepStrictEqual(generateNegatives(PERSON), generateNegatives(PERSON));
  });
});

suite('[F16-FR-16] negativeSuite() — the invalid list of an F29 suite', () => {
  test('pre-fills errors with the keyword, and the suite passes when run', () => {
    const list = cases(PERSON);
    const suite = negativeSuite('./person.schema.json', list);
    assert.strictEqual(suite.schema, './person.schema.json');
    const invalid = suite.invalid as Array<{ name: string; errors: string[] }>;
    assert.strictEqual(invalid.length, list.length);
    assert.deepStrictEqual(invalid[0].errors, [list[0].keyword]);
    const parsed = parseTestSuite(suite);
    assert.ok(parsed.ok, JSON.stringify(parsed));
    const run = runTestSuite(parsed.suite, PERSON);
    assert.ok(run.cases.every(c => c.passed), JSON.stringify(run.cases.filter(c => !c.passed)));
  });
});

suite('[F16-FR-14] jstk sample --invalid and the agent tool', () => {
  const { runCli, EXIT } = require('../../cli/cli');
  const { invokeAgentTool } = require('../../toolkit/agentTools');
  const files: Record<string, string> = {
    '/w/s/person.schema.json': JSON.stringify({ ...PERSON, allOf: [{}] }),
    '/w/s/bad.json': JSON.stringify({ type: 'string', minLength: 5, maxLength: 2 }),
    '/w/s/open.json': JSON.stringify({ $schema: D2020, description: 'anything goes' }),
  };
  const io = {
    cwd: '/w', version: '0',
    readFile(p: string): string { if (!(p in files)) { throw new Error('ENOENT'); } return files[p]; },
    async fetchText(): Promise<string> { throw new Error('offline'); },
    walk(): string[] { return Object.keys(files); },
  };

  test('prints a suite naming the schema beside it, skipped constraints on stderr', async () => {
    const r = await runCli(['sample', 's/person.schema.json', '--invalid'], io);
    assert.strictEqual(r.code, EXIT.ok);
    const suite = JSON.parse(r.stdout);
    assert.strictEqual(suite.schema, './person.schema.json');
    assert.ok(suite.invalid.length > 5);
    assert.match(r.stderr, /Skipped \d+ constraint/);
  });

  test('--json carries cases and skipped constraints', async () => {
    const r = await runCli(['sample', 's/person.schema.json', '--invalid', '--json'], io);
    const payload = JSON.parse(r.stdout);
    assert.ok(Array.isArray(payload.cases) && Array.isArray(payload.skipped) && payload.suite.invalid);
    assert.strictEqual(payload.cases[0].schemaPath, '#/type');
  });

  test('exits with the data code when nothing can be generated', async () => {
    assert.strictEqual((await runCli(['sample', 's/bad.json', '--invalid'], io)).code, EXIT.data);
    const open = await runCli(['sample', 's/open.json', '--invalid'], io);
    assert.strictEqual(open.code, EXIT.data);
    assert.match(open.stderr, /No constraint/);
    const json = await runCli(['sample', 's/open.json', '--invalid', '--json'], io);
    assert.strictEqual(json.code, EXIT.data, '--json reports nothing generated with the same code');
    assert.deepStrictEqual(JSON.parse(json.stdout).cases, []);
  });

  test('the jsonschema_sample tool accepts invalid: true', async () => {
    const result = await invokeAgentTool('jsonschema_sample', { schemaFile: 's/person.schema.json', invalid: true }, io);
    assert.strictEqual(result.isError, false);
    assert.match(result.text, /"invalid"/);
  });
});
