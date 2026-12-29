import type { EngineInterface, Register } from 'claude-code'

import { ADIAR } from './adiar'
import { agrupar } from './agrupar'

// Conversa (sessao ou subagente) -> o proximo anexo pode ser um antigo, reapresentado?
// Numa retomada o motor oferece de novo os anexos antigos ao montar o primeiro pedido. Reescrever
// um deles muda o comeco da conversa e perde o cache inteiro: medido em 28/12/2026, a leitura caiu
// de 80 mil para 36 mil tokens. Por isso a conversa que ja tinha resposta so e agrupada depois do
// primeiro turno, quando todo anexo e novo.
const emCurso = new Map<string, boolean>()

async function jaRespondeu($: EngineInterface, agentId: string | undefined): Promise<boolean> {
  const conversa = agentId ?? (await $.session.id())
  const visto = emCurso.get(conversa)
  if (visto !== undefined) return visto

  const msgs = agentId === undefined ? await $.session.messages() : await $.session.messages({ agentId })
  // Se outro mod negou a leitura da conversa, trata como em curso e nao mexe em nada.
  const r = !Array.isArray(msgs) || msgs.some(m => m.role === 'assistant')
  emCurso.set(conversa, r)

  return r
}

export const register: Register = on => {
  on('prompt.attachment', { type: 'deferred_tools_delta' }, async ($, e, next) => {
    const r = await next(e)
    if (typeof r.text !== 'string' || (await jaRespondeu($, e.agentId))) return r

    return { text: agrupar(r.text) }
  })

  // So solta a conversa que ja foi vista: carregado a quente no fim de um turno, o mod ainda nao
  // viu os anexos antigos, que o motor reapresenta no turno seguinte.
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    const conversa = e.agentId ?? (await $.session.id())
    if (emCurso.has(conversa)) emCurso.set(conversa, false)

    return r
  })

  // Compactar troca a conversa por um resumo e manda a lista de novo: o que vem depois e novo, mesmo
  // no primeiro turno depois de retomar. Medido em 28/12/2026: sem isto a lista voltava inteira.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (r.messages !== undefined && e.trigger !== 'precompute') emCurso.set(e.agentId ?? (await $.session.id()), false)

    return r
  })

  // O motor so pergunta a colocacao (`tool.describe`) quando desenha as definicoes, depois de montar
  // o primeiro anexo. Sem este empurrao, medido em 28/12/2026 na 2.1.358: a ferramenta adiada some
  // da lista na primeira mensagem e, ao retomar a sessao, volta com a definicao inteira escrita na
  // conversa (18,6 mil tokens). `summary` e estimativa local, nao manda pedido nenhum.
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.session.usage({ breakdown: 'summary' }).catch(() => undefined)

    return r
  })

  // Numa conversa em curso o motor segura a mudanca de lugar ate a proxima, a nao ser que o mod
  // peca `breakPromptCache`: nao ha o que proteger aqui.
  on('tool.describe', { tool: [...ADIAR] }, async ($, e, next) => ({ ...(await next(e)), isDeferred: true }))
}
