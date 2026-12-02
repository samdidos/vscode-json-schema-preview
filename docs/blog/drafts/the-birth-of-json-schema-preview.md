---
title: The birth of JSON Schema Preview
date: 2026-12-02
author: Samuel Cardinal
draft: true
---

> **DRAFT — not published.** This file lives under `docs/blog/drafts/`, which is
> excluded from the site build (`srcExclude` in `.vitepress/config.ts`). Edit it
> freely; when it's ready, move it up to `docs/blog/`, add it to the blog
> sidebar, and replace the "first post is on its way" placeholder in
> `docs/blog/index.md`.

# The birth of JSON Schema Preview

## A small itch

<!-- Your personal hook: the specific moment that made you start. One or two
honest sentences beat any polished intro. -->

JSON Schema is everywhere: config files, API contracts, CI pipelines. But
*reading* a schema is miserable. You open a `.schema.json`, scroll through nested
`$ref`s and `allOf`s, and you still can't answer the simple question: "what does
a valid document actually look like?" It gets worse when the schema sits behind
authentication. VS Code just shows a red squiggle and gives up.

It's not a critical problem. Nobody's production goes down because a schema is
hard to read. But it's a real one, and I kept running into it. So I wanted the
schema to explain itself, right there in the editor.

## From a preview pane to a toolkit

The first release, at the end of June 2026, did roughly that: open a schema and
get readable, live-updating documentation beside it.

Five months and 23 releases later, it has grown well past "preview". Today it can:

- **Read** a schema as documentation, with an outline and `$ref` navigation,
  including private schemas behind GitHub, Bearer or Basic auth.
- **Validate** JSON, YAML, TOML and JSONL against it, across the whole
  workspace, with quick fixes for common mistakes.
- **Evolve** it safely: a diff that tells you whether a change is *breaking*,
  migration between JSON Schema drafts, refactorings that keep the same documents
  valid, and test suites for the schema itself.
- **Generate** things: a schema from sample data, or types and sample data from
  a schema.
- **Talk to your AI agent** through deterministic tools, plus a handful of
  opt-in AI authoring commands (off by default, and checked before anything
  reaches your file).

Each of these deserves its own post, and they'll get one.

## Not just an extension anymore

What surprised me most is how far it got *outside* the editor. The same engine is
now published in four places:

- **[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=samdidos.json-schema-preview)**,
  the extension itself.
- **[Open VSX](https://open-vsx.org/extension/samdidos/json-schema-preview)**,
  for VSCodium, Cursor, Windsurf and other editors that install from it.
- **[npm: `json-schema-toolkit`](https://www.npmjs.com/package/json-schema-toolkit)**,
  a `jstk` CLI that validates, lints, diffs (with a compatibility gate), bundles
  and migrates schemas headlessly in CI.
- **[The MCP Registry](https://registry.modelcontextprotocol.io/?q=json-schema-toolkit)**,
  where `jstk mcp` serves the same tools to Claude Code, other IDEs or a CI bot.

Every release is built in CI with signed build provenance, so you can check that
what you install is what the repository built.

## Small project, short time, with AI

<!-- Your honest take: how did working with AI feel day to day? What
surprised you? Keep it short here; the deep dive is a later post. -->

I didn't build this alone, and I didn't build it by hand. Most of the code was
written with AI agents working alongside me. That's the main reason a side
project could cover this much ground in five months.

The catch is trust. An agent moving fast can also break things fast. So before
leaning on AI, I put the guardrails in place: every feature is written down as a
requirement before it's built, every requirement is traced to code and tests,
and a single quality gate runs on every commit and in CI, whoever wrote the
change. The AI accelerates; the gates decide what ships.

That setup is a story of its own, and probably the one I'm most eager to tell.

## Coming up

Posts I'm planning, roughly in this order:

<!-- Reorder / trim to match what you actually want to write. -->

- **Spec-driven development with AI agents**: requirements, traceability, and
  why the guarantees live in CI and git hooks rather than in any one AI tool.
- **Testing a VS Code extension for real**: an end-to-end suite in an actual
  VS Code on Linux and Windows, and the demo tests that "passed" while doing
  nothing.
- **One engine, four distribution channels**: shipping the same code as an
  extension, a CLI and an MCP server.
- **Is this schema change breaking?** The diff and the compatibility gate.
- **AI features that don't need to be trusted**: how AI output gets checked
  before it's offered.

---

_Want to try it? [Install it from the Marketplace](https://marketplace.visualstudio.com/items?itemName=samdidos.json-schema-preview)
or [Open VSX](https://open-vsx.org/extension/samdidos/json-schema-preview), or
run `npx json-schema-toolkit --help`. The whole project, specs, tests, CI and
all, is open on [GitHub](https://github.com/samdidos/vscode-json-schema-preview)._
