import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { secureGeneratedHtml, absolutizeRelativeRefs, withTempDir } from '../../webview/previewHtml';
import { isMetaSchemaUri } from '../../core/schemaPointer';

suite('previewHtml — secureGeneratedHtml', () => {
  const page = (body: string, head = '') =>
    `<html><head>${head}<script src="https://code.jquery.com/jquery-3.4.1.min.js"></script></head><body>${body}</body></html>`;

  const HOSTS = 'https://code.jquery.com https://stackpath.bootstrapcdn.com https://use.fontawesome.com';

  test('[F01-FR-30] the template hosts are allowed by the policy, not by a nonce on the tag', () => {
    const out = secureGeneratedHtml(page(''), 'N1');
    assert.ok(out.includes(`script-src 'nonce-N1' ${HOSTS};`));
    assert.ok(out.includes('<script src="https://code.jquery.com/jquery-3.4.1.min.js">'));
    assert.strictEqual((out.match(/nonce="N1"/g) ?? []).length, 0);
  });

  test('[F01-FR-30] no script in the generated page gets the nonce, however its attributes read', () => {
    const tricks = [
      '<script>alert(1)</script>',
      '<script src="https://cdn.jsdelivr.net/x.js"></script>',
      // Written so a pattern looking for `src="<trusted>"` finds one.
      '<script data-src="https://code.jquery.com/x.js" src="https://evil.example/x.js"></script>',
      '<script src=https://evil.example/y.js data-src="https://code.jquery.com/x.js"></script>',
    ];
    const out = secureGeneratedHtml(page(tricks.join('')), 'N1');
    for (const tag of tricks) { assert.ok(out.includes(tag), tag); }
    assert.ok(!/<script[^>]*nonce/i.test(out));
    assert.ok(!out.includes('evil.example;') && !/script-src[^;]*evil/.test(out));
  });

  test('[F01-FR-30] a nonce already present is stripped, so a guessed one does not survive', () => {
    const out = secureGeneratedHtml(page('<script nonce="N1">alert(1)</script><script nonce=N1 nonce=\'N1\' src="https://evil.example/x.js"></script>'), 'N1');
    assert.ok(out.includes('<script>alert(1)</script>'));
    assert.ok(out.includes('<script src="https://evil.example/x.js">'));
    assert.ok(!/<script[^>]*nonce/i.test(out));
  });

  test('[F01-FR-30] only https template hosts are allowed', () => {
    const out = secureGeneratedHtml('<head><script src="http://code.jquery.com/j.js"></script></head>', 'N1');
    assert.ok(!/script-src[^;]*http:/.test(out));
  });

  test('[F01-FR-30] every other CSP is removed and ours is placed first in <head>', () => {
    const planted = `<meta http-equiv="Content-Security-Policy" content="script-src *">`;
    const out = secureGeneratedHtml(page(planted, planted), 'N1');
    const metas = out.match(/Content-Security-Policy/g) ?? [];
    assert.strictEqual(metas.length, 1);
    assert.match(out, /<head>\n {2}<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-N1' https:\/\/code\.jquery\.com /);
    assert.ok(out.includes("base-uri 'none'; form-action 'none'"));
  });

  test('[F01-FR-30] a page without <head> still gets the policy', () => {
    const out = secureGeneratedHtml('<p>hi</p>', 'N1');
    assert.ok(out.startsWith('<head><meta http-equiv="Content-Security-Policy"'));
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
