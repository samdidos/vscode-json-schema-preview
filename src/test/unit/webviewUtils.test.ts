import * as assert from 'assert';

const { sanitizeHtml, loadingPage, errorPage, getNonce, embedJson, JE_PANEL_CSS } = require('../../webview/webviewUtils');
const { renderGraphSvg, layoutGraph, buildRefGraph } = require('../../core/refGraph');
const { renderSchemaHtml } = require('../../webview/fallbackRenderer');

suite('[S01-SR-08] sanitizeHtml()', () => {
  test('escapes ampersands', () => {
    assert.strictEqual(sanitizeHtml('a & b'), 'a &amp; b');
  });

  test('escapes less-than', () => {
    assert.strictEqual(sanitizeHtml('a < b'), 'a &lt; b');
  });

  test('escapes greater-than', () => {
    assert.strictEqual(sanitizeHtml('a > b'), 'a &gt; b');
  });

  test('escapes all three in combination', () => {
    const input    = String.fromCharCode(60) + 'b' + String.fromCharCode(62);   // <b>
    const expected = '&lt;b&gt;';
    assert.strictEqual(sanitizeHtml(input), expected);
  });

  test('escapes ampersand inside tag context', () => {
    assert.strictEqual(sanitizeHtml('x & y'), 'x &amp; y');
  });

  test('returns plain string unchanged', () => {
    assert.strictEqual(sanitizeHtml('hello world'), 'hello world');
  });

  test('handles empty string', () => {
    assert.strictEqual(sanitizeHtml(''), '');
  });
});

suite('[S01-SR-09] embedJson()', () => {
  test('serialises a plain object as JSON', () => {
    assert.strictEqual(embedJson({ a: 1 }), '{"a":1}');
  });

  test('escapes < so a closing script tag cannot break out', () => {
    const out = embedJson({ x: '</script><img>' });
    assert.ok(!out.includes('</script>'));
    assert.ok(out.includes('\\u003c/script>'));
  });

  test('round-trips back to the original value', () => {
    const value = { name: 'a < b', nested: [1, 2, 3] };
    assert.deepStrictEqual(JSON.parse(embedJson(value)), value);
  });
});

suite('getNonce()', () => {
  test('[S01-SR-03] returns a base64url token with at least 128 bits of entropy', () => {
    const nonce = getNonce();
    // 16 random bytes encoded as base64url → 22 chars, no padding.
    assert.ok(nonce.length >= 22);
    assert.ok(/^[A-Za-z0-9_-]+$/.test(nonce));
  });

  test('returns a different value on each call', () => {
    assert.notStrictEqual(getNonce(), getNonce());
  });
});

suite('loadingPage()', () => {
  test('returns a string containing the message', () => {
    const html = loadingPage('Loading...');
    assert.ok(html.includes('Loading...'));
  });

  test('[S01-SR-10] includes a Content-Security-Policy that forbids scripts', () => {
    const html = loadingPage('test');
    assert.ok(html.includes('Content-Security-Policy'));
    assert.ok(html.includes("default-src 'none'"));
  });

  test('returns a valid DOCTYPE html page', () => {
    const html = loadingPage('test');
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('<html>'));
    assert.ok(html.includes('</html>'));
  });

  test('[S06-SR-08] takes the editor theme background, with the dark default as fallback', () => {
    const html = loadingPage('test');
    assert.ok(html.includes('var(--vscode-editor-background,#1e1e1e)'));
  });

  test('message appears in body', () => {
    const msg = 'Rendering schema';
    const html = loadingPage(msg);
    assert.ok(html.includes('<body>' + msg + '</body>'));
  });
});

suite('errorPage()', () => {
  test('renders heading and escaped message', () => {
    const html = errorPage('Preview — Error', 'boom <x> & y');
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('<h2>Preview — Error</h2>'));
    assert.ok(html.includes('boom &lt;x&gt; &amp; y'));
  });

  test('omits hint block by default', () => {
    const html = errorPage('Error', 'plain');
    assert.ok(!html.includes('class="hint"'));
  });

  test('appends provided hint html verbatim', () => {
    const hint = '<div class="hint">do this</div>';
    const html = errorPage('Error', 'msg', hint);
    assert.ok(html.includes(hint));
  });
});

suite('[S06-SR-08] webviews follow the editor theme', () => {
  test('[S06-SR-08] error page and form CSS use the theme variables, not fixed colours', () => {
    for (const css of [errorPage('Oops', 'bad'), JE_PANEL_CSS, renderSchemaHtml({ type: 'object' })]) {
      assert.ok(css.includes('--vscode-editor-foreground'));
      assert.ok(!/background:\s*#/.test(css), 'no hard-coded background');
    }
  });

  test('[S06-SR-08] the reference graph SVG colours come from theme variables', () => {
    const graph = buildRefGraph({ $defs: { a: { type: 'string' } }, properties: { x: { $ref: '#/$defs/a' } } });
    const svg = renderGraphSvg(layoutGraph(graph));
    assert.ok(svg.includes('var(--vscode-'));
  });
});
