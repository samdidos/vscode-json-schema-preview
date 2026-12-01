#!/usr/bin/env node
// Checks whether Stryker can run on mocha 12 yet — the blocker behind the
// `mocha` major-version ignore rule in .github/dependabot.yml (issue #258):
// @stryker-mutator/mocha-runner (through 10.1.1) requires
// `mocha/lib/cli/run-helpers` without an extension, mocha 12 ships it as
// `run-helpers.cjs`, and Stryker dies with `Cannot find TestRunner plugin
// "mocha"`.
//
// Stryker's peer range (`mocha: ">= 7.2 < 13"`) already claims mocha 12, so a
// peer-range check would report the blocker cleared when it is not. This
// probe does the real thing instead (S09-SR-12): it checks out HEAD into a
// scratch git worktree, installs the lockfile there, overlays the *latest*
// mocha and @stryker-mutator/* packages, and runs `stryker run --dryRunOnly`.
// The working tree and its node_modules are never touched.
//
// Exit status: 0 when a verdict was reached (either way), 1 when the probe
// itself could not run (git or npm failed). The verdict goes to stdout and,
// on CI, to a `supported` step output the watch workflow fails on.
//
// Run standalone: node scripts/check-stryker-mocha-support.mjs

import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BLOCKED_MAJOR = 12;
const PACKAGES = [
  'mocha',
  '@stryker-mutator/core',
  '@stryker-mutator/mocha-runner',
  '@stryker-mutator/typescript-checker',
];

/** Runs a command; returns its exit status. `shell` resolves npm/npx on Windows. */
function run(command, cwd, { quiet = false } = {}) {
  console.log(`$ ${command}`);
  const result = spawnSync(command, { cwd, shell: true, stdio: quiet ? 'ignore' : 'inherit' });
  return result.status ?? 1;
}

function mustRun(command, cwd) {
  const status = run(command, cwd);
  if (status !== 0) throw new Error(`\`${command}\` exited ${status}`);
}

const installedVersion = (dir, name) =>
  JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf-8')).version;

function writeOutput(supported) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `supported=${supported}\n`);
}

function main() {
  const scratch = mkdtempSync(join(tmpdir(), 'stryker-mocha-probe-'));
  let worktree = false;
  try {
    mustRun(`git worktree add --detach "${scratch}" HEAD`, ROOT);
    worktree = true;
    // --ignore-scripts for the same reason as scripts/bootstrap.mjs (keytar).
    mustRun('npm ci --ignore-scripts --no-audit --no-fund', scratch);
    const latest = PACKAGES.map((name) => `${name}@latest`).join(' ');
    mustRun(`npm install --no-save --ignore-scripts --no-audit --no-fund ${latest}`, scratch);

    const versions = Object.fromEntries(PACKAGES.map((name) => [name, installedVersion(scratch, name)]));
    console.log('\nStryker × mocha probe');
    console.log('─'.repeat(48));
    for (const [name, version] of Object.entries(versions)) console.log(`  ${name}@${version}`);
    console.log('─'.repeat(48));

    if (Number(versions.mocha.split('.')[0]) < BLOCKED_MAJOR) {
      console.log(`✗ The latest mocha is ${versions.mocha}, below ${BLOCKED_MAJOR} — nothing to probe yet.`);
      writeOutput(false);
      return;
    }

    const supported = run('npx stryker run --dryRunOnly', scratch) === 0;
    console.log('─'.repeat(48));
    console.log(supported
      ? `✓ Stryker ${versions['@stryker-mutator/core']} dry-runs cleanly on mocha ${versions.mocha} — the mocha pin and its dependabot.yml ignore rule can be lifted (#258).`
      : `✗ Stryker ${versions['@stryker-mutator/core']} still fails its dry run on mocha ${versions.mocha} — leave the pin in place.`);
    writeOutput(supported);
  } finally {
    if (worktree) run(`git worktree remove --force "${scratch}"`, ROOT, { quiet: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  main();
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
