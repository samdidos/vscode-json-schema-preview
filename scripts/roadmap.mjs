// S10-SR-25 — the Upcoming releases view, as pure data. Groups the matrix's
// requirements by their S11-SR-10 `release`, then by spec, and
// joins each requirement with the opening sentence of its definition in the
// spec file. Plain Node with no imports, so the docs loader and the unit tests
// share one implementation (as with spec-effort.mjs).

/** `- **ID** text…` up to the next bullet, heading or blank line. */
const DEFINITION = /^- \*\*([FS]\d{2}-(?:FR|NFR|SR)-\d+)\*\*\s+([\s\S]*?)(?=\n- |\n#|\n\n|(?![\s\S]))/gm;

/**
 * The opening sentence of every requirement defined in `content`, keyed by ID.
 * A sentence ends at a full stop followed by white space, outside inline code
 * and not ending an abbreviation (`e.g.`, `i.e.`, `etc.`, `vs.`);
 * a definition with no such stop is returned whole.
 */
export function requirementSummaries(content) {
  const summaries = new Map();
  for (const [, id, body] of content.matchAll(DEFINITION)) {
    if (summaries.has(id)) continue;
    const text = body.replace(/\s*\n\s*/g, ' ').trim();
    summaries.set(id, firstSentence(text));
  }
  return summaries;
}

function firstSentence(text) {
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '`') inCode = !inCode;
    else if (!inCode && c === '.' && (i + 1 === text.length || /\s/.test(text[i + 1]))
      && !/\b(?:e\.g|i\.e|etc|vs)$/.test(text.slice(0, i))) {
      return text.slice(0, i + 1);
    }
  }
  return text;
}

/** Numeric MAJOR.MINOR.PATCH comparison; `later` sorts after every version. */
export function compareReleases(a, b) {
  if (a === b) return 0;
  if (a === 'later') return 1;
  if (b === 'later') return -1;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** Natural order for requirement IDs, so F03-FR-9 precedes F03-FR-10. */
function byId(a, b) {
  return a.id.localeCompare(b.id, 'en', { numeric: true });
}

const DONE = new Set(['implemented', 'manual']);

/**
 * Releases still to ship (newer than `currentVersion`, then `later`), each
 * with every requirement whose `release` names it, done or not. A published
 * release appears only while it still holds planned work, marked overdue;
 * its finished requirements are history and are left out.
 *
 * @param {object} input
 * @param {Record<string, {status: string, issues?: number[], release?: string}>} input.requirements
 *   the matrix's `requirements` map
 * @param {{id: string, title: string, content: string}[]} input.specs the spec files
 * @param {string} input.currentVersion the latest published version (package.json)
 */
export function buildRoadmap({ requirements, specs, currentVersion }) {
  const specById = new Map(specs.map((s) => [s.id, s]));
  const summaries = new Map();
  for (const spec of specs) {
    for (const [id, text] of requirementSummaries(spec.content)) summaries.set(id, text);
  }

  const releases = new Map();
  const unscheduled = [];
  for (const [id, entry] of Object.entries(requirements)) {
    const release = entry.release;
    const done = DONE.has(entry.status);
    if (!done && entry.status !== 'planned') continue;
    const published = release !== undefined && release !== 'later' && compareReleases(release, currentVersion) <= 0;
    if (done && (release === undefined || published)) continue;
    const item = { id, status: entry.status, summary: summaries.get(id) ?? '', issues: entry.issues ?? [] };
    if (release === undefined) {
      unscheduled.push(item);
      continue;
    }
    if (!releases.has(release)) releases.set(release, []);
    releases.get(release).push(item);
  }

  const groupBySpec = (items) => {
    const groups = new Map();
    for (const item of [...items].sort(byId)) {
      const specId = item.id.slice(0, 3);
      if (!groups.has(specId)) {
        groups.set(specId, { id: specId, title: specById.get(specId)?.title ?? specId, requirements: [] });
      }
      groups.get(specId).requirements.push(item);
    }
    return [...groups.values()];
  };
  const issuesOf = (items) => [...new Set(items.flatMap((i) => i.issues))].sort((a, b) => a - b);

  return {
    currentVersion,
    releases: [...releases.keys()].sort(compareReleases).map((version) => {
      const items = releases.get(version);
      return {
        version,
        overdue: version !== 'later' && compareReleases(version, currentVersion) <= 0,
        count: items.length,
        done: items.filter((i) => DONE.has(i.status)).length,
        issues: issuesOf(items),
        specs: groupBySpec(items),
      };
    }),
    unscheduled: { count: unscheduled.length, issues: issuesOf(unscheduled), specs: groupBySpec(unscheduled) },
  };
}
