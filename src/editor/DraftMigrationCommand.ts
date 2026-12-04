// F22 — the migrate-draft command. Parses the active schema, prompts for a
// target draft, runs the pure transform, and opens the result in a new editor
// beside the source (never touching the original — F22-FR-11). All transform
// logic lives in `draftMigration`; this is thin VS Code glue.
import * as vscode from 'vscode';
import * as YAML from 'yaml';
import { migrateSchema, type MigrationResult, type TargetDraft } from '../core/draftMigration';
import { parseSchemaText } from '../core/schemaPointer';
import { isJsonSchemaFile } from './schemaDocuments';
import { isYaml } from '../core/languages';

interface DraftPick extends vscode.QuickPickItem { id: TargetDraft; }

const DRAFT_PICKS: DraftPick[] = [
  { label: 'Draft 2020-12', description: 'latest; prefixItems, $dynamicRef', id: '2020-12' },
  { label: 'Draft 2019-09', description: '$defs, dependentRequired/Schemas', id: '2019-09' },
  { label: 'Draft-07', description: 'widely supported; definitions, dependencies', id: 'draft-07' },
];

async function showNotes(notes: MigrationResult['changes'], prefix = ''): Promise<void> {
  const action = await vscode.window.showWarningMessage(
    `${prefix}Manual review required for ${notes.length} unsupported keyword${notes.length === 1 ? '' : 's'}.`,
    'Show details',
  );
  if (action !== 'Show details') { return; }
  const content = 'Manual review required\nPointers refer to the migrated output.\n\n'
    + notes.map(c => `${c.path}: ${c.change}`).join('\n');
  const details = await vscode.workspace.openTextDocument({ content, language: 'plaintext' });
  await vscode.window.showTextDocument(details, vscode.ViewColumn.Beside);
}

export function migrateDraftCommand() {
  return async (): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isJsonSchemaFile(editor.document)) {
      vscode.window.showInformationMessage('Open a JSON Schema file to migrate it to another draft.');
      return;
    }
    const doc = editor.document;
    const schema = parseSchemaText(doc.getText(), doc.languageId);
    if (schema === undefined) {
      vscode.window.showErrorMessage('Cannot parse the current schema file.');
      return;
    }

    const pick = await vscode.window.showQuickPick(DRAFT_PICKS, {
      title: 'Migrate schema to which draft?',
      placeHolder: 'Choose the target JSON Schema draft',
    });
    if (!pick) { return; }

    const { schema: migrated, changes } = migrateSchema(schema, pick.id);
    const notes = changes.filter(c => c.kind === 'note');
    const changeCount = changes.length - notes.length;
    if (changeCount === 0) {
      if (notes.length) {
        await showNotes(notes, `No schema changes for ${pick.label}. `);
      } else {
        vscode.window.showInformationMessage(`Schema already conforms to ${pick.label} — nothing to migrate.`);
      }
      return;
    }

    const asYaml = isYaml(doc.languageId);
    const content = asYaml ? YAML.stringify(migrated) : JSON.stringify(migrated, null, 2);
    const newDoc = await vscode.workspace.openTextDocument({
      content,
      language: asYaml ? 'yaml' : 'json',
    });
    await vscode.window.showTextDocument(newDoc, vscode.ViewColumn.Beside);
    vscode.window.showInformationMessage(
      `Migrated to ${pick.label}: ${changeCount} change${changeCount === 1 ? '' : 's'}. Review and save to keep it.`,
    );
    if (notes.length) { await showNotes(notes); }
  };
}
