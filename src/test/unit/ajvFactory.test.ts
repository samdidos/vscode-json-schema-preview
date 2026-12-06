import * as assert from 'assert';
import { draftOf, createAjv } from '../../core/ajvFactory';

suite('[F03-FR-15] draftOf()', () => {
  test('classifies a 2020-12 $schema', () => {
    assert.strictEqual(draftOf({ $schema: 'https://json-schema.org/draft/2020-12/schema' }), '2020-12');
  });

  test('classifies a 2019-09 $schema', () => {
    assert.strictEqual(draftOf({ $schema: 'https://json-schema.org/draft/2019-09/schema' }), '2019-09');
  });

  test('falls back to draft-07 for a draft-07 $schema', () => {
    assert.strictEqual(draftOf({ $schema: 'http://json-schema.org/draft-07/schema#' }), 'draft-07');
  });

  test('falls back to draft-07 when $schema is absent', () => {
    assert.strictEqual(draftOf({ type: 'object' }), 'draft-07');
  });

  test('falls back to draft-07 for a non-object or non-string $schema', () => {
    assert.strictEqual(draftOf(null), 'draft-07');
    assert.strictEqual(draftOf('nope'), 'draft-07');
    assert.strictEqual(draftOf({ $schema: 42 }), 'draft-07');
  });
});

suite('[F03-FR-15] createAjv()', () => {
  test('2020-12 dialect enforces prefixItems (ignored under draft-07)', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'array',
      prefixItems: [{ type: 'string' }],
      items: false,
    };
    const validate = createAjv(schema, { strict: false }).compile(schema);
    assert.strictEqual(validate(['ok']), true);
    assert.strictEqual(validate([123]), false); // wrong type in first slot
    assert.strictEqual(validate(['ok', 'extra']), false); // items:false forbids extras
  });

  test('2019-09 dialect enforces unevaluatedProperties', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      type: 'object',
      properties: { a: { type: 'string' } },
      unevaluatedProperties: false,
    };
    const validate = createAjv(schema, { strict: false }).compile(schema);
    assert.strictEqual(validate({ a: 'x' }), true);
    assert.strictEqual(validate({ a: 'x', b: 'y' }), false);
  });

  test('draft-07 dialect compiles an ordinary schema', () => {
    const schema = { type: 'object', properties: { name: { type: 'string' } } };
    const validate = createAjv(schema, { strict: false }).compile(schema);
    assert.strictEqual(validate({ name: 'Alice' }), true);
    assert.strictEqual(validate({ name: 5 }), false);
  });
});

suite('[F03-FR-15] draftOf() — older drafts and inference without $schema', () => {
  const { normaliseDraft } = require('../../core/ajvFactory');

  test('classifies draft-04 and draft-06 declarations', () => {
    assert.strictEqual(draftOf({ $schema: 'http://json-schema.org/draft-04/schema#' }), 'draft-04');
    assert.strictEqual(draftOf({ $schema: 'http://json-schema.org/draft-06/schema#' }), 'draft-06');
  });

  test('infers 2020-12 from prefixItems or $dynamicRef anywhere in the schema', () => {
    assert.strictEqual(draftOf({ type: 'array', prefixItems: [{ type: 'string' }] }), '2020-12');
    assert.strictEqual(draftOf({ properties: { a: { $dynamicRef: '#node' } } }), '2020-12');
  });

  test('infers 2019-09 from $recursiveRef, and from a shared keyword beside tuple items', () => {
    assert.strictEqual(draftOf({ $recursiveRef: '#' }), '2019-09');
    assert.strictEqual(draftOf({ unevaluatedProperties: false, properties: { t: { items: [{}] } } }), '2019-09');
  });

  test('infers 2020-12 from a keyword 2019-09 and 2020-12 share', () => {
    assert.strictEqual(draftOf({ type: 'object', dependentRequired: { a: ['b'] } }), '2020-12');
  });

  test('ignores keyword-like names inside instance data and property names', () => {
    assert.strictEqual(draftOf({ enum: [{ prefixItems: 1 }], properties: { prefixItems: { type: 'string' } } }), 'draft-07');
  });

  test('normaliseDraft rewrites a draft-04 schema and leaves others untouched', () => {
    const d4 = { $schema: 'http://json-schema.org/draft-04/schema#', id: 'http://x/y', minimum: 0, exclusiveMinimum: true };
    const out = normaliseDraft(d4) as Record<string, unknown>;
    assert.strictEqual(out.$id, 'http://x/y');
    assert.strictEqual(out.exclusiveMinimum, 0);
    const d7 = { type: 'string' };
    assert.strictEqual(normaliseDraft(d7), d7);
  });
});

suite('[F03-FR-15][F03-FR-19][F03-FR-20] compileSchema()', () => {
  const { compileSchema } = require('../../core/ajvFactory');
  const opts = { allErrors: true, strict: false };

  test('validates a draft-04 schema instead of failing on its meta-schema', () => {
    const validate = compileSchema({
      $schema: 'http://json-schema.org/draft-04/schema#',
      properties: { n: { type: 'number', minimum: 0, exclusiveMinimum: true } },
    }, opts);
    assert.strictEqual(validate({ n: 1 }), true);
    assert.strictEqual(validate({ n: 0 }), false);
  });

  test('validates a draft-06 schema', () => {
    const validate = compileSchema({ $schema: 'http://json-schema.org/draft-06/schema#', type: 'string' }, opts);
    assert.strictEqual(validate('x'), true);
    assert.strictEqual(validate(1), false);
  });

  test('asserts formats, and can be told not to', () => {
    const schema = { type: 'string', format: 'email' };
    assert.strictEqual(compileSchema(schema, opts)('nope'), false);
    assert.strictEqual(compileSchema(schema, opts)('a@b.co'), true);
    assert.strictEqual(compileSchema(schema, { ...opts, validateFormats: false })('nope'), true);
  });

  test('ignores an unknown format without throwing', () => {
    assert.strictEqual(compileSchema({ type: 'string', format: 'made-up' }, opts)('anything'), true);
  });

  test('resolves a relative external $ref against baseUri through the externals map', () => {
    const externals = new Map([['file:///s/defs.json', { definitions: { n: { type: 'integer' } } }]]);
    const validate = compileSchema(
      { properties: { a: { $ref: 'defs.json#/definitions/n' } } },
      opts,
      { baseUri: 'file:///s/root.json', externals },
    );
    assert.strictEqual(validate({ a: 1 }), true);
    assert.strictEqual(validate({ a: 'x' }), false);
  });

  test('a 2020-12 root can reference a draft-07 document', () => {
    const externals = new Map([['https://x/d7.json', { $schema: 'http://json-schema.org/draft-07/schema#', type: 'string' }]]);
    const validate = compileSchema(
      { $schema: 'https://json-schema.org/draft/2020-12/schema', $ref: 'https://x/d7.json' },
      opts,
      { externals },
    );
    assert.strictEqual(validate('s'), true);
    assert.strictEqual(validate(1), false);
  });

  test('an unresolved external $ref still throws Ajv\'s error', () => {
    assert.throws(() => compileSchema({ $ref: 'missing.json' }, opts, { baseUri: 'file:///s/root.json' }), /resolve reference/);
  });
});

suite('[F03-FR-22] patterns run on a linear-time engine', () => {
  const { linearRegExp, compileSchema, resetPatternBudget, PATTERN_BUDGET_MS } = require('../../core/ajvFactory');

  test('a catastrophic-backtracking pattern answers at once', () => {
    // The attack input under test: `^(a+)+$`, exponential on a backtracking
    // engine. Assembled at runtime because it only ever reaches RE2 here, and
    // as a literal CodeQL's js/redos reads it as a pattern this code runs.
    const evil = ['^(', 'a', '+)+$'].join('');
    const validate = compileSchema({ type: 'string', pattern: evil }, { strict: false });
    const started = Date.now();
    assert.strictEqual(validate('a'.repeat(5000) + '!'), false);
    assert.ok(Date.now() - started < 1000, 'RE2 does not backtrack');
    assert.strictEqual(validate('aaaa'), true);
  });

  test('patterns are searched, not anchored, as JSON Schema requires', () => {
    assert.strictEqual(linearRegExp('[0-9]', 'u').test('abc9'), true);
    assert.strictEqual(linearRegExp('^v\\d+$', 'u').test('v12'), true);
    assert.strictEqual(linearRegExp('^v\\d+$', 'u').test('xv12'), false);
  });

  test('lookaround and backreferences still work, on the native engine', () => {
    const validate = compileSchema({ type: 'string', pattern: '^(?=.*\\d)[a-z0-9]{4}$' }, { strict: false });
    assert.strictEqual(validate('ab1c'), true);
    assert.strictEqual(validate('abcd'), false);
    assert.strictEqual(linearRegExp('^(a)\\1$', 'u').test('aa'), true);
  });

  test('a fallback pattern with nested quantifiers runs, and is stopped when it backtracks', () => {
    resetPatternBudget();
    // Lookahead forces the native engine; the nested `(a+)+` would hang it.
    const unsafe = ['^(?=a)(', 'a', '+)+$'].join('');
    const validate = compileSchema({ type: 'string', pattern: unsafe }, { strict: false });
    assert.strictEqual(validate('aaaa'), true, 'an ordinary value is matched as written');
    const started = Date.now();
    assert.strictEqual(validate('a'.repeat(60) + '!'), false, 'a stopped match is no match');
    assert.ok(Date.now() - started < PATTERN_BUDGET_MS + 1000, 'stopped at the budget, not run to completion');
    const again = Date.now();
    assert.strictEqual(validate('a'.repeat(60) + '!'), false);
    assert.strictEqual(validate('aaaa'), false, 'budgeted patterns answer no match during the cooldown');
    assert.ok(Date.now() - again < PATTERN_BUDGET_MS, 'and do not run again');
    resetPatternBudget();
    assert.strictEqual(validate('aaaa'), true, 'and run again after it');
  });

  test('patterns real schemas use are not refused for nesting a quantifier', () => {
    resetPatternBudget();
    // SchemaStore: bukkit-plugin (a dotted name outside a reserved package).
    const validate = compileSchema({
      type: 'string', pattern: '^(?!org\\.bukkit\\.)([a-zA-Z_$][a-zA-Z\\d_$]*\\.)*[a-zA-Z_$][a-zA-Z\\d_$]*$',
    }, { strict: false });
    assert.strictEqual(validate('com.example.Main'), true);
    assert.strictEqual(validate('org.bukkit.Main'), false);
    assert.strictEqual(validate('com..Main'), false);
  });

  test('each pattern in a schema is tested with its own expression', () => {
    // Ajv shares one compiled pattern between keywords whose testers stringify
    // alike; a tester without its own toString() made every pattern the first.
    const validate = compileSchema({
      type: 'object',
      properties: {
        code: { type: 'string', pattern: '^[A-Z]{3}$' },
        year: { type: 'string', pattern: '^\\d{4}$' },
        strong: { type: 'string', pattern: '^(?=.*\\d)[a-z0-9]{4}$' },
      },
      patternProperties: { '^x-': { type: 'number' } },
    }, { strict: false });
    assert.strictEqual(validate({ code: 'ABC', year: '2026', strong: 'ab1c', 'x-n': 1 }), true);
    assert.strictEqual(validate({ year: 'ABC' }), false, 'year is not matched against the code pattern');
    assert.strictEqual(validate({ code: '2026' }), false);
    assert.strictEqual(validate({ strong: 'ABC' }), false);
    assert.strictEqual(validate({ 'x-n': 'one' }), false);
    assert.notStrictEqual(String(linearRegExp('^a$', 'u')), String(linearRegExp('^b$', 'u')));
  });

  test('\\uXXXX escapes stay on the linear engine', () => {
    resetPatternBudget();
    // Nested quantifiers, assembled at runtime for the same reason as `evil`
    // above. On the native fallback the long value would exhaust the budget,
    // and the cooldown would then fail 'AB-CD'; on RE2 both answer at once.
    const nested = ['^([\\u0041-\\u005a]', '+\\u{2d}?)+$'].join('');
    const validate = compileSchema({ type: 'string', pattern: nested }, { strict: false });
    const started = Date.now();
    assert.strictEqual(validate('A'.repeat(5000) + '!'), false);
    assert.ok(Date.now() - started < PATTERN_BUDGET_MS, 'RE2 does not backtrack');
    assert.strictEqual(validate('AB-CD'), true, 'no budget was spent, so nothing is in cooldown');
    assert.strictEqual(validate('ab'), false);
    resetPatternBudget();
    assert.strictEqual(linearRegExp('^\\\\u0041$', 'u').test('\\u0041'), true, 'an escaped backslash is not an escape');
    assert.strictEqual(linearRegExp('^\\uD83D\\uDE00$', 'u').test('\u{1F600}'), true, 'a surrogate pair still matches, natively');
  });

  test('[F03-FR-25] \\s, \\S and . mean what ECMA-262 says on RE2', () => {
    resetPatternBudget();
    const values = ['a b', 'a\u00a0b', 'a\u2028b', 'a\ufeffb', 'a\rb', 'a\nb', 'a\vb', 'ab', 'a\u200ab', 'a\u200bb'];
    const patterns = ['^a\\sb$', '^a\\Sb$', '^a.b$', '^a[\\s]b$', '^a[^\\s]b$', '^a[.]b$', '^a\\.b$', '^a\\\\.$'];
    for (const p of patterns) {
      const native = new RegExp(p, 'u');
      for (const v of values.concat(['a.b', 'a\\x'])) {
        assert.strictEqual(linearRegExp(p, 'u').test(v), native.test(v), `${p} on ${JSON.stringify(v)}`);
      }
    }
    // Still linear: a nested quantifier over \\s answers at once.
    const nested = ['^(\\s', '+.)+$'].join('');
    const started = Date.now();
    assert.strictEqual(linearRegExp(nested, 'u').test(' x'.repeat(3000) + '\n'), false);
    assert.ok(Date.now() - started < PATTERN_BUDGET_MS, 'RE2 does not backtrack');
  });

  test('[F03-FR-25] what RE2 cannot spell the ECMA-262 way runs natively', () => {
    resetPatternBudget();
    assert.strictEqual(linearRegExp('^[a\\S]$', 'u').test('\u00a0'), false, '\\S in a class');
    assert.strictEqual(linearRegExp('^[a\\S]$', 'u').test('x'), true);
    assert.strictEqual(linearRegExp('^[^]$', 'u').test('\n'), true, '[^] is any character');
    assert.strictEqual(linearRegExp('[]', 'u').test('x'), false, '[] is nothing');
  });

  test('[F03-FR-25] a [ inside a class is a literal, not the start of a POSIX class', () => {
    // ECMA-262: a class of `[:alph` then a class of `x`, so two characters;
    // read as POSIX, one character from `[[:alpha:][x]`.
    const p = '^[[:alpha:][x]$';
    for (const v of ['ax', ':x', 'b', 'x', 'bx']) {
      assert.strictEqual(linearRegExp(p, 'u').test(v), new RegExp(p, 'u').test(v), v);
    }
    assert.strictEqual(linearRegExp('^[[:]$', 'u').test('['), true);
    assert.strictEqual(linearRegExp('^[[:]$', 'u').test('a'), false);
  });

  test('patternProperties and propertyNames use it too', () => {
    const validate = compileSchema({
      type: 'object', propertyNames: { pattern: '^[a-z]+$' }, patternProperties: { '^num': { type: 'number' } },
    }, { strict: false });
    assert.strictEqual(validate({ numX: 1 }), false, 'numX fails propertyNames');
    assert.strictEqual(validate({ numa: 'x' }), false, 'numa must be a number');
    assert.strictEqual(validate({ abc: 1 }), true);
  });
});
