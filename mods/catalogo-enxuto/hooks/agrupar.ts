// O anexo `deferred_tools_delta` lista cada ferramenta adiada pelo nome inteiro, uma por linha.
// Com os conectores do claude.ai sao ~1.100 nomes, e cada um repete `mcp__<uuid>__` (~28 tokens).
// Aqui os nomes seguidos de um mesmo servidor viram uma linha: `mcp__vercel__{a,b,c}`.
// Nada se perde: `expandir(agrupar(t)) === t`, e o texto sai igual toda vez (o cache nao quebra).

const BLOCO = /\bdeferred tools are (now )?available\b.*:$/
const NOME = /^(mcp__.+?__)([A-Za-z0-9_-]+)$/
const GRUPO = /^(mcp__.+?__)\{([A-Za-z0-9_,-]+)\}$/
const REGRA =
  'Names from one server are grouped: `prefix{a,b}` stands for `prefixa` and `prefixb`. Use the full name everywhere, ToolSearch included.'

export function agrupar(texto: string): string {
  const saida: string[] = []
  let noBloco = false
  let temRegra = texto.includes(REGRA)
  let fila: { prefixo: string; itens: string[] } | null = null

  const descarrega = () => {
    if (fila === null) return
    if (fila.itens.length === 1) saida.push(fila.prefixo + fila.itens[0])
    else {
      if (!temRegra) saida.push(REGRA)
      temRegra = true
      saida.push(`${fila.prefixo}{${fila.itens.join(',')}}`)
    }
    fila = null
  }

  for (const linha of texto.split('\n')) {
    const m = noBloco ? NOME.exec(linha) : null
    if (m !== null) {
      if (fila !== null && fila.prefixo !== m[1]) descarrega()
      fila ??= { prefixo: m[1]!, itens: [] }
      fila.itens.push(m[2]!)
      continue
    }
    descarrega()
    if (BLOCO.test(linha)) noBloco = true
    else if (linha === '') noBloco = false
    saida.push(linha)
  }
  descarrega()

  const novo = saida.join('\n')

  return novo.length < texto.length ? novo : texto
}

export function expandir(texto: string): string {
  return texto
    .split('\n')
    .filter(linha => linha !== REGRA)
    .flatMap(linha => {
      const m = GRUPO.exec(linha)

      return m === null ? [linha] : m[2]!.split(',').map(item => m[1]! + item)
    })
    .join('\n')
}
