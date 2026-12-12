# Change Log

All notable changes to the "json-schema-preview" extension will be documented in this file.

## [0.26.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.25.0...v0.26.0) (2026-12-08)


### Features

* custom meta-schemas and dialects ([#352](https://github.com/samdidos/vscode-json-schema-preview/issues/352)) ([21c8541](https://github.com/samdidos/vscode-json-schema-preview/commit/21c854151f7e2dc0bc0afb72a0a8c79fb6b10078))
* **diff:** deep mode that compares what external $refs point at ([#350](https://github.com/samdidos/vscode-json-schema-preview/issues/350)) ([10cb74f](https://github.com/samdidos/vscode-json-schema-preview/commit/10cb74f60a44315bd126e3881fe9ee34cab45819))
* **lint:** rules for schemas that are valid but cannot be right ([#348](https://github.com/samdidos/vscode-json-schema-preview/issues/348)) ([fc3beb5](https://github.com/samdidos/vscode-json-schema-preview/commit/fc3beb5130c72220d9f9d4296aca6d706ef31c66))
* **sample:** generate invalid cases that each break one constraint ([#349](https://github.com/samdidos/vscode-json-schema-preview/issues/349)) ([f88be5d](https://github.com/samdidos/vscode-json-schema-preview/commit/f88be5d1e706af855187c98fd33f18bc92652acf))
* watch modes — bundle sync, re-validate and re-test on schema save ([#351](https://github.com/samdidos/vscode-json-schema-preview/issues/351)) ([e7a758f](https://github.com/samdidos/vscode-json-schema-preview/commit/e7a758f545f37d873bca6edfd40f7b437910d697))

## [0.25.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.24.0...v0.25.0) (2026-12-06)


### Features

* **cli:** several files, globs and CI report formats for validate and lint ([#340](https://github.com/samdidos/vscode-json-schema-preview/issues/340)) ([343b74d](https://github.com/samdidos/vscode-json-schema-preview/commit/343b74d68592919dec05a70bd11c4279d5b10a13)), closes [#330](https://github.com/samdidos/vscode-json-schema-preview/issues/330)
* **outline:** optionally expand $ref targets in the schema outline ([#335](https://github.com/samdidos/vscode-json-schema-preview/issues/335)) ([33fde06](https://github.com/samdidos/vscode-json-schema-preview/commit/33fde06932b21bec5157bae0a0a8eaf14aff3c40))


### Bug Fixes

* **bundle:** no absolute paths in bundles, and point back-references into the root ([#337](https://github.com/samdidos/vscode-json-schema-preview/issues/337)) ([34d7971](https://github.com/samdidos/vscode-json-schema-preview/commit/34d797147d3e64bd0f11267db3ca4f6293785edb)), closes [#325](https://github.com/samdidos/vscode-json-schema-preview/issues/325)
* **mcp:** confine jstk mcp tools to their roots, with --no-network to keep them offline ([#336](https://github.com/samdidos/vscode-json-schema-preview/issues/336)) ([6ce760e](https://github.com/samdidos/vscode-json-schema-preview/commit/6ce760ece8cb184636c8d02145f553c087b08e17))
* **mcp:** start the editor's MCP server with every workspace folder as a root ([#341](https://github.com/samdidos/vscode-json-schema-preview/issues/341)) ([03cb3e0](https://github.com/samdidos/vscode-json-schema-preview/commit/03cb3e0e7c3b37f70a54882e9737e3609b341a7a))
* review fixes for 0.25.0 (multi-file names, symlinked files in globs, mcp relative paths) ([#346](https://github.com/samdidos/vscode-json-schema-preview/issues/346)) ([84c1295](https://github.com/samdidos/vscode-json-schema-preview/commit/84c1295ad312ae47d8f18b7d5fef753bee120bf1))
* **sample:** sample required recursive properties, and contains beside prefixItems ([#338](https://github.com/samdidos/vscode-json-schema-preview/issues/338)) ([91910b0](https://github.com/samdidos/vscode-json-schema-preview/commit/91910b0c5578775a8ec52dcbcc0b952d7c259946)), closes [#326](https://github.com/samdidos/vscode-json-schema-preview/issues/326)
* **validation:** give \s, \S and . their ECMA-262 meaning on RE2 ([#339](https://github.com/samdidos/vscode-json-schema-preview/issues/339)) ([e9b8fec](https://github.com/samdidos/vscode-json-schema-preview/commit/e9b8fec18d65b14e2812f9a9cc36d30d0d717e95)), closes [#327](https://github.com/samdidos/vscode-json-schema-preview/issues/327)

## [0.24.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.23.0...v0.24.0) (2026-12-05)


### Features

* **catalog:** offer to bind a suggested catalog schema on unbound files ([#289](https://github.com/samdidos/vscode-json-schema-preview/issues/289)) ([fedfbb7](https://github.com/samdidos/vscode-json-schema-preview/commit/fedfbb7ec98a7bb6f95e831b6e8126c45294ba74))
* **ci:** add a compat-gate GitHub Action for pull requests ([#291](https://github.com/samdidos/vscode-json-schema-preview/issues/291)) ([026d05f](https://github.com/samdidos/vscode-json-schema-preview/commit/026d05fe6e9954c8d3b493e68cee7a0cc05731d3))
* **navigation:** complete $ref values while typing ([#290](https://github.com/samdidos/vscode-json-schema-preview/issues/290)) ([a85364f](https://github.com/samdidos/vscode-json-schema-preview/commit/a85364fd8db1ab5e8055e8a7316d8e2bca86bcf7))


### Bug Fixes

* **agent-tools:** call typed toolkit operations instead of the CLI's argv parser ([#321](https://github.com/samdidos/vscode-json-schema-preview/issues/321)) ([77174e0](https://github.com/samdidos/vscode-json-schema-preview/commit/77174e08da7ab6bf2606f088b88f3b8206909291))
* **docs:** blog post dates, home Get it section, and rendering fixes from a site review ([#315](https://github.com/samdidos/vscode-json-schema-preview/issues/315)) ([445182e](https://github.com/samdidos/vscode-json-schema-preview/commit/445182e4ff7de90e5a678102e1e31845459743b2))
* licence notices, and review fixes across the editor, refactorings, AI, preview, config and TOML ([#320](https://github.com/samdidos/vscode-json-schema-preview/issues/320)) ([bb383d2](https://github.com/samdidos/vscode-json-schema-preview/commit/bb383d21ac5064ee8e373aa4d72e30b7ddff996c))
* **migrate:** merge dependency keywords instead of overwriting existing ones ([#322](https://github.com/samdidos/vscode-json-schema-preview/issues/322)) ([dcd9c44](https://github.com/samdidos/vscode-json-schema-preview/commit/dcd9c44268f3e6e51cec323bbaa37b29b50a7745))
* validation, diff, lint and release hardening before 0.24.0 ([#319](https://github.com/samdidos/vscode-json-schema-preview/issues/319)) ([0f2732e](https://github.com/samdidos/vscode-json-schema-preview/commit/0f2732ea012aa8011d9442fd26b71f4162be06f0))
* **validation:** test each pattern with its own expression, and stop refusing lookaround patterns ([#332](https://github.com/samdidos/vscode-json-schema-preview/issues/332)) ([cd17a74](https://github.com/samdidos/vscode-json-schema-preview/commit/cd17a745da61086a9342ac15382e785fed95c49c))

## [0.23.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.22.0...v0.23.0) (2026-12-01)


### Features

* **migration:** report unsupported recursive reference keywords ([#304](https://github.com/samdidos/vscode-json-schema-preview/issues/304)) ([18bcb49](https://github.com/samdidos/vscode-json-schema-preview/commit/18bcb49f89334d232c15e11785a7c3e2fa4534b8))


### Bug Fixes

* **deps:** bump cross-spawn past GHSA-ghv9-86vm-4v8m ([#309](https://github.com/samdidos/vscode-json-schema-preview/issues/309)) ([e49fe03](https://github.com/samdidos/vscode-json-schema-preview/commit/e49fe033210d3010077f6945ab5556ae71518b7b))

## [0.22.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.21.0...v0.22.0) (2026-11-26)


### Features

* **mcp:** publish the CLI's MCP server to the official MCP Registry ([#298](https://github.com/samdidos/vscode-json-schema-preview/issues/298)) ([409780e](https://github.com/samdidos/vscode-json-schema-preview/commit/409780ee60394357de4fe2448dfa600ae8a4be28))
* **release:** allow an Open VSX-only run for an existing release ([#293](https://github.com/samdidos/vscode-json-schema-preview/issues/293)) ([c2aca99](https://github.com/samdidos/vscode-json-schema-preview/commit/c2aca9911b7d3874876b5223d72cb8cdf1c7a07a)), closes [#254](https://github.com/samdidos/vscode-json-schema-preview/issues/254)
* **release:** publish each release to Open VSX ([#288](https://github.com/samdidos/vscode-json-schema-preview/issues/288)) ([bd40974](https://github.com/samdidos/vscode-json-schema-preview/commit/bd409742ba2507c6c4e04a98a2960366ec607e8c))


### Bug Fixes

* **mcp:** pin the CLI version the MCP server definition launches ([#287](https://github.com/samdidos/vscode-json-schema-preview/issues/287)) ([8989c8d](https://github.com/samdidos/vscode-json-schema-preview/commit/8989c8de5fca91c96185001f0724b974b1e4cf47))

## [0.21.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.20.0...v0.21.0) (2026-11-23)


### Features

* navigate inline schema bindings ([#274](https://github.com/samdidos/vscode-json-schema-preview/issues/274)) ([cc0b578](https://github.com/samdidos/vscode-json-schema-preview/commit/cc0b5784ac973520b3dc36036844fbc260a2456c))
* **quickfix:** fix YAML, TOML and JSONL files, and fix all at once ([fb39493](https://github.com/samdidos/vscode-json-schema-preview/commit/fb39493c12205604b495b1b43fe84ba7c223e7c3))
* **quickfix:** suggest renaming a near-miss property name ([ce3ebed](https://github.com/samdidos/vscode-json-schema-preview/commit/ce3ebed8f23c7ac79d2b3727e989fbf55c2861d9))
* **toml:** locate validation errors on the exact TOML key ([ca34fba](https://github.com/samdidos/vscode-json-schema-preview/commit/ca34fba6f8bbe9f9525dd2352aea23ae0fbe370b))


### Bug Fixes

* contribute the JSON Schema submenu to editor/title once ([#282](https://github.com/samdidos/vscode-json-schema-preview/issues/282)) ([6661849](https://github.com/samdidos/vscode-json-schema-preview/commit/66618495ae12fb9143af38ec87fe13e25eb259cb))
* **deps:** override minimatch and glob past their advisories ([cc739b1](https://github.com/samdidos/vscode-json-schema-preview/commit/cc739b19cf3b664c514a581becfeaa33bc3db4e7))
* **deps:** pin mocha to 11 so Stryker runs, and patch high advisories ([d0a19b1](https://github.com/samdidos/vscode-json-schema-preview/commit/d0a19b193ae09660917daa4ec80115dc7039d442))
* name the status-bar entries, ignore the inline $schema key in validation, re-record stale demos ([#278](https://github.com/samdidos/vscode-json-schema-preview/issues/278)) ([c9b5f4e](https://github.com/samdidos/vscode-json-schema-preview/commit/c9b5f4ebb25ecb572e88c074f382c1a8ebbd8f17))
* **schema:** treat YAML with syntax errors as unparseable ([426ac90](https://github.com/samdidos/vscode-json-schema-preview/commit/426ac90574c3d88acb0148e5198c3e0c4654ecc5))


### Performance Improvements

* read a leading yaml-language-server directive without parsing ([#283](https://github.com/samdidos/vscode-json-schema-preview/issues/283)) ([1969831](https://github.com/samdidos/vscode-json-schema-preview/commit/19698318eb75ce5cb17e73c6cf1176639770cab5))

## [0.20.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.19.0...v0.20.0) (2026-09-10)

### Highlights

The largest feature release so far: schema **test suites**, **refactorings**, an
**outline**, **agent tools**, and **opt-in AI authoring**. Most of it landed in a
single commit (`56cbbde`), so the generated list below understates it — this
section is the readable summary.

**Schema test suites.** Write a `*.schema.test.json` next to a schema and run
*JSON Schema: Run Schema Tests*. Cases assert that a document validates or
fails, and a failing case can name the keyword it expects — so a test cannot
pass for the wrong reason. Also available as `jstk test`, and the workspace
sweep now checks suites alongside schemas and data.

**Refactorings** (JSON/JSONC). *Extract to `$defs…`*, *Inline this `$ref`*, and
*Remove Unused Definitions*, plus rename (<kbd>F2</kbd>) and find-all-references
across `$ref`s. Every refactoring preserves which documents validate: the ones
that could not make that guarantee — inlining a `$ref` with siblings, recursion,
or a non-local target — refuse with a reason instead of silently changing
meaning.

**Outline.** Schemas now populate the Outline view, breadcrumbs, and Go to
Symbol, with required properties marked and `$ref` targets shown without
expanding.

**Agent tools over MCP.** Eight deterministic tools — `jsonschema_validate`,
`lint`, `diff`, `bundle`, `infer`, `sample`, `coverage`, `test` — exposed both as
VS Code language-model tools and over MCP. They are argv builders over the same
CLI, so an agent and a human cannot get different answers.

**AI authoring — off by default.** Six commands (*Describe Properties*, *Draft a
Schema from a Description*, *Enrich Inferred Schema*, *Explain This Finding*,
*Generate Realistic Sample Data*, *Write Migration Notes*). Nothing reaches a
model unless you set `jsonschema.ai.enabled`; with it off, the commands explain
that and make no request. Results are verified before they are applied, and each
lands as one undoable edit.

**New settings**

| Setting | Default | What it does |
|---|---|---|
| `jsonschema.ai.enabled` | `false` | Master switch for every AI command |
| `jsonschema.ai.maxAttempts` | `3` | Retries when a result fails verification |
| `jsonschema.schemaDetection` | `auto` | `auto` \| `filename` \| `strict` — how a file is judged to be a schema |
| `jsonschema.validation.onSave` | `off` | `off` \| `bound` \| `always` — silent re-validation on save |
| `jsonschema.compat.codeLens` | `true` | Breaking-change lens against Git `HEAD` |

**Note on the entries below.** Most of the `demos`/`gifs` items are internal
recording infrastructure, not user-facing changes: all 17 demos moved to one
ffmpeg encoder (~28 MB → ~3.4 MB) and `canvas` was dropped, so `npm ci` no
longer needs a native build.



### Features

* **demos:** add nine missing feature demos and place them in the docs ([41647a5](https://github.com/samdidos/vscode-json-schema-preview/commit/41647a5f2fdbafb69d6d576dc5118abe6eb5b349))
* **demos:** add outline and schema-tests demos, record the coverage audit ([a859f82](https://github.com/samdidos/vscode-json-schema-preview/commit/a859f82f8641b3c6369c656bc195d9394e948126))
* **detection:** add the jsonschema.schemaDetection preference ([17a2eca](https://github.com/samdidos/vscode-json-schema-preview/commit/17a2eca6db2f5c3e123824203e22d550a2ef8a2e))
* finish the analysis follow-ups — inference enrichment, MCP distribution, quiet confirmations ([d152a83](https://github.com/samdidos/vscode-json-schema-preview/commit/d152a835e855ca81068913636448891b25afb1d4))
* **specs:** schema tests, refactorings, outline, agent tools & AI authoring ([56cbbde](https://github.com/samdidos/vscode-json-schema-preview/commit/56cbbde531d06c4bbd1b5820786034da19c62f76))


### Bug Fixes

* **config:** create the config file atomically, and rebuild the F08 demo ([909d79e](https://github.com/samdidos/vscode-json-schema-preview/commit/909d79ebc45f2cdc7352e8586297b1a34714c25d))
* **demos:** drop the two demos recording proved undemoable ([b2aa834](https://github.com/samdidos/vscode-json-schema-preview/commit/b2aa8343e17a109aa6d0ac9b096fe13f05053220))
* **demos:** force the quick-fix click in the schema-cache smoke twin ([1760bed](https://github.com/samdidos/vscode-json-schema-preview/commit/1760bedf581a14927bc245d855390003b2346612))
* **demos:** keep the preview on screen through the showcase narrative ([636c1e1](https://github.com/samdidos/vscode-json-schema-preview/commit/636c1e10496abc332369c74fef46e21f1fb70999))
* **demos:** let the preview assertion wait for the render it follows ([36c2f91](https://github.com/samdidos/vscode-json-schema-preview/commit/36c2f91d2f5d72297cfa2929ee5a3131421cf5e0))
* **demos:** make the validation demo validate, and show every demo somewhere ([ad93d3a](https://github.com/samdidos/vscode-json-schema-preview/commit/ad93d3ab11250203d809a264547c3493b8f912a6))
* **demos:** reach Generate Types through the JSON Schema submenu ([61489d4](https://github.com/samdidos/vscode-json-schema-preview/commit/61489d4473aa88b41b233821925d4cc75a5317d1))
* **demos:** repair the three demos that failed their first recording ([c704d9d](https://github.com/samdidos/vscode-json-schema-preview/commit/c704d9d47a76bb2390ac086fc3afc6223f9c88bb))
* **demos:** stop aiming the showcase cursor at a hover-only close button ([a3f3e11](https://github.com/samdidos/vscode-json-schema-preview/commit/a3f3e11f0e7b3cfed20df4546a1759d8ffbcebbf))
* **deps:** raise the fast-uri and qs override floors past new advisories ([0322a7c](https://github.com/samdidos/vscode-json-schema-preview/commit/0322a7c173be3741855d2fe3d4166a0470191958))
* **F29:** confine suite-supplied schema and fixture paths to the workspace ([861c117](https://github.com/samdidos/vscode-json-schema-preview/commit/861c1178b9c631c37cecddb2c5c34f8172b6a95d))
* linear-time format checks, no unused exports, knip in the local gate ([60819d3](https://github.com/samdidos/vscode-json-schema-preview/commit/60819d31ab446629e879db62b3f168f407d738a4))
* **status-bar:** bound the whole binding label at 20 characters ([d57ec41](https://github.com/samdidos/vscode-json-schema-preview/commit/d57ec41be97beb7e9287adfa3986b65a43c36979))


### Performance Improvements

* **gifs:** encode every demo with ffmpeg's palette pipeline, drop canvas ([2c0f2b2](https://github.com/samdidos/vscode-json-schema-preview/commit/2c0f2b2fcf6e39d2866c52f90d48914f1064f562))

## [0.19.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.18.0...v0.19.0) (2026-09-01)


### Features

* **ci:** add path-scoped docs build & audit job (S09-SR-09/10) ([f1cd902](https://github.com/samdidos/vscode-json-schema-preview/commit/f1cd9028d8107f849ded011dea398e80b0eda040))
* **ci:** watch typescript-eslint for TS7 peer support ([af455bc](https://github.com/samdidos/vscode-json-schema-preview/commit/af455bc21b7f9868a19a4f6aaad0374fbbd64b26))


### Bug Fixes

* **deps:** group Dependabot security-update PRs too ([4e9d42f](https://github.com/samdidos/vscode-json-schema-preview/commit/4e9d42f1f0c61934a37c52e229e5ca16a966ffd6))
* **deps:** patch nanoid/postcss CVEs; group Dependabot PRs per ecosystem ([8fb1ce2](https://github.com/samdidos/vscode-json-schema-preview/commit/8fb1ce2d42ff13587f1da28edd9c87282bb8ceb6))

## [0.18.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.17.2...v0.18.0) (2026-08-11)


### Features

* **ci:** manual GIF-refresh override, plus a real CI-found fix for the showcase demo ([#182](https://github.com/samdidos/vscode-json-schema-preview/issues/182)) ([8cec0c6](https://github.com/samdidos/vscode-json-schema-preview/commit/8cec0c6dc1a8063878a7ba3915671196af6f89e2))
* **preview:** make scroll sync bidirectional (F28) ([d38b43e](https://github.com/samdidos/vscode-json-schema-preview/commit/d38b43ed65f56fa5df69e102cd63e04e5a290e90))
* **preview:** section-accurate scroll sync + native find in preview (F28, F01) ([d7ba583](https://github.com/samdidos/vscode-json-schema-preview/commit/d7ba58321f52e14fa8f5016da744ceb814c1760c))
* **preview:** sync preview scroll position with schema editor (F28) ([dfbdc65](https://github.com/samdidos/vscode-json-schema-preview/commit/dfbdc65e138e1e1559214450e88c375257ff2033))


### Bug Fixes

* **test:** make maturity predicate test git-scope-agnostic under Stryker ([c5c601f](https://github.com/samdidos/vscode-json-schema-preview/commit/c5c601f0bfa85be9baec4a4d9bb1bfa65d0879b8))

## [0.17.2](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.17.1...v0.17.2) (2026-08-06)


### Bug Fixes

* **ci:** collect metric refreshes into one bi-weekly standing PR ([027722c](https://github.com/samdidos/vscode-json-schema-preview/commit/027722c068ff4456648c2a0aad22f9d7ae0534b0))
* **ci:** refresh repo metrics inside the release PR, bi-weekly otherwise ([851c6af](https://github.com/samdidos/vscode-json-schema-preview/commit/851c6af3dd481711f8564ffc163babc648603208))
* **ci:** refresh repo metrics only when a release actually tagged ([d1a84c7](https://github.com/samdidos/vscode-json-schema-preview/commit/d1a84c766e222ef6c4083c6bb525026582de23f7))
* **deps:** bump fast-uri override past 3.1.4 to close High-severity Snyk finding ([dce5e75](https://github.com/samdidos/vscode-json-schema-preview/commit/dce5e751567661df686ef1a0c26390685b6e23a7))
* **deps:** raise brace-expansion and undici overrides past new High-severity advisories ([f084a4e](https://github.com/samdidos/vscode-json-schema-preview/commit/f084a4e839e08ad89edea4ce06b42846b3d49923))
* **dora:** match the changelog heading with a static pattern ([09357e9](https://github.com/samdidos/vscode-json-schema-preview/commit/09357e9377370577cc1f76446b6159a36a9df5df))

## [0.17.1](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.17.0...v0.17.1) (2026-08-01)


### Bug Fixes

* **dora:** refresh dora.json for the v0.17.0 release ([8922df2](https://github.com/samdidos/vscode-json-schema-preview/commit/8922df2edaf7570d9a0ebd62dedb1ab27ffe9e51))
* refresh dora.json and reorder DORA recompute before tests ([e86670f](https://github.com/samdidos/vscode-json-schema-preview/commit/e86670fd4129e9545cdfd668a80928558aadd0a5))

## [0.17.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.16.0...v0.17.0) (2026-07-27)


### Features

* **docs:** add requirement lifecycle stamps and publish the mutation score ([c015639](https://github.com/samdidos/vscode-json-schema-preview/commit/c01563955a2631fe8e98c6ad4285ca03aac78607))
* **docs:** chart estimate ageing and demo coverage on the insights page ([9d66f9b](https://github.com/samdidos/vscode-json-schema-preview/commit/9d66f9bb75c31d1b33ea045b1d1b2871a846c12c))
* **docs:** make the spec matrix sortable by column ([f8b61ab](https://github.com/samdidos/vscode-json-schema-preview/commit/f8b61ab69a75865526a09601b38f39e0a9e7e664))
* **docs:** replace the insights RICE table with charts, move the bar into the matrix ([862bd6a](https://github.com/samdidos/vscode-json-schema-preview/commit/862bd6a2f91485b6bb954733bfca6c1aa5f161d9))
* **hooks:** add SessionStart reminder to keep PR branches rebased and green ([a67764b](https://github.com/samdidos/vscode-json-schema-preview/commit/a67764b779c80b24045f58b0b0beac5f4e462c7a))
* **preview:** support jsonschema.config VS Code setting as config alternative ([8c17c6a](https://github.com/samdidos/vscode-json-schema-preview/commit/8c17c6ac35a6a499db4f0b9320d52bf93bb1aff1))
* **S10:** add a Release column to the spec matrix ([6620c3a](https://github.com/samdidos/vscode-json-schema-preview/commit/6620c3a278f9078016f19bdcaabbc91d2cd88c40))
* **S10:** add Created and Updated columns to the spec matrix ([92bd421](https://github.com/samdidos/vscode-json-schema-preview/commit/92bd42173ee2b1bca3239fdd4e7d6fb192a0761c))
* **specs:** attribute defects via a Fixes: commit trailer, and close CI gaps ([efd676d](https://github.com/samdidos/vscode-json-schema-preview/commit/efd676d355170ba293cbffa3990495bc89c3861a))
* **specs:** per-spec change history, release-scoped demo/GIF selection, concurrent verify gate ([a647c5d](https://github.com/samdidos/vscode-json-schema-preview/commit/a647c5dfbbfdf1e07ac35977ccf473d2a634be85))


### Bug Fixes

* **ci:** make the maturity step block on a broken scorer, not on a moved score ([a39344d](https://github.com/samdidos/vscode-json-schema-preview/commit/a39344de586c6efc6efc17ae97b149084f22640d))
* **ci:** stop reporting failed jobs as green, and earn the check back ([451ae7b](https://github.com/samdidos/vscode-json-schema-preview/commit/451ae7b1d2d763414dd4c13e8caec565bf3bf9a2))
* **docs:** fetch full git history so per-spec change history is correct ([4633cea](https://github.com/samdidos/vscode-json-schema-preview/commit/4633cea272abb942b698f046fe5c14204b0cf2ae))
* **dora:** refresh delivery metrics on release, not on an unrelated weekly clock ([bb1fb76](https://github.com/samdidos/vscode-json-schema-preview/commit/bb1fb7661f0daf17e022b399ba2edf1840e33678))
* **maturity:** stop five checks scoring a silent zero, and publish the score ([b4e0cee](https://github.com/samdidos/vscode-json-schema-preview/commit/b4e0cee298280282a721c37756551ca78b4f00d4))
* **test:** compare dora.json freshness against the latest git tag, not package.json ([6615081](https://github.com/samdidos/vscode-json-schema-preview/commit/6615081af5c58457c04e5a635f7152fad8ce5deb))
* **test:** exempt generated artifacts from the probed-path assertion ([4c94984](https://github.com/samdidos/vscode-json-schema-preview/commit/4c9498455cb35b90313b1122859faecdd6cf55e5))

## [0.16.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.15.0...v0.16.0) (2026-07-25)


### Features

* **docs:** surface spec metrics in the matrix, sidebar and a new insights page ([8062968](https://github.com/samdidos/vscode-json-schema-preview/commit/80629687e06ea61cd12c3927a873a4cefec4e394))
* **F24:** ref graph node detail + recovered bundle origin ([b060d92](https://github.com/samdidos/vscode-json-schema-preview/commit/b060d9219e03fde94e710d0371283ee8746a6c13))
* **F27:** infer --to draft selection, coverage multi-file input ([19c8070](https://github.com/samdidos/vscode-json-schema-preview/commit/19c8070e14de8ce16a6c11402684fc8d90c412d9))
* **specs:** add advisory customer-value estimates per feature (S16) ([0c74297](https://github.com/samdidos/vscode-json-schema-preview/commit/0c74297efe9fa621f7a7aa75956d11dc71d26db1))

## [0.15.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.14.0...v0.15.0) (2026-07-24)


### Features

* **ref-graph:** resolve remote $refs in the $ref dependency graph ([f0c88eb](https://github.com/samdidos/vscode-json-schema-preview/commit/f0c88eb0e48c31f39005f038b036c239bad07666))
* **S09:** run actionlint locally too, closing the CI/local parity gap ([096341d](https://github.com/samdidos/vscode-json-schema-preview/commit/096341db4de8a4fc0f5835de8975c18b9e6e5074))
* **S15:** rewrite .claude/hooks/*.sh as Node (S15-SR-05) ([c5bee30](https://github.com/samdidos/vscode-json-schema-preview/commit/c5bee308d88c7c32ae5067c56dfa0bba2f8194c8))
* **S15:** rewrite bootstrap.sh and lint-workflows.sh as Node ([584aa1a](https://github.com/samdidos/vscode-json-schema-preview/commit/584aa1a2ec54b13f3501b750e8f3724feeede1de))
* **S15:** rewrite sync-readme-badges.py as Node (S15-SR-06) ([11ead20](https://github.com/samdidos/vscode-json-schema-preview/commit/11ead2031ffff3648c8aaf2daad82f412920f6d3))


### Bug Fixes

* **auth:** treat an unauthenticated GitHub 404 as auth-required ([c0d2269](https://github.com/samdidos/vscode-json-schema-preview/commit/c0d2269dade7faaf069555765fb94b3fd009bb17))
* **binding:** never hide the Generate Schema wand for an existing binding ([3a71cdc](https://github.com/samdidos/vscode-json-schema-preview/commit/3a71cdc838755f99ff3546f45638f0d466a223c1))
* **security:** anchor badge-URL regexes against arbitrary hosts ([2dae412](https://github.com/samdidos/vscode-json-schema-preview/commit/2dae4127e7d9be0c4f44e13d3e7b7d5435de6cf6))
* stop exporting refGraph's internal ExternalError type ([502518a](https://github.com/samdidos/vscode-json-schema-preview/commit/502518abf5e2acbe36c99d67b9217e96771d9c34))
* **typegen:** pin C# to Newtonsoft.Json and pin non-just-types defaults with snapshot tests ([#129](https://github.com/samdidos/vscode-json-schema-preview/issues/129)) ([d9cd38c](https://github.com/samdidos/vscode-json-schema-preview/commit/d9cd38cdb6ea0b9fe1a3d20c81d070b7c1f68918))

## [0.14.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.13.0...v0.14.0) (2026-07-22)


### Features

* **F27:** add infer, sample, types, coverage, workspace & graph CLI commands ([52278b3](https://github.com/samdidos/vscode-json-schema-preview/commit/52278b34f20468a934f007d13d65a1cf1f25d96c))
* **F27:** standalone json-schema-tools CLI over the pure core ([e321139](https://github.com/samdidos/vscode-json-schema-preview/commit/e32113974c7366d65029c1c78ddd85bda7f5c5c7))


### Bug Fixes

* **deps:** patch high-severity brace-expansion & js-yaml advisories; refresh maturity ([08ad77f](https://github.com/samdidos/vscode-json-schema-preview/commit/08ad77f4502ed40657495f49c04eaa03df941b7e))
* **deps:** patch high-severity fast-uri & linkify-it advisories ([fcd90c0](https://github.com/samdidos/vscode-json-schema-preview/commit/fcd90c0e0b4e2aa8628dd886ad0c1ec1f7a16ff4))

## [0.13.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.12.0...v0.13.0) (2026-07-20)


### Features

* **F07:** warn once per host when credentials are sent over plain http ([d01c114](https://github.com/samdidos/vscode-json-schema-preview/commit/d01c114f4cb88b4439278729507f89306f489ff9))
* **S07:** complexity-weighted documentation-depth metric + doc links on spec pages ([6c0d3ba](https://github.com/samdidos/vscode-json-schema-preview/commit/6c0d3ba386dd966a334b524bb33f3eebc51514e6))
* **S07:** evaluate per-spec complexity for the documentation expectation ([a9f8363](https://github.com/samdidos/vscode-json-schema-preview/commit/a9f8363c43503656278162a73abcc17a2cf2980b))
* **S12:** score history + evolution-over-time diagram on the docs site ([b9f9e1b](https://github.com/samdidos/vscode-json-schema-preview/commit/b9f9e1b2acfbff635b28d9a54618aca998e193ea))
* **S12:** visualize the maturity scorecard on the docs site ([e1c7d1e](https://github.com/samdidos/vscode-json-schema-preview/commit/e1c7d1e4076a08ae17cefa38b9cee1d4335fe637))
* **S13:** advisory per-spec effort estimates — points, T-shirt, hours ([671ed7d](https://github.com/samdidos/vscode-json-schema-preview/commit/671ed7de4575744edbc0f8fd9762f5cb951fa1a7))
* **S14:** delivery-performance (DORA) metrics + actionlint in CI ([6de3415](https://github.com/samdidos/vscode-json-schema-preview/commit/6de3415abdd208c7497dcdc4ad1803cfd8355c9c))


### Performance Improvements

* **S03:** load quicktype-core lazily as its own webpack chunk ([17a348f](https://github.com/samdidos/vscode-json-schema-preview/commit/17a348ff399f27e7acd46d043158211751c49b22))

## [0.12.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.11.0...v0.12.0) (2026-07-18)


### Features

* add a real-screen-recording showcase demo GIF, embedded in README ([#102](https://github.com/samdidos/vscode-json-schema-preview/issues/102)) ([ffb60e3](https://github.com/samdidos/vscode-json-schema-preview/commit/ffb60e3524d89871349f14f124ed98cf5ccc6774))
* **F24:** $ref dependency graph view ([5c95b81](https://github.com/samdidos/vscode-json-schema-preview/commit/5c95b817592be4f78450b87bedd57ba1a12a9763))
* **F26:** backward-compatibility verdict & CI gate for schema diff ([0cff56f](https://github.com/samdidos/vscode-json-schema-preview/commit/0cff56f486eb1f2b49d6c6850f1245e77ff75944))

## [0.11.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.10.0...v0.11.0) (2026-07-18)


### Features

* **F23:** schema coverage — unused-in-data lens ([b5d754f](https://github.com/samdidos/vscode-json-schema-preview/commit/b5d754f01240e9c786c4b71fce419a785ecfd0f5))
* **F25:** rank enum quick-fixes by nearest match ([f076b04](https://github.com/samdidos/vscode-json-schema-preview/commit/f076b04ae4459c90284fde9bf665bd181d7f15a1))
* **perf:** track and gate build size (S03-SR-15..S03-SR-18) ([97f23b8](https://github.com/samdidos/vscode-json-schema-preview/commit/97f23b8d6e833155f547fa60ab26852f08842122))

## [0.10.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.9.0...v0.10.0) (2026-07-17)


### Features

* **ci:** publish to VS Code Marketplace via Azure OIDC, gated by manual approval ([affa19b](https://github.com/samdidos/vscode-json-schema-preview/commit/affa19b50b870781db61dd0f306f3fd5e2b10bd8))
* **docs:** add Specs section — filterable requirement matrix and spec pages ([4835f19](https://github.com/samdidos/vscode-json-schema-preview/commit/4835f19a51ce9e6457b7ea880ef9cb28370e0386))
* **docs:** multi-select dropdown filters for the spec matrix ([f08a20e](https://github.com/samdidos/vscode-json-schema-preview/commit/f08a20e72c13f94ae0a30f8c59196a934dd195a7))
* **traceability:** schema for the matrix + TS types generated by our own F18 ([82703f5](https://github.com/samdidos/vscode-json-schema-preview/commit/82703f5193579f884030e15d3b7519af8d5b88f8))
* **traceability:** version the matrix schema via a major-version $id ([8ad6f5b](https://github.com/samdidos/vscode-json-schema-preview/commit/8ad6f5b979ce98079d8b0dd1c424cba41717f274))


### Bug Fixes

* **binding:** recognise auto bindings and refine schema affordances ([13edbff](https://github.com/samdidos/vscode-json-schema-preview/commit/13edbfff3e8e635b8231005a2fb6a0bd5ec78bff))
* **ci:** bind get-mi-user-id OIDC subject to a GitHub environment ([98298f1](https://github.com/samdidos/vscode-json-schema-preview/commit/98298f19ec5a8f78197f3b1226cdd69e3a39fe83))
* **e2e:** open quickfix/migrate fixtures via CLI args, not Quick Open ([93164ea](https://github.com/samdidos/vscode-json-schema-preview/commit/93164ea18b31ea67be52d46442ad43dc4482b1d7))
* **e2e:** reliably open subfolder-seeded files; jump to diagnostic via F8 ([6a33425](https://github.com/samdidos/vscode-json-schema-preview/commit/6a334251c6e85212f313329ce33308cbae5d63ab))
* **e2e:** retry Quick Open's row-wait with a longer timeout on CI ([2f8d1d4](https://github.com/samdidos/vscode-json-schema-preview/commit/2f8d1d47bd2ecde4f624af076e08beda35df0908))
* **hooks:** make check-coverage.sh fast (lint+typecheck, not full coverage) ([dd1b664](https://github.com/samdidos/vscode-json-schema-preview/commit/dd1b66441c053a3dbe329afbd92e4143529e77f9))

## [0.9.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.8.0...v0.9.0) (2026-07-15)


### Features

* add validation quick-fixes (F21) and draft migration (F22) ([2f8a89d](https://github.com/samdidos/vscode-json-schema-preview/commit/2f8a89d1dc078051c4732ecb8a6fa146e890b6cb))
* **F04:** reflect natively-resolved schemas in the binding status bar ([88c55f9](https://github.com/samdidos/vscode-json-schema-preview/commit/88c55f98b96b1aa51589058d92a73178e24e0857))


### Bug Fixes

* **ci:** editor focus before Find in demo-quickfix; retry Windows file locks ([27adae4](https://github.com/samdidos/vscode-json-schema-preview/commit/27adae412e6b84e939af7979d6e94ff3a9aedba2))
* **e2e:** drive demo-quickfix's cursor entirely via keyboard, not DOM text ([a713702](https://github.com/samdidos/vscode-json-schema-preview/commit/a7137026872cc349e63a1caebe38a52986909fe9))
* **e2e:** stop demo-quickfix racing Quick Open's file-search index ([b99cb79](https://github.com/samdidos/vscode-json-schema-preview/commit/b99cb79e2a581ea9a0f496d964d4418ee9622dff))
* **F21:** match quick fixes to diagnostics by instance path ([8bbf0be](https://github.com/samdidos/vscode-json-schema-preview/commit/8bbf0be8638b10797be513c440c435b3cf053235))
* **F22:** override an existing $schema when migrating drafts ([5ac2b0b](https://github.com/samdidos/vscode-json-schema-preview/commit/5ac2b0bc50b22f0a1d33b4291c0bc4095a39ee8a))

## [0.8.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.7.0...v0.8.0) (2026-07-14)


### Features

* **docs:** make homepage star background faster and interactive ([8b8d020](https://github.com/samdidos/vscode-json-schema-preview/commit/8b8d0201c13bd8f91a7b56cf49e72e6a7e2fd9e5))


### Bug Fixes

* **deps:** pin fast-uri to 3.1.3 to close a High-severity Snyk finding ([08f4abf](https://github.com/samdidos/vscode-json-schema-preview/commit/08f4abf9bd09ba0233782e0f7f31e44d8e16e7f4))
* **F01-FR-02:** match $schema hostname exactly, not a substring ([e39da2d](https://github.com/samdidos/vscode-json-schema-preview/commit/e39da2d31463b64fd8213bfa77549801314a514e))
* **F01-FR-02:** require $schema to reference a meta-schema, not just exist ([def0908](https://github.com/samdidos/vscode-json-schema-preview/commit/def090874e61bf612a455560fcb495e7b9a46403))

## [0.7.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.6.0...v0.7.0) (2026-07-13)


### Features

* **docs:** add demo-GIF pipelines for 5 previously-uncovered features ([f9d3bba](https://github.com/samdidos/vscode-json-schema-preview/commit/f9d3bba3703ecff8348170755dc6ab753c665fb3))


### Bug Fixes

* **e2e:** allowlist new demo fixture schemas in showcase/schemas/.gitignore ([f1b4a10](https://github.com/samdidos/vscode-json-schema-preview/commit/f1b4a1010c65db137d0aece8d4f131cd6de0b894))
* **e2e:** land ref-navigation go-to-definition inside the $ref string's range ([203662c](https://github.com/samdidos/vscode-json-schema-preview/commit/203662ca8bd493fc84689adc3d72622ef23370b9))
* **e2e:** use ArrowLeft, not Left, for the ref-navigation cursor nudge ([5175665](https://github.com/samdidos/vscode-json-schema-preview/commit/5175665ba15957544dd50fa492148305d478bbca))

## [0.6.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.5.1...v0.6.0) (2026-07-12)


### Features

* **codegen:** folder destination for multi-file targets (Java) ([b3bf647](https://github.com/samdidos/vscode-json-schema-preview/commit/b3bf6478b758c5643b6e5670c72fe1983e27ca8e))
* **codegen:** generate TypeScript types from a schema (F18) ([bbd4d24](https://github.com/samdidos/vscode-json-schema-preview/commit/bbd4d24b7a3017a91b550957a0eb2005b8bad388))
* **codegen:** multi-language targets and a save-to-file destination (F18-FR-10/11) ([4c45760](https://github.com/samdidos/vscode-json-schema-preview/commit/4c457607562bbe395ce30b01f7b96edf9984b8b8))
* **docs:** add a Generate Types (F18) demo GIF pipeline + website tab ([e0c4275](https://github.com/samdidos/vscode-json-schema-preview/commit/e0c4275704dccbd9cae2560868aae7260569468c))
* **docs:** modernize the website with a gradient hero, hover effects, and scroll reveal ([33d34da](https://github.com/samdidos/vscode-json-schema-preview/commit/33d34daae69655ecfc88071412fe3a4f68709e18))
* **docs:** replace hero logo hover animation with a drifting starfield ([512436e](https://github.com/samdidos/vscode-json-schema-preview/commit/512436e5573785930eb07ee5fc62e831c6c679f0))
* **preview:** add jsonschema.preview.renderer to force the built-in renderer (F01-FR-27) ([c9e222a](https://github.com/samdidos/vscode-json-schema-preview/commit/c9e222aa41cad34d9268932a258a203970663d62))
* **status-bar:** keep binding and auth status items compact (F04-FR-06, F07-FR-10) ([161fd1f](https://github.com/samdidos/vscode-json-schema-preview/commit/161fd1fb273c5137ed073648b0ec650d0cdc2e14))
* **toml:** schema-driven IntelliSense for bound TOML files (F19) ([554b03e](https://github.com/samdidos/vscode-json-schema-preview/commit/554b03e970b2efeb0788ba64838f8eaf1d02197d))
* **traceability:** fail doc check when docs tag unimplemented specs (S07-SR-09) ([b07b0f3](https://github.com/samdidos/vscode-json-schema-preview/commit/b07b0f304fb82f3ce31efc33da9c1cd8edb1c5b9))
* **workspace:** whole-workspace validation report command (F20) ([35cc51f](https://github.com/samdidos/vscode-json-schema-preview/commit/35cc51f7d4baa4216745978c3b1f0cbe30b3dd91))


### Bug Fixes

* **e2e:** locate auth status-bar item by codicon, not host text ([4b26fbe](https://github.com/samdidos/vscode-json-schema-preview/commit/4b26fbee92a3aac5269d29f9b9bd9ed75af67941))
* **security:** anchor host assertions in schemaAuthStatusBar tests ([5ad05ab](https://github.com/samdidos/vscode-json-schema-preview/commit/5ad05abbc3e2c73714fb70a9e738e44a5152a768))
* **security:** assert exact tooltip text instead of substring/regex match ([2abed0c](https://github.com/samdidos/vscode-json-schema-preview/commit/2abed0c43130e6f6d7c9ca182a240c9b58460f5d))
* **security:** eliminate a file-system TOCTOU race and a dead import ([7f61f7e](https://github.com/samdidos/vscode-json-schema-preview/commit/7f61f7e74c78a693ca0e919de6c65a3b583a16a2))
* **security:** remove RegExp built from data-file content; dedupe ref resolution ([8a9502e](https://github.com/samdidos/vscode-json-schema-preview/commit/8a9502eb0428d5d5389dcf2d7e20530b8c104885))
* **validation:** select AJV dialect by the schema's declared draft (F03-FR-15) ([a9f3dc8](https://github.com/samdidos/vscode-json-schema-preview/commit/a9f3dc8c136abfb480b43b165f35bd3af74a89cb))
* **validation:** tag diagnostics with source "JSON Schema" (F03-FR-08) ([a980c8a](https://github.com/samdidos/vscode-json-schema-preview/commit/a980c8af6e742a37173b76ee40066ea43c901c75))

## [0.5.1](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.5.0...v0.5.1) (2026-07-08)


### Bug Fixes

* **ci:** grant resolve-tag contents:write so it can see draft releases ([dd85330](https://github.com/samdidos/vscode-json-schema-preview/commit/dd85330a36e2e8343fa14c84e5839f00c856550d))

## [0.5.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.4.0...v0.5.0) (2026-07-08)


### Features

* **bundle:** implement F14 schema bundling & dereferencing ([7d4c679](https://github.com/samdidos/vscode-json-schema-preview/commit/7d4c6790f5ba0535a70d5e39499d8f3b72bc5529))
* **catalog:** implement F12 schema catalog & registry binding ([7590b22](https://github.com/samdidos/vscode-json-schema-preview/commit/7590b22f7de2fe1bdcc6ad949c51997c2faf94c5))
* **diff:** implement F15 schema diff & breaking-change detection ([e04bb1e](https://github.com/samdidos/vscode-json-schema-preview/commit/e04bb1e8e8603923b1c11ee2ed8fd9d07648285a))
* **docs:** implement S07 documentation traceability with spec: tags ([6a64405](https://github.com/samdidos/vscode-json-schema-preview/commit/6a64405825f18ebe7525e4633cc28b0f998d0fd9))
* implement F13 $ref navigation, F16 sample data, F17 linting, F08 cache freshness ([22b1248](https://github.com/samdidos/vscode-json-schema-preview/commit/22b12488d0165bffcc0c22b434dddad1979f4a23))
* **test:** implement S08 real-VS-Code integration test suite ([dadb85d](https://github.com/samdidos/vscode-json-schema-preview/commit/dadb85d698c3a6e69217b1fb4fa28d98182c010f))
* **toml:** implement F11 TOML data-file support ([01bbefe](https://github.com/samdidos/vscode-json-schema-preview/commit/01bbefed10793da599b04d72fbd746111d4cac20))


### Bug Fixes

* **binding:** resolve multi-root scope reads and escape TOML inline paths ([04b2348](https://github.com/samdidos/vscode-json-schema-preview/commit/04b23489f0f6b23851fe7b1a04c13df01eed851c))
* **binding:** store absolute path when schema is in a different workspace folder ([e6bce1f](https://github.com/samdidos/vscode-json-schema-preview/commit/e6bce1f5d5fcabc5019a2becb7c16a57abf54424))
* **ref:** correct cached-remote language, dedup fetches, reduce re-parsing ([6338d38](https://github.com/samdidos/vscode-json-schema-preview/commit/6338d38102e128f42a06fd5a6f2dd35efef3f6bc))
* **S08:** green the integration suite — real bugs the first CI run surfaced ([df25047](https://github.com/samdidos/vscode-json-schema-preview/commit/df2504791f32cd4fabfa70c2fec7679c8be7b26a))
* **S08:** resolve integration-suite failures found in first real CI run ([2a22975](https://github.com/samdidos/vscode-json-schema-preview/commit/2a22975f7227c2e9fd8582d70f36a45d91959392))
* **security:** address CodeQL alerts — cache write taint, TOCTOU, ReDoS ([832702a](https://github.com/samdidos/vscode-json-schema-preview/commit/832702a34ce950dcbb4d145445184bb7e1e1eb37))
* **security:** suppress remaining CodeQL false positives after F08-FR-18/19 ([ca30ed9](https://github.com/samdidos/vscode-json-schema-preview/commit/ca30ed91d8b7dae5901d7c4962ea1f58cc865aa2))
* **test:** correct out/ vs src/ path resolution in the integration suite ([8b1f432](https://github.com/samdidos/vscode-json-schema-preview/commit/8b1f432a1aa853a009fef24ba90299aa23b808d9))

## [0.4.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.3.1...v0.4.0) (2026-07-06)


### Features

* **binding:** add inline $schema binding scope and fix workspace-scope paths ([712887c](https://github.com/samdidos/vscode-json-schema-preview/commit/712887cc77b8c325d1c6584db788287b33328297))
* **config:** make render and remote-fetch timeouts user-configurable ([3d7b797](https://github.com/samdidos/vscode-json-schema-preview/commit/3d7b797b570430a0ffe5f23db5b64aad28635ff2))
* **maturity:** compute the maturity score from repo facts, not judgement ([d6e31ff](https://github.com/samdidos/vscode-json-schema-preview/commit/d6e31ff2a14b609f0447d9796359769ae449b9b1))
* **maturity:** fold in the live OpenSSF Scorecard grade as an optional cached check ([a76083a](https://github.com/samdidos/vscode-json-schema-preview/commit/a76083a8db795e10da55995295a2cf74c696e787))
* **preview:** built-in pure-JS fallback renderer when Python is unavailable ([9bfbbe0](https://github.com/samdidos/vscode-json-schema-preview/commit/9bfbbe06c8f13082842cd833c9d2329a11a897ab))
* **reliability:** fall back to stale cached schema when remote is unreachable ([326170e](https://github.com/samdidos/vscode-json-schema-preview/commit/326170edc93fe87f1de22c5e7968f2854f7ec134))


### Bug Fixes

* **ci:** retry the draft-release check for a GitHub propagation race ([1d3ffe2](https://github.com/samdidos/vscode-json-schema-preview/commit/1d3ffe255d97c727644cc0363dd1d8e8346770c5))
* **maturity:** make maturity:check deterministic across Node versions ([c7a8251](https://github.com/samdidos/vscode-json-schema-preview/commit/c7a8251d3d3cbdbb693a6f3d0a87da5cda5490b0))
* **security:** harden the OpenSSF fetch against CodeQL taint findings ([3b82db3](https://github.com/samdidos/vscode-json-schema-preview/commit/3b82db315279465f19d9ff52eb478cf38918422b))
* **security:** sanitise OSSF response fields with a charset allowlist ([2e65105](https://github.com/samdidos/vscode-json-schema-preview/commit/2e6510586680b956dad225e6b31b1f9d02084f18))

## [0.3.1](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.3.0...v0.3.1) (2026-07-02)


### Bug Fixes

* **ci:** trigger a docs rebuild once the release is actually published ([32d41f4](https://github.com/samdidos/vscode-json-schema-preview/commit/32d41f40620f1f9e746aaf07aea48ce3576107da))
* **ci:** trigger publish.yml via workflow_run, not just push ([45cd38b](https://github.com/samdidos/vscode-json-schema-preview/commit/45cd38bf32d59e931e511ec473d60496241c9fca))

## [0.3.0](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.2.2...v0.3.0) (2026-07-02)


### Features

* **ci:** surface Refresh Demo GIFs as a status on the release PR ([93adcf6](https://github.com/samdidos/vscode-json-schema-preview/commit/93adcf6ad640a3277eb4afc555091024fc5e50f2))


### Bug Fixes

* **auth:** make credential lookup resilient to SecretStorage failures ([609f2e1](https://github.com/samdidos/vscode-json-schema-preview/commit/609f2e1a7c5f85a3d05401cd8b7474eebd2ddf88))
* **ci:** publish releases as drafts to work around Immutable Releases ([9e01b6d](https://github.com/samdidos/vscode-json-schema-preview/commit/9e01b6d589ad3a658169cd9f3b9aa3a878070918))
* **e2e:** isolate each demo in a fresh VS Code profile and workspace ([0e6942a](https://github.com/samdidos/vscode-json-schema-preview/commit/0e6942a648e7385814980eb8f97fa67a7828b3d3))
* **e2e:** un-ignore the seeded remote-person.json fixture ([f93bff9](https://github.com/samdidos/vscode-json-schema-preview/commit/f93bff984ae75557ee0f1207230e7f56907c2163))
* **e2e:** verify openFileVisible actually opens the file ([2ea26b2](https://github.com/samdidos/vscode-json-schema-preview/commit/2ea26b2794081f1a0de9cb7f60a0102960cb76df))
* **e2e:** wait for the auth status-bar text instead of a fixed sleep ([69514b6](https://github.com/samdidos/vscode-json-schema-preview/commit/69514b646104ff2c75eed6764dbbcb5b3569e17a))
* **lint:** exclude .vscode-test/ and other generated dirs from ESLint ([bb14143](https://github.com/samdidos/vscode-json-schema-preview/commit/bb14143c6c2db62a26863bf01ad0fc48915ce98f))

## [0.2.2](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.2.1...v0.2.2) (2026-07-01)


### Bug Fixes

* **publish:** remove SVG from readme ([2d7e665](https://github.com/samdidos/vscode-json-schema-preview/commit/2d7e665bf1403beb60022d4bb873acde80ad242a))

## [0.2.1](https://github.com/samdidos/vscode-json-schema-preview/compare/v0.2.0...v0.2.1) (2026-07-01)


### Bug Fixes

* **publish:** set vscode types to latest ([110d0eb](https://github.com/samdidos/vscode-json-schema-preview/commit/110d0eb1d82c117ac1cd968480e754df768e2de6))

## [0.2.0](https://github.com/samdidos/vscode-json-schema-preview/compare/json-schema-preview-v0.1.0...json-schema-preview-v0.2.0) (2026-07-01)


### Features

* add JSON Schema Preview extension — full feature set ([#1](https://github.com/samdidos/vscode-json-schema-preview/issues/1)) ([29dd6d5](https://github.com/samdidos/vscode-json-schema-preview/commit/29dd6d530bd86b1165a6d43ca9274d7096f4af54))
* **e2e,docs:** fix sidebar, resize window, and redesign demo showcase ([af209af](https://github.com/samdidos/vscode-json-schema-preview/commit/af209af7b706c6065070343a57b8c9bb57d75439))
* **security:** gate preview generation on Workspace Trust ([04421a3](https://github.com/samdidos/vscode-json-schema-preview/commit/04421a39336399b70be11d187e2ffe5a04e93f5a))
* **security:** nonce-based CSP for all webviews ([1129097](https://github.com/samdidos/vscode-json-schema-preview/commit/11290970a68c9b1617b5af352f77767787eaf7ea))


### Bug Fixes

* address review findings in webview panels ([57d19f7](https://github.com/samdidos/vscode-json-schema-preview/commit/57d19f722f5a64cd2d1bf2a6f81c068ce72e21d9))
* **build:** exclude e2e files from root tsconfig to fix type-check ([2d39979](https://github.com/samdidos/vscode-json-schema-preview/commit/2d39979b37fe09717a8694e624f0d7e677d39809))
* clickable preview links, download button, and remove logo hover animation ([6aa79ec](https://github.com/samdidos/vscode-json-schema-preview/commit/6aa79ec3922d420439fb67d2e97fee7384c3f153))
* **e2e:** copy showcase to temp dir so tests never modify tracked files ([9c6a8f6](https://github.com/samdidos/vscode-json-schema-preview/commit/9c6a8f6164fc26b8a7de2d80382901b084956744))
* **e2e:** create demo temp dirs with mkdtempSync (CodeQL insecure-temp-file) ([60f25cd](https://github.com/samdidos/vscode-json-schema-preview/commit/60f25cdf39727f94b1faeb8478dd4a77192b1d4e))
* format-aware download button for all json_schema_for_humans templates ([9390d41](https://github.com/samdidos/vscode-json-schema-preview/commit/9390d4188b554bed25c7f7287e32663ceafb135c))
* schema binding scopes, path correctness, and session cleanup ([d9caad3](https://github.com/samdidos/vscode-json-schema-preview/commit/d9caad398c6f23400d5897d7dcabcf0889804146))
* **security:** coerce scroll positions and validate openExternal scheme ([f14d202](https://github.com/samdidos/vscode-json-schema-preview/commit/f14d20238698bb874016b2c0008f52d66d68e11d))
* **security:** escape data interpolated into webview HTML/script ([2cbb3b7](https://github.com/samdidos/vscode-json-schema-preview/commit/2cbb3b7fef22387eee724cd35847d90d68a800f1))


### Performance Improvements

* async workspace-schema discovery; track editor webview disposables ([9196e30](https://github.com/samdidos/vscode-json-schema-preview/commit/9196e30bda2bcb003ad29538b7a22225d38ed215))

## [0.2.0](https://github.com/samdidos/vscode-json-schema-preview/compare/json-schema-preview-v0.1.0...json-schema-preview-v0.2.0) (2026-06-27)


### Features

* add JSON Schema Preview extension — full feature set ([#1](https://github.com/samdidos/vscode-json-schema-preview/issues/1)) ([29dd6d5](https://github.com/samdidos/vscode-json-schema-preview/commit/29dd6d530bd86b1165a6d43ca9274d7096f4af54))
* **e2e,docs:** fix sidebar, resize window, and redesign demo showcase ([af209af](https://github.com/samdidos/vscode-json-schema-preview/commit/af209af7b706c6065070343a57b8c9bb57d75439))
* **security:** gate preview generation on Workspace Trust ([04421a3](https://github.com/samdidos/vscode-json-schema-preview/commit/04421a39336399b70be11d187e2ffe5a04e93f5a))
* **security:** nonce-based CSP for all webviews ([1129097](https://github.com/samdidos/vscode-json-schema-preview/commit/11290970a68c9b1617b5af352f77767787eaf7ea))


### Bug Fixes

* address review findings in webview panels ([57d19f7](https://github.com/samdidos/vscode-json-schema-preview/commit/57d19f722f5a64cd2d1bf2a6f81c068ce72e21d9))
* **build:** exclude e2e files from root tsconfig to fix type-check ([2d39979](https://github.com/samdidos/vscode-json-schema-preview/commit/2d39979b37fe09717a8694e624f0d7e677d39809))
* clickable preview links, download button, and remove logo hover animation ([6aa79ec](https://github.com/samdidos/vscode-json-schema-preview/commit/6aa79ec3922d420439fb67d2e97fee7384c3f153))
* **e2e:** copy showcase to temp dir so tests never modify tracked files ([9c6a8f6](https://github.com/samdidos/vscode-json-schema-preview/commit/9c6a8f6164fc26b8a7de2d80382901b084956744))
* format-aware download button for all json_schema_for_humans templates ([9390d41](https://github.com/samdidos/vscode-json-schema-preview/commit/9390d4188b554bed25c7f7287e32663ceafb135c))
* schema binding scopes, path correctness, and session cleanup ([d9caad3](https://github.com/samdidos/vscode-json-schema-preview/commit/d9caad398c6f23400d5897d7dcabcf0889804146))
* **security:** coerce scroll positions and validate openExternal scheme ([f14d202](https://github.com/samdidos/vscode-json-schema-preview/commit/f14d20238698bb874016b2c0008f52d66d68e11d))
* **security:** escape data interpolated into webview HTML/script ([2cbb3b7](https://github.com/samdidos/vscode-json-schema-preview/commit/2cbb3b7fef22387eee724cd35847d90d68a800f1))


### Performance Improvements

* async workspace-schema discovery; track editor webview disposables ([9196e30](https://github.com/samdidos/vscode-json-schema-preview/commit/9196e30bda2bcb003ad29538b7a22225d38ed215))

## [0.1.X]

- Initial releases
