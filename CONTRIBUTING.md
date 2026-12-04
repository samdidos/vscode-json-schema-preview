# Contributing

We love your input! We want to make contributing to this project as easy and transparent as possible.

## Summary of the contribution flow

```
    ┌───────────────────────┐
    │                       │
    │    Open an issue      │
    │  (a bug report or a   │
    │   feature request)    │
    │                       │
    └───────────────────────┘
               ⇩
    ┌───────────────────────┐
    │                       │
    │  Open a Pull Request  │
    │   (only after issue   │
    │     is approved)      │
    │                       │
    └───────────────────────┘
               ⇩
    ┌───────────────────────┐
    │                       │
    │   Your changes will   │
    │     be merged and     │
    │ published on the next │
    │        release        │
    │                       │
    └───────────────────────┘
```

## Code of Conduct

Please [read the full text](./CODE_OF_CONDUCT.md) so that you can understand what sort of behaviour is expected.

## Development

```bash
npm install        # install dependencies (also sets up git hooks via husky)
npm run compile    # single webpack build
npm run watch      # rebuild on change
```

Press `F5` in VS Code to launch the Extension Development Host.

### Quality gate

`npm run verify` is the single source of truth for the local gate — run it before
pushing. It chains lint, type-check, and tests with coverage, and the same gate
runs in CI.

| Command | What it does |
|---|---|
| `npm run verify` | Full gate: lint + type-check + tests + coverage |
| `npm run lint` | ESLint over `src/**/*.ts` |
| `npm run lint:workflows` | actionlint over `.github/workflows/*.yml` (needs `actionlint`, Go, or Docker) |
| `npx tsc --noEmit` | TypeScript strict type-check |
| `npm test` | Unit tests (mocha + sinon; `vscode` is mocked, no VS Code download) |
| `npm run test:coverage` | Unit tests with c8 coverage (all four axes must stay **≥ 80 %**) |
| `npm run test:e2e` | Playwright end-to-end demos (also generate the docs GIFs) |
| `npm run test:mutation` | StrykerJS mutation testing (report in `reports/mutation/`) |
| `npm run knip` | Report unused files, exports, and dependencies |
| `npm run compile` | Production webpack bundle |

Coverage must not regress below 80 % on statements, branches, functions, and
lines. A few files that are genuinely webview-HTML or subprocess-bound are
excluded — see `c8.exclude` in `package.json`.

See [`MATURITY.md`](./MATURITY.md) for a dated scorecard of the project's
engineering and AI-agent-integration maturity.

### Commit gate

A Husky `pre-commit` hook runs `npm run verify`, and a `commit-msg` hook enforces
Conventional Commits via commitlint. Bypass intentionally with
`git commit --no-verify`. The gate also runs in CI, so the hook is a convenience,
not the only guarantee.

### Docs site

The VitePress site lives in `docs/`:

```bash
npm run docs:install   # install the site's dependencies
npm run docs:dev       # local dev server with hot reload
npm run docs:build     # production build
```

### AI-assisted contributions

`AGENTS.md` is the source of truth for AI coding agents (Claude Code reads it via
`CLAUDE.md`, which imports it). The project deliberately favours tool- and
model-agnostic standards — see the "Agnosticity & standardization" section there.

## Conventional commits

This project follows [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#summary).
Pull request titles must follow the specification.

- `fix:` — bug fix, triggers a PATCH release
- `feat:` — new feature, triggers a MINOR release
- `build:` / `ci:` — build system, dependencies, or CI; no release
- `test:` — tests only, no release
- `docs:` — documentation only, no release
- `chore:` / `refactor:` — housekeeping or refactoring, no release

Add `!` for a MAJOR release (e.g. `feat!:`).

The type, not the scope, decides whether a change reaches the release notes:
release-please lists only `feat` and `fix` (and breaking changes) in
`CHANGELOG.md`, which is what Marketplace and npm users read. Use them only for
a change someone using the extension, the `jstk` CLI, the MCP server or the
compat-gate Action can observe. A fix to the documentation site is `docs:`, a
fix to a workflow is `ci:`, even when it fixes a real bug — `fix(docs):` would
put a website correction in the extension's changelog.

If a squash-merged PR got the wrong type, don't revert it: edit the merged
PR's description to end with a release-please override block, and the next
release PR picks it up:

```
BEGIN_COMMIT_OVERRIDE
docs: blog post dates and home page fixes from a site review
END_COMMIT_OVERRIDE
```

## License

By contributing you agree that your submissions are under the same
[MIT License](./LICENSE.md) that covers the project.
