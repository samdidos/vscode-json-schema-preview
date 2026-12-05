<!-- spec:S10 start -->
# Upcoming releases

What each release still to ship holds: every requirement whose `release` in
[`specs/traceability.json`](https://github.com/samdidos/vscode-json-schema-preview/blob/main/specs/traceability.json)
names it — done or still `planned` — with the GitHub `issues` tracking it.
This page is generated from that file and from the spec text at build time,
so it always matches the repository.

<!-- spec:S11 -->
To schedule work, write the requirement first (as everywhere in this project),
then set its status to `planned` and add `issues` and `release` — a version
such as `0.25.0`, or `later`. When the requirement is implemented, keep both:
the release then records what shipped it, and the requirement leaves this
page once that version is published. `npm run check:traceability` fails on a
release on deferred or untracked work, or `later` on finished work, and warns
about a release that shipped without its planned requirements.

<UpcomingReleases />
<!-- spec:S10 end -->
