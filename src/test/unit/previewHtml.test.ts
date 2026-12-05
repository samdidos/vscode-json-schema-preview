import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { secureGeneratedHtml, absolutizeRelativeRefs, withTempDir } from '../../webview/previewHtml';
import { isMetaSchemaUri } from '../../core/schemaPointer';

suite('previewHtml — secureGeneratedHtml', () => {
  const page = (body: string, head = '') =>
    `<html><head>${head}<script src="https://code.jquery.com/jquery-3.4.1.min.js"></script></head><body>${body}</body></html>`;

  test('[F01-FR-30] the template library script gets the nonce', () => {
    const out = secureGeneratedHtml(page(''), 'N1');
    assert.match(out, /<script nonce="N1" src="https:\/\/code\.jquery\.com/);
  });

  test('[F01-FR-30] a script in a description gets no nonce, inline or from another host', () => {
    const out = secureGeneratedHtml(page('<script>alert(1)</script><script src="https://cdn.jsdelivr.net/x.js"></script>'), 'N1');
    assert.ok(out.includes('<script>alert(1)</script>'));
    assert.ok(out.includes('<script src="https://cdn.jsdelivr.net/x.js">'));
    assert.strictEqual((out.match(/nonce="N1"/g) ?? []).length, 1);
  });

  test('[F01-FR-30] a nonce already present is stripped, so a guessed one does not survive', () => {
    const out = secureGeneratedHtml(page('<script nonce="N1">alert(1)</script>'), 'N1');
    assert.ok(out.includes('<script>alert(1)</script>'));
  });

  test('[F01-FR-30] an http (not https) template host gets no nonce', () => {
    const out = secureGeneratedHtml('<head><script src="http://code.jquery.com/j.js"></script></head>', 'N1');
    assert.ok(!out.includes('<script nonce'));
  });

  test('[F01-FR-30] every other CSP is removed and ours is placed first in <head>', () => {
    const planted = `<meta http-equiv="Content-Security-Policy" content="script-src *">`;
    const out = secureGeneratedHtml(page(planted, planted), 'N1');
    const metas = out.match(/Content-Security-Policy/g) ?? [];
    assert.strictEqual(metas.length, 1);
    assert.match(out, /<head>\n {2}<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-N1';/);
    assert.ok(out.includes("base-uri 'none'; form-action 'none'"));
  });

  test('[F01-FR-30] a page without <head> still gets the policy', () => {
    const out = secureGeneratedHtml('<p>hi</p>', 'N1');
    assert.ok(out.startsWith('<head><meta http-equiv="Content-Security-Policy"'));
  });

  test('[F01-FR-30] a malformed src is not trusted', () => {
    const out = secureGeneratedHtml('<head><script src="https://"></script></head>', 'N1');
    assert.ok(!out.includes('<script nonce'));
  });
});

suite('previewHtml — absolutizeRelativeRefs', () => {
  const base = path.resolve('/schemas/dir');

  test('[F02-FR-08] a relative file ref is resolved against the schema directory, keeping the fragment', () => {
    const out = absolutizeRelativeRefs({ properties: { a: { $ref: './common.json#/$defs/x' }, b: { $ref: 'other%20name.json' } } }, base) as {
      properties: { a: { $ref: string }; b: { $ref: string } };
    };
    assert.strictEqual(out.properties.a.$ref, path.join(base, 'common.json') + '#/$defs/x');
    assert.strictEqual(out.properties.b.$ref, path.join(base, 'other name.json'));
  });

  test('[F02-FR-08] local and absolute refs are left alone, inside arrays too', () => {
    const schema = { allOf: [{ $ref: '#/$defs/a' }, { $ref: 'https://example.com/s.json' }, { $ref: 'urn:x:y' }], $ref: '' };
    assert.deepStrictEqual(absolutizeRelativeRefs(schema, base), schema);
  });

  test('[F02-FR-08] a badly encoded ref is resolved as written', () => {
    const out = absolutizeRelativeRefs({ $ref: 'bad%zz.json' }, base) as { $ref: string };
    assert.strictEqual(out.$ref, path.join(base, 'bad%zz.json'));
  });

  test('[F02-FR-08] a property named $ref whose value is not a string is recursed into', () => {
    const schema = { properties: { $ref: { type: 'string' } } };
    assert.deepStrictEqual(absolutizeRelativeRefs(schema, base), schema);
  });
});

suite('previewHtml — withTempDir', () => {
  test('[F01-FR-31] the directory exists during the work and is removed after', async () => {
    let seen = '';
    const result = await withTempDir(async dir => {
      seen = dir;
      fs.writeFileSync(path.join(dir, 'x.json'), '{}');
      return 42;
    });
    assert.strictEqual(result, 42);
    assert.ok(path.basename(seen).startsWith('jspreview-'));
    assert.ok(!fs.existsSync(seen));
  });

  test('[F01-FR-31] the directory is removed when the work throws', async () => {
    let seen = '';
    await assert.rejects(withTempDir(async dir => { seen = dir; throw new Error('boom'); }), /boom/);
    assert.ok(!fs.existsSync(seen));
  });
});

suite('schemaPointer — isMetaSchemaUri', () => {
  test('[F01-FR-32] recognises the json-schema.org meta-schemas, versioned or not', () => {
    for (const uri of [
      'http://json-schema.org/draft-07/schema#',
      'https://json-schema.org/draft/2020-12/schema',
      'http://json-schema.org/schema#',
    ]) { assert.strictEqual(isMetaSchemaUri(uri), true, uri); }
  });

  test('[F01-FR-32] rejects lookalikes, other paths and non-strings', () => {
    for (const uri of [
      'https://json-schema.org.evil.com/draft-07/schema',
      'https://evil.com/json-schema.org/draft-07/schema',
      'https://json-schema.org/learn/getting-started',
      'ftp://json-schema.org/draft-07/schema',
      'not a url',
      42,
    ]) { assert.strictEqual(isMetaSchemaUri(uri), false, String(uri)); }
  });
});
