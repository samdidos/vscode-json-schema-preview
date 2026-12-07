#!/usr/bin/env node
// F26-FR-09..11 — the compat-gate action's glue. Finds the schema files a push
// or pull request changed, runs `jstk diff --check` on each against its version
// at the base commit, writes the job summary, and exits with the verdict.
// Node + git only (S15); every comparison is the CLI's (F26-FR-11).
//
// Inputs (environment): GATE_BASE (explicit commit to compare against; empty →
// derived from GATE_PR_BASE / GATE_PUSH_BEFORE, see resolveBase), GATE_SCHEMAS
// (newline-separated globs), GATE_STRICT ('true'/'false'), GATE_DEEP
// ('true'/'false': compare what external $refs point at, F26-FR-13), GATE_CLI
// (path to the built cli.js). Runs from any directory inside the checkout. Writes
// GITHUB_STEP_SUMMARY and GITHUB_OUTPUT when set.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const DEFAULT_SCHEMAS = ['**/*.schema.json', '**/*.schema.yaml', '**/*.schema.yml'];

/** `**` (any depth), `*` and `?` (within one path segment) → anchored RegExp. */
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      // `**/` matches zero or more whole directories; a bare `**` anything.
      if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/** Parse `git diff -z --name-status -M` output: NUL-separated fields, paths
 *  verbatim (no core.quotePath escaping of non-ASCII, tabs or newlines). */
function parseNameStatus(text) {
  const fields = text.split('\0');
  const changes = [];
  for (let i = 0; i < fields.length && fields[i];) {
    const kind = fields[i][0];
    if (kind === 'R' || kind === 'C') {
      changes.push({ kind, oldPath: fields[i + 1], path: fields[i + 2] });
      i += 3;
    } else {
      changes.push({ kind, oldPath: fields[i + 1], path: fields[i + 1] });
      i += 2;
    }
  }
  return changes;
}

// Node's default child-output cap is 1 MiB; a bundled schema or a large diff
// listing easily exceeds it, and the overflow would kill the gate (ENOBUFS).
const MAX_BUFFER = 512 * 1024 * 1024;
const GIT_OPTS = { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_BUFFER };
const git = (...args) => execFileSync('git', args, { ...GIT_OPTS, encoding: 'utf-8' });
/** A file's bytes at `rev`, untouched by any text decoding. */
const gitShow = (rev, file) => execFileSync('git', ['show', `${rev}:${file}`], GIT_OPTS);

/**
 * The commit to compare against. An explicit GATE_BASE wins. On a pull request
 * the checkout is GitHub's merge commit, whose first parent is the base branch
 * as merged — the event's `base.sha` can be older, and diffing against it would
 * attribute base-side schema changes to the PR. The parent is read from the
 * commit object, so a shallow (depth 1) checkout works too.
 */
function resolveBase() {
  const explicit = (process.env.GATE_BASE ?? '').trim();
  if (explicit) { return explicit; }
  const prBase = (process.env.GATE_PR_BASE ?? '').trim();
  if (prBase) {
    const parents = git('cat-file', '-p', 'HEAD').split('\n')
      .filter(l => l.startsWith('parent ')).map(l => l.slice('parent '.length).trim());
    return parents.length === 2 ? parents[0] : prBase;
  }
  return (process.env.GATE_PUSH_BEFORE ?? '').trim();
}

function ensureBase(base) {
  try { git('cat-file', '-e', `${base}^{commit}`); return; } catch { /* not fetched yet */ }
  try {
    git('fetch', '--no-tags', '--depth=1', 'origin', base);
  } catch (e) {
    const detail = e instanceof Error && 'stderr' in e ? String(e.stderr).trim() : String(e);
    throw new Error(`base commit ${base} is not reachable from origin — after a force-push the push's previous `
      + `commit may no longer exist; set the action's \`base\` input to compare against another commit. (${detail})`);
  }
}

/**
 * A path as a code span inside a table cell. A `|` would end the cell even in a
 * code span, so it is escaped — after any `\\`, so a trailing backslash cannot
 * swallow that escape. The span's backtick fence is longer than any backtick
 * run in the path, so a backtick cannot end it early either.
 */
function tableCode(text) {
  const escaped = text.replace(/[\\|]/g, '\\$&').replace(/[\r\n]/g, ' ');
  const fence = '`'.repeat(Math.max(0, ...(escaped.match(/`+/g) ?? []).map(run => run.length)) + 1);
  const pad = escaped.startsWith('`') || escaped.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${escaped}${pad}${fence}`;
}

const escapeHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * F26-FR-13 — deep mode needs the files a base schema references *as they
 * were at the base*, so the whole base commit is checked out once into a
 * detached worktree and each base schema is read in place there.
 */
function baseWorktree(base, scratch) {
  const dir = join(scratch, 'base-tree');
  worktreeGit('add', '--detach', '--quiet', dir, base);
  return dir;
}

/** git for the worktree, without an inherited GIT_INDEX_FILE: a caller's index
 *  (a hook's, often a relative path) must never become the new worktree's. */
function worktreeGit(...args) {
  const env = { ...process.env };
  delete env.GIT_INDEX_FILE;
  return execFileSync('git', ['worktree', ...args], { ...GIT_OPTS, encoding: 'utf-8', env });
}

function compare(cli, base, change, strict, scratch, tree) {
  if (change.kind === 'A') { return { ...change, verdict: 'new', report: 'New schema — nothing to compare against.' }; }
  if (change.kind === 'D') {
    return { ...change, verdict: 'breaking', report: 'Schema deleted — every document that relied on it loses its contract.' };
  }
  // Same basename as the original, so the report names the file and the CLI
  // picks the parser by its extension; one directory per file avoids clashes.
  let oldFile;
  if (tree) {
    oldFile = join(tree, change.oldPath);
  } else {
    const dir = mkdtempSync(join(scratch, 'base-'));
    oldFile = join(dir, basename(change.oldPath));
    writeFileSync(oldFile, gitShow(base, change.oldPath));
  }
  const args = [cli, 'diff', oldFile, change.path, '--check'];
  if (strict) { args.push('--strict'); }
  if (tree) { args.push('--deep'); }
  const run = spawnSync(process.execPath, args, { encoding: 'utf-8', maxBuffer: MAX_BUFFER });
  if (run.error) { return { ...change, verdict: 'error', report: `Could not run the CLI: ${run.error.message}` }; }
  const report = (run.stdout || run.stderr || '').trim();
  const verdict = { 0: 'compatible', 1: 'breaking', 2: 'unknown' }[run.status] ?? 'error';
  return { ...change, verdict, report };
}

const ICON = { compatible: '✅', breaking: '⛔', unknown: '⚠️', new: '🆕', error: '❌' };

function overall(results) {
  for (const v of ['error', 'breaking', 'unknown']) {
    if (results.some(r => r.verdict === v)) { return v; }
  }
  return 'compatible';
}

function renderSummary(results, verdict, base) {
  const headline = {
    compatible: '✅ Backward-compatible — no changed schema breaks existing documents',
    breaking: '⛔ NOT backward-compatible',
    unknown: '⚠️ Compatibility unknown — strict mode could not prove every change safe',
    error: '❌ A schema could not be compared',
  }[verdict];
  const lines = [`## JSON Schema compatibility gate`, '', `**${headline}** (against \`${base.slice(0, 12)}\`)`, ''];
  if (!results.length) { return [...lines, 'No changed schema files matched.', ''].join('\n'); }
  lines.push('| File | Verdict |', '| --- | --- |');
  for (const r of results) {
    lines.push(`| ${tableCode(r.kind === 'R' ? `${r.oldPath} → ${r.path}` : r.path)} | ${ICON[r.verdict]} ${r.verdict} |`);
  }
  lines.push('');
  for (const r of results) {
    lines.push(`<details><summary>${escapeHtml(r.path)}</summary>`, '', `<pre>${escapeHtml(r.report)}</pre>`, '', '</details>', '');
  }
  return lines.join('\n');
}

function main() {
  const strict = (process.env.GATE_STRICT ?? '').trim().toLowerCase() === 'true';
  const deep = (process.env.GATE_DEEP ?? '').trim().toLowerCase() === 'true';
  const cli = process.env.GATE_CLI;
  const patterns = (process.env.GATE_SCHEMAS ?? '').split('\n').map(s => s.trim()).filter(Boolean);
  const globs = (patterns.length ? patterns : DEFAULT_SCHEMAS).map(globToRegExp);
  const setOutput = (k, v) => { if (process.env.GITHUB_OUTPUT) { appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); } };
  const summarise = md => { if (process.env.GITHUB_STEP_SUMMARY) { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`); } };

  if (!cli) { console.error('compat-gate: GATE_CLI is not set.'); return 64; }
  // Paths from git are relative to the repository root, wherever the step runs.
  process.chdir(git('rev-parse', '--show-toplevel').trim());
  const base = resolveBase();
  if (!base || /^0+$/.test(base)) {
    console.log('compat-gate: no base commit (first push of a branch?) — nothing to compare.');
    summarise('## JSON Schema compatibility gate\n\nNo base commit to compare against.');
    setOutput('verdict', 'compatible');
    return 0;
  }

  try {
    ensureBase(base);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`compat-gate: ${message}`);
    summarise(`## JSON Schema compatibility gate\n\n**❌ No base to compare against**\n\n<pre>${escapeHtml(message)}</pre>`);
    setOutput('verdict', 'breaking');
    return 1;
  }
  const matches = p => globs.some(g => g.test(p));
  const changes = parseNameStatus(git('diff', '-z', '--name-status', '-M', base, 'HEAD'))
    .filter(c => ['A', 'M', 'R', 'D'].includes(c.kind) && (matches(c.path) || matches(c.oldPath)));

  const scratch = mkdtempSync(join(tmpdir(), 'compat-gate-'));
  let results;
  let tree;
  try {
    let treeError;
    if (deep && changes.some(c => c.kind === 'M' || c.kind === 'R')) {
      try { tree = baseWorktree(base, scratch); } catch (e) {
        treeError = `Could not check out the base commit for a deep comparison: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    // One file that cannot be read is that file's error, not a crash that
    // loses every other file's verdict and the job summary.
    results = changes.map(c => {
      if (treeError && (c.kind === 'M' || c.kind === 'R')) { return { ...c, verdict: 'error', report: treeError }; }
      try { return compare(cli, base, c, strict, scratch, tree); } catch (e) {
        return { ...c, verdict: 'error', report: `Could not compare: ${e instanceof Error ? e.message : String(e)}` };
      }
    });
  } finally {
    if (tree) { try { worktreeGit('remove', '--force', tree); } catch { /* removed with the scratch dir below */ } }
    rmSync(scratch, { recursive: true, force: true });
    if (tree) { try { worktreeGit('prune'); } catch { /* best effort */ } }
  }

  const verdict = overall(results);
  const md = renderSummary(results, verdict, base);
  console.log(md);
  summarise(md);
  setOutput('verdict', verdict === 'error' ? 'breaking' : verdict);
  return { compatible: 0, breaking: 1, unknown: 2, error: 1 }[verdict];
}

process.exitCode = main();
