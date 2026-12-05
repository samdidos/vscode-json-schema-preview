import DefaultTheme from 'vitepress/theme'
import './style.css'
import Layout from './Layout.vue'
import DoraMetrics from './DoraMetrics.vue'
import MaturityChecks from './MaturityChecks.vue'
import MaturityDocCoverage from './MaturityDocCoverage.vue'
import MaturityEvolution from './MaturityEvolution.vue'
import MaturityRadar from './MaturityRadar.vue'
import MaturityScoreList from './MaturityScoreList.vue'
import SpecDocSections from './SpecDocSections.vue'
import SpecEffort from './SpecEffort.vue'
import SpecHistory from './SpecHistory.vue'
import SpecInsights from './SpecInsights.vue'
import SpecMatrix from './SpecMatrix.vue'
import SpecSourceLink from './SpecSourceLink.vue'
import SpecStatusTable from './SpecStatusTable.vue'
import SpecTraceability from './SpecTraceability.vue'
import SpecValue from './SpecValue.vue'
import UpcomingReleases from './UpcomingReleases.vue'
import type { Theme } from 'vitepress'

export default {
  extends: DefaultTheme,
  Layout,
  // Registered globally because the generated spec pages (docs/specs/[id].md)
  // share one markdown template and can't carry per-page <script setup>.
  enhanceApp({ app }) {
    app.component('DoraMetrics', DoraMetrics)
    app.component('MaturityChecks', MaturityChecks)
    app.component('MaturityDocCoverage', MaturityDocCoverage)
    app.component('MaturityEvolution', MaturityEvolution)
    app.component('MaturityRadar', MaturityRadar)
    app.component('MaturityScoreList', MaturityScoreList)
    app.component('SpecDocSections', SpecDocSections)
    app.component('SpecEffort', SpecEffort)
    app.component('SpecHistory', SpecHistory)
    app.component('SpecInsights', SpecInsights)
    app.component('SpecMatrix', SpecMatrix)
    app.component('SpecSourceLink', SpecSourceLink)
    app.component('SpecStatusTable', SpecStatusTable)
    app.component('SpecTraceability', SpecTraceability)
    app.component('UpcomingReleases', UpcomingReleases)
    app.component('SpecValue', SpecValue)
  },
} satisfies Theme
