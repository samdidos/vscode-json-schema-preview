// S22 — advisory SonarQube Cloud code-quality analysis through Automatic
// Analysis. These tests pin the repository side of the integration to the
// spec: one committed scope, no CI scan, no credential, no coverage import.
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const exists = (rel: string): boolean => fs.existsSync(path.join(ROOT, rel));

const workflowDir = path.join(ROOT, '.github', 'workflows');
const workflowTexts = fs.readdirSync(workflowDir)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ file: f, text: fs.readFileSync(path.join(workflowDir, f), 'utf-8') }));

/** `.sonarcloud.properties` as a key → value map (comments and blanks dropped). */
const props: Record<string, string> = Object.fromEntries(
  read('.sonarcloud.properties')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

const PROJECT_KEY = 'samdidos_vscode-json-schema-preview';

suite('S22 — SonarQube Cloud code-quality analysis', () => {
  test('[S22-SR-01] relies on Automatic Analysis: no CI scan workflow or scanner config', () => {
    const scanners = workflowTexts.filter(({ text }) => /sonarqube-scan-action|sonarcloud-github-action|sonar-scanner/i.test(text));
    assert.deepStrictEqual(scanners.map((w) => w.file), [], 'a CI scan conflicts with Automatic Analysis');
    assert.ok(!exists('sonar-project.properties'), 'sonar-project.properties is the CI scanner\'s config');
  });

  test('[S22-SR-02] sends no coverage report and uploads nothing to code scanning', () => {
    const imports = Object.keys(props).filter((k) => /reportPaths$/.test(k));
    assert.deepStrictEqual(imports, [], 'c8 is the only coverage authority');
    // With no scanner in CI (SR-01) nothing of Sonar's reaches code scanning:
    // Scorecard's is the only SARIF upload (CodeQL uploads through its own action).
    const uploads = workflowTexts.filter(({ text }) => /upload-sarif/.test(text)).map((w) => w.file).sort();
    assert.deepStrictEqual(uploads, ['scorecard.yml']);
  });

  test('[S22-SR-03] the analysis scope is committed: sources and tests', () => {
    assert.deepStrictEqual(props['sonar.sources'].split(','), ['src', 'scripts', '.github']);
    assert.strictEqual(props['sonar.tests'], 'src/test');
    assert.match(props['sonar.exclusions'] ?? '', /(^|,)src\/test\/\*\*(,|$)/, 'tests must not be analysed as product code');
  });

  test('[S22-SR-05] the README shows the quality-gate badge for the project', () => {
    const badge = `[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=${PROJECT_KEY}&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=${PROJECT_KEY})`;
    assert.ok(read('README.md').includes(badge), 'README must carry the quality-gate badge linking to the dashboard');
  });

  test('[S22-SR-06] findings are never silenced with in-code suppressions', () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(rel); continue; }
        if (/\.(ts|mjs|js|ya?ml|sh)$/.test(entry.name) && /NOSONAR/.test(read(rel))) { offenders.push(rel); }
      }
    };
    for (const dir of ['src', 'scripts', '.github']) { walk(dir); }
    // This test file names the marker it forbids.
    assert.deepStrictEqual(offenders.filter((f) => !f.endsWith('codeQuality.test.ts')), []);
  });

  test('[S22-NFR-01] holds no credential: no Sonar token anywhere in the workflows', () => {
    const offenders = workflowTexts.filter(({ text }) => /SONAR_TOKEN|secrets\.SONAR/i.test(text));
    assert.deepStrictEqual(offenders.map((w) => w.file), []);
  });

  test('[S22-NFR-02] is not part of the local gate or the bootstrap step', () => {
    for (const script of ['scripts/verify.mjs', 'scripts/bootstrap.mjs']) {
      assert.doesNotMatch(read(script), /sonar/i, `${script} must not depend on SonarQube Cloud`);
    }
    const pkg = JSON.parse(read('package.json'));
    assert.ok(!Object.values(pkg.scripts as Record<string, string>).some((s) => /sonar/i.test(s)));
  });
});
