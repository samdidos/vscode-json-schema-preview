// F32 — the AI commands. VS Code-bound wiring only: each command gathers the
// artifacts it operates on, hands them to a pure prompt builder, runs the pure
// verified-generation loop, and presents the result. No prompt text, no
// extraction and no verification logic lives here.

import * as vscode from 'vscode';
import { isJsonSchemaFile } from '../schemaDocuments';
import { getAiMaxAttempts } from '../settings';
import { acquireModel, reportRefusal, isFatalRequestError, type ModelAccess } from './model';
import {
  describePropertiesPrompt, draftSchemaPrompt, enrichSchemaPrompt,
  explainDiagnosticPrompt, sampleDataPrompt, migrationNotesPrompt, tooLargeToSend,
} from '../../core/ai/prompts';
import { compileSchema } from '../../core/ajvFactory';
import { governingRuleFor } from '../ValidationManager';
import { parseEditorSchema, schemaChanges, applySchemaChanges } from '../../core/schemaEditorModel';
import { subschemaAround } from '../../core/ai/context';
import {
  verifySchemaResponse, runVerifiedGeneration, describeProblems,
  onlyDescriptionsChanged, noPropertyLoss,
  type VerifyProblem,
} from '../../core/ai/verify';
import { extractJson, extractProse } from '../../core/ai/extract';

type Ask = Extract<ModelAccess, { ok: true }>['ask'];

/** Acquire a model or explain why not; `undefined` means the command stops. */
async function ready(): Promise<Ask | undefined> {
  const access = await acquireModel();
  if (!access.ok) { await reportRefusal(access); return undefined; }
  return access.ask;
}

function activeSchemaEditor(): vscode.TextEditor | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isJsonSchemaFile(editor.document)) {
    vscode.window.showInformationMessage('Open a JSON Schema file to use this command.');
    return undefined;
  }
  return editor;
}

/** Run `work` under cancellable progress — model calls are long by editor standards. */
function withProgress<T>(title: string, work: (token: vscode.CancellationToken) => Promise<T>): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    (_progress, token) => work(token),
  );
}

/**
 * One model request under progress (F32-NFR-03). A failure is reported — a
 * cancellation silently — and yields undefined, so the command just stops.
 */
async function askOnce(title: string, ask: Ask, prompt: string): Promise<string | undefined> {
  let cancelled = false;
  try {
    return await withProgress(title, token => {
      token.onCancellationRequested?.(() => { cancelled = true; });
      return ask(prompt, token);
    });
  } catch (e) {
    if (!cancelled) {
      vscode.window.showWarningMessage(`The language model request failed: ${(e as Error).message}`);
    }
    return undefined;
  }
}

/** Report a generation loop that stopped on a cancellation or provider refusal. */
function reportAborted(problems: VerifyProblem[], token: vscode.CancellationToken | undefined): void {
  if (token?.isCancellationRequested) { return; }
  vscode.window.showWarningMessage(problems[0]?.message ?? 'The language model request failed.');
}

/** Refuse a document too large to send whole (F32-FR-13); true when refused. */
function refuseIfTooLarge(text: string): boolean {
  const reason = tooLargeToSend(text);
  if (reason) { vscode.window.showWarningMessage(reason); }
  return reason !== undefined;
}

/** Open text in a new untitled editor beside the active one. */
async function openBeside(content: string, language: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument({ content, language });
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
}

/**
 * Present an outcome that failed verification: the candidate is shown, but
 * explicitly marked unverified alongside its problems (S20-SR-05).
 */
async function presentUnverified(text: string | undefined, problems: VerifyProblem[]): Promise<void> {
  if (!text) {
    vscode.window.showWarningMessage(`No usable result was produced.\n${describeProblems(problems)}`);
    return;
  }
  const action = await vscode.window.showWarningMessage(
    'The generated schema did not pass verification. Open it anyway?',
    { modal: true, detail: describeProblems(problems) },
    'Open unverified',
  );
  if (action === 'Open unverified') {
    await openBeside(`// UNVERIFIED — the checks below failed:\n// ${describeProblems(problems).replace(/\n/g, '\n// ')}\n${text}`, 'jsonc');
  }
}

// ── F32-FR-07 — fill in missing descriptions ─────────────────────────────────

function describePropertiesCommand() {
  return async (): Promise<void> => {
    const editor = activeSchemaEditor();
    if (!editor) { return; }
    const document = editor.document;
    const original = document.getText();
    const yaml = document.languageId === 'yaml';
    const { schema: parsed, error } = parseEditorSchema(original, yaml);
    if (error !== undefined) {
      vscode.window.showWarningMessage(`Descriptions can only be drafted for a schema that parses: ${error}.`);
      return;
    }
    if (refuseIfTooLarge(original)) { return; }
    const ask = await ready();
    if (!ask) { return; }
    const fileName = uriBaseName(document.uri);

    let progressToken: vscode.CancellationToken | undefined;
    const outcome = await withProgress('Drafting property descriptions…', token => {
      progressToken = token;
      return runVerifiedGeneration<unknown>({
        maxAttempts: getAiMaxAttempts(),
        isFatal: e => isFatalRequestError(e, token),
        generate: problems => ask(describePropertiesPrompt(original, fileName, problems), token),
        verify: response => {
          const result = verifySchemaResponse(response, {
            // S20-SR-04: a description pass that also retyped a property is
            // rejected, not applied.
            scopeCheck: candidate => onlyDescriptionsChanged(parsed, candidate),
          });
          return result.ok
            ? { ok: true, value: result.schema }
            : { ok: false, problems: result.problems, value: result.text };
        },
      });
    });

    if (!outcome.ok) {
      if (outcome.aborted) { reportAborted(outcome.problems, progressToken); return; }
      await presentUnverified(outcome.value as string | undefined, outcome.problems);
      return;
    }

    // Only the added descriptions are written, key by key, into the file as it
    // is — JSON or YAML, its formatting and comments kept — as one edit the
    // user reviews in the refactor preview before it applies (S20-SR-04).
    const changes = schemaChanges(parsed, outcome.value);
    if (!changes.length) {
      vscode.window.showInformationMessage('Every property already has a description.');
      return;
    }
    const current = document.getText();
    if (current !== original) {
      vscode.window.showWarningMessage('The file changed while descriptions were drafted; run the command again.');
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(0), document.positionAt(current.length)),
      applySchemaChanges(current, yaml, changes),
      { needsConfirmation: true, label: `Add ${changes.length} description${changes.length === 1 ? '' : 's'}` },
    );
    const applied = await vscode.workspace.applyEdit(edit);
    if (applied) {
      vscode.window.showInformationMessage(`Added ${changes.length} description${changes.length === 1 ? '' : 's'} — undo if they are not what you wanted.`);
    }
  };
}

// ── F32-FR-09 — natural language to a verified schema ────────────────────────

function draftSchemaCommand() {
  return async (): Promise<void> => {
    const ask = await ready();
    if (!ask) { return; }
    const description = await vscode.window.showInputBox({
      title: 'Draft a JSON Schema',
      prompt: 'Describe the data this schema should validate.',
      placeHolder: 'An order with a customer, line items, and a shipping address',
    });
    if (!description?.trim()) { return; }

    let progressToken: vscode.CancellationToken | undefined;
    const outcome = await withProgress('Drafting a schema…', token => {
      progressToken = token;
      return runVerifiedGeneration<string>({
        maxAttempts: getAiMaxAttempts(),
        isFatal: e => isFatalRequestError(e, token),
        generate: problems => ask(draftSchemaPrompt(description, problems), token),
        verify: response => {
          const result = verifySchemaResponse(response);
          return result.ok
            ? { ok: true, value: result.text }
            : { ok: false, problems: result.problems, value: result.text };
        },
      });
    });

    if (!outcome.ok) {
      if (outcome.aborted) { reportAborted(outcome.problems, progressToken); return; }
      await presentUnverified(outcome.value, outcome.problems);
      return;
    }
    await openBeside(outcome.value, 'json');
  };
}

// ── F32-FR-10 — semantic enrichment of an inferred schema ────────────────────

function enrichSchemaCommand() {
  return async (): Promise<void> => {
    const editor = activeSchemaEditor();
    if (!editor) { return; }
    const original = editor.document.getText();
    const parsed = extractJson(original);
    if (!parsed.ok) {
      vscode.window.showWarningMessage('This schema does not parse as JSON.');
      return;
    }
    if (refuseIfTooLarge(original)) { return; }
    const ask = await ready();
    if (!ask) { return; }
    const fileName = uriBaseName(editor.document.uri);

    let progressToken: vscode.CancellationToken | undefined;
    const outcome = await withProgress('Enriching the schema…', token => {
      progressToken = token;
      return runVerifiedGeneration<string>({
        maxAttempts: getAiMaxAttempts(),
        isFatal: e => isFatalRequestError(e, token),
        generate: problems => ask(enrichSchemaPrompt(original, fileName, problems), token),
        verify: response => {
          const result = verifySchemaResponse(response, {
            scopeCheck: candidate => noPropertyLoss(parsed.value, candidate),
          });
          return result.ok
            ? { ok: true, value: result.text }
            : { ok: false, problems: result.problems, value: result.text };
        },
      });
    });

    if (!outcome.ok) {
      if (outcome.aborted) { reportAborted(outcome.problems, progressToken); return; }
      await presentUnverified(outcome.value, outcome.problems);
      return;
    }
    // Opened beside rather than applied: enrichment is a bigger change than a
    // description pass, so the user diffs it themselves.
    await openBeside(outcome.value, 'json');
  };
}

// ── F32-FR-08 — explain a finding ────────────────────────────────────────────

function explainDiagnosticCommand() {
  return async (diagnostic?: vscode.Diagnostic): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { return; }
    const target = diagnostic ?? firstDiagnosticAt(editor);
    if (!target) {
      vscode.window.showInformationMessage('Put the cursor on a validation or lint finding to explain it.');
      return;
    }
    const ask = await ready();
    if (!ask) { return; }

    // The value at the finding and the one schema rule it is about — never the
    // whole document (F32-FR-08, F32-FR-13).
    const document = editor.document;
    const prompt = explainDiagnosticPrompt({
      message: target.message,
      value: document.getText(target.range),
      subschema: findingRule(document, target),
      fileName: uriBaseName(document.uri),
    });

    const answer = await askOnce('Explaining the finding…', ask, prompt);
    if (answer === undefined) { return; }
    const prose = extractProse(answer);
    if (!prose) {
      vscode.window.showWarningMessage('The model returned no explanation.');
      return;
    }
    // Prose, not an edit (F32-FR-08).
    await openBeside(`# ${target.message}\n\n${prose}\n`, 'markdown');
  };
}

/**
 * The schema rule behind a finding: for a validation error in a data file, the
 * subschema holding the failing keyword; for a lint finding in a schema file,
 * the subschema it sits in.
 */
function findingRule(document: vscode.TextDocument, diagnostic: vscode.Diagnostic): string | undefined {
  if (diagnostic.source === 'JSON Schema') { return governingRuleFor(document.uri, diagnostic); }
  if (!isJsonSchemaFile(document)) { return undefined; }
  return subschemaAround(document.getText(), document.offsetAt(diagnostic.range.start), document.languageId === 'yaml');
}

function firstDiagnosticAt(editor: vscode.TextEditor): vscode.Diagnostic | undefined {
  const position = editor.selection.active;
  return vscode.languages
    .getDiagnostics(editor.document.uri)
    .find(d => d.range.contains(position));
}

// ── F32-FR-11 — realistic / adversarial sample data ──────────────────────────

function generateRealisticDataCommand() {
  return async (): Promise<void> => {
    const editor = activeSchemaEditor();
    if (!editor) { return; }

    const mode = await vscode.window.showQuickPick(
      [
        { label: 'Realistic', description: 'Documents that satisfy the schema and read like real data' },
        { label: 'Adversarial', description: 'Documents that violate it in ways a person plausibly would' },
      ],
      { title: 'Generate sample data' },
    );
    if (!mode) { return; }
    const adversarial = mode.label === 'Adversarial';

    const schemaText = editor.document.getText();
    const parsed = extractJson(schemaText);
    if (!parsed.ok) {
      vscode.window.showWarningMessage('This schema does not parse as JSON.');
      return;
    }
    if (refuseIfTooLarge(schemaText)) { return; }
    const ask = await ready();
    if (!ask) { return; }

    const count = 5;
    const answer = await askOnce('Generating sample data…', ask, sampleDataPrompt({ schemaText, count, adversarial }));
    if (answer === undefined) { return; }

    const extracted = extractJson(answer);
    if (!extracted.ok || !Array.isArray(extracted.value)) {
      vscode.window.showWarningMessage('The model did not return a JSON array of instances.');
      return;
    }

    // The Ajv gate is what makes this trustworthy: instances that do not match
    // the requested expectation are discarded, never shown (F32-FR-11).
    const kept = filterByExpectation(extracted.value, parsed.value, adversarial);
    if (!kept.length) {
      vscode.window.showWarningMessage(
        `None of the ${extracted.value.length} generated instances were ${adversarial ? 'invalid' : 'valid'}; nothing to show.`,
      );
      return;
    }
    await openBeside(JSON.stringify(kept, null, 2), 'json');
    vscode.window.showInformationMessage(
      `Kept ${kept.length} of ${extracted.value.length} generated instances.`,
    );
  };
}

/** Keep only instances matching the requested expectation (F32-FR-11). */
export function filterByExpectation(
  instances: unknown[],
  schema: unknown,
  adversarial: boolean,
): unknown[] {
  // The same engine as validation (F03-FR-15/20): the schema's own draft,
  // asserted formats and linear-time patterns — a draft-07 Ajv would keep or
  // discard 2019-09/2020-12 instances on the wrong grounds.
  let validate: (value: unknown) => boolean;
  try {
    validate = compileSchema(schema, { strict: false, allErrors: true }) as (value: unknown) => boolean;
  } catch {
    return [];
  }
  return instances.filter(instance => validate(instance) !== adversarial);
}

// ── F32-FR-12 — migration notes from a computed diff ─────────────────────────

function migrationNotesCommand() {
  return async (report?: string, verdict?: string, fileName?: string): Promise<void> => {
    if (!report || !verdict) {
      vscode.window.showInformationMessage('Run JSON Schema: Diff Against Baseline first, then ask for migration notes.');
      return;
    }
    const ask = await ready();
    if (!ask) { return; }

    const answer = await askOnce('Writing migration notes…', ask,
      migrationNotesPrompt({ report, verdict, fileName: fileName ?? 'schema' }));
    if (answer === undefined) { return; }
    const prose = extractProse(answer);
    if (!prose) {
      vscode.window.showWarningMessage('The model returned no notes.');
      return;
    }
    await openBeside(prose, 'markdown');
  };
}

function uriBaseName(uri: vscode.Uri): string {
  const parts = uri.path.split('/');
  return parts[parts.length - 1] || 'schema';
}

/** Every AI command, for registration in `extension.ts`. */
export function aiCommands(): Array<[string, (...args: never[]) => unknown]> {
  return [
    ['jsonschema.ai.describeProperties', describePropertiesCommand()],
    ['jsonschema.ai.draftSchema', draftSchemaCommand()],
    ['jsonschema.ai.enrichSchema', enrichSchemaCommand()],
    ['jsonschema.ai.explainDiagnostic', explainDiagnosticCommand()],
    ['jsonschema.ai.generateRealisticData', generateRealisticDataCommand()],
    ['jsonschema.ai.migrationNotes', migrationNotesCommand()],
  ] as Array<[string, (...args: never[]) => unknown]>;
}
