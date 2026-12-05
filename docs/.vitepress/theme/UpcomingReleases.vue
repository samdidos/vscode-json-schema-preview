<script setup lang="ts">
// Upcoming releases (S10-SR-25): requirements grouped by the release they
// ship in, then by spec, from the matrix's planning fields — done and planned
// alike, so the next release shows what it already holds.
import { withBase } from 'vitepress'
import { data } from '../roadmap.data'
import InlineCode from './InlineCode.vue'
import IssueLinks from './IssueLinks.vue'
import SpecStatusBadge from './SpecStatusBadge.vue'

const anchor = (version: string) => `release-${version.replace(/\./g, '-')}`
const label = (version: string) => (version === 'later' ? 'Later' : version)
const progress = (release: { count: number; done: number }) =>
  release.done === release.count ? 'all done' : `${release.done} of ${release.count} done`
</script>

<template>
  <div class="roadmap">
    <p v-if="data.releases.length === 0 && data.unscheduled.count === 0" class="roadmap-empty">
      Nothing is scheduled: no requirement in <code>specs/traceability.json</code> is planned.
    </p>

    <nav v-if="data.releases.length" class="roadmap-summary" aria-label="Releases">
      <a v-for="release in data.releases" :key="release.version" :href="`#${anchor(release.version)}`"
        class="roadmap-chip" :data-overdue="release.overdue || undefined">
        <strong>{{ label(release.version) }}</strong>
        <span>{{ release.count }} requirements · {{ progress(release) }}</span>
        <span v-if="release.issues.length">{{ release.issues.length }} issues</span>
      </a>
    </nav>

    <section v-for="release in data.releases" :key="release.version" class="roadmap-release">
      <h2 :id="anchor(release.version)">
        {{ label(release.version) }}
        <span v-if="release.overdue" class="roadmap-overdue">overdue</span>
        <a class="header-anchor" :href="`#${anchor(release.version)}`"
          :aria-label="`Permalink to ${label(release.version)}`">&ZeroWidthSpace;</a>
      </h2>
      <p class="roadmap-meta">
        <template v-if="release.overdue">
          {{ release.version }} is already published ({{ data.currentVersion }} is the latest), and these
          requirements did not ship with it — they need rescheduling.
        </template>
        <template v-else-if="release.version === 'later'">Scheduled, with no release chosen yet.</template>
        <template v-if="release.done === release.count">
          Ready to ship: all {{ release.count }} requirements across {{ release.specs.length }} specs are done</template>
        <template v-else>
          {{ release.count }} requirements across {{ release.specs.length }} specs, {{ progress(release) }}</template><template
          v-if="release.issues.length">, tracked in <IssueLinks :issues="release.issues" /></template>.
      </p>
      <div v-for="spec in release.specs" :key="spec.id" class="roadmap-spec">
        <h3>
          <a :href="withBase(`/specs/${spec.id}`)">{{ spec.id }} — {{ spec.title }}</a>
        </h3>
        <table class="roadmap-table">
          <thead>
            <tr><th>Requirement</th><th>Status</th><th>What it adds</th><th>Issues</th></tr>
          </thead>
          <tbody>
            <tr v-for="req in spec.requirements" :key="req.id">
              <td><a :href="withBase(`/specs/${spec.id}#requirement-traceability`)"><code>{{ req.id }}</code></a></td>
              <td><SpecStatusBadge :status="req.status" /></td>
              <td><InlineCode :text="req.summary" /></td>
              <td><IssueLinks :issues="req.issues" /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-if="data.unscheduled.count" class="roadmap-release">
      <h2 id="not-scheduled">
        Not scheduled
        <a class="header-anchor" href="#not-scheduled" aria-label="Permalink to Not scheduled">&ZeroWidthSpace;</a>
      </h2>
      <p class="roadmap-meta">
        {{ data.unscheduled.count }} planned requirements have no <code>release</code> yet.
      </p>
      <div v-for="spec in data.unscheduled.specs" :key="spec.id" class="roadmap-spec">
        <h3><a :href="withBase(`/specs/${spec.id}`)">{{ spec.id }} — {{ spec.title }}</a></h3>
        <table class="roadmap-table">
          <thead>
            <tr><th>Requirement</th><th>What it adds</th><th>Issues</th></tr>
          </thead>
          <tbody>
            <tr v-for="req in spec.requirements" :key="req.id">
              <td><code>{{ req.id }}</code></td>
              <td><InlineCode :text="req.summary" /></td>
              <td><IssueLinks :issues="req.issues" /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.roadmap-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin: 16px 0 8px;
}
.roadmap-chip {
  display: flex;
  flex-direction: column;
  padding: 10px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  text-decoration: none;
  color: var(--vp-c-text-1);
  min-width: 160px;
}
.roadmap-chip:hover {
  border-color: var(--vp-c-brand-1);
}
.roadmap-chip strong {
  font-size: 18px;
}
.roadmap-chip span {
  font-size: 13px;
  color: var(--vp-c-text-2);
}
.roadmap-chip[data-overdue] {
  border-color: var(--vp-c-red-2);
}
.roadmap-overdue {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 8px;
  border-radius: 10px;
  font-size: 12px;
  font-weight: 500;
  vertical-align: middle;
  background-color: var(--vp-c-red-soft);
  color: var(--vp-c-red-1);
}
.roadmap-meta {
  color: var(--vp-c-text-2);
}
.roadmap-table {
  display: table;
  width: 100%;
}
.roadmap-table td {
  vertical-align: top;
}
.roadmap-table td:first-child,
.roadmap-table td:nth-child(2) {
  white-space: nowrap;
}
.roadmap-empty {
  color: var(--vp-c-text-2);
}
</style>
