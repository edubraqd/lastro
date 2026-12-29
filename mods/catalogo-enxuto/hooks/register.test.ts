import { expect, test } from 'claude-code/testing'

import { ADIAR } from './adiar'
import { agrupar, expandir } from './agrupar'

const EL = 'mcp__11111111-2222-4333-8444-555555555555__'
// Mesmo formato do anexo gravado pela 2.1.358 em 28/12/2026.
const REAL = [
  'The following tools just became available and are ready to use:',
  'mcp__claude_ai_Claude_Docs__batch',
  'mcp__claude_ai_Claude_Docs__guide',
  '',
  'The following deferred tools are now available via ToolSearch. Their schemas are NOT loaded. Use ToolSearch with query "select:<name>[,<name>...]" to load tool schemas before calling them:',
  'CronCreate',
  'McpTaskCheck: When the user asks how a background MCP task is going, use it.',
  'WebSearch',
  `${EL}account_get_usage`,
  `${EL}agents_create`,
  `${EL}agents_get`,
  `${EL}voices__list`,
  'mcp__claude-code-remote__list_events: When you need what a cloud session said, use it.',
  'mcp__vercel__get_project',
  'mcp__vercel__list_projects',
  'mcp__vercel__web_fetch_vercel_url',
  'mcp__solo__unica',
  '',
  'The following MCP servers require authentication before their tools can be used:',
  'claude.ai Gmail',
].join('\n')

test('expandir devolve o texto original, nome por nome e na mesma ordem', () => {
  const curto = agrupar(REAL)

  expect(curto.length).toBeLessThan(REAL.length)
  expect(expandir(curto)).toBe(REAL)
})

test('os nomes de um servidor viram uma linha so', () => {
  const linhas = agrupar(REAL).split('\n')

  expect(linhas).toContain(`${EL}{account_get_usage,agents_create,agents_get,voices__list}`)
  expect(linhas).toContain('mcp__vercel__{get_project,list_projects,web_fetch_vercel_url}')
})

test('ferramenta nativa, linha com explicacao e servidor de um nome so ficam como estao', () => {
  const linhas = agrupar(REAL).split('\n')

  expect(linhas).toContain('WebSearch')
  expect(linhas).toContain('McpTaskCheck: When the user asks how a background MCP task is going, use it.')
  expect(linhas).toContain('mcp__claude-code-remote__list_events: When you need what a cloud session said, use it.')
  expect(linhas).toContain('mcp__solo__unica')
})

test('as ferramentas prontas para uso, fora do ToolSearch, nao sao agrupadas', () => {
  const linhas = agrupar(REAL).split('\n')

  expect(linhas).toContain('mcp__claude_ai_Claude_Docs__batch')
  expect(linhas).toContain('mcp__claude_ai_Claude_Docs__guide')
})

test('a regra de leitura entra uma vez, antes do primeiro grupo', () => {
  const curto = agrupar(REAL)
  const aviso = curto.indexOf('stands for')

  expect(aviso).toBeGreaterThan(0)
  expect(curto.indexOf('stands for', aviso + 1)).toBe(-1)
  expect(aviso).toBeLessThan(curto.indexOf('{account_get_usage'))
})

test('rodar de novo sobre o texto ja agrupado nao muda nada (retomada pergunta outra vez)', () => {
  const curto = agrupar(REAL)

  expect(agrupar(curto)).toBe(curto)
})

test('texto sem grupo que compense volta identico', () => {
  const t = 'The following deferred tools are now available via ToolSearch:\nCronCreate\nmcp__a__b'

  expect(agrupar(t)).toBe(t)
})

// O mundo embaixo do mod: a sessao e o que ela ja respondeu quando o anexo chega.
function sessao(on: any, w: { id: string; respondeu: boolean }) {
  on('session.id', () => ({ value: w.id }))
  on('session.messages', () => ({
    value: w.respondeu ? [{ role: 'user', text: 'oi' }, { role: 'assistant', text: 'ola' }] : [],
  }))
  on('prompt.attachment', (_: unknown, e: any) => ({ text: e.text }))
}
const ANEXO = { type: 'deferred_tools_delta', text: REAL, origin: { kind: 'engine' } } as const

test('sessao retomada passa intacta: reescrever o comeco perderia o cache inteiro', async ($, on) => {
  sessao(on, { id: 'velha', respondeu: true })

  expect((await $.prompt.attachment(ANEXO)).text).toBe(REAL)
})

test('conector que chega depois da primeira resposta de uma sessao nova ainda e agrupado', async ($, on) => {
  const w = { id: 'nova', respondeu: false }
  sessao(on, w)

  expect((await $.prompt.attachment(ANEXO)).text).toBe(agrupar(REAL))
  w.respondeu = true
  expect((await $.prompt.attachment(ANEXO)).text).toBe(agrupar(REAL))
})

test('passado o primeiro turno da retomada, conector atrasado e lista reenviada sao agrupados', async ($, on) => {
  sessao(on, { id: 'velha', respondeu: true })
  on('turn.complete', () => ({ text: '' }))
  expect((await $.prompt.attachment(ANEXO)).text).toBe(REAL)

  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as any)

  expect((await $.prompt.attachment(ANEXO)).text).toBe(agrupar(REAL))
})

test('compactar logo ao retomar libera o agrupamento: a lista e mandada de novo', async ($, on) => {
  sessao(on, { id: 'velha', respondeu: true })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'resumo', toolUses: [] }] }) as any)
  expect((await $.prompt.attachment(ANEXO)).text).toBe(REAL)

  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'oi', toolUses: [] }] } as any)

  expect((await $.prompt.attachment(ANEXO)).text).toBe(agrupar(REAL))
})

test('compactacao que nao aconteceu mantem a protecao', async ($, on) => {
  sessao(on, { id: 'velha', respondeu: true })
  on('session.compact', () => ({ skip: 'sem o que resumir' }) as any)
  await $.prompt.attachment(ANEXO)

  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'oi', toolUses: [] }] } as any)

  expect((await $.prompt.attachment(ANEXO)).text).toBe(REAL)
})

test('mod que entra no fim de um turno ainda protege os anexos antigos do turno seguinte', async ($, on) => {
  sessao(on, { id: 'aberta', respondeu: true })
  on('turn.complete', () => ({ text: '' }))
  // Carregado a quente: ve o turno acabar sem ter visto anexo nenhum.
  await $.turn.complete({ turnId: 't0', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false } as any)

  expect((await $.prompt.attachment(ANEXO)).text).toBe(REAL)
})

test('o /clear de uma sessao retomada abre uma nova, que volta a ser agrupada', async ($, on) => {
  const w = { id: 'velha', respondeu: true }
  sessao(on, w)
  await $.prompt.attachment(ANEXO)
  w.id = 'limpa'
  w.respondeu = false

  expect((await $.prompt.attachment(ANEXO)).text).toBe(agrupar(REAL))
})

test('o mod troca o texto do anexo de ferramentas adiadas', async ($, on) => {
  sessao(on, { id: 'nova', respondeu: false })

  const r = await $.prompt.attachment({ type: 'deferred_tools_delta', text: REAL, origin: { kind: 'engine' } })

  expect(r.text).toBe(agrupar(REAL))
})

test('outro anexo passa intacto', async ($, on) => {
  on('prompt.attachment', (_, e) => ({ text: e.text }))

  const r = await $.prompt.attachment({ type: 'skill_listing', text: REAL, origin: { kind: 'engine' } })

  expect(r.text).toBe(REAL)
})

test('anexo que outro mod ja tirou continua fora', async ($, on) => {
  on('prompt.attachment', () => ({ text: null }))

  const r = await $.prompt.attachment({ type: 'deferred_tools_delta', text: REAL, origin: { kind: 'engine' } })

  expect(r.text).toBeNull()
})

test('ferramenta da lista vai para tras do ToolSearch com a mesma descricao', async ($, on) => {
  on('tool.describe', (_, e) => ({ description: e.description }))
  const provider = { plugin: 'engine', tier: 'core' } as const

  const rara = await $.tool.describe({ tool: ADIAR[0]!, description: 'x', provider })
  const daFamilia = await $.tool.describe({ tool: 'mcp__visualize__show_widget', description: 'z', provider })
  const parecida = await $.tool.describe({ tool: 'WorkflowX', description: 'w', provider })
  const comum = await $.tool.describe({ tool: 'Bash', description: 'y', provider })

  expect(rara).toEqual({ description: 'x', isDeferred: true })
  expect(daFamilia).toEqual({ description: 'z', isDeferred: true })
  expect(parecida).toEqual({ description: 'w' })
  expect(comum).toEqual({ description: 'y' })
})

test('a abertura pede a medida local do contexto, para a colocacao valer desde o primeiro anexo', async ($, on) => {
  const pedidos: unknown[] = []
  on('session.usage', (_, e) => {
    pedidos.push(e)

    return { value: { context: { window: 1_000_000 }, rateLimits: [] } } as any
  })
  on('session.start', (() => ({ cwd: '/proj' })) as any)

  await $.session.start({ cwd: '/proj', surface: null, isInteractive: false })

  expect(pedidos).toEqual([{ breakdown: 'summary' }])
})

test('o que o agente precisa para trabalhar ou perguntar nunca e adiado', () => {
  for (const t of ['Bash', 'PowerShell', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Agent', 'Skill', 'ToolSearch', 'AskUserQuestion', 'SendUserFile']) {
    expect(ADIAR.includes(t)).toBe(false)
  }
})
