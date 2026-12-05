// S10-SR-25/26 and S11-SR-10/11 — the matrix's planning fields and the
// Upcoming releases page built from them. The grouping is plain Node
// (scripts/roadmap.mjs) and tested here directly; the checker is run for real
// against a scratch matrix; the Vue surfaces are asserted structurally, as the
// other docs-site tests do.
import * as assert from 'assert';
import { spawnSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const ROOT = resolve(__dirname, '../../../');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf-8');
const { buildRoadmap, requirementSummaries, compareReleases } = require('../../../scripts/roadmap.mjs');

const SPEC = [
  '# F99 — Example',
  '',
  '### Planned',
  '',
  '- **F99-FR-01** The tool MUST do one thing (e.g. this). Then more',
  '  detail on a second line.',
  '- **F99-FR-02** A `jstk x --y.z` option MUST exist. Extra.',
  '- **F99-FR-10** A third requirement MUST exist',
  '',
  '## Non-Functional Requirements',
].join('\n');

suite('[S10-SR-25] buildRoadmap — planned requirements by release, then by spec', () => {
  const specs = [{ id: 'F99', title: 'Example', content: SPEC }];

  test('opening sentences skip abbreviations and inline code, and span wrapped lines', () => {
    const summaries = requirementSummaries(SPEC);
    assert.strictEqual(summaries.get('F99-FR-01'), 'The tool MUST do one thing (e.g. this).');
    assert.strictEqual(summaries.get('F99-FR-02'), 'A `jstk x --y.z` option MUST exist.');
    assert.strictEqual(summaries.get('F99-FR-10'), 'A third requirement MUST exist', 'no full stop: the whole definition');
  });

  test('releases sort by version, numerically, with later last; overdue is not newer than the current version', () => {
    assert.ok(compareReleases('0.10.0', '0.9.0') > 0);
    assert.ok(compareReleases('later', '9.0.0') > 0);
    const roadmap = buildRoadmap({
      specs,
      currentVersion: '0.9.0',
      requirements: {
        'F99-FR-01': { status: 'planned', issues: [7, 3], plannedRelease: 'later' },
        'F99-FR-02': { status: 'planned', issues: [3], plannedRelease: '0.10.0' },
        'F99-FR-10': { status: 'planned', plannedRelease: '0.9.0' },
      },
    });
    assert.deepStrictEqual(roadmap.releases.map((r: { version: string }) => r.version), ['0.9.0', '0.10.0', 'later']);
    assert.deepStrictEqual(roadmap.releases.map((r: { overdue: boolean }) => r.overdue), [true, false, false]);
    const later = roadmap.releases[2];
    assert.deepStrictEqual(later.issues, [3, 7], 'distinct issues, sorted');
    assert.strictEqual(later.specs[0].title, 'Example');
    assert.strictEqual(later.specs[0].requirements[0].summary, 'The tool MUST do one thing (e.g. this).');
  });

  test('only planned requirements appear, and planned ones without a release are listed as not scheduled', () => {
    const roadmap = buildRoadmap({
      specs,
      currentVersion: '1.0.0',
      requirements: {
        'F99-FR-01': { status: 'implemented', issues: [1] },
        'F99-FR-02': { status: 'planned', issues: [2] },
        'F99-FR-10': { status: 'deferred' },
      },
    });
    assert.deepStrictEqual(roadmap.releases, []);
    assert.strictEqual(roadmap.unscheduled.count, 1);
    assert.strictEqual(roadmap.unscheduled.specs[0].requirements[0].id, 'F99-FR-02');
  });

  test('requirements are in natural ID order within a spec', () => {
    const roadmap = buildRoadmap({
      specs,
      currentVersion: '0.1.0',
      requirements: {
        'F99-FR-10': { status: 'planned', plannedRelease: '1.0.0' },
        'F99-FR-02': { status: 'planned', plannedRelease: '1.0.0' },
      },
    });
    assert.deepStrictEqual(
      roadmap.releases[0].specs[0].requirements.map((r: { id: string }) => r.id),
      ['F99-FR-02', 'F99-FR-10'],
    );
  });

  test('every planned requirement in the real matrix has a summary from its spec', () => {
    const specFiles = readdirSync(resolve(ROOT, 'specs'))
      .filter((f) => /^[FS]\d{2}-.*\.md$/.test(f))
      .map((f) => ({ id: f.slice(0, 3), title: f, content: read(`specs/${f}`) }));
    const matrix = JSON.parse(read('specs/traceability.json'));
    const roadmap = buildRoadmap({ requirements: matrix.requirements, specs: specFiles, currentVersion: '0.0.0' });
    for (const release of [...roadmap.releases, roadmap.unscheduled]) {
      for (const spec of release.specs) {
        for (const req of spec.requirements) {
          assert.ok(req.summary.length > 10, `${req.id} has no summary`);
        }
      }
    }
  });

  test('the page, loader and navigation are wired to the shared builder', () => {
    const loader = read('docs/.vitepress/roadmap.data.ts');
    assert.match(loader, /buildRoadmap\(/);
    assert.match(loader, /traceability\.json/);
    assert.match(loader, /package\.json/, 'overdue is judged against the published version');
    const page = read('docs/specs/roadmap.md');
    assert.match(page, /<UpcomingReleases \/>/);
    const view = read('docs/.vitepress/theme/UpcomingReleases.vue');
    for (const needle of ['overdue', 'Not scheduled', 'Nothing is scheduled', 'IssueLinks', 'InlineCode']) {
      assert.ok(view.includes(needle), `the view is missing ${needle}`);
    }
    assert.match(read('docs/.vitepress/theme/index.ts'), /app\.component\('UpcomingReleases'/);
    assert.strictEqual((read('docs/.vitepress/config.ts').match(/link: '\/specs\/roadmap'/g) ?? []).length, 2, 'nav and sidebar');
  });
});

suite('[S10-SR-26] spec pages show issues and the planned release', () => {
  test('the traceability table reads both planning fields from the loader', () => {
    const table = read('docs/.vitepress/theme/SpecTraceability.vue');
    assert.match(table, /<th>Issues<\/th>/);
    assert.match(table, /<IssueLinks :issues="req\.issues" \/>/);
    assert.match(table, /req\.plannedRelease/);
    assert.match(table, /\/specs\/roadmap#release-/, 'the release links to its section of the roadmap');
    const loader = read('docs/.vitepress/specs.data.ts');
    assert.match(loader, /issues: entry\.issues/);
    assert.match(loader, /plannedRelease: entry\.plannedRelease/);
  });
});

suite('[S11-SR-10][S11-SR-11] planning fields in the matrix and the checker', () => {
  const schema = JSON.parse(read('specs/traceability.schema.json'));
  let sandbox: string;

  /** A minimal repository the real checker can run in. */
  function setupSandbox(entry: Record<string, unknown>, version = '0.5.0'): void {
    sandbox = mkdtempSync(join(tmpdir(), 'trace-'));
    for (const dir of ['scripts', 'specs', 'src/test']) { mkdirSync(join(sandbox, dir), { recursive: true }); }
    for (const script of ['check-traceability.mjs', 'compare.mjs']) {
      copyFileSync(resolve(ROOT, 'scripts', script), join(sandbox, 'scripts', script));
    }
    writeFileSync(join(sandbox, 'package.json'), JSON.stringify({ version }));
    writeFileSync(join(sandbox, 'specs', 'F99-example.md'), '- **F99-FR-01** A thing MUST happen.\n');
    writeFileSync(join(sandbox, 'specs', 'traceability.json'), JSON.stringify({
      statuses: {}, requirements: { 'F99-FR-01': { impl: [], note: '', ...entry } },
    }));
  }
  const run = (...args: string[]) => spawnSync(process.execPath, [join(sandbox, 'scripts', 'check-traceability.mjs'), ...args], { encoding: 'utf-8' });

  teardown(() => { if (sandbox) { rmSync(sandbox, { recursive: true, force: true }); } });

  test('the schema declares issues as unique positive integers and plannedRelease as a version or later', () => {
    const props = schema.$defs.requirement.properties;
    assert.deepStrictEqual(props.issues.items, { type: 'integer', minimum: 1 });
    assert.strictEqual(props.issues.uniqueItems, true);
    const pattern = new RegExp(props.plannedRelease.pattern);
    assert.ok(pattern.test('0.25.0') && pattern.test('later'));
    assert.ok(!pattern.test('v0.25.0') && !pattern.test('0.25') && !pattern.test('next'));
  });

  test('--init preserves issues and plannedRelease', () => {
    setupSandbox({ status: 'planned', issues: [12], plannedRelease: '0.6.0' });
    assert.strictEqual(run('--init').status, 0);
    const entry = JSON.parse(readFileSync(join(sandbox, 'specs', 'traceability.json'), 'utf-8')).requirements['F99-FR-01'];
    assert.deepStrictEqual(entry.issues, [12]);
    assert.strictEqual(entry.plannedRelease, '0.6.0');
  });

  test('a schedule on a requirement that is not planned fails the check', () => {
    setupSandbox({ status: 'deferred', issues: [12], plannedRelease: '0.6.0' });
    const result = run();
    assert.strictEqual(result.status, 1);
    assert.match(result.stdout, /F99-FR-01 is "deferred" but still carries plannedRelease "0\.6\.0"/);
  });

  test('a release that has already shipped warns, and the check still passes', () => {
    setupSandbox({ status: 'planned', issues: [12], plannedRelease: '0.5.0' }, '0.5.0');
    const result = run();
    assert.strictEqual(result.status, 0, result.stdout);
    assert.match(result.stdout, /planned for 0\.5\.0, but 0\.5\.0 is already released/);
  });

  test('a future release, or later, passes without a warning', () => {
    for (const plannedRelease of ['0.10.0', 'later']) {
      setupSandbox({ status: 'planned', issues: [12], plannedRelease });
      const result = run();
      assert.strictEqual(result.status, 0, result.stdout);
      assert.ok(!/reschedule/.test(result.stdout), `${plannedRelease}: ${result.stdout}`);
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test('every scheduled requirement in the real matrix is planned and tracked by an issue', () => {
    const matrix = JSON.parse(read('specs/traceability.json'));
    for (const [id, entry] of Object.entries<{ status: string; issues?: number[]; plannedRelease?: string }>(matrix.requirements)) {
      if (!entry.plannedRelease) { continue; }
      assert.strictEqual(entry.status, 'planned', id);
      assert.ok(entry.issues?.length, `${id} is scheduled without an issue`);
    }
  });
});
