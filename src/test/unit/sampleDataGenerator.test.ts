import * as assert from 'assert';
import * as fc from 'fast-check';
import { generateSample, generateAndValidate } from '../../core/sampleDataGenerator';
import { parseJsonPointer, resolvePointer } from '../../core/schemaPointer';

suite('[F16-FR-03] generateSample() — value selection priority', () => {
  test('const wins over everything', () => {
    assert.strictEqual(generateSample({ const: 42, default: 1, enum: [2], type: 'number' }), 42);
  });
  test('examples[0] wins over default and enum', () => {
    assert.strictEqual(generateSample({ examples: ['ex'], default: 'def', type: 'string' }), 'ex');
  });
  test('default wins over enum', () => {
    assert.strictEqual(generateSample({ default: 'def', enum: ['a', 'b'], type: 'string' }), 'def');
  });
  test('first enum entry is used when nothing else applies', () => {
    assert.strictEqual(generateSample({ enum: ['a', 'b'] }), 'a');
  });
});

suite('[F16-FR-04] generateSample() — type-derived values honour constraints', () => {
  test('string default is "string"', () => {
    assert.strictEqual(generateSample({ type: 'string' }), 'string');
  });
  test('string minLength is padded, maxLength truncated', () => {
    assert.ok((generateSample({ type: 'string', minLength: 10 }) as string).length >= 10);
    assert.ok((generateSample({ type: 'string', maxLength: 3 }) as string).length <= 3);
  });
  test('format samples are emitted', () => {
    assert.strictEqual(generateSample({ type: 'string', format: 'email' }), 'user@example.com');
    assert.strictEqual(generateSample({ type: 'string', format: 'date' }), '2020-01-01');
    assert.strictEqual(generateSample({ type: 'string', format: 'uuid' }), '00000000-0000-0000-0000-000000000000');
  });
  test('numeric minimum and multipleOf are respected', () => {
    assert.strictEqual(generateSample({ type: 'number', minimum: 5 }), 5);
    assert.strictEqual(generateSample({ type: 'integer', minimum: 7, multipleOf: 5 }), 10);
  });
  test('array generates max(minItems,1) items of the item type', () => {
    assert.deepStrictEqual(generateSample({ type: 'array', items: { type: 'number' } }), [0]);
    const three = generateSample({ type: 'array', minItems: 3, items: { type: 'boolean' } }) as unknown[];
    assert.strictEqual(three.length, 3);
  });
  test('tuple items generate one value per position', () => {
    assert.deepStrictEqual(
      generateSample({ type: 'array', items: [{ type: 'string' }, { type: 'number' }] }),
      ['string', 0],
    );
  });
  test('object includes required always and optional only to meet minProperties', () => {
    const out = generateSample({
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' }, opt: { type: 'number' } },
    }) as Record<string, unknown>;
    assert.ok('id' in out);
    assert.ok(!('opt' in out), 'optional prop omitted when minProperties is 0');
  });
  test('object adds optional properties to satisfy minProperties', () => {
    const out = generateSample({
      type: 'object',
      minProperties: 2,
      properties: { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' } },
    }) as Record<string, unknown>;
    assert.ok(Object.keys(out).length >= 2);
  });
});

suite('[F16-FR-05] generateSample() — composition', () => {
  test('allOf merges properties from every member', () => {
    const out = generateSample({
      allOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
      ],
    }) as Record<string, unknown>;
    assert.deepStrictEqual(out, { a: 'string', b: 0 });
  });
  test('oneOf uses the first branch', () => {
    assert.strictEqual(generateSample({ oneOf: [{ type: 'string' }, { type: 'number' }] }), 'string');
  });
  test('anyOf uses the first branch', () => {
    assert.strictEqual(generateSample({ anyOf: [{ type: 'number' }, { type: 'string' }] }), 0);
  });
});

suite('[F16-FR-06][F16-FR-07] generateSample() — refs and recursion', () => {
  test('resolves a $ref via the resolver', () => {
    const out = generateSample(
      { $ref: '#/$defs/id' },
      { resolveRef: () => ({ type: 'string' }) },
    );
    assert.strictEqual(out, 'string');
  });
  test('an unresolved $ref yields null rather than throwing', () => {
    assert.strictEqual(generateSample({ $ref: '#/nope' }), null);
  });
  test('[F16-FR-07] recursive schema terminates within the depth cap', () => {
    const person: Record<string, unknown> = {
      type: 'object',
      required: ['children'],
      properties: { children: { type: 'array', items: { $ref: '#/$defs/person' } } },
    };
    const resolveRef = () => person;
    assert.doesNotThrow(() => generateSample(person, { resolveRef, maxDepth: 3 }));
  });
});

suite('[F16-FR-12][F16-FR-13] recursion and containment', () => {
  test('[F16-FR-12] a required recursive property ends in a valid instance', () => {
    const schema = {
      $defs: {
        node: {
          type: 'object',
          required: ['name', 'next'],
          properties: {
            name: { type: 'string', minLength: 2 },
            next: { anyOf: [{ type: 'null' }, { $ref: '#/$defs/node' }] },
            tags: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      type: 'object',
      required: ['root'],
      properties: { root: { $ref: '#/$defs/node' }, nested: { type: 'object', required: ['self'], properties: { self: { $ref: '#' } } } },
    };
    // `next` always takes its recursive branch with variant 1.
    const resolveRef = (ref: string): unknown => resolvePointer(schema, parseJsonPointer(ref.slice(1)));
    const res = generateAndValidate(schema, { maxDepth: 3, variant: 1, resolveRef });
    assert.ok(res.ok, JSON.stringify(res));
  });

  test('[F16-FR-12] past the cap an array stops growing and an object keeps its required properties', () => {
    const tree: Record<string, unknown> = {
      type: 'object',
      required: ['id', 'children'],
      properties: {
        id: { type: 'integer', minimum: 1 },
        label: { type: 'string' },
        children: { type: 'array', items: { $ref: '#/$defs/tree' } },
        pair: { type: 'array', minItems: 2, items: { type: 'string' } },
      },
    };
    const out = generateSample(tree, { resolveRef: () => tree, maxDepth: 1 }) as any;
    assert.deepStrictEqual(out.children, [], 'minItems is zero: no items past the cap');
    assert.ok(!('label' in out), 'optional properties are dropped');
    const deeper = generateSample({ ...tree, required: ['id', 'pair'] }, { resolveRef: () => tree, maxDepth: 0 }) as any;
    assert.deepStrictEqual(Object.keys(deeper).sort(), ['id', 'pair']);
    assert.strictEqual(deeper.pair.length, 2, 'minItems minimal items');
    assert.strictEqual(deeper.id, 1, 'each with its own minimal value');
  });

  test('[F16-FR-12] a schema with no finite instance still terminates', () => {
    const loop: Record<string, unknown> = { type: 'object', required: ['again'], properties: { again: { $ref: '#' } } };
    assert.doesNotThrow(() => generateSample(loop, { resolveRef: () => loop }));
  });

  test('[F16-FR-12] required properties that each recurse do not grow exponentially', () => {
    const fork: Record<string, unknown> = {
      type: 'object', required: ['left', 'right'], properties: { left: { $ref: '#' }, right: { $ref: '#' } },
    };
    const started = Date.now();
    const out = generateSample(fork, { resolveRef: () => fork });
    assert.ok(Date.now() - started < 2000, 'bounded by the node budget, not 2^37 nodes');
    assert.ok(JSON.stringify(out).length < 1_000_000);
  });

  test('[F16-FR-12] past the cap an object still meets minProperties', () => {
    const node: Record<string, unknown> = {
      type: 'object', minProperties: 2, required: ['next'],
      properties: { next: { anyOf: [{ type: 'null' }, { $ref: '#' }] }, a: { type: 'string' }, b: { type: 'string' } },
    };
    const res = generateAndValidate(node, { resolveRef: () => node, maxDepth: 1, variant: 1 });
    assert.ok(res.ok, JSON.stringify(res));
  });

  test('[F16-FR-13] contains items come after the prefixItems positions', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'boolean' }],
      items: { type: 'integer' },
      contains: { type: 'integer', minimum: 10 },
      minContains: 2,
    };
    const res = generateAndValidate(schema);
    assert.ok(res.ok, JSON.stringify(res));
    const value = (res as { value: unknown[] }).value;
    assert.strictEqual(value.length, 4);
    assert.strictEqual(typeof value[0], 'string');
    assert.strictEqual(typeof value[1], 'boolean');
    assert.ok((value[2] as number) >= 10 && (value[3] as number) >= 10);
  });

  test('[F16-FR-13] at most maxContains matching items are produced', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'array',
      items: { type: 'integer' },
      contains: { const: 7 },
      minContains: 1,
      maxContains: 1,
      minItems: 3,
    };
    const res = generateAndValidate(schema);
    assert.ok(res.ok, JSON.stringify(res));
    assert.strictEqual((res as { value: unknown[] }).value.filter(v => v === 7).length, 1);
  });
});

suite('[F16-FR-09] generateSample() — determinism', () => {
  test('repeated generation is byte-identical', () => {
    const schema = {
      type: 'object',
      required: ['a', 'b'],
      properties: { a: { type: 'string' }, b: { type: 'array', items: { type: 'number' }, minItems: 2 } },
    };
    assert.strictEqual(
      JSON.stringify(generateSample(schema)),
      JSON.stringify(generateSample(schema)),
    );
  });
});

suite('[F16-FR-08] generateAndValidate()', () => {
  test('returns ok with a value that validates', () => {
    const res = generateAndValidate({
      type: 'object',
      required: ['name', 'email'],
      properties: { name: { type: 'string' }, email: { type: 'string', format: 'email' }, age: { type: 'integer', default: 30 } },
    });
    assert.ok(res.ok);
  });
  test('reports an unsatisfiable string constraint instead of emitting invalid data', () => {
    const res = generateAndValidate({ type: 'string', minLength: 5, maxLength: 2 });
    assert.ok(!res.ok);
    assert.ok((res as { errors: string[] }).errors.length > 0);
  });
  test('reports a schema that fails to compile', () => {
    const res = generateAndValidate({ type: 'object', properties: { a: { type: 'not-a-type' } } });
    assert.ok(!res.ok);
  });

  test('[F16-NFR-02] property: output validates or generation reports an error, never throws', function () {
    // Ajv.compile per run is costly under coverage instrumentation; keep runs
    // modest and give the case headroom over the default 2 s mocha timeout.
    this.timeout(15000);
    const leaf = fc.constantFrom(
      { type: 'string' },
      { type: 'integer' },
      { type: 'number', minimum: 3 },
      { type: 'boolean' },
      { type: 'string', enum: ['x', 'y'] },
      { type: 'string', format: 'date-time' },
    );
    const objSchema = fc.dictionary(fc.string({ minLength: 1, maxLength: 6 }), leaf, { maxKeys: 4 }).map(
      properties => ({ type: 'object', properties }),
    );
    fc.assert(
      fc.property(objSchema, schema => {
        const res = generateAndValidate(schema);
        // Either it produced a valid instance, or it cleanly reported errors.
        return res.ok === true || Array.isArray((res as { errors: string[] }).errors);
      }),
      { numRuns: 60 },
    );
  });
});

suite('[F16-FR-11] generateAndValidate() — keywords beyond the basics', () => {
  const ok = (schema: object) => {
    const r = generateAndValidate(schema);
    assert.ok(r.ok, JSON.stringify(r));
    return (r as { value: unknown }).value;
  };

  test('exclusive bounds, numeric and draft-04 boolean, with multipleOf', () => {
    assert.strictEqual(ok({ type: 'integer', exclusiveMinimum: 3 }), 4);
    assert.strictEqual(ok({ type: 'integer', exclusiveMinimum: 3, multipleOf: 7 }), 7);
    assert.ok((ok({ type: 'number', exclusiveMaximum: -2 }) as number) < -2);
    assert.ok((ok({ type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 0.5 }) as number) > 0);
    assert.strictEqual(ok({ $schema: 'http://json-schema.org/draft-04/schema#', type: 'integer', minimum: 5, exclusiveMinimum: true }), 6);
    assert.strictEqual(ok({ type: 'integer', minimum: 1, exclusiveMinimum: 4 }), 5);
  });

  test('uniqueItems yields distinct items', () => {
    assert.deepStrictEqual(ok({ type: 'array', minItems: 2, uniqueItems: true, items: { type: 'boolean' } }), [false, true]);
    const strings = ok({ type: 'array', minItems: 3, uniqueItems: true, items: { type: 'string' } }) as string[];
    assert.strictEqual(new Set(strings).size, 3);
    assert.deepStrictEqual(ok({ type: 'array', minItems: 2, uniqueItems: true, items: { enum: ['a', 'b', 'c'] } }), ['a', 'b']);
  });

  test('simple patterns are sampled, including classes, groups and quantifiers', () => {
    for (const pattern of ['^[A-Z]{3}-\\d{4}$', '^v\\d+$', '^(foo|bar)-[a-f0-9]{8}$', '^(?:ab)?c\\.d*$', '^\\w{2,5}_[x-z]+\\s?$']) {
      const value = ok({ type: 'string', pattern }) as string;
      assert.match(value, new RegExp(pattern), pattern);
    }
  });

  test('unsupported regex syntax falls back to the literal prefix and fails loudly when it does not match', () => {
    const r = generateAndValidate({ type: 'string', pattern: '^(?=.*\\d)\\w{6,}$' });
    assert.strictEqual(r.ok, false);
  });

  test('minProperties adds undeclared properties, honouring propertyNames and additionalProperties', () => {
    assert.strictEqual(Object.keys(ok({ type: 'object', minProperties: 2 }) as object).length, 2);
    assert.deepStrictEqual(Object.keys(ok({ type: 'object', minProperties: 1, propertyNames: { pattern: '^x_' } }) as object), ['x_1']);
    const typed = ok({ type: 'object', minProperties: 1, additionalProperties: { type: 'integer' } }) as Record<string, unknown>;
    assert.strictEqual(typeof Object.values(typed)[0], 'number');
    assert.deepStrictEqual(ok({ type: 'object', required: ['k'] }), { k: null });
  });

  test('contains, minContains and prefixItems', () => {
    assert.deepStrictEqual(ok({ type: 'array', contains: { type: 'integer' } }), [0]);
    assert.strictEqual((ok({ type: 'array', items: { type: 'number' }, contains: { minimum: 5 }, minContains: 2 }) as unknown[]).length, 2);
    assert.deepStrictEqual(ok({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }] }), ['string', 0]);
  });

  test('if/then aims for the branch where the condition holds', () => {
    assert.deepStrictEqual(ok({
      type: 'object', properties: { k: { const: 'a' } }, required: ['k'],
      if: { properties: { k: { const: 'a' } } }, then: { required: ['z'], properties: { z: { type: 'integer' } } },
    }), { k: 'a', z: 0 });
  });

  test('allOf members constraining one property merge, and bounds take the tighter value', () => {
    assert.deepStrictEqual(ok({
      allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }, { properties: { a: { minLength: 9 } } }],
    }), { a: 'stringxxx' });
    assert.strictEqual(ok({ allOf: [{ type: 'integer', minimum: 2 }, { minimum: 5 }, { maximum: 9 }, { maximum: 7 }] }), 5);
  });

  test('a bulk run varies uuids', () => {
    const { generateMany } = require('../../core/sampleDataGenerator');
    const many = generateMany({ type: 'string', format: 'uuid' }, 3);
    assert.strictEqual(new Set(many.instances).size, 3);
  });
});
