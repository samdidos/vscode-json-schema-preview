import * as assert from 'assert';
import { migrateSchema, type TargetDraft } from '../../core/draftMigration';

/** Migrate and return just the schema (drops the change log). */
function to(schema: unknown, target: TargetDraft): any {
  return migrateSchema(schema, target).schema;
}
/** The change descriptions, for asserting what was reported. */
function changes(schema: unknown, target: TargetDraft): string[] {
  return migrateSchema(schema, target).changes.map(c => c.change);
}

const META_2020 = 'https://json-schema.org/draft/2020-12/schema';
const META_2019 = 'https://json-schema.org/draft/2019-09/schema';
const META_07 = 'http://json-schema.org/draft-07/schema#';

suite('[F22-FR-13] unsupported recursive references', () => {
  for (const [keyword, supported] of [
    ['$recursiveRef', '2019-09'], ['$recursiveAnchor', '2019-09'],
    ['$dynamicRef', '2020-12'], ['$dynamicAnchor', '2020-12'],
  ] as const) {
    for (const target of ['draft-07', '2019-09', '2020-12'] as const) {
      test(`${keyword} to ${target}: preserve the value and advise only for unsupported targets`, () => {
        const value = keyword === '$recursiveAnchor' ? true : keyword === '$dynamicAnchor' ? 'node' : '#';
        const input = { $schema: { 'draft-07': META_07, '2019-09': META_2019, '2020-12': META_2020 }[target], [keyword]: value };
        const result = migrateSchema(input, target);
        assert.deepStrictEqual(result.schema, input);
        assert.deepStrictEqual(result.changes, target === supported ? [] : [{
          path: `/${keyword}`, kind: 'note',
          change: `${keyword} is not defined in ${target}; manual review required (left unchanged; pointer refers to migrated output).`,
        }]);
      });
    }
  }

  test('[F22-FR-08] records nested escaped pointers without interpreting instance data', () => {
    const input = { $schema: META_07, properties: { 'a/b~c': { allOf: [{ $dynamicRef: '#node' }] } },
      const: { $dynamicRef: '#data' }, enum: [{ $recursiveRef: '#data' }],
      default: { $dynamicAnchor: 'data' }, examples: [{ $recursiveAnchor: true }] };
    const result = migrateSchema(input, 'draft-07');
    assert.deepStrictEqual(result.schema, input);
    assert.deepStrictEqual(result.changes.map(c => c.path), ['/properties/a~1b~0c/allOf/0/$dynamicRef']);
    assert.deepStrictEqual(input.properties['a/b~c'].allOf[0], { $dynamicRef: '#node' });
  });

  test('[F22-FR-08] visits dependency schemas after downgrade and skips property-name arrays', () => {
    const input = { $schema: META_2019,
      dependentSchemas: { 'a/b~c': { $recursiveRef: '#' } }, dependentRequired: { x: ['y'] } };
    const before = JSON.stringify(input);
    const result = migrateSchema(input, 'draft-07');
    const notes = result.changes.filter(c => c.kind === 'note');
    assert.deepStrictEqual(notes.map(c => c.path), ['/dependencies/a~1b~0c/$recursiveRef']);
    assert.match(notes[0].change, /pointer refers to migrated output/);
    assert.deepStrictEqual((result.schema as any).dependencies.x, ['y']);
    assert.strictEqual(JSON.stringify(input), before);

    const existing = migrateSchema({ $schema: META_07, dependencies: {
      a: { $dynamicRef: '#node' }, names: ['$dynamicRef'],
    } }, 'draft-07');
    assert.deepStrictEqual(existing.changes.map(c => c.path), ['/dependencies/a/$dynamicRef']);
  });

  for (const [source, target, pointer] of [
    [{ definitions: { X: { $recursiveRef: '#' } } }, '2020-12', '/$defs/X/$recursiveRef'],
    [{ items: [{ $recursiveRef: '#' }] }, '2020-12', '/prefixItems/0/$recursiveRef'],
    [{ dependencies: { a: { $dynamicRef: '#node' } } }, '2019-09', '/dependentSchemas/a/$dynamicRef'],
  ] as const) {
    test(`[F22-FR-13] labels renamed-container pointer ${pointer} as migrated output`, () => {
      const result = migrateSchema(source, target);
      const note = result.changes.find(c => c.kind === 'note')!;
      assert.strictEqual(note.path, pointer);
      assert.match(note.change, /pointer refers to migrated output/);
    });
  }
});

suite('[F22-FR-01][F22-FR-02][F22-NFR-01][F22-NFR-02] migrateSchema() — $schema meta-schema', () => {
  test('sets the target meta-schema at the root', () => {
    assert.strictEqual(to({}, '2020-12').$schema, META_2020);
    assert.strictEqual(to({}, '2019-09').$schema, META_2019);
    assert.strictEqual(to({}, 'draft-07').$schema, META_07);
  });

  test('overrides an existing $schema declaring a different draft', () => {
    // Regression: setMetaSchema spread the source object AFTER `$schema: want`,
    // so an existing (older) $schema silently overrode the target draft.
    const out = to({ $schema: META_07, type: 'object' }, '2020-12');
    assert.strictEqual(out.$schema, META_2020);
    const back = to({ $schema: META_2020 }, 'draft-07');
    assert.strictEqual(back.$schema, META_07);
  });

  test('keeps $schema as the first key after overriding it', () => {
    const out = to({ $schema: META_07, title: 'X' }, '2020-12');
    assert.strictEqual(Object.keys(out)[0], '$schema');
  });

  test('does not mutate the input', () => {
    const input = { definitions: { X: {} } };
    migrateSchema(input, '2020-12');
    assert.deepStrictEqual(input, { definitions: { X: {} } });
  });
});

suite('[F22-FR-03] migrateSchema() — id → $id', () => {
  test('renames id to $id at any depth', () => {
    const out = to({ id: 'root', properties: { a: { id: 'nested' } } }, '2020-12');
    assert.strictEqual(out.$id, 'root');
    assert.ok(!('id' in out));
    assert.strictEqual(out.properties.a.$id, 'nested');
  });

  test('leaves id alone when $id already exists', () => {
    const out = to({ id: 'old', $id: 'new' }, '2020-12');
    assert.strictEqual(out.$id, 'new');
    assert.strictEqual(out.id, 'old');
  });
});

suite('[F22-FR-04] migrateSchema() — exclusive bounds', () => {
  test('boolean exclusiveMinimum true → numeric form', () => {
    const out = to({ minimum: 0, exclusiveMinimum: true }, 'draft-07');
    assert.strictEqual(out.exclusiveMinimum, 0);
    assert.ok(!('minimum' in out));
  });

  test('boolean exclusiveMaximum true → numeric form', () => {
    const out = to({ maximum: 10, exclusiveMaximum: true }, 'draft-07');
    assert.strictEqual(out.exclusiveMaximum, 10);
    assert.ok(!('maximum' in out));
  });

  test('boolean false is simply dropped', () => {
    const out = to({ minimum: 0, exclusiveMinimum: false }, 'draft-07');
    assert.strictEqual(out.minimum, 0);
    assert.ok(!('exclusiveMinimum' in out));
  });

  test('an already-numeric exclusiveMinimum is left untouched', () => {
    assert.strictEqual(migrateSchema({ exclusiveMinimum: 3 }, 'draft-07').changes.filter(c => /exclusiveMinimum/.test(c.change)).length, 0);
  });
});

suite('[F22-FR-05] migrateSchema() — definitions ↔ $defs and $ref rewrite', () => {
  const draft07Schema = {
    definitions: { X: { type: 'string' } },
    properties: { a: { $ref: '#/definitions/X' } },
  };

  test('upgrades definitions → $defs and rewrites the local $ref', () => {
    const out = to(draft07Schema, '2020-12');
    assert.ok(out.$defs && !('definitions' in out));
    assert.strictEqual(out.properties.a.$ref, '#/$defs/X');
  });

  test('downgrades $defs → definitions and rewrites back', () => {
    const out = to({ $defs: { X: {} }, properties: { a: { $ref: '#/$defs/X' } } }, 'draft-07');
    assert.ok(out.definitions && !('$defs' in out));
    assert.strictEqual(out.properties.a.$ref, '#/definitions/X');
  });

  test('leaves a non-local $ref untouched', () => {
    const out = to({ properties: { a: { $ref: 'https://x/schema.json#/definitions/X' } } }, '2020-12');
    assert.strictEqual(out.properties.a.$ref, 'https://x/schema.json#/definitions/X');
  });
});

suite('[F22-FR-06] migrateSchema() — tuple items ↔ prefixItems', () => {
  test('to 2020-12: array items → prefixItems, additionalItems → items', () => {
    const out = to({ items: [{ type: 'string' }], additionalItems: { type: 'number' } }, '2020-12');
    assert.deepStrictEqual(out.prefixItems, [{ type: 'string' }]);
    assert.deepStrictEqual(out.items, { type: 'number' });
    assert.ok(!('additionalItems' in out));
  });

  test('round-trips 2020-12 → draft-07', () => {
    const out = to({ prefixItems: [{ type: 'string' }], items: { type: 'number' } }, 'draft-07');
    assert.deepStrictEqual(out.items, [{ type: 'string' }]);
    assert.deepStrictEqual(out.additionalItems, { type: 'number' });
    assert.ok(!('prefixItems' in out));
  });

  test('a plain (non-tuple) items schema is left as a schema and still recursed', () => {
    const out = to({ items: { id: 'x' } }, '2020-12');
    assert.strictEqual(out.items.$id, 'x'); // recursion reached it
    assert.ok(!('prefixItems' in out));
  });
});

suite('[F22-FR-07] migrateSchema() — dependencies split/merge', () => {
  test('to 2019-09: splits into dependentRequired / dependentSchemas', () => {
    const out = to({ dependencies: { a: ['b'], c: { required: ['d'] } } }, '2019-09');
    assert.deepStrictEqual(out.dependentRequired, { a: ['b'] });
    assert.deepStrictEqual(out.dependentSchemas, { c: { required: ['d'] } });
    assert.ok(!('dependencies' in out));
  });

  test('to draft-07: merges the two back into dependencies', () => {
    const out = to({ dependentRequired: { a: ['b'] }, dependentSchemas: { c: { required: ['d'] } } }, 'draft-07');
    assert.deepStrictEqual(out.dependencies, { a: ['b'], c: { required: ['d'] } });
    assert.ok(!('dependentRequired' in out) && !('dependentSchemas' in out));
  });
});

suite('[F22-FR-14] migrateSchema() — dependency keywords that coexist', () => {
  test('[F22-FR-14] to draft-07: keeps existing dependencies entries (#311 repro)', () => {
    const r = migrateSchema({
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      dependencies: { z: { $recursiveRef: '#' } },
      dependentSchemas: { a: { $recursiveRef: '#' } },
      dependentRequired: { b: ['c'] },
    }, 'draft-07');
    const out = r.schema as Record<string, unknown>;
    assert.deepStrictEqual(out.dependencies, {
      z: { $recursiveRef: '#' }, b: ['c'], a: { $recursiveRef: '#' },
    });
    assert.ok(!('dependentRequired' in out) && !('dependentSchemas' in out));
  });

  test('[F22-FR-14] to 2020-12: keeps existing dependentRequired entries', () => {
    const out = to({
      $schema: 'http://json-schema.org/draft-07/schema#',
      dependencies: { a: ['b'], s: { type: 'object' } },
      dependentRequired: { x: ['y'] },
      dependentSchemas: { t: { minProperties: 1 } },
    }, '2020-12');
    assert.deepStrictEqual(out.dependentRequired, { x: ['y'], a: ['b'] });
    assert.deepStrictEqual(out.dependentSchemas, { t: { minProperties: 1 }, s: { type: 'object' } });
    assert.ok(!('dependencies' in out));
  });

  test('[F22-FR-14] to 2019-09: same-name arrays union, same-name schemas conjoin, each reported', () => {
    const r = migrateSchema({
      dependencies: { a: ['b', 'c'], s: { required: ['p'] } },
      dependentRequired: { a: ['c', 'd'] },
      dependentSchemas: { s: { id: 'q' } },
    }, '2019-09');
    const out = r.schema as Record<string, any>;
    assert.deepStrictEqual(out.dependentRequired, { a: ['c', 'd', 'b'] });
    assert.deepStrictEqual(out.dependentSchemas.s.allOf[1], { required: ['p'] });
    assert.strictEqual(out.dependentSchemas.s.allOf[0].$id, 'q', 'combined schema is still recursed');
    const paths = r.changes.map((c) => c.path);
    assert.ok(paths.includes('/dependentRequired/a'));
    assert.ok(paths.includes('/dependentSchemas/s'));
  });

  test('[F22-FR-14] to draft-07: array and schema for the same name combine under allOf', () => {
    const r = migrateSchema({
      dependencies: { k: ['x'] },
      dependentRequired: { k: ['y'], 'a/b': ['z'] },
      dependentSchemas: { k: { minProperties: 2 }, 'a/b': true },
    }, 'draft-07');
    const out = r.schema as Record<string, any>;
    assert.deepStrictEqual(out.dependencies.k, {
      allOf: [{ required: ['x', 'y'] }, { minProperties: 2 }],
    });
    assert.deepStrictEqual(out.dependencies['a/b'], { allOf: [{ required: ['z'] }, true] });
    assert.ok(r.changes.some((c) => c.path === '/dependencies/a~1b'));
    assert.strictEqual(r.changes.filter((c) => c.path === '/dependencies/k').length, 2);
  });

  test('[F22-FR-14] a non-object target keyword leaves dependencies unchanged with a note', () => {
    const r = migrateSchema({ dependencies: { a: ['b'] }, dependentRequired: 'oops' }, '2020-12');
    const out = r.schema as Record<string, unknown>;
    assert.deepStrictEqual(out.dependencies, { a: ['b'] });
    assert.strictEqual(out.dependentRequired, 'oops');
    const note = r.changes.find((c) => c.kind === 'note');
    assert.ok(note && note.path === '/dependentRequired');
  });
});

suite('[F22-FR-14] migrateSchema() — malformed and unusual dependency keys', () => {
  test('[F22-FR-14] a non-object source keyword is left with a note; the valid source still migrates', () => {
    const r = migrateSchema({ dependentRequired: 'oops', dependentSchemas: { a: true } }, 'draft-07');
    const out = r.schema as Record<string, unknown>;
    assert.strictEqual(out.dependentRequired, 'oops');
    assert.deepStrictEqual(out.dependencies, { a: true });
    assert.ok(!('dependentSchemas' in out));
    const notes = r.changes.filter((c) => c.kind === 'note');
    assert.deepStrictEqual(notes.map((c) => c.path), ['/dependentRequired']);
  });

  test('[F22-FR-14] a lone non-object dependencies keyword is noted, not dropped', () => {
    const r = migrateSchema({ dependencies: 'oops' }, '2020-12');
    assert.strictEqual((r.schema as Record<string, unknown>).dependencies, 'oops');
    assert.ok(r.changes.some((c) => c.kind === 'note' && c.path === '/dependencies'));
  });

  for (const [label, input, target, keyword] of [
    ['downgrade', '{"dependentSchemas":{"__proto__":{"type":"string"}}}', 'draft-07', 'dependencies'],
    ['upgrade', '{"dependencies":{"__proto__":["b"]},"dependentRequired":{"x":["y"]}}', '2020-12', 'dependentRequired'],
  ] as const) {
    test(`[F22-FR-14] ${label}: a dependency entry named __proto__ survives as an own key`, () => {
      const out = to(JSON.parse(input), target);
      assert.ok(Object.prototype.hasOwnProperty.call(out[keyword], '__proto__'));
      assert.strictEqual(Object.getPrototypeOf(out[keyword]), Object.prototype);
      assert.match(JSON.stringify(out[keyword]), /"__proto__"/);
    });
  }

  test('[F22-FR-14] combining two __proto__ entries keeps both under allOf', () => {
    const out = to(JSON.parse('{"dependencies":{"__proto__":{"minProperties":1}},"dependentSchemas":{"__proto__":true}}'), '2019-09');
    assert.deepStrictEqual(Object.getOwnPropertyDescriptor(out.dependentSchemas, '__proto__')?.value,
      { allOf: [true, { minProperties: 1 }] });
  });
});

suite('[F22-FR-01] migrateSchema() — property names are preserved', () => {
  test('[F22-FR-01] a property named __proto__ survives recursion into schema maps', () => {
    const src = JSON.parse('{"properties":{"__proto__":{"id":"p"}},"$defs":{"__proto__":{"type":"string"}}}');
    const out = to(src, '2020-12');
    const prop = Object.getOwnPropertyDescriptor(out.properties, '__proto__')?.value;
    assert.deepStrictEqual(prop, { $id: 'p' }, 'kept and still transformed');
    assert.ok(Object.prototype.hasOwnProperty.call(out.$defs, '__proto__'));
    assert.strictEqual(Object.getPrototypeOf(out.properties), Object.prototype);
  });
});

suite('[F22-FR-08] migrateSchema() — recursion coverage', () => {
  test('transforms nested schemas under allOf/anyOf/oneOf and $defs', () => {
    const out = to({
      allOf: [{ id: 'a' }],
      $defs: { d: { id: 'b' } },
      not: { id: 'c' },
    }, '2020-12');
    assert.strictEqual(out.allOf[0].$id, 'a');
    assert.strictEqual(out.$defs.d.$id, 'b');
    assert.strictEqual(out.not.$id, 'c');
  });
});

suite('[F22-FR-09] migrateSchema() — no-op when already conforming', () => {
  test('a 2020-12 schema with no legacy keywords reports zero changes', () => {
    const schema = { $schema: META_2020, type: 'object', properties: { a: { type: 'string' } } };
    assert.deepStrictEqual(changes(schema, '2020-12'), []);
  });

  test('migrating to the same draft twice is idempotent', () => {
    const once = to({ definitions: { X: {} }, id: 'r' }, '2020-12');
    assert.deepStrictEqual(changes(once, '2020-12'), []);
  });
});
