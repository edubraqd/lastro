import { expect, mock, test } from 'claude-code/testing'

import { amarrar } from './register'

const BAND = {
  plugin: 'clear-segue',
  surface: 'desktop',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

const BESIDE = {
  plugin: 'clear-segue',
  surface: 'desktop',
  component: 'BesidePrompt',
  props: { maxColumns: 40, floatRows: 0, floatColumns: 80, isWorking: false, view: {} },
} as const

const CWD = '/proj'
const REL = '.claude/handoff-abcdef12.md'
const T0 = 1_000_000

// O mundo embaixo do mod. `mtime` undefined = handoff nao existe.
function mundo(
  on: any,
  o: {
    mtime?: number
    armed?: unknown
    clearFalha?: boolean
    cwd?: string
    inicio?: number
    pct?: number
  },
) {
  const w = {
    mtime: o.mtime,
    inicio: o.inicio,
    pct: o.pct,
    cmds: [] as string[],
    prompts: [] as string[],
    toasts: [] as string[],
    store: new Map<string, unknown>(),
    // Arquivos fora de <pasta>/.claude: caminho normalizado -> mtime.
    fora: new Map<string, number>(),
    clock: mock.clock(on, { now: T0 }),
    id: 'abcdef12-0000-0000-0000-000000000000',
  }

  if (o.armed !== undefined) w.store.set('armed', o.armed)
  on('store.get', (_: unknown, e: any) => ({ value: w.store.get(e.key) }))
  on('store.set', (_: unknown, e: any) => {
    w.store.set(e.key, e.value)

    return { value: undefined }
  })
  on('store.delete', (_: unknown, e: any) => {
    w.store.delete(e.key)

    return { value: undefined }
  })
  // Janela do modelo de 1M e compactacao em 400k, como no app em 05/12: o
  // pct do mundo e o do limite de compactacao.
  on('session.usage', (_: unknown, e: any) => {
    if (w.inicio === undefined) throw new Error('sem usage')

    return {
      value: {
        startedAt: w.inicio,
        context: {
          window: 1_000_000,
          tokens: w.pct === undefined ? undefined : w.pct * 4_000,
          percent: w.pct === undefined ? undefined : Math.round(w.pct * 0.4),
          breakdown: e?.breakdown === undefined ? undefined : { rawMaxTokens: 400_000 },
        },
        rateLimits: [],
      },
    }
  })
  on('session.root', () => ({ value: CWD }))
  on('session.cwd', () => ({ value: o.cwd ?? CWD }))
  on('session.id', () => ({ value: w.id }))
  on('fs.stat', (_: unknown, e: any) => {
    // No Windows o motor entrega o caminho normalizado (C:\proj\...).
    const n = e.path.replace(/\\/g, '/').replace(/^[A-Z]:/, '')
    const m = n === `${CWD}/${REL}` ? w.mtime : w.fora.get(n)
    if (m === undefined) throw new Error('ENOENT')

    return { value: { kind: 'file', size: 10, mtimeMs: m, isLink: false } }
  })
  on('command.run', (_: unknown, e: any) => {
    if (o.clearFalha) throw new Error('nao rodou')
    w.cmds.push(e.command)

    return { text: '' }
  })
  on('prompt.submit', (_: unknown, e: any) => {
    w.prompts.push(e.text)

    return { text: e.text }
  })
  on('ui.toast', (_: unknown, e: any) => {
    w.toasts.push(typeof e === 'string' ? e : (e.text ?? JSON.stringify(e)))

    return { value: undefined }
  })
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))

  return w
}

const fim = (reason: 'answer' | 'aborted' = 'answer', answer = '') =>
  ({
    reason,
    answer,
    durationMs: 1,
    isAborted: reason === 'aborted',
    turnId: 't1',
  }) as const

async function chaves(ui: any): Promise<string[]> {
  const ks: string[] = []

  for (const k of ['segue', 'descartar', 'cancelar', 'denovo', 'forcar', 'clear-segue', 'clear'])
    if ((await ui.find({ key: k })) !== undefined) ks.push(k)

  return ks
}

test('handoff em dia: Clear + Segue limpa e manda o segue', async ($, on) => {
  const w = mundo(on, { mtime: T0 })
  // Leitura e ferramenta do app depois do handoff nao o deixam defasado.
  await w.clock.advance(60_000)
  await $.tool.call({ tool: 'Read', file_path: '/x' } as any)
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'x' } as any)

  const ui = await $.ui.mount(BAND)
  expect(await chaves(ui)).toEqual(['clear-segue', 'clear'])
  await ui.press({ key: 'clear-segue' })

  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts.length).toBe(1)
  expect(w.prompts[0]).toContain(`segue pelo handoff ${REL}`)
  expect(w.store.has('armed')).toBe(false)
  await ui.unmount()
})

test('So clear: limpa, arma, e o botao Segue manda o segue', async ($, on) => {
  const w = mundo(on, { mtime: T0 })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear' })
  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts).toEqual([])
  expect((w.store.get('armed') as any)?.handoff).toBe(REL)
  await ui.unmount()

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['segue', 'descartar'])
  await ui2.press({ key: 'segue' })
  expect(w.prompts.length).toBe(1)
  expect(w.prompts[0]).toContain(`segue pelo handoff ${REL}`)
  expect(w.store.has('armed')).toBe(false)
  await ui2.unmount()

  const ui3 = await $.ui.mount(BAND)
  expect(await chaves(ui3)).toEqual(['clear-segue', 'clear'])
  await ui3.unmount()
})

test('armado vencido (30 min) ou de outra pasta nao mostra Segue', async ($, on) => {
  const w = mundo(on, {
    mtime: T0,
    armed: { cwd: CWD, at: T0 - 31 * 60 * 1000, handoff: REL },
  })

  const ui = await $.ui.mount(BAND)
  expect(await chaves(ui)).toEqual(['clear-segue', 'clear'])
  await ui.unmount()

  w.store.set('armed', { cwd: '/outra', at: T0, handoff: REL })
  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['clear-segue', 'clear'])
  await ui2.unmount()
})

test('defasado: pede atualizacao e o clear sai no fim do turno', async ($, on) => {
  const w = mundo(on, { mtime: T0 })
  await w.clock.advance(60_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  expect(w.cmds).toEqual([])
  expect(w.prompts.length).toBe(1)
  expect(w.prompts[0]).toContain(`atualize o handoff desta sessao em ${CWD}/${REL}`)
  await ui.unmount()

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['cancelar'])
  await ui2.unmount()

  // O modelo regrava o handoff (Write conta como obra, a folga de 5 s cobre).
  await w.clock.advance(10_000)
  await $.tool.call({ tool: 'Write', file_path: '/x', content: '' } as any)
  w.mtime = w.clock.now()
  await $.turn.complete(fim())
  expect(w.cmds).toEqual([])
  await w.clock.advance(300)

  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts.length).toBe(2)
  expect(w.prompts[1]).toContain(`segue pelo handoff ${REL}`)
  expect(w.store.has('armed')).toBe(false)
})

test('sem handoff + So clear: pede gravacao, limpa no fim do turno, sem segue', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear' })
  expect(w.prompts[0]).toContain(`escreva o handoff desta sessao em ${CWD}/${REL}`)
  await ui.unmount()

  w.mtime = w.clock.now()
  await $.turn.complete(fim())
  await w.clock.advance(300)

  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts.length).toBe(1)
  expect((w.store.get('armed') as any)?.handoff).toBe(REL)
})

test('cancelar: o fim do turno nao limpa', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  const ui2 = await $.ui.mount(BAND)
  await ui2.press({ key: 'cancelar' })
  await ui2.unmount()

  w.mtime = w.clock.now()
  await $.turn.complete(fim())
  await w.clock.advance(1000)
  expect(w.cmds).toEqual([])

  const ui3 = await $.ui.mount(BAND)
  expect(await chaves(ui3)).toEqual(['clear-segue', 'clear'])
  await ui3.unmount()
})

test('turno interrompido: clear automatico cancelado', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  w.mtime = w.clock.now()
  await $.turn.complete(fim('aborted'))
  await w.clock.advance(1000)
  expect(w.cmds).toEqual([])

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['clear-segue', 'clear'])
  await ui2.unmount()
})

test('handoff nao gravado no turno: clear cancelado, botoes normais', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  await $.turn.complete(fim())
  await w.clock.advance(1000)
  expect(w.cmds).toEqual([])

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['clear-segue', 'clear'])
  await ui2.unmount()
})

test('continua defasado: botoes de falha; "Clear assim mesmo" limpa e segue', async ($, on) => {
  const w = mundo(on, { mtime: T0 })
  await w.clock.advance(60_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  // O turno termina sem regravar o handoff.
  await $.turn.complete(fim())
  await w.clock.advance(1000)
  expect(w.cmds).toEqual([])

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['denovo', 'forcar'])
  await ui2.press({ key: 'forcar' })
  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts.length).toBe(2)
  expect(w.prompts[1]).toContain(`segue pelo handoff ${REL}`)
  await ui2.unmount()
})

test('continua defasado: "Atualizar de novo" pede outra vez e limpa no fim', async ($, on) => {
  const w = mundo(on, { mtime: T0 })
  await w.clock.advance(60_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()
  await $.turn.complete(fim())
  await w.clock.advance(1000)

  const ui2 = await $.ui.mount(BAND)
  await ui2.press({ key: 'denovo' })
  expect(w.prompts.length).toBe(2)
  expect(w.prompts[1]).toContain('atualize o handoff')
  await ui2.unmount()

  w.mtime = w.clock.now()
  await $.turn.complete(fim())
  await w.clock.advance(300)
  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts.length).toBe(3)
  expect(w.prompts[2]).toContain('segue pelo handoff')
})

test('o /clear falha: desarma e nao manda segue', async ($, on) => {
  const w = mundo(on, { mtime: T0, clearFalha: true })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  expect(w.prompts).toEqual([])
  expect(w.store.has('armed')).toBe(false)
  await ui.unmount()

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['clear-segue', 'clear'])
  await ui2.unmount()
})

test('prompt digitado com o Segue armado desarma', async ($, on) => {
  const w = mundo(on, { mtime: T0, armed: { cwd: CWD, at: T0, handoff: REL } })

  await $.prompt.submit({ text: 'outra coisa' } as any)
  expect(w.store.has('armed')).toBe(false)
})

// Medido em 23/11 (sessao PRO-EX): o shell fez cd para <projeto>/.claude e o
// mod, lendo o cwd, nunca achava o handoff.
test('cwd movido por cd: o handoff e o armado seguem a raiz do projeto', async ($, on) => {
  const w = mundo(on, { mtime: T0, cwd: `${CWD}/.claude` })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear' })
  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts).toEqual([])
  expect((w.store.get('armed') as any)?.cwd).toBe(CWD)
  await ui.unmount()

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['segue', 'descartar'])
  await ui2.unmount()
})

const TRABALHANDO = { ...BAND, props: { ...BAND.props, isWorking: true } } as const

test('clique com turno rodando: espera o fim do turno e so entao limpa', async ($, on) => {
  const w = mundo(on, { mtime: T0 })

  const ui = await $.ui.mount(TRABALHANDO)
  await ui.press({ key: 'clear-segue' })
  expect(w.cmds).toEqual([])
  expect(w.prompts).toEqual([])
  await ui.unmount()

  const ui2 = await $.ui.mount(TRABALHANDO)
  expect(await chaves(ui2)).toEqual(['cancelar'])
  await ui2.unmount()

  // O fim do turno em curso nao cancela: dispara o pedido normal.
  await $.turn.complete(fim())
  await w.clock.advance(300)
  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts.length).toBe(1)
  expect(w.prompts[0]).toContain(`segue pelo handoff ${REL}`)
})

test('clique com turno rodando e sem handoff: pede a gravacao depois do turno', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(TRABALHANDO)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()
  await $.turn.complete(fim())
  await w.clock.advance(300)
  expect(w.prompts.length).toBe(1)
  expect(w.prompts[0]).toContain('escreva o handoff')

  // O turno da gravacao termina com o handoff escrito: limpa.
  w.mtime = w.clock.now()
  await $.turn.complete(fim())
  await w.clock.advance(300)
  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts[1]).toContain(`segue pelo handoff ${REL}`)
})

test('duplo clique sem handoff: um pedido so', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()
  const ui2 = await $.ui.mount(BAND)
  expect(await ui2.find({ key: 'clear-segue' })).toBeUndefined()
  await ui2.unmount()
  expect(w.prompts.length).toBe(1)
})

test('Descartar tira o Segue armado', async ($, on) => {
  const w = mundo(on, { mtime: T0 })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear' })
  await ui.unmount()

  const ui2 = await $.ui.mount(BAND)
  await ui2.press({ key: 'descartar' })
  await ui2.unmount()
  expect(w.store.has('armed')).toBe(false)
  expect(w.prompts).toEqual([])

  const ui3 = await $.ui.mount(BAND)
  expect(await chaves(ui3)).toEqual(['clear-segue', 'clear'])
  await ui3.unmount()
})

test('armado na pasta nao vaza para outra sessao aberta antes do clear', async ($, on) => {
  const w = mundo(on, {
    mtime: T0,
    armed: { cwd: CWD, at: T0, handoff: REL },
    inicio: T0 - 60 * 60 * 1000,
  })

  const ui = await $.ui.mount(BAND)
  expect(await chaves(ui)).toEqual(['clear-segue', 'clear'])
  await ui.unmount()

  // A sessao que nasceu do clear (startedAt logo depois de armar) ve o Segue.
  w.inicio = T0 + 50
  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['segue', 'descartar'])
  await ui2.unmount()
})

test('a faixa mostra o estado do handoff e o contexto', async ($, on) => {
  const w = mundo(on, { inicio: T0, pct: 85 })

  const ui = await $.ui.mount(BESIDE)
  let t = JSON.stringify(await ui.drawn())
  expect(t).toContain('sem handoff')
  expect(t).toContain('ctx 85%')
  expect(t).toContain('text-warning')
  await ui.unmount()

  w.mtime = T0
  w.pct = 40
  await w.clock.advance(60_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  const ui2 = await $.ui.mount(BESIDE)
  t = JSON.stringify(await ui2.drawn())
  expect(t).toContain('handoff defasado (1)')
  expect(t).not.toContain('text-warning')
  await ui2.unmount()
})

test('ctx chega depois de montada: a faixa redesenha pelo session.measure', async ($, on) => {
  // Sessao recem-limpa: sem resposta ainda, o usage nao tem percent.
  mundo(on, { inicio: T0 })
  on('session.measure', (_: unknown, e: any) => ({ changed: e.changed }))

  const ui = await $.ui.mount(BESIDE)
  expect(JSON.stringify(await ui.drawn())).not.toContain('ctx')

  // O percent do core e sobre a janela de 1M (11%); o painel do app e a
  // compactacao medem contra 400k (29%). Medido 05/12.
  await $.session.measure({
    context: { window: 1_000_000, tokens: 114_900, percent: 11 },
    rateLimits: [],
    changed: ['context'],
  } as any)
  const t = JSON.stringify(await ui.drawn())
  expect(t).toContain('ctx 29%')
  expect(t).not.toContain('ctx 11%')
  await ui.unmount()
})

test('session.load amarra o armado ao id novo: so a sessao do clear ve o Segue', async ($, on) => {
  const w = mundo(on, { mtime: T0 })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear' })
  await ui.unmount()
  // O session.load do /clear real chama o amarrar com o id novo.
  w.id = 'novo0000-0000-0000-0000-000000000000'
  const novo = amarrar(w.store.get('armed') as any, w.id, w.clock.now())
  expect(novo?.sid).toBe(w.id)
  w.store.set('armed', novo)

  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['segue', 'descartar'])
  await ui2.unmount()

})

test('armado amarrado a outro id: sessao da mesma pasta, dentro dos 2 min, nao ve o Segue', async ($, on) => {
  const w = mundo(on, {
    mtime: T0,
    armed: { cwd: CWD, at: T0, handoff: REL, sid: 'novo0000-0000-0000-0000-000000000000' },
    inicio: T0 + 50,
  })

  const ui = await $.ui.mount(BAND)
  expect(await chaves(ui)).toEqual(['clear-segue', 'clear'])
  await ui.unmount()

  w.id = 'novo0000-0000-0000-0000-000000000000'
  const ui2 = await $.ui.mount(BAND)
  expect(await chaves(ui2)).toEqual(['segue', 'descartar'])
  await ui2.unmount()
})

test('armado vencido (2 min) ou ja amarrado nao ganha outro id', () => {
  const a = { cwd: CWD, at: T0, handoff: REL }

  expect(amarrar(a, 'x', T0 + 3 * 60 * 1000)).toBeUndefined()
  expect(amarrar({ ...a, sid: 'primeiro' }, 'segundo', T0)).toBeUndefined()
  expect(amarrar(undefined, 'x', T0)).toBeUndefined()
  expect(amarrar(a, 'x', T0 + 1000)?.sid).toBe('x')
})

test('no app o estado sai da faixa e vai para a calha; no terminal fica na faixa', async ($, on) => {
  mundo(on, { mtime: T0, inicio: T0, pct: 30 })

  const ui = await $.ui.mount(BAND)
  expect(JSON.stringify(await ui.drawn())).not.toContain('handoff em dia')
  await ui.unmount()

  const ui2 = await $.ui.mount(BESIDE)
  expect(JSON.stringify(await ui2.drawn())).toContain('handoff em dia · ctx 30%')
  await ui2.unmount()

  const ui3 = await $.ui.mount({ ...BESIDE, props: { ...BESIDE.props, maxColumns: 8 } })
  const t3 = JSON.stringify(await ui3.drawn())
  expect(t3).toContain('ctx 30%')
  expect(t3).not.toContain('handoff')
  await ui3.unmount()

  const ui4 = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(JSON.stringify(await ui4.drawn())).toContain('handoff em dia')
  await ui4.unmount()
})

test('parado ~1h com contexto grande: cache frio, e o clear sai mais barato', async ($, on) => {
  const w = mundo(on, { inicio: T0, pct: 45 })

  await $.turn.complete(fim())
  await w.clock.advance(54 * 60 * 1000)
  let ui = await $.ui.mount(BESIDE)
  expect(JSON.stringify(await ui.drawn())).not.toContain('cache frio')
  await ui.unmount()

  await w.clock.advance(2 * 60 * 1000)
  ui = await $.ui.mount(BESIDE)
  let t = JSON.stringify(await ui.drawn())
  expect(t).toContain('cache frio')
  expect(t).toContain('text-warning')
  await ui.unmount()

  // No terminal o aviso fica na faixa, ao lado dos botoes.
  const term = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(JSON.stringify(await term.drawn())).toContain('cache frio')
  await term.unmount()

  // Um turno novo esquenta o cache de novo.
  await $.turn.complete(fim())
  ui = await $.ui.mount(BESIDE)
  t = JSON.stringify(await ui.drawn())
  expect(t).not.toContain('cache frio')
  await ui.unmount()
})

test('cache frio com contexto pequeno nao avisa: o clear nao economiza', async ($, on) => {
  const w = mundo(on, { inicio: T0, pct: 15 })

  await $.turn.complete(fim())
  await w.clock.advance(60 * 60 * 1000)
  const ui = await $.ui.mount(BESIDE)
  expect(JSON.stringify(await ui.drawn())).not.toContain('cache frio')
  await ui.unmount()
})

// Medido 05/12 numa sessao lateral: um hook barrou a escrita em <pasta>/.claude
// e o modelo gravou o handoff em side-session-notes; a faixa dizia "sem
// handoff" e o clear seria cancelado.
test('handoff gravado fora de .claude: o Write mostra onde, e o segue leva o caminho inteiro', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()
  expect(w.prompts[0]).toContain('onde puder')

  const fora = '/notas/local_49b3/handoff-abcdef12.md'
  await $.tool.call({ tool: 'Write', file_path: fora, content: '' } as any)
  w.fora.set(fora, w.clock.now())
  await $.turn.complete(fim())
  await w.clock.advance(300)

  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts[1]).toContain(`segue pelo handoff ${fora}`)
})

test('handoff fora de .claude so citado na resposta: o clear acha pelo texto', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  const win = 'C:\\notas\\local_49b3\\handoff-abcdef12.md'
  w.fora.set('/notas/local_49b3/handoff-abcdef12.md', w.clock.now())
  await $.turn.complete(
    fim('answer', `O handoff ja esta salvo:\n\n[${win}](${win})\n\nnada mudou.`),
  )
  await w.clock.advance(300)

  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts[1]).toContain(`segue pelo handoff ${win}`)
})

test('handoff de outra sessao citado na resposta nao conta', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  w.fora.set('/notas/handoff-99999999.md', w.clock.now())
  await $.turn.complete(fim('answer', 'salvo em /notas/handoff-99999999.md'))
  await w.clock.advance(300)

  expect(w.cmds).toEqual([])
})

// Medido 09/12: a pasta tinha espacos, o caminho saia cortado
// em \solucao\handoff-... e o clear era cancelado com o arquivo no disco.
const ESPACO = 'D:\\cli\\12 - Relatório mensal (novo)\\solucao\\handoff-abcdef12.md'
const ESPACO_FS = '/cli/12 - Relatório mensal (novo)/solucao/handoff-abcdef12.md'

test('pasta com espaco: o Write basta', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  await $.tool.call({ tool: 'Write', file_path: ESPACO, content: '' } as any)
  w.fora.set(ESPACO_FS, w.clock.now())
  await $.turn.complete(fim('answer', 'gravado'))
  await w.clock.advance(300)

  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts[1]).toContain(`segue pelo handoff ${ESPACO}`)
})

test('pasta com espaco: so citado na resposta, depois de outro caminho', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  w.fora.set(ESPACO_FS, w.clock.now())
  await $.turn.complete(fim('answer', `D:\\cli\\.claude recusou. CLEAR: ${ESPACO}`))
  await w.clock.advance(300)

  expect(w.cmds).toEqual(['clear'])
  expect(w.prompts[1]).toContain(`segue pelo handoff ${ESPACO}`)
})

test('caminho errado na resposta nao apaga o que o Write mostrou', async ($, on) => {
  const w = mundo(on, {})

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'clear-segue' })
  await ui.unmount()

  await $.tool.call({ tool: 'Write', file_path: ESPACO, content: '' } as any)
  w.fora.set(ESPACO_FS, w.clock.now())
  await $.turn.complete(
    fim('answer', '[handoff](D:/cli/12%20-%20Relatorio/solucao/handoff-abcdef12.md)'),
  )
  await w.clock.advance(300)

  expect(w.cmds).toEqual(['clear'])
})
