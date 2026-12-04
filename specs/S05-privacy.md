# S05 — Privacy and Data Collection

## Overview

The extension handles potentially sensitive material: private schema URLs,
authentication credentials, and the contents of user workspaces. These
requirements pin the extension's data-collection posture.

**Decision (2026-07-04):** zero telemetry. The extension collects nothing.

## Requirements

- **S05-SR-01** The extension MUST NOT collect, store, or transmit telemetry,
  usage analytics, or crash reports to any endpoint. There is no opt-in: the
  capability MUST NOT exist in the shipped code.
- **S05-SR-02** The extension's outbound network requests MUST be downloads of
  schemas and schema catalogs, and nothing else: schema URLs the user
  configured (bindings, inline `$schema`, the cache/refresh commands) and the
  documents they reference (F03-FR-19, F13, F14); the schema catalogs F12 reads
  — the public SchemaStore catalog, on by default and fetched in the
  background (F04-FR-15) unless `jsonschema.catalog.useSchemaStore` is off,
  and the private catalogs the user listed; and, only when the user turns on
  `jsonschema.cache.autoRefresh`, conditional revalidation of cached schemas
  (F05). No request may carry personal data, workspace content or an
  identifier of the user or the installation.
- **S05-SR-05** The user guide's privacy section MUST lead with the guarantee
  — no personal data, analytics or telemetry is sent in any way — and MUST
  then list every class of request S05-SR-02 and S05-SR-04 admit, with when
  each happens and how to turn off any that runs by default or in the
  background. It MUST NOT claim that every request is user-triggered.
- **S05-SR-03** Schema contents, workspace file paths, and credentials MUST
  NOT be sent to any host other than the schema's own origin, and stored
  credentials MUST only be attached to requests to the host they were saved
  for (see [F07-auth.md](F07-auth.md)).
- **S05-SR-04** S05-SR-02's rule admits exactly one further class of outbound
  request: a **user-initiated language model request** made through the editor's
  own Language Model API, and only when the user has explicitly enabled AI
  assistance (off by default). The extension MUST NOT contact a model provider
  directly, MUST NOT hold provider credentials, and MUST NOT send anything
  beyond the artifacts the invoked command operates on. The full constraints —
  opt-in, user initiation, what may be sent, and verification of what comes
  back — are specified in [S20-ai-assistance.md](S20-ai-assistance.md).
  S05-SR-01 (zero telemetry) is unaffected and remains unconditional: no usage
  data, analytics, or crash reports are sent to anyone, a model included.

## Acceptance Criteria

1. A network capture during normal use (preview, validate, cache, refresh)
   shows requests only to the configured schema hosts.
2. The bundled extension source contains no telemetry SDK and no calls to
   analytics or crash-reporting endpoints.

## History

- **2026-09-02** — Added S05-SR-04: a single, explicitly bounded carve-out to
  S05-SR-02 for **user-initiated language model requests** through the editor's
  own Language Model API, gated behind a setting that defaults to off. The
  extension still contacts no model provider directly and holds no provider
  credential; what may be sent is bounded by
  [S20-ai-assistance.md](S20-ai-assistance.md). S05-SR-01 (zero telemetry) is
  unchanged and remains unconditional — no usage data reaches anyone, a model
  included.
- **2026-12-04** — S05-SR-02 restated to match what the extension actually
  does (the SchemaStore catalog is fetched in the background by default, cache
  revalidation is opt-in, referenced documents are fetched during
  validation), with the guarantee that matters made explicit: no request
  carries personal data. Added S05-SR-05: the guide leads with that guarantee
  and lists every request, instead of claiming all of them are user-triggered.
