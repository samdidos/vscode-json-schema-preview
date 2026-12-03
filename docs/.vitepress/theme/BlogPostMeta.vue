<script setup lang="ts">
// Date (and author) line above a blog post, from its frontmatter, so every
// post shows when it was written — not only the blog index.
import { computed } from 'vue'
import { useData } from 'vitepress'

const { frontmatter, page } = useData()

const isPost = computed(
  () => page.value.relativePath.startsWith('blog/') && page.value.relativePath !== 'blog/index.md',
)

const date = computed(() => {
  const raw = frontmatter.value.date
  if (!raw) { return null }
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) { return null }
  // Frontmatter dates are calendar days (parsed as UTC midnight): format in
  // UTC so no visitor's time zone shifts the day.
  return {
    iso: d.toISOString().slice(0, 10),
    label: d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
  }
})

const author = computed(() => (typeof frontmatter.value.author === 'string' ? frontmatter.value.author : null))
</script>

<template>
  <p v-if="isPost && date" class="blog-post-meta">
    <time :datetime="date.iso">{{ date.label }}</time>
    <template v-if="author"> · {{ author }}</template>
  </p>
</template>

<style scoped>
.blog-post-meta {
  margin: 0 0 0.5rem;
  font-size: 0.9rem;
  color: var(--vp-c-text-2);
}
</style>
