import { expect, test } from '@playwright/test';
import { runDemo } from './helpers/demo';
import { seedWorkspaceFile } from './helpers/launch';
import { runCommand } from './helpers/ui';

// The same fixture as demo-quick-fix-mouse: a closed schema and a YAML data
// file with a misspelt enum value and a misspelt property name. The closed
// schema does not declare `$schema` — the inline binding is validated as
// absent (F03-FR-18).
const ORDER_SCHEMA = `{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "Order",
  "type": "object",
  "required": ["status", "total"],
  "properties": {
    "status": { "enum": ["open", "paid", "shipped"] },
    "total": { "type": "integer" },
    "notes": { "type": "string" }
  },
  "additionalProperties": false
}
`;

const ORDER_DATA = `$schema: ./schemas/order.schema.json
status: shiped
total: 42
nots: rush
`;

const DATA_REL_PATH = 'data/purchase.yaml';

/**
 * Command-palette twin of demo-quick-fix-mouse (no animated cursor). Runs the
 * validate command, then opens the quick-fix menu with Ctrl+. and applies the
 * first offered fix.
 * This variant is the CI UI-smoke signal (S08-SR-10); its frames are not used
 * for GIFs.
 *
 * The data file opens via VS Code's own launch args (see runDemo's
 * `openFiles`) rather than driving Quick Open (Ctrl+P): this file was one of
 * two demos whose Quick Open row-wait reproducibly timed out on real CI
 * runs, on independent runner VMs — a real, repeatable issue with Quick
 * Open's async file-search for this fixture, not environmental flakiness.
 * The schema only needs to exist on disk for validation to resolve it, not
 * to be open.
 */
test('demo-quick-fix: apply a validation quick fix from the diagnostics', async () => {
  seedWorkspaceFile('schemas/order.schema.json', ORDER_SCHEMA);
  seedWorkspaceFile(DATA_REL_PATH, ORDER_DATA);

  expect(await runDemo('quick-fix', async (window, capture) => {
    await window.waitForSelector('.monaco-editor .view-lines', { state: 'visible', timeout: 15_000 });
    await capture('data-open');

    await runCommand(window, 'JSON Schema: Validate This File');
    await window.waitForTimeout(3_000);
    await capture('validation-errors');

    // Land the cursor exactly on a validation diagnostic. Running Validate via
    // the Command Palette can leave focus off the editor, so click into the
    // editor content to focus it, then press F8 (Go to Next Problem) — this
    // jumps the cursor precisely onto the first marker no matter where it sits,
    // far more robust than counting lines/columns or matching Monaco's rendered
    // text spans.
    await window.click('.monaco-editor .view-lines');
    await window.keyboard.press('F8');
    await window.waitForTimeout(500);
    await capture('cursor-positioned');

    await window.keyboard.press('Control+.');
    await window.waitForSelector('.action-widget .monaco-list-row', { state: 'visible', timeout: 10_000 });
    await capture('quick-fix-menu');

    await window.keyboard.press('Enter'); // apply the first offered fix
    await window.waitForTimeout(1_500);
    await capture('fixed');
  }, true, [DATA_REL_PATH])).toBeGreaterThan(0);
});
