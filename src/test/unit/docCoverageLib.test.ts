// S07-SR-13 — the documentation-depth library records, for each attributed
// region, the nearest heading's text and anchor and the docs-site page, which
// the spec pages turn into "Documented in" links. These tests run it on the
// real repository so a parsing regression shows up as a wrong link.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import { join, resolve } from 'path';

interface DocSection {
  file: string;
  page: string | null;
  heading: string;
  anchor: string | null;
}
interface DocCoverageModule {
  computeDocCoverage(root: string): { specs: { id: string; sections: DocSection[] }[] };
}
const loadModule = async (): Promise<DocCoverageModule> => import('../../../scripts/doc-coverage-lib.mjs');

const ROOT = resolve(__dirname, '../../../');

async function allSections(): Promise<(DocSection & { spec: string })[]> {
  const { computeDocCoverage } = await loadModule();
  return computeDocCoverage(ROOT).specs.flatMap((s) => s.sections.map((sec) => ({ ...sec, spec: s.id })));
}

suite('S07 — documentation depth library', () => {
  test('[S07-SR-13] a heading is a single line, even when it is all inline code', async () => {
    // Inline code is blanked before headings are matched, so a heading like
    // `## \`jsonschema.preview.syncScroll\`` used to swallow the table header
    // on a later line as its text — and produce an anchor that doesn't exist.
    for (const s of await allSections()) {
      assert.ok(!/[\n|]/.test(s.heading), `${s.spec} → ${s.file}: heading "${s.heading}" spans lines`);
    }
  });

  test('[S07-SR-13] a code-only heading gets the anchor VitePress generates', async () => {
    const sync = (await allSections()).find(
      (s) => s.spec === 'F28' && s.file === 'docs/guide/configuration.md' && s.heading.includes('syncScroll'),
    );
    assert.ok(sync, 'F28 documents jsonschema.preview.syncScroll in the configuration guide');
    assert.strictEqual(sync.heading, 'jsonschema.preview.syncScroll');
    assert.strictEqual(sync.anchor, 'jsonschema-preview-syncscroll');
  });

  test('[S07-SR-13] a dynamic-route template links to its source, not to a page', async () => {
    // docs/specs/[id].md renders one page per spec; "/specs/[id]" itself 404s.
    const templates = (await allSections()).filter((s) => /\[[^\]]+\]/.test(s.file));
    assert.ok(templates.length > 0, 'the spec/maturity page templates carry spec tags');
    for (const s of templates) {
      assert.strictEqual(s.page, null, `${s.file} must not be linked as a site page`);
    }
  });

  test('[S07-SR-13] a tag pair opening above a heading documents that heading, past comments but not past prose', async () => {
    const { computeDocCoverage } = await loadModule();
    const root = fs.mkdtempSync(join(os.tmpdir(), 'doc-cov-'));
    try {
      fs.mkdirSync(join(root, 'specs'));
      fs.mkdirSync(join(root, 'docs'));
      fs.writeFileSync(join(root, 'specs', 'traceability.json'), '{"requirements":{}}');
      fs.writeFileSync(join(root, 'specs', 'F01-x.md'), '# F01 — X\n\n- **F01-FR-01** The thing MUST work.\n');
      const page = (between: string) => [
        '# Page', '', '## Before', '', 'Intro text.', '',
        '<!-- spec:F01 start -->', between, '## Target', '', 'Body text.', '<!-- spec:F01 end -->', '',
      ].join('\n');
      const headingFor = (between: string) => {
        fs.writeFileSync(join(root, 'docs', 'page.md'), page(between));
        return computeDocCoverage(root).specs.find((s) => s.id === 'F01')?.sections[0]?.heading;
      };
      assert.strictEqual(headingFor(''), 'Target');
      assert.strictEqual(headingFor('<!-- an editorial note -->\n<!-- another -->'), 'Target');
      assert.strictEqual(headingFor('Some prose first.'), 'Before');
      // A stray comment opener is not a complete comment.
      assert.strictEqual(headingFor('<!-<!-- x -->- y'), 'Before');
      // Many adjacent comments followed by something visible: a backtracking
      // matcher would take exponential time here; the scan is linear.
      const started = Date.now();
      assert.strictEqual(headingFor('<!--' + '--><!--'.repeat(5000) + '--> x'), 'Before');
      assert.ok(Date.now() - started < 2000, 'adjacent comments are scanned in linear time');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
