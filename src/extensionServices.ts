// The long-lived services `activate` creates once and hands to the features
// that need them, so a feature's registration takes one argument rather than
// a growing list of positional managers.
import type * as vscode from 'vscode';
import type { SchemaAuthManager } from './SchemaAuthManager';
import type { SchemaCache } from './SchemaCache';
import type { SchemaBindingManager } from './SchemaBindingManager';
import type { SchemaCatalogManager } from './SchemaCatalogManager';
import type { ValidationFixProvider } from './ValidationFixProvider';

export interface ExtensionServices {
  context: vscode.ExtensionContext;
  auth: SchemaAuthManager;
  cache: SchemaCache;
  catalog: SchemaCatalogManager;
  bindings: SchemaBindingManager;
  fixes: ValidationFixProvider;
}
