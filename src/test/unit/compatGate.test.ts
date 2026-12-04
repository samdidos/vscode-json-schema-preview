// F26-FR-09..11 — the compat-gate GitHub Action. gate.mjs runs end to end in a
// throwaway git repository, against a stub CLI whose exit code is driven by the
// new schema's content, so these tests pin the action's own logic (selection,
// renames, deletions, summary, exit code) independently of the classifier.
import * as assert from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../../../');
const GATE = path.join(ROOT, 'compat-gate', 'gate.mjs');
const ACTION = path.join(ROOT, 'compat-gate', 'action.yml');

/** Stand-in for `jstk diff <old> <new> --check [--strict]`: breaking when the
 *  new file says BREAK, unknown (only with --strict) when it says UNKNOWN. */
const STUB_CLI = `
const fs = require('fs');
const [, , cmd, oldFile, newFile, ...flags] = process.argv;
if (cmd !== 'diff' || !flags.includes('--check')) { process.exit(64); }
fs.readFileSync(oldFile);
const text = fs.readFileSync(newFile, 'utf-8');
if (text.includes('BREAK')) { console.log('BREAKING ' + newFile); process.exit(1); }
if (text.includes('UNKNOWN') && flags.includes('--strict')) { console.log('UNKNOWN'); process.exit(2); }
if (text.includes('BAD')) { console.error('cannot parse'); process.exit(65); }
console.log('compatible <&>');
`;

interface Run { code: number | null; stdout: string; summary: string; output: string }

suite('[F26-FR-09] compat-gate action — changed schemas against the base', () => {
  let repo: string;
  let base: string;
  const git = (...args: string[]) => execFileSync('git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, encoding: 'utf-8' }).trim();
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };

  setup(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
    git('init', '-q');
    write('cli.js', STUB_CLI);
    write('api.schema.json', '{}');
    write('nested/deep/item.schema.yaml', 'a: 1');
    // Distinct contents, so git's rename detection pairs the right files.
    write('old.schema.json', '{"title":"old"}');
    write('gone.schema.json', '{"title":"gone"}');
    write('other.json', '{}');
    git('add', '-A');
    git('commit', '-qm', 'base');
    base = git('rev-parse', 'HEAD');
  });
  teardown(() => fs.rmSync(repo, { recursive: true, force: true }));

  const commit = () => { git('add', '-A'); git('commit', '-qm', 'change'); };
  const run = (env: Record<string, string> = {}, cwd = repo): Run => {
    const summaryFile = path.join(repo, '.summary');
    const outputFile = path.join(repo, '.output');
    const r = spawnSync(process.execPath, [GATE], {
      cwd, encoding: 'utf-8',
      env: {
        ...process.env, GATE_BASE: base, GATE_CLI: path.join(repo, 'cli.js'), GATE_SCHEMAS: '', GATE_STRICT: 'false',
        GITHUB_STEP_SUMMARY: summaryFile, GITHUB_OUTPUT: outputFile, ...env,
      },
    });
    const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : '');
    return { code: r.status, stdout: r.stdout, summary: read(summaryFile), output: read(outputFile) };
  };

  test('compares only changed files that match the default globs, at any depth', () => {
    write('api.schema.json', '{"ok":1}');
    write('nested/deep/item.schema.yaml', 'a: 2');
    write('other.json', '{"BREAK":1}');
    commit();
    const r = run();
    assert.strictEqual(r.code, 0, r.stdout);
    assert.match(r.summary, /\| `api\.schema\.json` \| ✅ compatible \|/);
    assert.match(r.summary, /\| `nested\/deep\/item\.schema\.yaml` \| ✅ compatible \|/);
    assert.doesNotMatch(r.summary, /other\.json/, 'a non-schema file is not compared');
    assert.strictEqual(r.output, 'verdict=compatible\n');
  });

  test('honours custom globs', () => {
    write('other.json', '{"BREAK":1}');
    commit();
    const r = run({ GATE_SCHEMAS: 'other.json\n' });
    assert.strictEqual(r.code, 1);
    assert.match(r.summary, /other\.json/);
  });

  test('compares a renamed file with its old path, lists new files, and counts deletions as breaking', () => {
    git('mv', 'old.schema.json', 'renamed.schema.json');
    git('rm', '-q', 'gone.schema.json');
    write('fresh.schema.json', '{"BREAK":1}');
    commit();
    const r = run();
    assert.match(r.summary, /\| `old\.schema\.json → renamed\.schema\.json` \| ✅ compatible \|/);
    assert.match(r.summary, /\| `fresh\.schema\.json` \| 🆕 new \|/, 'a new schema is never compared');
    assert.match(r.summary, /\| `gone\.schema\.json` \| ⛔ breaking \|/);
    assert.strictEqual(r.code, 1);
  });

  test('escapes a `|` in a file name so the summary table keeps its columns', function () {
    if (process.platform === 'win32') { this.skip(); } // `|` is not a legal Windows file name character
    write('we|ird.schema.json', '{}');
    commit();
    const r = run();
    assert.match(r.summary, /\| `we\\\|ird\.schema\.json` \| 🆕 new \|/);
  });

  test('escapes a backslash before a `|`, so it cannot cancel the pipe\'s escape', function () {
    if (process.platform === 'win32') { this.skip(); }
    write('a\\|b.schema.json', '{}');
    commit();
    const r = run();
    // `\\` then `\|`: both escaped, the cell boundary survives.
    assert.match(r.summary, /\| `a\\\\\\\|b\.schema\.json` \| 🆕 new \|/);
  });

  test('fences a backtick in a file name with a longer code span', function () {
    if (process.platform === 'win32') { this.skip(); }
    write('tick`s.schema.json', '{}');
    commit();
    assert.match(run().summary, /\| ``tick`s\.schema\.json`` \| 🆕 new \|/);
  });

  test('compares a schema whose name is not ASCII rather than skipping it', () => {
    // git quotes such names (core.quotePath) unless asked for raw output (-z).
    write('café.schema.json', '{}');
    git('add', '-A');
    git('commit', '-qm', 'add');
    base = git('rev-parse', 'HEAD');
    write('café.schema.json', '{"BREAK":1}');
    commit();
    const r = run();
    assert.strictEqual(r.code, 1, r.stdout);
    assert.match(r.summary, /\| `café\.schema\.json` \| ⛔ breaking \|/);
  });

  test('runs from a subdirectory of the checkout (working-directory)', () => {
    write('nested/deep/item.schema.yaml', 'a: 2');
    commit();
    const r = run({}, path.join(repo, 'nested'));
    assert.strictEqual(r.code, 0, r.stdout);
    assert.match(r.summary, /\| `nested\/deep\/item\.schema\.yaml` \| ✅ compatible \|/);
  });

  test('on a pull request, compares against the base as merged, not the event\'s older base SHA', () => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD');
    git('checkout', '-qb', 'feature');
    write('api.schema.json', '{"ok":1}');
    commit();
    git('checkout', '-q', main);
    // The base branch moves after the event: this break is not the PR's.
    write('old.schema.json', '{"BREAK":1}');
    commit();
    git('-c', 'user.name=t', 'merge', '-q', '--no-ff', '--no-edit', 'feature');
    const r = run({ GATE_BASE: '', GATE_PR_BASE: base });
    assert.strictEqual(r.code, 0, r.stdout);
    assert.match(r.summary, /\| `api\.schema\.json` \| ✅ compatible \|/);
    assert.doesNotMatch(r.summary, /old\.schema\.json/);
  });

  test('falls back to the event\'s base SHA, then the push\'s previous commit, when HEAD is not a merge', () => {
    write('api.schema.json', '{"BREAK":1}');
    commit();
    assert.strictEqual(run({ GATE_BASE: '', GATE_PR_BASE: base }).code, 1);
    assert.strictEqual(run({ GATE_BASE: '', GATE_PUSH_BEFORE: base }).code, 1);
  });

  test('a base commit that cannot be fetched fails with a message naming it, not a stack trace', () => {
    const missing = 'deadbeef'.repeat(5);
    const r = run({ GATE_BASE: missing });
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.output, 'verdict=breaking\n');
    assert.match(r.summary, new RegExp(`No base to compare against[\\s\\S]*${missing}`));
    assert.match(r.summary, /force-push/);
  });

  test('passes when there is no base commit to compare against', () => {
    const r = run({ GATE_BASE: '0000000000000000000000000000000000000000' });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.output, 'verdict=compatible\n');
    assert.strictEqual(run({ GATE_BASE: '' }).code, 0, 'no event base either');
  });
});

suite('[F26-FR-10] compat-gate action — verdict, summary, exit code', () => {
  let repo: string;
  let base: string;
  const git = (...args: string[]) => execFileSync('git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, encoding: 'utf-8' }).trim();

  setup(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'cli.js'), STUB_CLI);
    fs.writeFileSync(path.join(repo, 'a.schema.json'), '{}');
    git('add', '-A');
    git('commit', '-qm', 'base');
    base = git('rev-parse', 'HEAD');
  });
  teardown(() => fs.rmSync(repo, { recursive: true, force: true }));

  const change = (text: string, env: Record<string, string> = {}) => {
    fs.writeFileSync(path.join(repo, 'a.schema.json'), text);
    git('commit', '-qam', 'change');
    const summary = path.join(repo, '.summary');
    const output = path.join(repo, '.output');
    fs.rmSync(summary, { force: true });
    fs.rmSync(output, { force: true });
    const r = spawnSync(process.execPath, [GATE], {
      cwd: repo, encoding: 'utf-8',
      env: { ...process.env, GATE_BASE: base, GATE_CLI: path.join(repo, 'cli.js'), GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, ...env },
    });
    return { code: r.status, summary: fs.readFileSync(summary, 'utf-8'), output: fs.readFileSync(output, 'utf-8') };
  };

  test('fails with exit 1 and verdict=breaking on a breaking change, headline first', () => {
    const r = change('{"BREAK":1}');
    assert.strictEqual(r.code, 1);
    assert.strictEqual(r.output, 'verdict=breaking\n');
    const lines = r.summary.split('\n').filter(Boolean);
    assert.match(lines[1], /NOT backward-compatible/);
  });

  test('an unclassified change passes by default but fails under strict with verdict=unknown', () => {
    assert.strictEqual(change('{"UNKNOWN":1}').code, 0);
    const strict = change('{"UNKNOWN":2}', { GATE_STRICT: 'true' });
    assert.strictEqual(strict.code, 2);
    assert.strictEqual(strict.output, 'verdict=unknown\n');
  });

  test('an unparseable schema fails the step rather than passing silently', () => {
    const r = change('{"BAD":1}');
    assert.strictEqual(r.code, 1);
    assert.match(r.summary, /could not be compared/);
  });

  test('compares a schema larger than Node\'s 1 MiB child-output default', () => {
    // A bundled schema easily passes 1 MiB; reading it back through `git show`
    // must not hit the default maxBuffer (ENOBUFS) and crash the gate.
    fs.writeFileSync(path.join(repo, 'a.schema.json'), JSON.stringify({ description: 'x'.repeat(3 * 1024 * 1024) }));
    git('commit', '-qam', 'large');
    base = git('rev-parse', 'HEAD');
    const r = change('{"fine":1}');
    assert.strictEqual(r.code, 0, r.summary);
    assert.strictEqual(r.output, 'verdict=compatible\n');
  });

  test('escapes each file\'s report into the summary', () => {
    const r = change('{"fine":1}');
    assert.match(r.summary, /<pre>compatible &lt;&amp;&gt;<\/pre>/);
  });
});

suite('[F26-FR-11] compat-gate action — wraps the CLI built from its own ref', () => {
  const action = fs.readFileSync(ACTION, 'utf-8');
  const gate = fs.readFileSync(GATE, 'utf-8');

  test('builds the CLI from the action checkout and points the gate at it', () => {
    assert.match(action, /working-directory: \$\{\{ github\.action_path \}\}\/\.\./);
    assert.match(action, /npm ci --ignore-scripts/);
    assert.match(action, /npm run build:cli/);
    assert.match(action, /GATE_CLI: \$\{\{ github\.action_path \}\}\/\.\.\/cli\/dist\/cli\.js/);
    assert.doesNotMatch(action, /npx|json-schema-toolkit@/, 'nothing is fetched from a registry at run time');
  });

  test('takes the Node version as an input, since that Node stays on the job\'s PATH', () => {
    assert.match(action, /^  node-version:\n/m);
    assert.match(action, /node-version: \$\{\{ inputs\.node-version \}\}/);
  });

  test('every action it uses is pinned to a commit SHA', () => {
    const directives = action.split('\n').filter(l => !l.trim().startsWith('#')).join('\n');
    for (const [, ref] of directives.matchAll(/uses: [^@\s]+@(\S+)/g)) {
      assert.match(ref, /^[0-9a-f]{40}$/);
    }
  });

  test('the glue imports only Node built-ins and runs the CLI\'s diff --check', () => {
    for (const [, spec] of gate.matchAll(/from '([^']+)'/g)) {
      assert.match(spec, /^node:/, `${spec} is not a Node built-in`);
    }
    assert.match(gate, /'diff', oldFile, change\.path, '--check'/);
  });

  test('ships outside the .vsix', () => {
    const ignore = fs.readFileSync(path.join(ROOT, '.vscodeignore'), 'utf-8').split('\n');
    assert.ok(ignore.includes('compat-gate/**'));
  });
});

suite('[F26-FR-12] compat-gate action — cached, self-tested in CI, watched by Dependabot', () => {
  const YAML = require('yaml');
  const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

  test('caches ~/.npm under a key derived from the action\'s own lockfile, before the build', () => {
    const steps: Array<{ id?: string; uses?: string; run?: string; with?: Record<string, string> }> = YAML.parse(read('compat-gate/action.yml')).runs.steps;
    const key = steps.findIndex((s) => s.id === 'npm-cache');
    const cache = steps.findIndex((s) => /^actions\/cache@[0-9a-f]{40}$/.test(s.uses ?? ''));
    const build = steps.findIndex((s) => (s.run ?? '').includes('npm ci'));
    assert.match(steps[key].run ?? '', /sha256sum "\$GITHUB_ACTION_PATH\/\.\.\/package-lock\.json"/);
    assert.strictEqual(steps[cache].with?.path, '~/.npm');
    assert.strictEqual(steps[cache].with?.key, '${{ steps.npm-cache.outputs.key }}');
    assert.ok(key < cache && cache < build);
  });

  test('ci.yml runs the action from the checkout on a fixture and asserts a compatible verdict', () => {
    const job = YAML.parse(read('.github/workflows/ci.yml')).jobs['compat-gate'];
    assert.ok(job, 'ci.yml has a compat-gate job');
    assert.strictEqual(job.if, "needs.changes.outputs.src == 'true'");
    const gate = job.steps.find((s: { uses?: string }) => s.uses === './compat-gate');
    assert.ok(gate, 'uses: ./compat-gate');
    assert.strictEqual(gate.with.base, '${{ steps.fixture.outputs.base }}');
    const last = job.steps[job.steps.length - 1];
    assert.strictEqual(last.env.VERDICT, '${{ steps.gate.outputs.verdict }}');
    assert.match(last.run, /test "\$VERDICT" = compatible/);
  });

  test('Dependabot watches the action\'s pinned actions, with both groups', () => {
    const entry = YAML.parse(read('.github/dependabot.yml')).updates
      .find((u: { 'package-ecosystem': string }) => u['package-ecosystem'] === 'github-actions');
    assert.deepStrictEqual(entry.directories, ['/', '/compat-gate']);
    const appliesTo = Object.values(entry.groups).map((g) => (g as { 'applies-to': string })['applies-to']).sort();
    assert.deepStrictEqual(appliesTo, ['security-updates', 'version-updates']);
  });
});
