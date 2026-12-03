<script setup lang="ts">
// Corpus-level KPIs and charts for the spec set (S10-SR-12/13/17). Every
// figure is derived at build time from specs/ — nothing here is
// hand-maintained.
//
// The page is deliberately split in two (S10-SR-13): counted facts first
// (requirements, statuses, tag and documentation coverage), then advisory
// estimates behind a clear divider. Effort and value are judgements, and
// putting them in the same block as the counts would lend them an authority
// they have not earned.
//
// Per-spec RICE lives on the matrix page only (S10-SR-12): its RICE column
// sorts and carries a proportional bar, so repeating the ranking here would
// be a second copy of the same table.
import InlineCode from './InlineCode.vue'
import { plainInlineCode } from './inlineCode'
import { computed } from 'vue'
import { withBase } from 'vitepress'
import { data as specsData } from '../specs.data'
import type { SpecEntry } from '../specs.data'
import { data as docData } from '../docCoverage.data'
import { data as defectData } from '../defects.data'
import SpecStatusBadge from './SpecStatusBadge.vue'

const specs = specsData.specs
const features = computed(() => specs.filter((s) => s.kind === 'feature'))

const totals = computed(() => {
  const requirements = specs.reduce((n, s) => n + s.requirements.length, 0)
  const tagged = specs.reduce((n, s) => n + s.tagged, 0)
  const counts: Record<string, number> = {}
  for (const s of specs) {
    for (const [status, n] of Object.entries(s.counts)) counts[status] = (counts[status] ?? 0) + n
  }
  return {
    specs: specs.length,
    features: features.value.length,
    system: specs.length - features.value.length,
    requirements,
    tagged,
    tagRate: requirements ? Math.round((tagged / requirements) * 100) : 0,
    counts,
    meanPerSpec: specs.length ? (requirements / specs.length).toFixed(1) : '0',
  }
})

const docs = computed(() => {
  const rows = docData.specs
  const covered = rows.filter((s) => s.coverage >= 1).length
  const words = rows.reduce((n, s) => n + s.actualWords, 0)
  const mean = rows.length
    ? Math.round((rows.reduce((n, s) => n + s.coverage, 0) / rows.length) * 100)
    : 0
  return { covered, total: rows.length, words, mean }
})

const effort = computed(() => {
  const scored = specs.filter((s) => s.metrics.points !== null)
  const points = scored.reduce((n, s) => n + (s.metrics.points ?? 0), 0)
  const bySize: Record<string, number> = {}
  for (const s of scored) {
    const t = s.metrics.tshirt
    if (t) bySize[t] = (bySize[t] ?? 0) + 1
  }
  return {
    points,
    scored: scored.length,
    mean: scored.length ? (points / scored.length).toFixed(1) : '0',
    // Solo-human hour anchor from the S13 chart, at ~4 h per point mid-band.
    bySize,
  }
})

const TIER_ORDER = ['Critical', 'High', 'Moderate', 'Niche', 'Marginal']
const SIZE_ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL']
const value = computed(() => {
  const scored = features.value.filter((s) => s.metrics.value !== null)
  const total = scored.reduce((n, s) => n + (s.metrics.value ?? 0), 0)
  const byTier: Record<string, number> = {}
  for (const s of scored) {
    const t = s.metrics.tier
    if (t) byTier[t] = (byTier[t] ?? 0) + 1
  }
  return {
    scored: scored.length,
    total: total.toFixed(1),
    mean: scored.length ? (total / scored.length).toFixed(1) : '0',
    byTier,
    tiers: TIER_ORDER.filter((t) => byTier[t]),
  }
})

const byRice = computed(() =>
  features.value
    .filter((s) => s.metrics.rice !== null)
    .slice()
    .sort((a, b) => (b.metrics.rice ?? 0) - (a.metrics.rice ?? 0)),
)
const byValue = computed(() =>
  features.value
    .filter((s) => s.metrics.value !== null)
    .slice()
    .sort((a, b) => (b.metrics.value ?? 0) - (a.metrics.value ?? 0))
    .slice(0, 5),
)

// ---- Requirements-by-status chart (S10-SR-17) --------------------------
// Stack order is fixed so risky color adjacencies (yellow beside red) can
// never occur; statuses the matrix might grow later append at the end.
const STACK_ORDER = ['implemented', 'manual', 'planned', 'deferred', 'untracked']
const statusOrder = computed(() => {
  const declared = Object.keys(specsData.statuses)
  return [
    ...STACK_ORDER.filter((s) => declared.includes(s)),
    ...declared.filter((s) => !STACK_ORDER.includes(s)),
  ]
})
const orderedTotals = computed(() =>
  statusOrder.value
    .filter((s) => totals.value.counts[s])
    .map((s) => ({ status: s, count: totals.value.counts[s] })),
)
const statusChart = computed(() => {
  const max = Math.max(...specs.map((s) => s.requirements.length), 1)
  const rows = specs.map((s) => ({
    id: s.id,
    title: s.title,
    total: s.requirements.length,
    segments: statusOrder.value
      .filter((st) => s.counts[st])
      .map((st) => ({ status: st, count: s.counts[st] })),
  }))
  return { rows, max }
})

// ---- Value-vs-effort scatter (S10-SR-17) -------------------------------
// Tier bands mirror the S16 chart (validated by check:spec-value); the
// constant-RICE diagonals make value-per-effort readable as slope, replacing
// the ranking table this page used to duplicate from the matrix.
const TIER_BANDS = [
  { tier: 'Marginal', from: 0, to: 2.5 },
  { tier: 'Niche', from: 2.5, to: 6 },
  { tier: 'Moderate', from: 6, to: 12 },
  { tier: 'High', from: 12, to: 20 },
  { tier: 'Critical', from: 20, to: 30 },
]
const RICE_GUIDES = [0.5, 1, 2, 4]
const PLOT = { w: 720, h: 400, left: 40, right: 88, top: 16, bottom: 40 }

interface ScatterMark {
  ids: string[]
  cx: number
  cy: number
  points: number
  value: number
  rice: number | null
  label: string | null
}

const scatter = computed(() => {
  const scored = features.value.filter(
    (s) => s.metrics.value !== null && s.metrics.points !== null,
  )
  const xMax = Math.max(...scored.map((s) => s.metrics.points ?? 0), 1) + 1
  const yMax = Math.max(30, ...scored.map((s) => s.metrics.value ?? 0))
  const x = (v: number) => PLOT.left + (v / xMax) * (PLOT.w - PLOT.left - PLOT.right)
  const y = (v: number) =>
    PLOT.h - PLOT.bottom - (v / yMax) * (PLOT.h - PLOT.top - PLOT.bottom)

  // Merge co-located specs into one mark (S10-SR-17): several features share
  // exact (points, value) pairs and would overplot into a single dot.
  const groups = new Map<string, SpecEntry[]>()
  for (const s of scored) {
    const key = `${s.metrics.points}|${s.metrics.value}`
    groups.set(key, [...(groups.get(key) ?? []), s])
  }

  // Direct labels only on the extremes (highest value, best RICE, biggest
  // effort) — the rest identify via their tooltip and the matrix table.
  const labelled = new Set<string>()
  const byMetric = (pick: (s: SpecEntry) => number | null) =>
    scored.slice().sort((a, b) => (pick(b) ?? 0) - (pick(a) ?? 0))[0]
  for (const s of [
    byMetric((e) => e.metrics.value),
    byMetric((e) => e.metrics.rice),
    byMetric((e) => e.metrics.points),
  ]) {
    if (s) labelled.add(`${s.metrics.points}|${s.metrics.value}`)
  }

  const marks: ScatterMark[] = [...groups.entries()].map(([key, list]) => {
    const m = list[0].metrics
    const ids = list.map((s) => s.id)
    return {
      ids,
      cx: x(m.points ?? 0),
      cy: y(m.value ?? 0),
      points: m.points ?? 0,
      value: m.value ?? 0,
      rice: m.rice,
      label: labelled.has(key) ? ids.join(' ') : null,
    }
  })

  const guides = RICE_GUIDES.map((rice) => {
    const xEnd = Math.min(xMax, yMax / rice)
    return { rice, x1: x(0), y1: y(0), x2: x(xEnd), y2: y(rice * xEnd) }
  })

  const bands = TIER_BANDS.filter((b) => b.from < yMax).map((b) => ({
    tier: b.tier,
    y: y(Math.min(b.to, yMax)),
    mid: y((b.from + Math.min(b.to, yMax)) / 2),
  }))

  const xTicks = [0, 5, 10].filter((t) => t <= xMax).map((t) => ({ v: t, x: x(t) }))
  const yTicks = [0, 10, 20, 30].filter((t) => t <= yMax).map((t) => ({ v: t, y: y(t) }))

  return { marks, guides, bands, xTicks, yTicks, x0: x(0), y0: y(0) }
})

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))
const markTip = (m: ScatterMark) =>
  `${m.ids.join(', ')} — value ${fmt(m.value)} · ${m.points} pts · RICE ${
    m.rice === null ? '—' : m.rice.toFixed(2)
  }`

// ---- Estimate ageing (S10-SR-18) ---------------------------------------
// Recorded evidence snapshot against implementation size today. Deliberately
// NOT points-vs-LOC: `basePoints` is derived from LOC by the S13 band table,
// so that correlation is circular by construction and would dress a tautology
// up as a finding. Whether a committed snapshot has aged out of its band is
// the question the band table cannot answer for itself.
const LOC_BOUNDS = [150, 400, 800, 1500, 2500, 4000]
const AGE = { w: 720, h: 400, left: 56, right: 96, top: 16, bottom: 44 }

const ageing = computed(() => {
  const scored = specs.filter((s) => s.evidence.recordedLoc !== null)
  const max = Math.max(
    5600,
    ...scored.map((s) => Math.max(s.evidence.liveLoc, s.evidence.recordedLoc ?? 0)),
  )
  // Square root keeps the dense sub-1000 cluster readable without the
  // false precision a log axis implies at zero.
  const pos = (v: number) => Math.sqrt(v / max)
  const x = (v: number) => AGE.left + pos(v) * (AGE.w - AGE.left - AGE.right)
  const y = (v: number) => AGE.h - AGE.bottom - pos(v) * (AGE.h - AGE.top - AGE.bottom)

  const marks = scored.map((s) => ({
    id: s.id,
    title: s.title,
    recorded: s.evidence.recordedLoc ?? 0,
    live: s.evidence.liveLoc,
    recordedBase: s.evidence.recordedBase,
    liveBase: s.evidence.liveBase,
    drifts: s.evidence.drifts,
    cx: x(s.evidence.recordedLoc ?? 0),
    cy: y(s.evidence.liveLoc),
  }))
  const bounds = LOC_BOUNDS.filter((b) => b <= max).map((b) => ({ v: b, y: y(b) }))
  const ticks = [0, 500, 1500, 3000, 5000].filter((t) => t <= max).map((t) => ({ v: t, x: x(t), y: y(t) }))
  return {
    marks,
    bounds,
    ticks,
    drifted: marks.filter((m) => m.drifts),
    diagonal: { x1: x(0), y1: y(0), x2: x(max), y2: y(max) },
    x0: x(0),
    y0: y(0),
  }
})

// ---- Demo coverage (S10-SR-19) -----------------------------------------
// Demo presence is a counted fact; only the value ordering is an estimate,
// which is why the whole chart sits in the advisory section (S10-SR-13).
const DEMO = { w: 720, left: 46, right: 96, rowH: 19, top: 22, bottom: 34 }

const demoCoverage = computed(() => {
  const rows = features.value
    .filter((s) => s.metrics.value !== null)
    .slice()
    .sort((a, b) => (b.metrics.value ?? 0) - (a.metrics.value ?? 0))
  const max = Math.max(...rows.map((s) => s.metrics.value ?? 0), 1)
  const x = (v: number) => DEMO.left + (v / max) * (DEMO.w - DEMO.left - DEMO.right)
  const covered = specs.filter((s) => s.hasDemo).length
  const missing = rows.filter((s) => !s.hasDemo)
  return {
    rows: rows.map((s, i) => ({
      id: s.id,
      title: s.title,
      value: s.metrics.value ?? 0,
      hasDemo: s.hasDemo,
      x2: x(s.metrics.value ?? 0),
      cy: DEMO.top + i * DEMO.rowH + 6,
    })),
    x0: x(0),
    height: DEMO.top + rows.length * DEMO.rowH + DEMO.bottom,
    ticks: [0, 10, 20, 30].filter((t) => t <= max).map((t) => ({ v: t, x: x(t) })),
    covered,
    total: specs.length,
    // The gap worth acting on: unshown features people would actually miss.
    topMissing: missing.filter((s) => (s.metrics.value ?? 0) >= 10),
  }
})

// ---- Requirement lifecycle (S10-SR-21) ---------------------------------
// Built from the S11 stamps. Requirements with no stamp predate lifecycle
// tracking and are counted apart — an unmeasured requirement and a same-day
// one are different facts, and drawing both at zero would merge them.
const DAY = 86_400_000
const today = new Date().toISOString().slice(0, 10)
const daysBetween = (from: string, to: string) =>
  Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / DAY))

const lifecycle = computed(() => {
  const all = specs.flatMap((s) => s.requirements.map((r) => ({ ...r, spec: s.id })))
  const tracked = all.filter((r) => r.specifiedAt)
  const closed = tracked
    .filter((r) => r.implementedAt)
    .map((r) => ({
      id: r.id,
      spec: r.spec,
      days: daysBetween(r.specifiedAt as string, r.implementedAt as string),
    }))
  const open = tracked
    .filter((r) => !r.implementedAt)
    .map((r) => ({
      id: r.id,
      spec: r.spec,
      days: daysBetween(r.specifiedAt as string, today),
    }))
  const buckets = [
    { label: 'same day', min: 0, max: 0 },
    { label: '1–3 days', min: 1, max: 3 },
    { label: '4–7 days', min: 4, max: 7 },
    { label: 'over a week', min: 8, max: Infinity },
  ]
    .map((b) => ({
      label: b.label,
      count: closed.filter((c) => c.days >= b.min && c.days <= b.max).length,
    }))
    .filter((b) => b.count > 0)
  return {
    total: all.length,
    tracked: tracked.length,
    untracked: all.length - tracked.length,
    closed,
    open: open.sort((a, b) => b.days - a.days),
    buckets,
    max: Math.max(...buckets.map((b) => b.count), 1),
    medianDays: closed.length
      ? closed.map((c) => c.days).sort((a, b) => a - b)[Math.floor(closed.length / 2)]
      : null,
  }
})

// ---- Defect attribution (S10-SR-22) ------------------------------------
// From the S19 `Fixes:` trailers, read out of git at build time. The
// unattributed count travels with the attributed ones on purpose: the
// convention starts with an empty history, so a spec showing no defects has
// almost certainly not been exonerated — it has just not been recorded yet.
const defects = computed(() => {
  const rows = Object.entries(defectData.bySpec)
    .map(([id, count]) => ({
      id,
      count,
      title: specs.find((s) => s.id === id)?.title ?? id,
    }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
  return {
    rows,
    max: Math.max(...rows.map((r) => r.count), 1),
    attributed: defectData.totalFixes - defectData.unattributed,
    unattributed: defectData.unattributed,
    total: defectData.totalFixes,
    recent: defectData.fixes.slice(0, 8),
  }
})

// ---- Test strength (S10-SR-20) -----------------------------------------
// Value against mutation score. Line coverage is deliberately not the axis:
// the 80% gate compresses every spec into a 90–99% band, so it ranks nothing.
const STRENGTH = { w: 720, h: 360, left: 48, right: 96, top: 16, bottom: 44 }

const strength = computed(() => {
  const scored = features.value.filter(
    (s) => s.metrics.value !== null && s.mutationScore !== null,
  )
  const xMax = Math.max(30, ...scored.map((s) => s.metrics.value ?? 0))
  const x = (v: number) => STRENGTH.left + (v / xMax) * (STRENGTH.w - STRENGTH.left - STRENGTH.right)
  const y = (v: number) =>
    STRENGTH.h - STRENGTH.bottom - (v / 100) * (STRENGTH.h - STRENGTH.top - STRENGTH.bottom)
  // The project's own declared floor, not an invented cutoff: a spec below it
  // is one the mutation gate would fail if it were scored alone.
  const gate = specsData.mutation?.breakThreshold ?? null
  const marks = scored.map((s) => ({
    id: s.id,
    title: s.title,
    value: s.metrics.value ?? 0,
    score: s.mutationScore ?? 0,
    cx: x(s.metrics.value ?? 0),
    cy: y(s.mutationScore ?? 0),
    // The quadrant worth acting on: worth a lot, and below the gate's own
    // floor. Labelling everything under an invented cutoff would put a dozen
    // colliding labels on the chart and name nothing in particular.
    exposed: (s.metrics.value ?? 0) >= 10 && (s.mutationScore ?? 100) < (gate ?? 0),
  }))
  return {
    marks,
    measured: specsData.mutation !== null,
    provenance: specsData.mutation,
    unmeasured: features.value.filter((s) => s.metrics.value !== null && s.mutationScore === null),
    exposed: marks.filter((m) => m.exposed),
    gateY: gate === null ? null : y(gate),
    gate,
    yTicks: [0, 25, 50, 75, 100].map((t) => ({ v: t, y: y(t) })),
    xTicks: [0, 10, 20, 30].filter((t) => t <= xMax).map((t) => ({ v: t, x: x(t) })),
    y0: y(0),
  }
})

// ---- Distribution bars (S10-SR-17) -------------------------------------
const tierBars = computed(() => {
  const rows = value.value.tiers.map((t) => ({ label: t, count: value.value.byTier[t] }))
  return { rows, max: Math.max(...rows.map((r) => r.count), 1) }
})
const sizeBars = computed(() => {
  const bySize = effort.value.bySize
  const rows = SIZE_ORDER.filter((s) => bySize[s]).map((s) => ({
    label: s,
    count: bySize[s],
  }))
  return { rows, max: Math.max(...rows.map((r) => r.count), 1) }
})
</script>

<template>
  <div class="insights">
    <h2 id="counted">Counted facts</h2>
    <p class="insights-note">
      Everything in this section is a count taken from the spec files and the
      traceability matrix at build time.
    </p>

    <div class="insights-grid">
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ totals.specs }}</span>
        <span class="insights-kpi-label">specs</span>
        <span class="insights-kpi-sub">{{ totals.features }} feature · {{ totals.system }} system</span>
      </div>
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ totals.requirements }}</span>
        <span class="insights-kpi-label">requirements</span>
        <span class="insights-kpi-sub">{{ totals.meanPerSpec }} per spec on average</span>
      </div>
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ totals.tagRate }}<small>%</small></span>
        <span class="insights-kpi-label">carry a test tag</span>
        <span class="insights-kpi-sub">{{ totals.tagged }} of {{ totals.requirements }} requirements</span>
      </div>
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ docs.mean }}<small>%</small></span>
        <span class="insights-kpi-label">mean doc coverage</span>
        <span class="insights-kpi-sub">{{ docs.covered }} of {{ docs.total }} specs fully documented</span>
      </div>
    </div>

    <h3>Requirements by status</h3>
    <p class="insights-badges">
      <SpecStatusBadge
        v-for="entry in orderedTotals"
        :key="entry.status"
        :status="entry.status"
        :count="entry.count"
      />
    </p>
    <p class="insights-note">
      One bar per spec, segments colored like the badges above; bar length
      compares requirement counts across specs. Hover a segment for its exact
      count.
    </p>
    <div class="insights-status-chart">
      <div v-for="row in statusChart.rows" :key="row.id" class="insights-status-row">
        <a class="insights-status-id" :href="withBase(`/specs/${row.id}`)">{{ row.id }}</a>
        <div class="insights-status-track">
          <span
            v-for="seg in row.segments"
            :key="seg.status"
            class="insights-seg"
            :data-status="seg.status"
            :style="{ width: `${(seg.count / statusChart.max) * 100}%` }"
            :title="`${row.id} ${plainInlineCode(row.title)} — ${seg.count} of ${row.total} ${seg.status}`"
          />
        </div>
        <span class="insights-status-total">{{ row.total }}</span>
      </div>
    </div>

    <h3>Requirement lifecycle</h3>
    <p class="insights-note">
      How long requirements sit specified before they are built, from the
      <a :href="withBase('/specs/S11')">S11</a> stamps. These are deliberately
      <strong>not backfilled</strong>: the matrix was populated in one commit
      long after most requirements were written, so a git-derived date would
      record when the matrix learned of a requirement and pass it off as when
      the requirement was specified.
    </p>
    <div class="insights-grid">
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ lifecycle.tracked }}</span>
        <span class="insights-kpi-label">lifecycle-tracked</span>
        <span class="insights-kpi-sub">
          {{ lifecycle.untracked }} of {{ lifecycle.total }} predate stamping
        </span>
      </div>
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ lifecycle.open.length }}</span>
        <span class="insights-kpi-label">specified, not yet built</span>
        <span class="insights-kpi-sub">
          <template v-if="lifecycle.open.length">
            oldest waiting {{ lifecycle.open[0].days }} day<template
              v-if="lifecycle.open[0].days !== 1"
              >s</template
            >
          </template>
          <template v-else>nothing outstanding</template>
        </span>
      </div>
      <div class="insights-kpi">
        <span class="insights-kpi-value">
          <template v-if="lifecycle.medianDays !== null">{{ lifecycle.medianDays }}</template>
          <template v-else>—</template>
        </span>
        <span class="insights-kpi-label">median days to build</span>
        <span class="insights-kpi-sub">across {{ lifecycle.closed.length }} completed</span>
      </div>
    </div>
    <template v-if="lifecycle.buckets.length">
      <div class="insights-dist">
        <div v-for="b in lifecycle.buckets" :key="b.label" class="insights-dist-row">
          <span class="insights-tier">{{ b.label }}</span>
          <span class="insights-dist-track">
            <span
              class="insights-dist-bar"
              :style="{ width: `${(b.count / lifecycle.max) * 100}%` }"
            />
          </span>
          <span class="insights-dist-count">{{ b.count }}</span>
        </div>
      </div>
    </template>
    <p v-else class="insights-note insights-empty">
      No requirement has completed the specified → implemented cycle under
      stamping yet. Stamps are only written for requirements added from now on,
      so this fills in as the corpus grows rather than starting full.
    </p>

    <h3>Where the fixes land</h3>
    <p class="insights-note">
      Every <code>fix:</code> commit names the requirement it repaired in a
      <code>Fixes:</code> trailer (<a :href="withBase('/specs/S19')">S19</a>),
      enforced by the commit hook. Counts are read from
      <code>git log</code> on each build, so they cannot drift from the
      history.
    </p>
    <div class="insights-grid">
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ defects.attributed }}</span>
        <span class="insights-kpi-label">attributed fixes</span>
        <span class="insights-kpi-sub">of {{ defects.total }} fix commits</span>
      </div>
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ defects.unattributed }}</span>
        <span class="insights-kpi-label">unattributed</span>
        <span class="insights-kpi-sub">predate the convention, or exempt</span>
      </div>
      <div class="insights-kpi">
        <span class="insights-kpi-value">{{ defects.rows.length }}</span>
        <span class="insights-kpi-label">specs with a recorded fix</span>
        <span class="insights-kpi-sub">of {{ totals.specs }}</span>
      </div>
    </div>
    <template v-if="defects.rows.length">
      <div class="insights-dist">
        <div v-for="row in defects.rows" :key="row.id" class="insights-dist-row">
          <a class="insights-tier" :href="withBase(`/specs/${row.id}`)">{{ row.id }}</a>
          <span class="insights-dist-track">
            <span
              class="insights-dist-bar insights-bar-defect"
              :style="{ width: `${(row.count / defects.max) * 100}%` }"
              :title="`${row.id} ${plainInlineCode(row.title)} — ${row.count} attributed fix${
                row.count === 1 ? '' : 'es'
              }`"
            />
          </span>
          <span class="insights-dist-count">{{ row.count }}</span>
        </div>
      </div>
    </template>
    <p v-else class="insights-note insights-empty">
      No fix has been attributed yet — all {{ defects.total }} fix commits in
      the history predate the trailer. They are deliberately left unattributed
      rather than inferred from the files they touched: those 8 commits touch
      files claimed by 29 different specs, so file-based attribution would
      measure code sharing, not defects.
    </p>

    <hr class="insights-divider" />

    <h2 id="advisory">Advisory estimates</h2>
    <p class="insights-note insights-note-warn">
      <strong>These are judgements, not measurements.</strong> Effort comes from
      the <a :href="withBase('/specs/S13')">S13</a> rubric and value from
      <a :href="withBase('/specs/S16')">S16</a>; neither feeds the
      <a :href="withBase('/maturity/')">maturity score</a>, which is built from
      observable facts only.
    </p>

    <div class="insights-grid">
      <div class="insights-kpi insights-kpi-advisory">
        <span class="insights-kpi-value">{{ effort.points }}</span>
        <span class="insights-kpi-label">story points total</span>
        <span class="insights-kpi-sub">{{ effort.mean }} mean across {{ effort.scored }} specs</span>
      </div>
      <div class="insights-kpi insights-kpi-advisory">
        <span class="insights-kpi-value">{{ value.total }}</span>
        <span class="insights-kpi-label">customer value total</span>
        <span class="insights-kpi-sub">{{ value.mean }} mean across {{ value.scored }} features</span>
      </div>
      <div class="insights-kpi insights-kpi-advisory">
        <span class="insights-kpi-value">{{ byRice[0]?.metrics.rice?.toFixed(2) }}</span>
        <span class="insights-kpi-label">best RICE</span>
        <span class="insights-kpi-sub">{{ byRice[0]?.id }} · <InlineCode :text="byRice[0]?.title" /></span>
      </div>
      <div class="insights-kpi insights-kpi-advisory">
        <span class="insights-kpi-value">{{ byValue[0]?.metrics.value?.toFixed(1) }}</span>
        <span class="insights-kpi-label">highest value</span>
        <span class="insights-kpi-sub">{{ byValue[0]?.id }} · <InlineCode :text="byValue[0]?.title" /></span>
      </div>
    </div>

    <h3>Value against effort</h3>
    <p class="insights-note">
      Each dot is a scored feature spec (dots sharing the same estimates are
      merged — hover for the spec ids). Height is the S16 value score with its
      tier bands; the diagonals are constant RICE, so steeper-than-a-guide
      means more value per point. The full per-spec numbers live in the
      <a :href="withBase('/specs/matrix')">matrix</a>, sortable by RICE.
    </p>
    <svg
      class="insights-scatter"
      :viewBox="`0 0 ${PLOT.w} ${PLOT.h}`"
      role="img"
      aria-label="Scatter plot of customer value against effort points for every scored feature spec"
    >
      <!-- tier bands (S16) -->
      <g v-for="band in scatter.bands" :key="band.tier">
        <line
          class="insights-scatter-grid"
          :x1="PLOT.left"
          :x2="PLOT.w - PLOT.right"
          :y1="band.y"
          :y2="band.y"
        />
        <text class="insights-scatter-band" :x="PLOT.w - PLOT.right + 8" :y="band.mid">
          {{ band.tier }}
        </text>
      </g>
      <!-- constant-RICE guides -->
      <g v-for="g in scatter.guides" :key="g.rice">
        <line class="insights-scatter-guide" :x1="g.x1" :y1="g.y1" :x2="g.x2" :y2="g.y2" />
        <text class="insights-scatter-guide-label" :x="g.x2 + 4" :y="g.y2 - 4">
          RICE {{ g.rice }}
        </text>
      </g>
      <!-- axes -->
      <line
        class="insights-scatter-axis"
        :x1="PLOT.left"
        :x2="PLOT.w - PLOT.right"
        :y1="scatter.y0"
        :y2="scatter.y0"
      />
      <g v-for="t in scatter.xTicks" :key="`x${t.v}`">
        <text class="insights-scatter-tick" :x="t.x" :y="scatter.y0 + 16" text-anchor="middle">
          {{ t.v }}
        </text>
      </g>
      <g v-for="t in scatter.yTicks" :key="`y${t.v}`">
        <text class="insights-scatter-tick" :x="PLOT.left - 8" :y="t.y + 4" text-anchor="end">
          {{ t.v }}
        </text>
      </g>
      <text
        class="insights-scatter-tick"
        :x="(PLOT.left + PLOT.w - PLOT.right) / 2"
        :y="PLOT.h - 6"
        text-anchor="middle"
      >
        effort (story points, S13)
      </text>
      <text
        class="insights-scatter-tick"
        :transform="`rotate(-90 12 ${(PLOT.top + PLOT.h - PLOT.bottom) / 2})`"
        :x="12"
        :y="(PLOT.top + PLOT.h - PLOT.bottom) / 2"
        text-anchor="middle"
      >
        customer value (S16)
      </text>
      <!-- marks: 2px surface ring; merged tooltip lists every co-located spec -->
      <g v-for="m in scatter.marks" :key="m.ids.join()">
        <circle class="insights-scatter-dot" :cx="m.cx" :cy="m.cy" :r="m.ids.length > 1 ? 7 : 5">
          <title>{{ markTip(m) }}</title>
        </circle>
        <text v-if="m.label" class="insights-scatter-label" :x="m.cx + 10" :y="m.cy + 4">
          {{ m.label }}
        </text>
      </g>
    </svg>

    <h3>Are the effort estimates still current?</h3>
    <p class="insights-note">
      Each estimate committed the implementation size it was written against
      (<a :href="withBase('/specs/S13')">S13</a>). Plotted against the size
      today, anything on the diagonal has not moved; anything above it has
      grown since. The horizontal lines are the rubric's own LOC band
      boundaries, so a dot that has crossed one is an estimate whose band no
      longer matches its code — the same specs
      <code>npm run check:spec-effort</code> warns about, from the same
      function.
    </p>
    <p class="insights-note">
      This chart deliberately does <em>not</em> plot effort points against
      implementation size: points are derived <em>from</em> that size by the
      band table, so the two cannot help but agree, and reading the agreement
      as calibration would be circular.
    </p>
    <svg
      class="insights-scatter"
      :viewBox="`0 0 ${AGE.w} ${AGE.h}`"
      role="img"
      aria-label="Recorded implementation-size snapshot against implementation size today, for every estimated spec"
    >
      <text class="insights-scatter-band" :x="AGE.w - AGE.right + 8" :y="AGE.top + 8">
        S13 bands
      </text>
      <g v-for="b in ageing.bounds" :key="b.v">
        <line
          class="insights-scatter-grid"
          :x1="AGE.left"
          :x2="AGE.w - AGE.right"
          :y1="b.y"
          :y2="b.y"
        />
        <text class="insights-scatter-band" :x="AGE.w - AGE.right + 8" :y="b.y + 4">
          {{ b.v.toLocaleString() }}
        </text>
      </g>
      <line
        class="insights-scatter-guide"
        :x1="ageing.diagonal.x1"
        :y1="ageing.diagonal.y1"
        :x2="ageing.diagonal.x2"
        :y2="ageing.diagonal.y2"
      />
      <text
        class="insights-scatter-guide-label"
        :x="ageing.diagonal.x2 - 6"
        :y="ageing.diagonal.y2 + 14"
        text-anchor="end"
      >
        unchanged since estimated
      </text>
      <line
        class="insights-scatter-axis"
        :x1="AGE.left"
        :x2="AGE.w - AGE.right"
        :y1="ageing.y0"
        :y2="ageing.y0"
      />
      <g v-for="t in ageing.ticks" :key="`t${t.v}`">
        <text class="insights-scatter-tick" :x="t.x" :y="ageing.y0 + 16" text-anchor="middle">
          {{ t.v.toLocaleString() }}
        </text>
        <text class="insights-scatter-tick" :x="AGE.left - 8" :y="t.y + 4" text-anchor="end">
          {{ t.v.toLocaleString() }}
        </text>
      </g>
      <text
        class="insights-scatter-tick"
        :x="(AGE.left + AGE.w - AGE.right) / 2"
        :y="AGE.h - 6"
        text-anchor="middle"
      >
        lines when the estimate was written
      </text>
      <text
        class="insights-scatter-tick"
        :transform="`rotate(-90 12 ${(AGE.top + AGE.h - AGE.bottom) / 2})`"
        :x="12"
        :y="(AGE.top + AGE.h - AGE.bottom) / 2"
        text-anchor="middle"
      >
        lines today
      </text>
      <g v-for="m in ageing.marks" :key="m.id">
        <circle
          class="insights-scatter-dot"
          :class="{ 'insights-dot-drift': m.drifts }"
          :cx="m.cx"
          :cy="m.cy"
          :r="m.drifts ? 6 : 4.5"
        >
          <title>
            {{ m.id }} {{ plainInlineCode(m.title) }} — estimated at {{ m.recorded.toLocaleString() }} lines
            (band {{ m.recordedBase }}), {{ m.live.toLocaleString() }} today (band
            {{ m.liveBase }}){{ m.drifts ? ' — consider re-estimating' : '' }}
          </title>
        </circle>
        <text v-if="m.drifts" class="insights-scatter-label" :x="m.cx + 10" :y="m.cy + 4">
          {{ m.id }}
        </text>
      </g>
    </svg>
    <p class="insights-note">
      <template v-if="ageing.drifted.length">
        <strong>{{ ageing.drifted.length }} of {{ ageing.marks.length }} estimates have aged
        out of their band</strong> —
        <template v-for="(m, i) in ageing.drifted" :key="m.id"
          ><a :href="withBase(`/specs/${m.id}`)">{{ m.id }}</a
          ><template v-if="i < ageing.drifted.length - 1">, </template></template
        >. Drift is a prompt to re-estimate, never a failure: the checker warns
        and the build stays green.
      </template>
      <template v-else>
        Every estimate is still inside the band it was written against.
      </template>
    </p>

    <h3>Value against test strength</h3>
    <p class="insights-note">
      Mutation score (<a :href="withBase('/specs/S18')">S18</a>) rather than
      line coverage: every spec clears the 80% coverage gate and sits in a
      90–99% band, so coverage ranks nothing. Mutation testing asks whether the
      tests <em>assert</em>, which still varies. A feature toward the
      bottom-right is worth a lot and thinly tested.
      <template v-if="strength.provenance">
        Scores measured {{ strength.provenance.generatedAt }}; they age as the
        code moves.
      </template>
    </p>
    <template v-if="strength.measured && strength.marks.length">
      <svg
        class="insights-scatter"
        :viewBox="`0 0 ${STRENGTH.w} ${STRENGTH.h}`"
        role="img"
        aria-label="Customer value against mutation score for every scored feature spec"
      >
        <g v-for="t in strength.yTicks" :key="`sy${t.v}`">
          <line
            class="insights-scatter-grid"
            :x1="STRENGTH.left"
            :x2="STRENGTH.w - STRENGTH.right"
            :y1="t.y"
            :y2="t.y"
          />
          <text class="insights-scatter-tick" :x="STRENGTH.left - 8" :y="t.y + 4" text-anchor="end">
            {{ t.v }}%
          </text>
        </g>
        <template v-if="strength.gateY !== null">
          <line
            class="insights-scatter-guide"
            :x1="STRENGTH.left"
            :x2="STRENGTH.w - STRENGTH.right"
            :y1="strength.gateY"
            :y2="strength.gateY"
          />
          <text
            class="insights-scatter-band"
            :x="STRENGTH.w - STRENGTH.right + 8"
            :y="strength.gateY + 4"
          >
            {{ strength.gate }}% break
          </text>
        </template>
        <line
          class="insights-scatter-axis"
          :x1="STRENGTH.left"
          :x2="STRENGTH.w - STRENGTH.right"
          :y1="strength.y0"
          :y2="strength.y0"
        />
        <g v-for="t in strength.xTicks" :key="`sx${t.v}`">
          <text class="insights-scatter-tick" :x="t.x" :y="strength.y0 + 16" text-anchor="middle">
            {{ t.v }}
          </text>
        </g>
        <text
          class="insights-scatter-tick"
          :x="(STRENGTH.left + STRENGTH.w - STRENGTH.right) / 2"
          :y="STRENGTH.h - 6"
          text-anchor="middle"
        >
          customer value (S16)
        </text>
        <text
          class="insights-scatter-tick"
          :transform="`rotate(-90 12 ${(STRENGTH.top + STRENGTH.h - STRENGTH.bottom) / 2})`"
          :x="12"
          :y="(STRENGTH.top + STRENGTH.h - STRENGTH.bottom) / 2"
          text-anchor="middle"
        >
          mutation score
        </text>
        <g v-for="m in strength.marks" :key="m.id">
          <circle
            class="insights-scatter-dot"
            :class="{ 'insights-dot-drift': m.exposed }"
            :cx="m.cx"
            :cy="m.cy"
            :r="m.exposed ? 6 : 4.5"
          >
            <title>
              {{ m.id }} {{ plainInlineCode(m.title) }} — value {{ m.value.toFixed(1) }}, mutation score
              {{ m.score }}%
            </title>
          </circle>
          <text v-if="m.exposed" class="insights-scatter-label" :x="m.cx + 10" :y="m.cy + 4">
            {{ m.id }}
          </text>
        </g>
      </svg>
      <p class="insights-note">
        <template v-if="strength.exposed.length">
          <strong>{{ strength.exposed.length }} feature<template
            v-if="strength.exposed.length !== 1">s</template> scoring 10 or better fall<template
            v-if="strength.exposed.length === 1">s</template> below the
          {{ strength.gate }}% break threshold</strong> —
          <template v-for="(m, i) in strength.exposed" :key="m.id"
            ><a :href="withBase(`/specs/${m.id}`)">{{ m.id }}</a> ({{ m.score }}%)<template
              v-if="i < strength.exposed.length - 1">, </template></template
          >. The gate measures the whole suite at once, so a spec below the line
          is invisible to it while the total stays above.
        </template>
        <template v-else>
          No feature scoring 10 or better falls below the
          {{ strength.gate }}% break threshold.
        </template>
        <template v-if="strength.unmeasured.length">
          {{ strength.unmeasured.length }} scored feature<template
            v-if="strength.unmeasured.length !== 1">s have</template><template v-else> has</template>
          no mutated implementation file and so no score.
        </template>
      </p>
    </template>
    <p v-else class="insights-note insights-empty">
      <strong>Not measured.</strong> Mutation testing is too slow for the commit
      gate, so <code>mutation-score.json</code> is refreshed on demand — run
      <code>npm run test:mutation &amp;&amp; npm run mutation:score</code> and
      rebuild to populate this chart. A missing score is never drawn as a zero.
    </p>

    <h3>Which features have never been demonstrated</h3>
    <p class="insights-note">
      Feature specs by customer value, marked with whether an end-to-end demo
      exercises them — read from
      <a :href="withBase('/specs/S08')">S08</a>'s demo registry, the same file
      the GIF pipeline and release-time change detection use. Whether a demo
      exists is a counted fact; only the ordering is an estimate.
      <strong>{{ demoCoverage.covered }} of {{ demoCoverage.total }} specs</strong>
      carry one.
    </p>
    <svg
      class="insights-scatter"
      :viewBox="`0 0 ${DEMO.w} ${demoCoverage.height}`"
      role="img"
      aria-label="Feature specs ranked by customer value, marked by whether an end-to-end demo exists"
    >
      <g v-for="t in demoCoverage.ticks" :key="`d${t.v}`">
        <line
          class="insights-scatter-grid"
          :x1="t.x"
          :x2="t.x"
          :y1="DEMO.top - 8"
          :y2="demoCoverage.height - DEMO.bottom + 4"
        />
        <text class="insights-scatter-tick" :x="t.x" :y="DEMO.top - 13" text-anchor="middle">
          {{ t.v }}
        </text>
      </g>
      <g v-for="row in demoCoverage.rows" :key="row.id">
        <text class="insights-scatter-label" :x="DEMO.left - 10" :y="row.cy + 4" text-anchor="end">
          {{ row.id }}
        </text>
        <line
          class="insights-demo-stem"
          :class="{ 'insights-demo-stem-missing': !row.hasDemo }"
          :x1="demoCoverage.x0"
          :x2="row.x2"
          :y1="row.cy"
          :y2="row.cy"
        />
        <circle
          class="insights-scatter-dot"
          :class="{ 'insights-dot-hollow': !row.hasDemo }"
          :cx="row.x2"
          :cy="row.cy"
          r="5"
        >
          <title>
            {{ row.id }} {{ plainInlineCode(row.title) }} — value {{ row.value.toFixed(1) }}·
            {{ row.hasDemo ? 'demo recorded' : 'no demo' }}
          </title>
        </circle>
        <text
          v-if="!row.hasDemo && row.value >= 10"
          class="insights-scatter-band"
          :x="row.x2 + 11"
          :y="row.cy + 4"
        >
          no demo
        </text>
      </g>
      <text
        class="insights-scatter-tick"
        :x="(DEMO.left + DEMO.w - DEMO.right) / 2"
        :y="demoCoverage.height - 8"
        text-anchor="middle"
      >
        customer value (S16) — highest first
      </text>
    </svg>
    <p class="insights-note">
      <template v-if="demoCoverage.topMissing.length">
        The gap is not evenly spread: <strong>{{ demoCoverage.topMissing.length }} features
        scoring 10 or better have no demo</strong> —
        <template v-for="(m, i) in demoCoverage.topMissing" :key="m.id"
          ><a :href="withBase(`/specs/${m.id}`)">{{ m.id }}</a> ({{ m.metrics.value?.toFixed(1)
          }})<template v-if="i < demoCoverage.topMissing.length - 1">, </template></template
        >.
      </template>
      <template v-else>Every feature scoring 10 or better has a demo.</template>
    </p>

    <div class="insights-dist-grid">
      <div>
        <h3>Value tiers</h3>
        <div class="insights-dist">
          <div v-for="row in tierBars.rows" :key="row.label" class="insights-dist-row">
            <span class="insights-tier" :data-tier="row.label">{{ row.label }}</span>
            <span class="insights-dist-track">
              <span
                class="insights-dist-bar"
                :style="{ width: `${(row.count / tierBars.max) * 100}%` }"
              />
            </span>
            <span class="insights-dist-count">{{ row.count }}</span>
          </div>
        </div>
      </div>
      <div>
        <h3>Effort spread</h3>
        <div class="insights-dist">
          <div v-for="row in sizeBars.rows" :key="row.label" class="insights-dist-row">
            <span class="insights-tier">{{ row.label }}</span>
            <span class="insights-dist-track">
              <span
                class="insights-dist-bar"
                :style="{ width: `${(row.count / sizeBars.max) * 100}%` }"
              />
            </span>
            <span class="insights-dist-count">{{ row.count }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.insights-note {
  font-size: 14px;
  color: var(--vp-c-text-2);
}
.insights-note-warn {
  padding: 10px 14px;
  border-left: 3px solid var(--vp-c-warning-1);
  border-radius: 4px;
  background-color: var(--vp-c-warning-soft);
}
.insights-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  margin: 16px 0 24px;
}
.insights-kpi {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background-color: var(--vp-c-bg-soft);
}
.insights-kpi-advisory {
  border-style: dashed;
}
.insights-kpi-value {
  font-size: 28px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--vp-c-text-1);
}
.insights-kpi-value small {
  font-size: 16px;
  color: var(--vp-c-text-2);
}
.insights-kpi-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}
.insights-kpi-sub {
  font-size: 12px;
  color: var(--vp-c-text-3);
}
.insights-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.insights-tier {
  padding: 1px 8px;
  border-radius: 10px;
  background-color: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
}
.insights-tier[data-tier='Critical'] {
  background-color: var(--vp-c-danger-soft);
  color: var(--vp-c-danger-1);
}
.insights-tier[data-tier='High'] {
  background-color: var(--vp-c-warning-soft);
  color: var(--vp-c-warning-1);
}
.insights-divider {
  margin: 32px 0 0;
}

/* ---- status stacked bars (S10-SR-17) ----------------------------------
   Fill hues match SpecStatusBadge; dark mode steps down to the -2 shades so
   fills stay in the dark lightness band (the -1 shades are text colors). */
.insights {
  --chart-implemented: var(--vp-c-green-1);
  --chart-manual: var(--vp-c-indigo-1);
  --chart-planned: var(--vp-c-yellow-2);
  --chart-untracked: var(--vp-c-red-1);
  --chart-deferred: var(--vp-c-text-3);
}
.dark .insights {
  --chart-implemented: var(--vp-c-green-2);
  --chart-manual: var(--vp-c-indigo-2);
  --chart-planned: var(--vp-c-yellow-2);
  --chart-untracked: var(--vp-c-red-2);
  --chart-deferred: var(--vp-c-text-3);
}
.insights-status-chart {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 12px 0 8px;
}
.insights-status-row {
  display: grid;
  grid-template-columns: 3.2em 1fr 2.5em;
  gap: 8px;
  align-items: center;
}
.insights-status-id {
  font-size: 12px;
  text-align: right;
  font-weight: 500;
}
.insights-status-track {
  display: flex;
  gap: 2px;
}
.insights-seg {
  height: 12px;
  background-color: var(--vp-c-default-soft);
}
.insights-seg:last-child {
  border-radius: 0 4px 4px 0;
}
.insights-seg[data-status='implemented'] {
  background-color: var(--chart-implemented);
}
.insights-seg[data-status='manual'] {
  background-color: var(--chart-manual);
}
.insights-seg[data-status='planned'] {
  background-color: var(--chart-planned);
}
.insights-seg[data-status='untracked'] {
  background-color: var(--chart-untracked);
}
.insights-seg[data-status='deferred'] {
  background-color: var(--chart-deferred);
}
.insights-status-total {
  font-size: 11px;
  color: var(--vp-c-text-3);
  font-variant-numeric: tabular-nums;
}

/* ---- value-vs-effort scatter (S10-SR-17) ------------------------------ */
.insights-scatter {
  width: 100%;
  height: auto;
  margin: 8px 0 16px;
}
.insights-scatter-grid {
  stroke: var(--vp-c-divider);
  stroke-width: 1;
}
.insights-scatter-axis {
  stroke: var(--vp-c-text-3);
  stroke-width: 1;
}
.insights-scatter-guide {
  stroke: var(--vp-c-divider);
  stroke-width: 1;
}
.insights-scatter-band {
  fill: var(--vp-c-text-3);
  font-size: 11px;
}
.insights-scatter-guide-label,
.insights-scatter-tick {
  fill: var(--vp-c-text-3);
  font-size: 11px;
}
.insights-scatter-dot {
  fill: var(--vp-c-brand-1);
  stroke: var(--vp-c-bg);
  stroke-width: 2;
}
.insights-scatter-label {
  fill: var(--vp-c-text-2);
  font-size: 11px;
  font-weight: 600;
}
/* A drifted estimate and a missing demo are states, not series — both carry a
   text label beside the mark so neither depends on colour alone. */
.insights-dot-drift {
  fill: var(--chart-planned);
}
.insights-dot-hollow {
  fill: var(--vp-c-bg);
  stroke: var(--chart-untracked);
}
.insights-demo-stem {
  stroke: var(--chart-manual);
  stroke-width: 2;
}
.insights-demo-stem-missing {
  stroke: var(--vp-c-divider);
}
/* An empty or unmeasured chart is a legitimate state, not a broken one — it
   reads as a quiet note rather than a gap where a graphic should be. */
.insights-empty {
  padding: 12px 14px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 6px;
  background-color: var(--vp-c-bg-soft);
}

/* ---- distribution bars (S10-SR-17) ------------------------------------ */
.insights-dist-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 0 32px;
}
.insights-dist {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 12px 0 16px;
}
.insights-dist-row {
  display: grid;
  grid-template-columns: 6em 1fr 2em;
  gap: 8px;
  align-items: center;
}
.insights-dist-row .insights-tier {
  text-align: center;
}
.insights-dist-track {
  display: block;
}
.insights-dist-bar {
  display: block;
  height: 12px;
  border-radius: 0 4px 4px 0;
  background-color: var(--vp-c-brand-1);
  opacity: 0.65;
}
/* A defect is not a neutral quantity like a tier count — it wears the same
   hue as the untracked status, the page's existing "needs attention" mark. */
.insights-bar-defect {
  background-color: var(--chart-untracked);
  opacity: 0.75;
}
a.insights-tier {
  text-align: center;
  text-decoration: none;
  font-weight: 500;
}
.insights-dist-count {
  font-size: 12px;
  color: var(--vp-c-text-2);
  font-variant-numeric: tabular-nums;
}
</style>
