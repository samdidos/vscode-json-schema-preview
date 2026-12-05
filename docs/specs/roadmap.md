<!-- spec:S10 start -->
# Upcoming releases

What is specified but not built yet, by the release it is planned for. Each
requirement below is `planned` in
[`specs/traceability.json`](https://github.com/samdidos/vscode-json-schema-preview/blob/main/specs/traceability.json),
where its `plannedRelease` names the release and its `issues` name the GitHub
issues tracking it. This page is generated from that file and from the spec
text at build time, so it always matches the repository.

<!-- spec:S11 -->
To schedule work, write the requirement first (as everywhere in this project),
then set its status to `planned` and add `issues` and `plannedRelease` — a
version such as `0.25.0`, or `later`. When the requirement is implemented,
remove `plannedRelease` and keep `issues` as the record:
`npm run check:traceability` fails on a schedule left on finished work, and
warns about a release that shipped without its planned requirements.

<UpcomingReleases />
<!-- spec:S10 end -->
