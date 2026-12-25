import type { Catalog } from '..'

export const changelog: Catalog['changelog'] = {
  title: 'Novidades',
  subtitle: 'O que mudou em cada deploy.',
  allReleases: 'Todas as versões',
  fork: 'Fork',
  upstream: 'Upstream',
  live: 'NO AR',
  previous: 'ANTERIOR',
  feat: 'Novos recursos',
  improve: 'Melhorias',
  fix: 'Correções',
  unnoted: { one: '{count} mudança sem notas', other: '{count} mudanças sem notas' },
  emptyTitle: 'Ainda não há novidades',
  emptyDescription: 'Esta versão não tem dados de novidades.',
}
