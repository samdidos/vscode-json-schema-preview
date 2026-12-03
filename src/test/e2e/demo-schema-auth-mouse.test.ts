import { expect, test } from '@playwright/test';
import { runDemo } from './helpers/demo';
import { seedWorkspaceFile } from './helpers/launch';
import { installCursor, openFileVisible, clickSelector, dismissByClickingEditor } from './helpers/mouse';

const AUTH_HOST = 'schemas.acme.dev';

// F07-FR-10 keeps the auth status-bar item icon-only ($(unlock)/$(lock)) with
// the host in the tooltip, so the item must be located by its codicon, not by
// visible text.
const AUTH_ITEM_SELECTOR =
  '.statusbar-item:has(.codicon-unlock), .statusbar-item:has(.codicon-lock)';

/**
 * Mouse-driven twin of demo-schema-auth: opens a data file that references a
 * remote schema (so the auth indicator appears in the bottom bar), then clicks
 * the $(unlock) status-bar item to launch the Configure Schema Authentication
 * flow — no command palette involved.
 */
test('demo-schema-auth-mouse: click the status-bar lock indicator to configure auth', async () => {
  // Ship a fixture carrying a remote $schema so the auth status-bar item shows.
  seedWorkspaceFile(
    'data/remote-person.json',
    JSON.stringify(
      {
        $schema: `https://${AUTH_HOST}/person.schema.json`,
        id: 1,
        name: 'Alice Wonderland',
      },
      null,
      2,
    ),
  );

  expect(await runDemo('schema-auth-mouse', async (window, capture) => {
    await installCursor(window);
    await capture('workspace');

    await openFileVisible(window, capture, 'remote-person.json');
    // Wait for the actual condition rather than a fixed sleep: SchemaAuthStatusBar's
    // update() is async, so the text can take longer than a short fixed delay to
    // render under CI load.
    try {
      await window.waitForSelector(AUTH_ITEM_SELECTOR, {
        state: 'visible',
        timeout: 20_000,
      });
    } catch (e) {
      // Diagnostic aid: if this still times out, log what the status bar
      // actually contains instead of leaving a bare timeout in the CI log.
      const items = await window.$$eval('.statusbar-item', els =>
        els.map(el => `${el.textContent}|${el.querySelector('.codicon')?.className ?? ''}`)
      );
      console.error('Status bar items at timeout:', JSON.stringify(items));
      throw e;
    }
    await capture('auth-status-bar');

    // Click the unlock indicator to launch the auth configuration flow.
    await clickSelector(window, capture, AUTH_ITEM_SELECTOR, 'auth-statusbar');
    await window.waitForTimeout(2_000);
    await capture('auth-config-prompt');

    // Dismiss by clicking back into the file — we're capturing the UI shape,
    // not running a real auth flow, and this is how a person would back out.
    await dismissByClickingEditor(window, capture, 'auth-dismissed');
    await window.waitForTimeout(500);

    await window.waitForTimeout(700);
    await capture('schema-auth-hold');
  })).toBeGreaterThan(0);
});
