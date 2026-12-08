import * as assert from 'assert';
import { lintSchema, type LintFinding } from '../../core/schemaLinter';

const HEAD = '"$schema":"https://json-schema.org/draft/2020-12/schema","$id":"i","title":"T"';

function findings(text: string, rule: string, lang = 'json', options = {}): LintFinding[] {
  return lintSchema(text, lang, options).filter(f => f.ruleId === rule);
}

function at(text: string, f: LintFinding): string {
  return text.slice(f.offset, f.offset + f.length);
}

suite('[F17-FR-17] no-unresolved-ref', () => {
  test('reports a local pointer with no target, on the $ref value', () => {
    const text = `{${HEAD},"$defs":{"a":{"type":"string"}},"properties":{"x":{"$ref":"#/definitions/nope"},"y":{"$ref":"#/$defs/a"}}}`;
    const f = findings(text, 'no-unresolved-ref');
    assert.strictEqual(f.length, 1);
    assert.strictEqual(at(text, f[0]), '"#/definitions/nope"');
    assert.strictEqual(f[0].defaultSeverity, 'warning');
  });

  test('decodes ~0, ~1 and percent-escapes, and resolves array indices', () => {
    const text = `{${HEAD},"$defs":{"a/b":{"type":"string"},"c~d":{},"e f":{}},"allOf":[{"type":"string"}],`
      + `"properties":{"p":{"$ref":"#/$defs/a~1b"},"q":{"$ref":"#/$defs/c~0d"},"r":{"$ref":"#/$defs/e%20f"},"s":{"$ref":"#/allOf/0"},"t":{"$ref":"#/allOf/1"},"u":{"$ref":"#/allOf/x"},"v":{"$ref":"#"}}}`;
    const f = findings(text, 'no-unresolved-ref').map(x => at(text, x));
    assert.deepStrictEqual(f, ['"#/allOf/1"', '"#/allOf/x"']);
  });

  test('reports an anchor no $anchor declares, and accepts declared ones', () => {
    const text = `{${HEAD},"$defs":{"a":{"$anchor":"addr"},"b":{"$id":"#legacy"}},"properties":{"x":{"$ref":"#addr"},"y":{"$ref":"#legacy"},"z":{"$ref":"#ghost"}}}`;
    const f = findings(text, 'no-unresolved-ref');
    assert.strictEqual(f.length, 1);
    assert.match(f[0].message, /anchor "#ghost"/);
  });

  test('resolves a pointer against the enclosing embedded resource', () => {
    const text = `{${HEAD},"$defs":{"inner":{"$id":"https://example.com/inner","$defs":{"x":{}},"properties":{"a":{"$ref":"#/$defs/x"}}}}}`;
    assert.strictEqual(findings(text, 'no-unresolved-ref').length, 0);
    const bad = `{${HEAD},"$defs":{"x":{},"inner":{"$id":"https://example.com/inner","properties":{"a":{"$ref":"#/$defs/x"}}}}}`;
    assert.strictEqual(findings(bad, 'no-unresolved-ref').length, 1);
  });

  test('checks a relative file through the caller-supplied predicate only', () => {
    const text = `{"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"a":{"$ref":"./missing.json#/x"},"b":{"$ref":"there%20.json"},"c":{"$ref":"https://example.com/s.json"}}}`;
    assert.strictEqual(findings(text, 'no-unresolved-ref').length, 0, 'no predicate: files are not checked');
    const asked: string[] = [];
    const f = findings(text, 'no-unresolved-ref', 'json', {
      fileExists: (ref: string) => { asked.push(ref); return ref === 'there .json'; },
    });
    assert.deepStrictEqual(asked, ['./missing.json', 'there .json'], 'remote refs are never checked');
    assert.strictEqual(f.length, 1);
    assert.match(f[0].message, /missing\.json/);
  });

  test('does not check relative refs under a remote base, or refs naming an embedded $id', () => {
    const remote = '{"$id":"https://example.com/root.json","properties":{"a":{"$ref":"other.json"}}}';
    assert.strictEqual(findings(remote, 'no-unresolved-ref', 'json', { fileExists: () => false }).length, 0);
    const embedded = '{"$defs":{"a":{"$id":"address.json"}},"properties":{"a":{"$ref":"address.json"}}}';
    assert.strictEqual(findings(embedded, 'no-unresolved-ref', 'json', { fileExists: () => false }).length, 0);
    const fileBase = '{"$id":"file:///s/root.json","properties":{"a":{"$ref":"other.json"}}}';
    assert.strictEqual(findings(fileBase, 'no-unresolved-ref', 'json', { fileExists: () => false }).length, 1);
  });

  test('works on YAML sources', () => {
    const text = 'type: object\nproperties:\n  a:\n    $ref: "#/$defs/nope"\n';
    const f = findings(text, 'no-unresolved-ref', 'yaml');
    assert.strictEqual(f.length, 1);
    assert.strictEqual(at(text, f[0]), '"#/$defs/nope"');
  });
});

suite('[F17-FR-18] required-declared', () => {
  test('is an error with a near-miss rename when additionalProperties is false', () => {
    const text = `{${HEAD},"type":"object","properties":{"name":{"type":"string"}},"required":["nmae"],"additionalProperties":false}`;
    const f = findings(text, 'required-declared');
    assert.strictEqual(f.length, 1);
    assert.strictEqual(f[0].defaultSeverity, 'error');
    assert.match(f[0].message, /no document can be valid/);
    assert.match(f[0].message, /Did you mean "name"/);
    assert.deepStrictEqual(
      { kind: f[0].fix?.kind, text: f[0].fix?.text, range: at(text, f[0]) },
      { kind: 'replaceRange', text: '"name"', range: '"nmae"' },
    );
    assert.strictEqual(findings(text, 'no-empty-required').length, 0, 'not reported twice');
  });

  test('is a warning without a fix when open and with no near-miss', () => {
    const text = `{${HEAD},"type":"object","properties":{"name":{}},"required":["zzzzzz"]}`;
    const f = findings(text, 'required-declared');
    assert.strictEqual(f.length, 1);
    assert.strictEqual(f[0].defaultSeverity, 'warning');
    assert.strictEqual(f[0].fix, undefined);
  });

  test('does not suggest a property that is already required', () => {
    const text = `{${HEAD},"properties":{"name":{}},"required":["name","nmae"]}`;
    assert.strictEqual(findings(text, 'required-declared')[0].fix, undefined);
  });

  test('accepts names matched by patternProperties', () => {
    const text = `{${HEAD},"patternProperties":{"^x-":{}},"required":["x-a"],"additionalProperties":false}`;
    assert.strictEqual(findings(text, 'required-declared').length, 0);
  });

  test('stays silent on combined nodes, applicator subschemas, and nodes without properties', () => {
    const cases = [
      '{"properties":{"a":{}},"allOf":[{"properties":{"b":{}}}],"required":["b"]}',
      '{"properties":{"a":{}},"$ref":"#/$defs/x","required":["b"],"$defs":{"x":{}}}',
      '{"properties":{"a":{},"b":{}},"if":{"properties":{"a":{"const":1}}},"then":{"properties":{"c":{}},"required":["b"]}}',
      '{"properties":{"a":{},"b":{}},"anyOf":[{"properties":{"a":{}},"required":["b"]}]}',
      '{"type":"object","required":["b"]}',
      '{"properties":{"a":{}},"patternProperties":{"(":{}},"required":["b"]}',
    ];
    for (const text of cases) {
      assert.strictEqual(findings(text, 'required-declared').length, 0, text);
    }
  });

  test('no-empty-required still reports a closed name that required-declared skips', () => {
    const text = '{"properties":{"a":{}},"allOf":[{}],"required":["ghost"],"additionalProperties":false}';
    assert.strictEqual(findings(text, 'required-declared').length, 0);
    assert.strictEqual(findings(text, 'no-empty-required').length, 1);
  });
});

suite('[F17-FR-19] keyword-applies-to-type', () => {
  test('reports keywords inert for the declared type, on the key', () => {
    const text = `{${HEAD},"type":"object","properties":{"s":{"type":"string","minimum":3},"n":{"type":"integer","minLength":1,"maximum":4},"a":{"type":"array","properties":{}}}}`;
    const f = findings(text, 'keyword-applies-to-type');
    assert.deepStrictEqual(f.map(x => at(text, x)), ['"minimum"', '"minLength"', '"properties"']);
    assert.match(f[0].message, /"minimum" applies only to numbers, and "type" allows "string"/);
    assert.match(f[2].message, /objects/);
  });

  test('accepts a keyword that applies to one of several types', () => {
    const text = '{"type":["string","number"],"minimum":1,"minLength":2,"minItems":1}';
    const f = findings(text, 'keyword-applies-to-type');
    assert.strictEqual(f.length, 1);
    assert.match(f[0].message, /any of "string", "number"/);
  });

  test('ignores nodes without type, or with an unknown type', () => {
    assert.strictEqual(findings('{"minimum":1,"minLength":1}', 'keyword-applies-to-type').length, 0);
    assert.strictEqual(findings('{"type":"strnig","minimum":1}', 'keyword-applies-to-type').length, 0);
    assert.strictEqual(findings('{"type":{"x":1},"minimum":1}', 'keyword-applies-to-type').length, 0);
  });
});

suite('[F17-FR-20] no-contradiction', () => {
  test('reports numeric bounds that exclude every number', () => {
    const cases: Array<[string, number]> = [
      ['{"minimum":5,"maximum":3}', 1],
      ['{"minimum":3,"maximum":3}', 0],
      ['{"exclusiveMinimum":3,"maximum":3}', 1],
      ['{"minimum":3,"exclusiveMaximum":3}', 1],
      ['{"minimum":3,"maximum":3,"exclusiveMinimum":true}', 1],
      ['{"minimum":1,"exclusiveMinimum":2,"maximum":2}', 1],
      ['{"minimum":2,"exclusiveMinimum":2,"maximum":2}', 1],
      ['{"minimum":1,"maximum":2}', 0],
    ];
    for (const [text, count] of cases) {
      assert.strictEqual(findings(text, 'no-contradiction').length, count, text);
    }
  });

  test('reports count bounds in each family, on the minimum', () => {
    const text = '{"minLength":3,"maxLength":2,"minItems":2,"maxItems":1,"minProperties":4,"maxProperties":1,"minContains":3,"maxContains":2}';
    const f = findings(text, 'no-contradiction');
    assert.deepStrictEqual(f.map(x => at(text, x)), ['3', '2', '4', '3']);
    assert.match(f[0].message, /"minLength" 3 is above "maxLength" 2/);
  });

  test('reports enum entries and a const the sibling type rejects', () => {
    const text = '{"type":"integer","enum":[1,2.5,"3",null],"const":"x"}';
    const f = findings(text, 'no-contradiction');
    assert.deepStrictEqual(f.map(x => at(text, x)), ['"x"', '2.5', '"3"', 'null']);
    assert.strictEqual(findings('{"type":"number","enum":[1,2.5]}', 'no-contradiction').length, 0);
    assert.strictEqual(findings('{"type":["object","array"],"const":{"a":[1]},"enum":[[1]]}', 'no-contradiction').length, 0);
    assert.strictEqual(findings('{"enum":[1,"a"]}', 'no-contradiction').length, 0, 'no type: nothing to contradict');
  });
});

suite('[F17-FR-17][F17-FR-18][F17-FR-19][F17-FR-20] the issue example', () => {
  test('reports each mistake once', () => {
    const text = '{ "type": "object", "properties": { "name": { "type": "string", "minimum": 3 }, "ref": { "$ref": "#/definitions/nope" } }, "required": ["nmae"], "additionalProperties": false }';
    const rules = lintSchema(text, 'json').map(f => f.ruleId);
    for (const rule of ['no-unresolved-ref', 'required-declared', 'keyword-applies-to-type']) {
      assert.strictEqual(rules.filter(r => r === rule).length, 1, rule);
    }
    assert.ok(!rules.includes('no-empty-required'));
  });
});

suite('[F17-FR-17][F17-FR-18] front ends — the error severity and the file check', () => {
  const { runCli, EXIT } = require('../../cli/cli');
  const files: Record<string, string> = {
    '/w/s/a.schema.json': '{"properties":{"x":{"$ref":"./b.json"},"y":{"$ref":"./gone.json"},"name":{}},"required":["nmae"],"additionalProperties":false}',
    '/w/s/b.json': '{}',
  };
  const io = {
    cwd: '/w', version: '0',
    readFile(p: string): string { if (!(p in files)) { throw new Error('ENOENT'); } return files[p]; },
    async fetchText(): Promise<string> { throw new Error('offline'); },
    walk(): string[] { return Object.keys(files); },
  };

  test('jstk lint resolves file refs beside the schema and reports an error level', async () => {
    const r = await runCli(['lint', 's/a.schema.json', '--format', 'github'], io);
    assert.strictEqual(r.code, EXIT.finding);
    assert.match(r.stdout, /::warning file=s\/a\.schema\.json,line=1,title=no-unresolved-ref::.*gone\.json/);
    assert.doesNotMatch(r.stdout, /b\.json/);
    assert.match(r.stdout, /::error file=s\/a\.schema\.json,line=1,title=required-declared::/);
  });

  test('an error finding alone still fails the run', async () => {
    const only = { ...io, readFile: () => '{"$schema":"https://json-schema.org/draft/2020-12/schema","$id":"i","title":"T","description":"d","properties":{"name":{"description":"d"}},"required":["nmae"],"additionalProperties":false}' };
    const r = await runCli(['lint', 'x.json', '--json'], only);
    const payload = JSON.parse(r.stdout);
    assert.deepStrictEqual(payload.findings.map((f: { severity: string }) => f.severity), ['error']);
    assert.strictEqual(r.code, EXIT.finding);
  });
});
