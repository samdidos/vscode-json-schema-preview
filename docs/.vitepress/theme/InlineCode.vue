<script setup lang="ts">
// Renders markdown inline code (`like this`) in a plain-text string as <code>,
// without v-html. See inlineCode.ts.
import { computed } from 'vue'
import { splitInlineCode } from './inlineCode'

const props = defineProps<{ text?: string | null }>()
const segments = computed(() => splitInlineCode(props.text ?? ''))
</script>

<template><template v-for="(s, i) in segments" :key="i"><code v-if="s.code">{{ s.text }}</code><template v-else>{{ s.text }}</template></template></template>
