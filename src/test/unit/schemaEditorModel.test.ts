import * as assert from 'assert';
import {
  SCHEMA_META, splitForForm, restoreHeld, schemaChanges, parseEditorSchema, applySchemaChanges,
} from '../../core/schemaEditorModel';

suite('[F05-FR-10] the visual editor holds back what its form cannot represent', () => {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'T',
    type: ['string', 'null'],
    enum: [1, 2, null],
    default: { a: 1 },
    additionalProperties: { type: 'string' },
    exclusiveMinimum: true,
    $defs: { A: { type: 'string' } },
    properties: {
      p: { type: ['integer', 'null'], enum: [1, 2], default: 1, title: 'P' },
      s: { type: 'string', enum: ['a'] },
      bad: 'not a schema',
    },
  };

  test('values of another shape leave the form; representable ones and unknown keywords stay', () => {
    const { form, held } = splitForForm(schema);
    assert.deepStrictEqual(held.map(h => h.path.join('/')).sort(), [
      'additionalProperties', 'default', 'enum', 'exclusiveMinimum',
      'properties/bad', 'properties/p/default', 'properties/p/enum', 'properties/p/type', 'type',
    ]);
    assert.deepStrictEqual(form, {
      $schema: schema.$schema,
      title: 'T',
      $defs: { A: { type: 'string' } },
      properties: { p: { title: 'P' }, s: { type: 'string', enum: ['a'] } },
    });
  });

  test('restoring the held values gives back the original, so an untouched form changes nothing', () => {
    const { form, held } = splitForForm(schema);
    assert.deepStrictEqual(restoreHeld(form, held), schema);
    assert.deepStrictEqual(schemaChanges(schema, restoreHeld(form, held)), []);
  });

  test('a held value is not resurrected when the user removed its object', () => {
    const { form, held } = splitForForm(schema);
    const edited = structuredClone(form) as { properties: Record<string, unknown> };
    delete edited.properties.p;
    const restored = restoreHeld(edited, held) as { properties: Record<string, unknown> };
    assert.strictEqual('p' in restored.properties, false);
    assert.deepStrictEqual(restored.properties.bad, 'not a schema');
  });

  test('array and number shapes are checked to the items, and the default meta is used', () => {
    assert.deepStrictEqual(splitForForm({ required: ['a', 2], minimum: 1, minLength: 1.5 }).held.map(h => h.path[0]).sort(),
      ['minLength', 'required']);
    assert.deepStrictEqual(splitForForm('scalar', SCHEMA_META), { form: 'scalar', held: [] });
  });
});

suite('[F05-FR-07][F05-FR-11] Save edits only the keys that changed, keeping the file\'s text', () => {
  test('changes list additions, removals and nested edits; arrays are replaced whole', () => {
    assert.deepStrictEqual(
      schemaChanges({ a: 1, b: { c: 1, d: [1] }, e: 1 }, { a: 1, b: { c: 2, d: [1, 2] }, f: 3 }),
      [
        { path: ['e'], value: undefined },
        { path: ['b', 'c'], value: 2 },
        { path: ['b', 'd'], value: [1, 2] },
        { path: ['f'], value: 3 },
      ]);
    assert.deepStrictEqual(schemaChanges(1, 2), [{ path: [], value: 2 }]);
  });

  test('JSONC: comments, inline arrays and indentation survive; new keys follow the file\'s indent', () => {
    const text = '{\n    // keep me\n    "title": "Old",\n    "enum": [1, 2, null]\n}\n';
    const out = applySchemaChanges(text, false, [
      { path: ['title'], value: 'New' },
      { path: ['properties'], value: { a: { type: 'string' } } },
    ]);
    assert.strictEqual(out,
      '{\n    // keep me\n    "title": "New",\n    "enum": [1, 2, null],\n    "properties": {\n' +
      '        "a": {\n            "type": "string"\n        }\n    }\n}\n');
  });

  test('JSON: a key goes into an empty object, a removal deletes it, tabs and CRLF are kept', () => {
    assert.strictEqual(applySchemaChanges('{}', false, [{ path: ['a'], value: 1 }]), '{\n  "a": 1\n}');
    assert.strictEqual(applySchemaChanges('{\r\n\t"a": 1,\r\n\t"b": 2\r\n}', false, [{ path: ['c'], value: 3 }]),
      '{\r\n\t"a": 1,\r\n\t"b": 2,\r\n\t"c": 3\r\n}');
    assert.strictEqual(applySchemaChanges('{\n  "a": 1,\n  "b": 2\n}', false, [{ path: ['a'], value: undefined }]),
      '{\n  "b": 2\n}');
  });

  test('YAML: comments survive, keys are set and deleted, a whole-document change replaces it', () => {
    const text = '# top\ntitle: Old # trailing\ntype: string\n';
    assert.strictEqual(applySchemaChanges(text, true, [{ path: ['title'], value: 'New' }, { path: ['type'], value: undefined }]),
      '# top\ntitle: New # trailing\n');
    assert.strictEqual(applySchemaChanges('a: 1\n', true, [{ path: [], value: { b: 2 } }]), 'b: 2\n');
  });

  test('the schema is read as JSONC or YAML; broken text is reported, not thrown', () => {
    assert.deepStrictEqual(parseEditorSchema('{ /* c */ "a": 1, }', false), { schema: { a: 1 } });
    assert.deepStrictEqual(parseEditorSchema('a: 1', true), { schema: { a: 1 } });
    assert.deepStrictEqual(parseEditorSchema('', true), { schema: {} });
    assert.deepStrictEqual(parseEditorSchema('', false), { schema: {} });
    assert.match(parseEditorSchema('{ "a": ', false).error!, /not valid JSON/);
    assert.ok(parseEditorSchema('a: [', true).error);
  });
});
