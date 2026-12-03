# S22 — Code-Quality Analysis (SonarQube Cloud)

## Overview

The repository already measures a lot about its code: c8 gates line, branch,
function and statement coverage at 80% (`npm run verify`), Stryker publishes a
per-file mutation score (S18), and security is scanned from four directions —
CodeQL, Snyk, Trivy and OpenSSF Scorecard. What nothing measures is
**maintainability**: code smells, duplicated blocks, and cognitive complexity
that grows one reasonable-looking change at a time. ESLint catches some
patterns per file, but it cannot see duplication across files or report a
complexity trend.

This spec adds [SonarQube Cloud](https://sonarcloud.io) (formerly SonarCloud),
free for public repositories, **for code quality**. Its role is fixed
deliberately so it never becomes a second, contradicting authority:

- **Coverage** stays with c8 in the local gate. No coverage report is sent to
  SonarQube Cloud.
- **Security** stays with CodeQL, Snyk, Trivy and Scorecard. SonarQube Cloud
  also reports security findings; they are handled like any other finding
  (SR-06), but nothing is uploaded to GitHub code scanning.

The analysis uses SonarQube Cloud's **Automatic Analysis**: its GitHub App
reads the repository and analyses `main` and every pull request itself. That
was chosen over a CI-based scan because it needs **no credential at all** —
there is no token in the repository's secrets to leak, rotate or scope —
and, since no coverage report is imported, a CI scan would add nothing the
automatic one lacks. The scope is still version-controlled, in a committed
`.sonarcloud.properties`.

## User Stories

- As a maintainer, I want duplication, code smells and complexity reported on
  every pull request, so maintainability regressions are visible before they
  merge rather than discovered during a later refactor.
- As a visitor to the repository, I want a quality-gate badge, so I can see the
  code's maintainability status at a glance.
- As a maintainer, I want the integration to hold no secret, so there is no
  token to leak through a workflow or to rotate.
- As a maintainer, I want the integration to stay advisory, so a third-party
  service outage or a disputed rule never blocks a merge.

## Functional Requirements

- **S22-SR-01** The analysis MUST be SonarQube Cloud's Automatic Analysis,
  run by its GitHub App on `main` and on every pull request. The repository
  MUST NOT also run a CI-based SonarQube scan (no scanner workflow, no
  `sonar-project.properties`): SonarQube Cloud refuses a CI scan while
  Automatic Analysis is enabled, and two configurations for one analysis
  would drift.
- **S22-SR-02** No coverage report MUST be sent to SonarQube Cloud — c8 is the
  only coverage authority — and no finding MUST be uploaded to GitHub code
  scanning.
- **S22-SR-03** The analysis scope MUST be defined in a committed
  `.sonarcloud.properties` at the repository root — sources (`src`,
  `scripts`, `.github`) and tests (`src/test`, excluded from sources) — so a
  change of scope is reviewed like any other change.
- **S22-SR-04** The integration MUST stay advisory: SonarQube Cloud's
  pull-request check MUST NOT be made a required status check, so a service
  outage or a disputed rule never blocks a merge.
- **S22-SR-05** `README.md` MUST carry a SonarQube Cloud quality-gate badge
  for the project (`samdidos_vscode-json-schema-preview`), linking to its
  SonarQube Cloud dashboard.
- **S22-SR-06** A finding the analysis reports MUST be resolved in code when
  a correct fix exists. A finding that is not a defect in this context (a
  security hotspot on a developer script that runs a tool by name from
  `PATH`, for instance) MUST be reviewed in SonarQube Cloud and marked
  *Safe* / *False positive* with the reason recorded there. Findings MUST
  NOT be silenced with in-code suppression comments (`// NOSONAR`), which
  bind the source to one vendor, or hidden by excluding the files they are
  in from the analysis.

## Non-Functional Requirements

- **S22-NFR-01** The integration MUST hold no credential: no SonarQube token
  in the repository, its workflows or its secrets. SonarQube Cloud's access
  is the GitHub App's installation, which SHOULD be limited to this
  repository.
- **S22-NFR-02** SonarQube Cloud MUST NOT become part of the mandatory local
  gate (`npm run verify`) or the bootstrap step: it is a network service,
  while the local gate stays offline-capable and vendor-neutral (S15,
  AGENTS.md "Agnosticity"). Removing `.sonarcloud.properties` and uninstalling
  the app MUST lose no guarantee the project enforces.
