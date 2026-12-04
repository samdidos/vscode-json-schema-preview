// F32-FR-02 / S20-SR-06 — the entire model-facing boundary, deliberately thin.
//
// Access goes through VS Code's Language Model API and nothing else: no vendor
// SDK, no model identifier, no endpoint, no credential handling. Swapping the
// user's provider changes nothing here, which is the point — everything with
// logic in it (prompts, extraction, verification, retry) lives in sibling
// modules that never import `vscode`.

import * as vscode from 'vscode';
import { getAiEnabled, getAiModelPreference } from '../settings';

export const ENABLE_SETTING = 'jsonschema.ai.enabled';

export type ModelAccess =
  | { ok: true; ask: (prompt: string, token?: vscode.CancellationToken) => Promise<string> }
  | { ok: false; reason: 'disabled' | 'unavailable'; message: string };

/**
 * Obtain model access, or an explained refusal (F32-FR-01/02). Returns
 * `disabled` before touching any API when the opt-in setting is off, so the
 * default configuration cannot reach a request at all (S20-SR-01).
 */
export async function acquireModel(): Promise<ModelAccess> {
  if (!getAiEnabled()) {
    return {
      ok: false,
      reason: 'disabled',
      message: 'AI assistance is off. Enable it to let this command use your configured language model.',
    };
  }

  const lm = (vscode as unknown as { lm?: typeof vscode.lm }).lm;
  if (!lm?.selectChatModels) {
    return {
      ok: false,
      reason: 'unavailable',
      message: 'This VS Code build does not provide the Language Model API.',
    };
  }

  let models: readonly vscode.LanguageModelChat[] = [];
  try {
    models = await lm.selectChatModels();
  } catch (e) {
    return { ok: false, reason: 'unavailable', message: `No language model is available: ${(e as Error).message}` };
  }
  if (!models.length) {
    return {
      ok: false,
      reason: 'unavailable',
      message: 'No language model is available. Sign in to a provider (for example GitHub Copilot) and try again.',
    };
  }

  const model = await chooseModel(models);
  if (!model) {
    return { ok: false, reason: 'unavailable', message: 'No language model was chosen.' };
  }
  return {
    ok: true,
    ask: async (prompt, token) => {
      const response = await model.sendRequest(
        [vscode.LanguageModelChatMessage.User(prompt)],
        {},
        token ?? new vscode.CancellationTokenSource().token,
      );
      let text = '';
      for await (const fragment of response.text) { text += fragment; }
      return text;
    },
  };
}

/** The model picked from the list this session, by id — asked once, not per command. */
let sessionChoice: string | undefined;

/** Forget the session's model choice (tests). */
export function resetModelChoice(): void { sessionChoice = undefined; }

/**
 * Which model to use (F32-FR-02): the one `jsonschema.ai.model` names, else
 * the only one, else the one the user picks — asked once per session. Never a
 * silent "first in the list", whose order no one controls.
 */
async function chooseModel(
  models: readonly vscode.LanguageModelChat[],
): Promise<vscode.LanguageModelChat | undefined> {
  const preference = getAiModelPreference().toLowerCase();
  if (preference) {
    const named = models.find(m => [m.id, m.family, m.name].some(v => v?.toLowerCase().includes(preference)));
    if (named) { return named; }
    vscode.window.showWarningMessage(
      `No available language model matches jsonschema.ai.model "${getAiModelPreference()}".`,
    );
  }
  if (models.length === 1) { return models[0]; }
  const remembered = models.find(m => m.id === sessionChoice);
  if (remembered) { return remembered; }
  const picked = await vscode.window.showQuickPick(
    models.map(m => ({ label: m.name, description: m.vendor, detail: m.id, model: m })),
    { title: 'Which language model should AI commands use?', placeHolder: 'Set jsonschema.ai.model to skip this question' },
  );
  sessionChoice = picked?.model.id;
  return picked?.model;
}

/**
 * Whether a failed request is worth retrying (F32-FR-04): a cancellation, or a
 * refusal from the model provider (no permission, quota, blocked content), is
 * not — it would only fail the same way again.
 */
export function isFatalRequestError(error: unknown, token?: vscode.CancellationToken): boolean {
  if (token?.isCancellationRequested) { return true; }
  const name = (error as { name?: unknown } | undefined)?.name;
  const lmError = (vscode as unknown as { LanguageModelError?: new (...args: never[]) => Error }).LanguageModelError;
  return name === 'Canceled' || (lmError !== undefined && error instanceof lmError);
}

/**
 * Report a refusal, offering the one-click enable for the `disabled` case
 * (F32-FR-01). Returns nothing: the caller simply stops.
 */
export async function reportRefusal(refusal: Extract<ModelAccess, { ok: false }>): Promise<void> {
  if (refusal.reason !== 'disabled') {
    vscode.window.showWarningMessage(refusal.message);
    return;
  }
  const action = await vscode.window.showInformationMessage(
    refusal.message,
    'Enable AI assistance',
    'What is sent?',
  );
  if (action === 'Enable AI assistance') {
    await vscode.workspace
      .getConfiguration('jsonschema.ai')
      .update('enabled', true, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage('AI assistance enabled. Run the command again.');
  } else if (action === 'What is sent?') {
    vscode.env.openExternal(
      vscode.Uri.parse('https://samdidos.github.io/vscode-json-schema-preview/guide/ai'),
    );
  }
}
