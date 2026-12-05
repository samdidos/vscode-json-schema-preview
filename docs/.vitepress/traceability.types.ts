// AUTO-GENERATED — DO NOT EDIT.
// Generated from specs/traceability.schema.json by the project's own F18
// code generator (src/core/typeGenerator.ts) via `npm run codegen:traceability`.
// Edit the schema and regenerate; never hand-edit this file (S11-SR-03/04).

/**
 * Requirement traceability matrix for the JSON Schema Preview extension. Maps every
 * requirement ID (defined in the specs directory) to its implementation status and the
 * source files realising it.
 */
export interface TraceabilityMatrix {
  /**
   * Human note about the file's purpose; ignored by tooling.
   */
  $comment?: string;
  /**
   * Inline binding to this schema (F10 convention).
   */
  $schema?: string;
  /**
   * Map of requirement ID (e.g. F10-FR-04) to its traceability entry.
   */
  requirements: { [key: string]: Requirement };
  /**
   * Map of status name to its human-readable meaning.
   */
  statuses: { [key: string]: string };
}

export interface Requirement {
  /**
   * Source files implementing this requirement (repo-relative paths).
   */
  impl?: string[];
  /**
   * Day this requirement's status first reached implemented or manual (S11-SR-07). Only
   * stamped for entries that carry specifiedAt.
   *
   * Unrepresented in the generated type: pattern: "^\\d{4}-\\d{2}-\\d{2}$".
   */
  implementedAt?: string;
  /**
   * GitHub issues in this repository that track this requirement (S11-SR-10).
   *
   * Unrepresented in the generated type: minItems: 1, uniqueItems: true.
   */
  issues?: [number, ...number[]];
  /**
   * Free-text clarification for this entry.
   */
  note?: string;
  /**
   * Release this requirement ships in (S11-SR-10): a MAJOR.MINOR.PATCH version — the schedule
   * while planned, the shipping release once implemented or manual — or "later", only while
   * planned, for scheduled work with no release yet. Not valid on untracked or deferred
   * entries (S11-SR-11).
   *
   * Unrepresented in the generated type: pattern: "^(?:\\d+\\.\\d+\\.\\d+|later)$".
   */
  release?: string;
  /**
   * Day this requirement entered the matrix (S11-SR-07), stamped by check-traceability.mjs
   * --init. Absent means the requirement predates lifecycle stamping and MUST NOT be assigned
   * a date (S11-SR-09).
   *
   * Unrepresented in the generated type: pattern: "^\\d{4}-\\d{2}-\\d{2}$".
   */
  specifiedAt?: string;
  /**
   * Implementation status of the requirement.
   */
  status: Status;
}

/**
 * Implementation status of the requirement.
 */
export type Status = "untracked" | "planned" | "implemented" | "manual" | "deferred";

