// Build-time loader for the Upcoming releases page (S10-SR-25, S10-NFR-01):
// the schedule is read from the S11-SR-10 planning fields in
// specs/traceability.json, joined with each requirement's definition from
// specs/*.md — nothing under docs/ restates a requirement, an issue or a
// release. The grouping itself lives in scripts/roadmap.mjs, shared with the
// unit tests.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineLoader } from 'vitepress'
import { SPECS_DIR, listSpecFiles } from './specsSource'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-Node .mjs shared with scripts/ and the tests, no declarations
import { buildRoadmap } from '../../scripts/roadmap.mjs'
import type { TraceabilityMatrix } from './traceability.types'

export interface RoadmapRequirement {
  id: string
  /** `planned`, or `implemented` / `manual` once done. */
  status: string
  /** Opening sentence of the requirement's definition in its spec file. */
  summary: string
  issues: number[]
}

export interface RoadmapSpec {
  id: string
  title: string
  requirements: RoadmapRequirement[]
}

export interface RoadmapRelease {
  /** `MAJOR.MINOR.PATCH`, or `later`. */
  version: string
  /** Not newer than the latest published release: it shipped without these. */
  overdue: boolean
  count: number
  /** Requirements already `implemented` or `manual`. */
  done: number
  issues: number[]
  specs: RoadmapSpec[]
}

export interface RoadmapData {
  /** Latest published version, from package.json (release-please bumps it). */
  currentVersion: string
  releases: RoadmapRelease[]
  unscheduled: { count: number; issues: number[]; specs: RoadmapSpec[] }
}

declare const data: RoadmapData
export { data }

const MATRIX_PATH = resolve(SPECS_DIR, 'traceability.json')
const PACKAGE_PATH = resolve(SPECS_DIR, '..', 'package.json')

export default defineLoader({
  watch: [MATRIX_PATH, resolve(SPECS_DIR, '*.md')],
  load: (): RoadmapData => {
    const matrix = JSON.parse(readFileSync(MATRIX_PATH, 'utf-8')) as TraceabilityMatrix
    const { version } = JSON.parse(readFileSync(PACKAGE_PATH, 'utf-8')) as { version: string }
    return buildRoadmap({ requirements: matrix.requirements, specs: listSpecFiles(), currentVersion: version })
  },
})
