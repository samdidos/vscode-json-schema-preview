<script setup lang="ts">
// GitHub issue numbers (S11-SR-10) as links to the repository host.
import { REPO_ISSUE_URL } from './repo'

defineProps<{ issues?: number[] | null }>()
</script>

<template>
  <span class="issue-links"
    ><template v-for="(n, i) in issues ?? []" :key="n"
      ><a :href="`${REPO_ISSUE_URL}/${n}`" target="_blank" rel="noreferrer">#{{ n }}</a
      ><template v-if="i < (issues ?? []).length - 1">, </template></template
    ><span v-if="!issues || issues.length === 0">—</span></span
  >
</template>
