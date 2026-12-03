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
free for public repositories, **for code quality only**. Its scope is fixed
deliberately narrow so it never becomes a second, contradicting authority:

- **Coverage** stays with c8 in the local gate. SonarQube Cloud's default
  quality gate demands 80% coverage on new code; with no report imported it
  would read every change as 0% covered and fail — so coverage is excluded
  from the analysis outright rather than imported twice.
- **Security** stays with CodeQL, Snyk, Trivy and Scorecard. SonarQube
  Cloud's own security findings are not uploaded to GitHub code scanning and
  are not a signal this project acts on.

The analysis is CI-based (a workflow plus a committed `sonar-project.properties`)
rather than SonarQube Cloud's "Automatic Analysis", so its configuration is
version-controlled and reviewable, its action is SHA-pinned like every other,
and removing the workflow removes the integration completely.

## User Stories

- As a maintainer, I want duplication, code smells and complexity reported on
  every pull request, so maintainability regressions are visible before they
  merge rather than discovered during a later refactor.
- As a visitor to the repository, I want a quality-gate badge, so I can see the
  code's maintainability status at a glance.
- As a contributor opening a pull request from a fork, I want the workflow to
  skip cleanly instead of failing because secrets are unavailable to me.
- As a maintainer, I want the integration to stay advisory, so a third-party
  service outage or a disputed rule never blocks a merge.

## Functional Requirements

- **S22-SR-01** A workflow `.github/workflows/sonarqube.yml` MUST run a
  CI-based SonarQube Cloud analysis on every push to `main`, on every pull
  request targeting `main`, and on manual dispatch. It MUST check out the full
  history (`fetch-depth: 0`) so SonarQube Cloud can attribute issues to new
  code via blame.
- **S22-SR-02** The analysis MUST be scoped to code quality — maintainability
  (code smells, cognitive complexity), duplication and reliability.
  Concretely:
  - coverage MUST NOT be imported or evaluated: `sonar-project.properties`
    MUST set `sonar.coverage.exclusions=**/*`, so the quality gate's coverage
    condition is never computed and c8 remains the only coverage authority;
  - findings MUST NOT be uploaded to GitHub code scanning, and the workflow
    MUST NOT request `security-events: write` — security scanning belongs to
    `codeql.yml`, `snyk.yml`, `scorecard.yml` and the Trivy step in `ci.yml`.
- **S22-SR-03** The analysis scope MUST be defined in a committed
  `sonar-project.properties` at the repository root — project key,
  organization, sources (`src`, `scripts`, `.github`) and tests (`src/test`,
  excluded from sources)
  — not in the SonarQube Cloud web UI, so a change of scope is reviewed like
  any other change.
- **S22-SR-04** When the `SONAR_TOKEN` secret is unavailable — the repository
  has not configured it, or the run is a pull request from a fork or by
  Dependabot, which receive no repository secrets — the workflow MUST skip
  the checkout and the scan and emit a `::warning` naming the cause. It MUST
  NOT fail.
- **S22-SR-05** The integration MUST stay advisory: the scan MUST NOT wait on
  or fail with the quality gate (`sonar.qualitygate.wait` unset or `false`),
  and the workflow's check MUST NOT be made a required status check. Per
  S09-SR-08 it MUST NOT use `continue-on-error` either: a scanner error is a
  real red check, merely a non-blocking one. The quality-gate verdict is
  published through the badge (SR-06) and SonarQube Cloud's own pull-request
  decoration.
- **S22-SR-06** `README.md` MUST carry a SonarQube Cloud quality-gate badge
  for the project key in `sonar-project.properties`, linking to that
  project's SonarQube Cloud dashboard.

- **S22-SR-07** A finding the analysis reports MUST be resolved in code when
  a correct fix exists. A finding that is not a defect in this context (a
  security hotspot on a developer script that runs a tool by name from
  `PATH`, for instance) MUST be reviewed in SonarQube Cloud and marked
  *Safe* / *False positive* with the reason recorded there. Findings MUST
  NOT be silenced with in-code suppression comments (`// NOSONAR`), which
  bind the source to one vendor, or hidden by excluding the files they are
  in from the analysis.

## Non-Functional Requirements

- **S22-NFR-01** The workflow MUST hold only `contents: read`, read the token
  only from the `SONAR_TOKEN` repository secret, and pin every action to a
  full commit SHA (with the version as a trailing comment), matching the
  supply-chain rules every other workflow follows.
- **S22-NFR-02** SonarQube Cloud MUST NOT become part of the mandatory local
  gate (`npm run verify`) or the bootstrap step: it needs a network service
  and a token, while the local gate stays offline-capable and vendor-neutral
  (S15, AGENTS.md "Agnosticity"). Removing the workflow and
  `sonar-project.properties` MUST lose no guarantee the project enforces.
