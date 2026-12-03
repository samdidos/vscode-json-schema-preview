// S22 — advisory SonarQube Cloud code-quality analysis. These tests pin the
// workflow and analysis scope to the spec so the integration cannot quietly
// grow into a blocking gate, a second coverage authority, or a security scanner.
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const YAML = require('yaml');

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

type Step = { name?: string; id?: string; if?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = { permissions?: Record<string, string>; steps: Step[] };

const workflowText = read('.github/workflows/sonarqube.yml');
const workflow = YAML.parse(workflowText);
const job: Job = workflow.jobs.sonarqube;
const scan = (): Step | undefined => job.steps.find((s) => (s.uses ?? '').startsWith('SonarSource/sonarqube-scan-action@'));
const checkout = (): Step | undefined => job.steps.find((s) => (s.uses ?? '').startsWith('actions/checkout@'));

/** `sonar-project.properties` as a key → value map (comments and blanks dropped). */
const props: Record<string, string> = Object.fromEntries(
  read('sonar-project.properties')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
);

suite('S22 — SonarQube Cloud code-quality analysis', () => {
  test('[S22-SR-01] runs on pushes to main, pull requests to main and manual dispatch, with full history', () => {
    assert.deepStrictEqual(workflow.on.push.branches, ['main']);
    assert.deepStrictEqual(workflow.on.pull_request.branches, ['main']);
    assert.ok('workflow_dispatch' in workflow.on);
    assert.ok(scan(), 'the job must run the SonarQube scan action');
    assert.strictEqual(checkout()?.with?.['fetch-depth'], 0, 'new-code detection needs blame over the full history');
  });

  test('[S22-SR-02] coverage is excluded rather than imported or gated', () => {
    assert.strictEqual(props['sonar.coverage.exclusions'], '**/*');
    const imports = Object.keys(props).filter((k) => /reportPaths$/.test(k));
    assert.deepStrictEqual(imports, [], 'no coverage report may be imported — c8 is the coverage authority');
  });

  test('[S22-SR-02] nothing is uploaded to code scanning and no security permission is requested', () => {
    assert.doesNotMatch(workflowText, /security-events/);
    assert.ok(job.steps.every((s) => !(s.uses ?? '').includes('upload-sarif')));
  });

  test('[S22-SR-03] the analysis scope is committed: project, organization, sources and tests', () => {
    assert.ok(props['sonar.projectKey'], 'sonar.projectKey');
    assert.ok(props['sonar.organization'], 'sonar.organization');
    assert.deepStrictEqual(props['sonar.sources'].split(','), ['src', 'scripts', '.github']);
    assert.strictEqual(props['sonar.tests'], 'src/test');
    assert.match(props['sonar.exclusions'] ?? '', /(^|,)src\/test\/\*\*(,|$)/, 'tests must not be analysed as product code');
  });

  test('[S22-SR-04] skips with a warning, never fails, when the token is unavailable', () => {
    const check = job.steps[0];
    assert.strictEqual(check.id, 'token');
    assert.strictEqual(check.env?.SONAR_TOKEN, '${{ secrets.SONAR_TOKEN }}');
    assert.match(check.run ?? '', /-z "\$SONAR_TOKEN"/);
    assert.match(check.run ?? '', /::warning[^\n]*SonarQube Cloud/);
    assert.doesNotMatch(check.run ?? '', /exit 1/);
    for (const step of job.steps.slice(1)) {
      assert.strictEqual(step.if, "steps.token.outputs.present == 'true'", `${step.name ?? step.uses} must be skipped without the token`);
    }
  });

  test('[S22-SR-05] stays advisory: no quality-gate wait and no continue-on-error', () => {
    assert.notStrictEqual(props['sonar.qualitygate.wait'], 'true');
    assert.doesNotMatch(JSON.stringify(scan()?.with ?? {}), /qualitygate\.wait=true/);
    assert.ok(job.steps.every((s) => !('continue-on-error' in s)));
    assert.ok(!('continue-on-error' in job));
  });

  test('[S22-SR-06] the README shows the quality-gate badge for the configured project', () => {
    const readme = read('README.md');
    const key = props['sonar.projectKey'];
    const badge = `[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=${key}&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=${key})`;
    assert.ok(readme.includes(badge), 'README must carry the quality-gate badge linking to the dashboard');
  });

  test('[S22-NFR-01] holds only read permissions, SHA-pins actions and reads the token from a secret', () => {
    assert.deepStrictEqual(workflow.permissions, { contents: 'read' });
    assert.strictEqual(job.permissions, undefined, 'the job must not widen the workflow permissions');
    for (const step of job.steps.filter((s) => s.uses)) {
      assert.match(step.uses ?? '', /@[0-9a-f]{40}$/, `${step.uses} must be pinned to a full commit SHA`);
    }
    assert.match(workflowText, /sonarqube-scan-action@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
    assert.strictEqual(scan()?.env?.SONAR_TOKEN, '${{ secrets.SONAR_TOKEN }}');
  });

  test('[S22-NFR-02] is not part of the local gate or the bootstrap step', () => {
    for (const script of ['scripts/verify.mjs', 'scripts/bootstrap.mjs']) {
      assert.doesNotMatch(read(script), /sonar/i, `${script} must not depend on SonarQube Cloud`);
    }
    const pkg = JSON.parse(read('package.json'));
    assert.ok(!Object.values(pkg.scripts as Record<string, string>).some((s) => /sonar/i.test(s)));
  });
});
