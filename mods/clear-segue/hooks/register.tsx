import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Armed, Pendente } from '../types'

const isArmed = atom({ plugin: 'clear-segue', key: 'isArmed' } as const, false)
const isStale = atom({ plugin: 'clear-segue', key: 'isStale' } as const, false)
// No $.state, nao na memoria do modulo: um reload do mod no meio do turno
// apagava o pendente e a faixa ficava presa em "Gravando handoff".
const pendente = atom(
  { plugin: 'clear-segue', key: 'pendente' } as const,
  null as Pendente | null,
)
// Fim de cada chamada de obra (as ultimas 200). Le-lo no desenho redesenha a
// faixa a cada chamada, e o estado do handoff fica em dia sozinho.
const obras = atom({ plugin: 'clear-segue', key: 'obras' } as const, [] as number[])
// Contexto ocupado, empurrado pelo session.measure. O usage() lido no desenho
// nao redesenha a faixa e vem sem percent logo depois do clear (medido 28/11:
// a faixa nunca mostrou o ctx no app).
const ctx = atom({ plugin: 'clear-segue', key: 'ctx' } as const, null as number | null)
// O percent do core e sobre a janela do modelo (1M no Opus); o painel do app e
// a compactacao automatica medem contra o limite de compactacao (400k). Medido
// 05/12: mod 11% x painel 29%, e o alerta de 80% nunca chegava. O limite vem
// do breakdown "summary" (estimativa local), lido uma vez por janela.
const limite = atom(
  { plugin: 'clear-segue', key: 'limite' } as const,
  null as { window: number; raw: number } | null,
)

// O /clear pode derrubar o processo: o "armado" mora no $.store, por pasta.
const KEY = 'armed'
const VALIDADE_MS = 30 * 60 * 1000
// O /clear zera o startedAt da sessao; o armado vale para a sessao que nasceu
// dele (ate 2 min depois de armar), nao para outra aberta na mesma pasta.
const NASCEU_MS = 2 * 60 * 1000
// Folga entre a escrita do handoff e o fim da propria chamada que o escreveu.
const FOLGA_MS = 5000
// Contexto a partir do qual o numero fica em cor de alerta.
const CTX_ALERTA = 80
// Chamadas que nao mudam a arvore nem o que o handoff deveria contar.
const NAO_E_OBRA =
  /^(Read|Grep|Glob|ToolSearch|Skill|ReadNotifications|AskUserQuestion)$|^mcp__ccd_/

// Trava de clique: um /clear por vez (o duplo clique mandava dois).
let ocupado = false

async function pasta($: EngineInterface): Promise<string> {
  return $.session.root().catch(() => $.session.cwd())
}

async function lerArmado($: EngineInterface): Promise<Armed | undefined> {
  const a = (await $.store.get(KEY)) as Armed | undefined

  if (a === undefined || a.cwd !== (await pasta($))) return undefined
  if ((await $.clock.now()) - a.at >= VALIDADE_MS) return undefined

  // Com o id da sessao que nasceu do clear (session.load), so ela ve o Segue.
  if (a.sid !== undefined) return a.sid === (await $.session.id()) ? a : undefined

  const ini = await $.session.usage().then(
    u => u.startedAt,
    () => undefined,
  )

  // Sem id (o processo caiu antes do session.load), vale o startedAt; sem
  // ele, a regra antiga (pasta + 30 min).
  if (ini === undefined) return a

  return ini >= a.at - 1000 && ini - a.at < NASCEU_MS ? a : undefined
}

async function relHandoff($: EngineInterface): Promise<string> {
  return `.claude/handoff-${(await $.session.id()).slice(0, 8)}.md`
}

// O handoff desta sessao: <pasta>/.claude/handoff-<8 do id>.md, como o
// context-guard do Lastro escreve. Devolve o caminho relativo e quantas
// chamadas de obra houve depois da ultima escrita, ou undefined.
async function handoff(
  $: EngineInterface,
): Promise<{ rel: string; depois: number } | undefined> {
  const rel = await relHandoff($)
  const raiz = await pasta($)
  const cwd = await $.session.cwd()
  const st =
    (await $.fs.stat(`${raiz}/${rel}`).catch(() => undefined)) ??
    (cwd === raiz
      ? undefined
      : await $.fs.stat(`${cwd}/${rel}`).catch(() => undefined))

  if (st === undefined || st.kind !== 'file') return undefined

  const corte = st.mtimeMs + FOLGA_MS

  return { rel, depois: (await read($, obras)).filter(t => t > corte).length }
}

// O SessionStart do Lastro ja injeta o handoff na sessao nova: nao mandar
// reler. Verificar, nao confiar (Handoff Debt, "Choosing a Handoff View").
function textoSegue(rel: string | undefined): string {
  return rel === undefined
    ? 'segue'
    : `segue pelo handoff ${rel}. Se ele ja esta no contexto (injetado no inicio da sessao), nao releia; senao leia so ele. Confira o que ele afirma contra a arvore e retome da proxima acao segura`
}

async function desarmar($: EngineInterface): Promise<void> {
  await $.store.delete(KEY)
  await update($, isArmed, () => false)
}

// Arma, limpa e, com seguir, manda o segue sozinho. Se o /clear derrubar o
// processo o await nao volta, mas o armado esta no $.store e o Segue aparece.
async function limpar(
  $: EngineInterface,
  rel: string | undefined,
  seguir: boolean,
): Promise<void> {
  if (ocupado) return
  ocupado = true

  try {
    const a: Armed = {
      cwd: await pasta($),
      at: await $.clock.now(),
      handoff: rel,
    }
    await $.store.set(KEY, a)
    await update($, isStale, () => false)
    await update($, pendente, () => null)
    await update($, isArmed, () => true)

    const ok = await $.command.run({ command: 'clear' }).then(
      () => true,
      () => false,
    )

    if (!ok) {
      await desarmar($)
      $.ui.toast('O /clear nao rodou: nada foi limpo')

      return
    }

    await update($, obras, () => [])
    await update($, ctx, () => null)

    if (!seguir) return

    await desarmar($)
    void $.prompt.submit({ text: textoSegue(rel), asUser: true })
  } finally {
    ocupado = false
  }
}

// O clique no Clear. Turno rodando: espera ele acabar (antes, o fim do turno
// em curso consumia o pedido e cancelava o clear com "nao foi gravado").
// Handoff em dia: limpa ja. Faltando ou defasado: pede a gravacao e o clear
// sai no fim desse turno, sem 2o clique.
async function pedirClear(
  $: EngineInterface,
  seguir: boolean,
  trabalhando: boolean,
): Promise<void> {
  if (ocupado || (await read($, pendente)) !== null) return

  if (trabalhando) {
    await update($, pendente, () => ({ seguir, fase: 'fila' }))
    $.ui.toast('Clear marcado para o fim do turno')

    return
  }

  const hd = await handoff($)

  if (hd !== undefined && hd.depois === 0) {
    await limpar($, hd.rel, seguir)

    return
  }

  const rel = await relHandoff($)
  // Caminho inteiro: com o shell em outra pasta o modelo gravaria fora.
  const abs = `${await pasta($)}/${rel}`
  await update($, isStale, () => false)
  await update($, pendente, () => ({ seguir, fase: 'gravando' }))
  $.ui.toast(
    hd === undefined
      ? `Sem ${rel}: gravando antes do clear`
      : `Handoff defasado (${hd.depois} chamada(s) depois dele): atualizando antes do clear`,
  )
  void $.prompt.submit({
    text: `${hd === undefined ? 'escreva' : 'atualize'} o handoff desta sessao em ${abs} com o estado atual (feito com prova, pendente em ordem, o que foi tentado e descartado, proxima acao segura) e pare: nenhuma outra ferramenta depois de gravar, sem wrap_up. O clear vem sozinho em seguida`,
    asUser: true,
  })
}

// O armado recente (ate 2 min) ganha o id da sessao que nasceu do clear;
// undefined quando nao muda. Pura e exportada para o teste: o kit nao deixa
// um hook de teste inventar o { id } que so o core do session.load devolve.
export function amarrar(
  a: Armed | undefined,
  id: string,
  agora: number,
): Armed | undefined {
  if (a === undefined || a.sid !== undefined || agora - a.at >= NASCEU_MS) {
    return undefined
  }

  return { ...a, sid: id }
}

// Ocupado sobre o limite de compactacao; sem ele, sobre a janela do modelo.
async function pctCompactacao(
  $: EngineInterface,
  c: { tokens?: number; window: number; percent?: number },
  guardar: boolean,
): Promise<number | undefined> {
  if (c.tokens === undefined) return c.percent

  let l = await read($, limite)

  if (l === null || l.window !== c.window) {
    const raw = await $.session.usage({ breakdown: 'summary' }).then(
      u => u.context.breakdown?.rawMaxTokens,
      () => undefined,
    )

    if (raw === undefined) return c.percent

    l = { window: c.window, raw }
    // O desenho e puro: so o session.measure grava o limite.
    if (guardar) await update($, limite, () => l)
  }

  return Math.round((c.tokens / l.raw) * 100)
}

// O estado do handoff e o contexto ocupado, em texto.
async function indicador($: EngineInterface) {
  const hd = await handoff($)
  const pct =
    (await read($, ctx)) ??
    (await $.session.usage().then(
      u => pctCompactacao($, u.context, false),
      () => undefined,
    ))
  const estado =
    hd === undefined
      ? 'sem handoff'
      : hd.depois === 0
        ? 'handoff em dia'
        : `handoff defasado (${hd.depois})`

  return { estado, pct, alerta: pct !== undefined && pct >= CTX_ALERTA }
}

export const register: Register = on => {
  // Handoff mais velho que a ultima obra nao viu o trabalho feito depois dele.
  on('tool.call', async ($, e, next) => {
    const r = await next(e)

    if (!NAO_E_OBRA.test(e.tool)) {
      const t = await $.clock.now()
      await update($, obras, os => [...os.slice(-199), t])
    }

    return r
  })

  // O /clear troca a conversa: o id novo amarra o armado a sessao que nasceu
  // dele (antes era a janela de 2 min do startedAt, que vazava para outra
  // sessao da mesma pasta aberta logo depois).
  on('session.load', async ($, e, next) => {
    const r = await next(e)

    // So o clear ({ messages: [] }); resume, branch e rewind nao.
    if (r.id !== undefined && e.id === undefined && !e.messages?.length) {
      const novo = amarrar(
        (await $.store.get(KEY)) as Armed | undefined,
        r.id,
        await $.clock.now(),
      )

      if (novo !== undefined) await $.store.set(KEY, novo)
    }

    return r
  })

  on('session.measure', async ($, e, next) => {
    const pct = (await pctCompactacao($, e.context, true)) ?? null

    if (pct !== (await read($, ctx))) await update($, ctx, () => pct)

    return next(e)
  })

  // Qualquer prompt digitado desarma o Segue.
  on('prompt.submit', async ($, e, next) => {
    const armado =
      (await read($, isArmed)) || (await lerArmado($)) !== undefined

    if (!e.command && armado) await desarmar($)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const p = await read($, pendente)

    if (p === null || e.agentId !== undefined) return next(e)

    await update($, pendente, () => null)

    if (e.reason !== 'answer') {
      $.ui.toast('Turno interrompido: clear automatico cancelado')

      return next(e)
    }

    // Fora do hook: o turno espera por ele, e o /clear e o prompt novo so
    // rodam com a sessao ociosa.
    if (p.fase === 'fila') {
      $.clock.after(300, () => {
        void pedirClear($, p.seguir, false)
      })

      return next(e)
    }

    const hd = await handoff($)

    if (hd === undefined || hd.depois > 0) {
      $.ui.toast(
        hd === undefined
          ? 'O handoff nao foi gravado: clear cancelado'
          : `O handoff continua defasado (${hd.depois} chamada(s) depois dele)`,
      )
      await update($, isStale, () => hd !== undefined)

      return next(e)
    }

    $.clock.after(300, () => {
      void limpar($, hd.rel, p.seguir)
    })

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const trabalhando = e.props.isWorking
    const segue =
      (await read($, isArmed)) || (await lerArmado($)) !== undefined

    // So aparece se o segue automatico nao saiu (o /clear reiniciou o
    // processo) ou depois do "So clear".
    if (segue) {
      return (
        <Box>
          <Button
            key="segue"
            label="Segue"
            variant="primary"
            onPress={async () => {
              const b = await lerArmado($)
              await desarmar($)
              void $.prompt.submit({
                text: textoSegue(b?.handoff),
                asUser: true,
              })
            }}
          />
          <Button
            key="descartar"
            label="Descartar"
            dimColor
            onPress={() => desarmar($)}
          />
        </Box>
      )
    }

    const p = await read($, pendente)

    if (p !== null) {
      return (
        <Box>
          <Button
            key="cancelar"
            label={
              p.fase === 'fila'
                ? `${p.seguir ? 'Clear + Segue' : 'Só clear'} no fim do turno… cancelar`
                : 'Gravando handoff… cancelar o clear'
            }
            onPress={() => update($, pendente, () => null)}
          />
        </Box>
      )
    }

    if (await read($, isStale)) {
      return (
        <Box>
          <Button
            key="denovo"
            label="Atualizar handoff de novo"
            variant="primary"
            onPress={() => pedirClear($, true, trabalhando)}
          />
          <Button
            key="forcar"
            label="Clear assim mesmo"
            onPress={async () => limpar($, (await handoff($))?.rel, true)}
          />
        </Box>
      )
    }

    // No app o estado vai para a calha ao lado da caixa (BesidePrompt); fora
    // dele fica ao lado dos botoes.
    const ind = e.surface === 'desktop' ? undefined : await indicador($)

    return (
      <Box>
        <Button
          key="clear-segue"
          label="Clear + Segue"
          variant="primary"
          onPress={() => pedirClear($, true, trabalhando)}
        />
        <Button
          key="clear"
          label="Só clear"
          onPress={() => pedirClear($, false, trabalhando)}
        />
        {ind === undefined ? null : <Text dimColor>{` ${ind.estado}`}</Text>}
        {ind?.pct === undefined ? null : ind.alerta ? (
          <Text color="text-warning">{` · ctx ${ind.pct}%`}</Text>
        ) : (
          <Text dimColor>{` · ctx ${ind.pct}%`}</Text>
        )}
      </Box>
    )
  })

  // A calha ao lado da caixa de mensagem do app (API do 2.1.335): estado do
  // handoff e ctx. Sem espaco, so o ctx; nem isso, nada.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop') return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const { estado, pct, alerta } = await indicador($)
    const c = pct === undefined ? '' : `ctx ${pct}%`
    const longo = c === '' ? estado : `${estado} · ${c}`
    const txt =
      longo.length <= e.props.maxColumns
        ? longo
        : c !== '' && c.length <= e.props.maxColumns
          ? c
          : undefined

    if (txt === undefined) return next(e)

    return (
      <Box>
        {alerta ? (
          <Text color="text-warning">{txt}</Text>
        ) : (
          <Text dimColor>{txt}</Text>
        )}
      </Box>
    )
  })
}
