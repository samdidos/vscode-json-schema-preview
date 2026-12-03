import * as vscode from 'vscode';
import { SchemaAuthManager } from './SchemaAuthManager';
import { findBoundSchemaPath } from './SchemaBindingManager';
import { extractInlineSchemaUrl } from './SchemaBindingManager';

export class SchemaAuthStatusBar {
  private readonly item: vscode.StatusBarItem;

  /** Creates the status bar entry and shows it for the active editor. The
   *  first refresh is asynchronous, so it starts here rather than in the
   *  constructor. */
  static register(auth: SchemaAuthManager, context: vscode.ExtensionContext): SchemaAuthStatusBar {
    const bar = new SchemaAuthStatusBar(auth, context);
    bar.refresh(vscode.window.activeTextEditor?.document);
    return bar;
  }

  private constructor(
    private readonly auth: SchemaAuthManager,
    context: vscode.ExtensionContext,
  ) {
    // Priority 1 places this to the left of the binding status bar (priority 2).
    // F07-FR-16 — explicit id and `name`: the label is icon-only (F07-FR-10),
    // so `name` is the only text identifying this entry in the status bar's
    // right-click menu.
    this.item = vscode.window.createStatusBarItem(
      'jsonschema.auth',
      vscode.StatusBarAlignment.Right,
      1,
    );
    this.item.name = 'JSON Schema Authentication';
    context.subscriptions.push(this.item);

    context.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor(e => this.refresh(e?.document)),
      vscode.authentication.onDidChangeSessions(() =>
        this.refresh(vscode.window.activeTextEditor?.document)
      ),
    );
  }

  /** Fire-and-forget update; a failed lookup hides the entry rather than
   *  leaving a stale state or an unhandled rejection behind. */
  private refresh(doc?: vscode.TextDocument): void {
    this.update(doc).catch(() => this.item.hide());
  }

  private async update(doc?: vscode.TextDocument): Promise<void> {
    if (!doc) { this.item.hide(); return; }

    const url = resolveSchemaUrl(doc);
    if (!url) { this.item.hide(); return; }

    const host = SchemaAuthManager.hostOf(url);
    const configured = await this.auth.isConfigured(url);

    // F07-FR-10: keep the label icon-only so it doesn't widen with the host's
    // domain length — the host lives in the tooltip.
    if (configured) {
      this.item.text = `$(lock)`;
      this.item.tooltip = `Schema authenticated\nClick to manage credentials for ${host}`;
      this.item.backgroundColor = undefined;
    } else {
      this.item.text = `$(unlock)`;
      this.item.tooltip = `Schema at ${host} may require authentication\nClick to configure`;
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    }

    this.item.command = {
      command: 'jsonschema.configureSchemaAuth',
      title: 'Configure Schema Authentication',
      arguments: [url],
    };
    this.item.show();
  }
}

/**
 * Returns the remote schema URL associated with `doc`, checking external
 * bindings first then falling back to the inline `$schema` field/directive.
 * Returns undefined for local file schemas.
 */
function resolveSchemaUrl(doc: vscode.TextDocument): string | undefined {
  const bound = findBoundSchemaPath(doc);
  if (bound && SchemaAuthManager.isRemoteUrl(bound)) {return bound;}

  const inline = extractInlineSchemaUrl(doc);
  if (inline && SchemaAuthManager.isRemoteUrl(inline)) {return inline;}

  return undefined;
}
