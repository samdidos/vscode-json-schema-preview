// S21-SR-12 — third-party licence notices for the shipped bundles.
//
// webpack inlines every runtime dependency into dist/extension.js and
// cli/dist/cli.js, so the published packages declare no dependencies and carry
// no node_modules. Their licences (MIT, BSD, Apache-2.0, …) still require the
// copyright and permission notices to travel with the copies we distribute.
// This plugin writes one THIRD-PARTY-NOTICES.txt next to each bundle, listing
// every package webpack actually bundled, with its licence text.
//
// CommonJS because webpack.config.js is; build-time only, never part of the
// mandatory local gate (S15).
'use strict';

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'THIRD-PARTY-NOTICES.txt';
const LICENCE_FILE = /^(licen[sc]e|copying|notice)(\.|-|$)/i;

/**
 * The directory of the npm package a bundled file belongs to, or `undefined`
 * for the project's own sources. Handles nested and scoped packages:
 * `…/node_modules/a/node_modules/@s/b/lib/x.js` → `…/node_modules/a/node_modules/@s/b`.
 */
function packageRootOf(resource) {
  const parts = resource.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at === -1 || at + 1 >= parts.length) { return undefined; }
  const scoped = parts[at + 1].startsWith('@');
  const end = at + (scoped ? 3 : 2);
  if (end > parts.length) { return undefined; }
  return parts.slice(0, end).join(path.sep);
}

/** Name, version, declared licence and licence text of the package at `root`. */
function describePackage(root) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
  const licence = typeof manifest.license === 'string' ? manifest.license : manifest.license?.type;
  const files = fs.readdirSync(root).filter((f) => LICENCE_FILE.test(f)).sort();
  const text = files.map((f) => fs.readFileSync(path.join(root, f), 'utf-8').trim()).join('\n\n');
  return { name: manifest.name, version: manifest.version, licence: licence ?? 'UNKNOWN', text };
}

/** The notices file for `packages` (as {@link describePackage} returns them), sorted by name. */
function renderNotices(bundle, packages) {
  const sorted = [...packages].sort((a, b) => a.name.localeCompare(b.name));
  const header = [
    `Third-party software bundled in ${bundle}`,
    '',
    'This file is generated at build time from the packages webpack inlined.',
    'Each is the property of its authors and is distributed under the licence',
    'reproduced below its name.',
    '',
  ];
  const sections = sorted.map((p) => [
    '-'.repeat(72),
    `${p.name}@${p.version} — ${p.licence}`,
    '-'.repeat(72),
    p.text || `(No licence file in the package; it declares "${p.licence}".)`,
    '',
  ].join('\n'));
  return [...header, ...sections].join('\n');
}

class ThirdPartyNoticesPlugin {
  /** @param {{ bundle: string, extra?: string[] }} options `extra`: packages shipped by copy, not as modules. */
  constructor(options) {
    this.bundle = options.bundle;
    this.extra = options.extra ?? [];
  }

  apply(compiler) {
    const { Compilation, sources } = compiler.webpack;
    compiler.hooks.thisCompilation.tap('ThirdPartyNoticesPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'ThirdPartyNoticesPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_REPORT },
        () => {
          const roots = new Set(this.extra.map((name) => path.join(compiler.context, 'node_modules', name)));
          const visit = (module) => {
            if (module.resource) {
              const root = packageRootOf(module.resource);
              if (root) { roots.add(root); }
            }
            // A ConcatenatedModule wraps the modules it merged.
            for (const inner of module.modules ?? []) { visit(inner); }
          };
          for (const module of compilation.modules) { visit(module); }
          const packages = [...roots].map(describePackage);
          compilation.emitAsset(FILE_NAME, new sources.RawSource(renderNotices(this.bundle, packages)));
        },
      );
    });
  }
}

module.exports = { ThirdPartyNoticesPlugin, packageRootOf, describePackage, renderNotices, FILE_NAME };
