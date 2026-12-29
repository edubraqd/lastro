# Catálogo enxuto

Encolhe o que o Claude Code carrega na abertura de cada sessão. O Claude continua
alcançando todas as ferramentas.

## O problema

Com conectores do claude.ai ligados, toda sessão recebe a lista das ferramentas que podem
ser carregadas depois. Cada nome vem inteiro, um por linha:

```
mcp__11111111-2222-4333-8444-555555555555__agents_create
mcp__11111111-2222-4333-8444-555555555555__agents_get
mcp__11111111-2222-4333-8444-555555555555__agents_list
```

Na máquina em que isto foi medido eram 1.104 nomes, 33.620 tokens, escritos em média duas
vezes por sessão e relidos em toda chamada. Em sete dias, 7% da conta.

## O que o mod faz

1. **Agrupa os nomes por servidor.** As três linhas acima viram
   `mcp__11111111-2222-4333-8444-555555555555__{agents_create,agents_get,agents_list}`.
   A mesma lista passa a custar 10.546 tokens, e os testes provam que expandir o texto devolve
   os nomes originais, na mesma ordem.
2. **Adia ferramentas que quase não são usadas** (`Workflow`, `ScheduleWakeup`, `Artifact` e
   outras). Elas continuam na lista e são carregadas pelo ToolSearch quando o Claude precisa. Só a
   definição sai do trecho relido em toda chamada. A lista fica em
   [`hooks/adiar.ts`](hooks/adiar.ts), com o critério.

## Medido em 28/12/2026, Claude Code 2.1.358

| | sem o mod | com o mod |
|---|---|---|
| Abertura no aplicativo de desktop, ~1.105 nomes (1 e 1 sessão) | 118,2 mil tokens | 84,3 mil |
| Abertura de `claude -p`, ~945 nomes, mediana (20 e 20 sessões) | 75,3 mil | 45,3 mil |
| Abertura de `claude -p` sem conectores, mediana (5 e 2 sessões) | 43,6 mil | 28,9 mil |
| Abertura de um subagente, ~940 nomes (1 e 1) | 61,5 mil | 32,0 mil |
| Pedidos em que o Claude indicou a ferramenta certa | 180 de 180 | 180 de 180 |
| Buscas no ToolSearch para cada 9 pedidos | 1,9 | 1,3 |
| Ligar o mod e retomar uma conversa antiga (61 mil tokens) | | lê os 61 mil do cache, escreve 101 |
| O mod entra com a conversa aberta (80 mil tokens) | | lê os 80 mil do cache, escreve 94 |

Os 180 pedidos são 45 tarefas feitas pelo Haiku 5.5 (duas vezes), pelo Opus 5.6 e pelo Sonnet 5.6,
em 20 pares de sessões. Nos 20 pares a sessão com o mod abriu menor e custou menos: 32% no Haiku,
28% no Opus e 20% no Sonnet, na mediana. São sessões curtas, quase só abertura; numa conversa longa
a parte economizada é menor.

Os dois cortes somam. Sem nenhum conector a lista é curta e sobra o ganho das definições adiadas, uns
15 mil tokens por abertura.

## O que ele não toca

- **Conversa já começada.** Ao retomar, o Claude Code reapresenta os anexos antigos. Reescrevê-los
  perderia o cache da conversa inteira, então o mod espera o primeiro turno terminar.
- **`AskUserQuestion`, context7 e o navegador embutido** ficam carregados. Adiar o primeiro pode
  fazer o Claude perguntar menos, e as instruções do app contam com os outros dois prontos.

Compactar manda a lista de novo, e ela sai agrupada, também quando a compactação é a primeira
coisa depois de retomar.

No aplicativo, duas conversas longas compactaram sozinhas e a lista voltou agrupada. Numa delas dá
para comparar: 27,1 mil caracteres no lugar de 58,3 mil.

Não medido: a compactação no primeiro turno depois de retomar, dentro do aplicativo (no terminal,
com o mesmo executável, a lista saiu agrupada), e outras versões do Claude Code.

## Ligar

Em `~/.claude/settings.json`, dentro de `"env"`, acrescente a pasta a `CLAUDE_CODE_PLUGIN_DIRS`
(separador `;` no Windows, `:` nos outros):

```json
"CLAUDE_CODE_PLUGIN_DIRS": "C:\\caminho\\para\\lastro\\mods\\catalogo-enxuto"
```

Feche o Claude Code por completo e abra de novo. Para desligar, tire a pasta da variável.

## Conferir

```bash
claude plugin test mods/catalogo-enxuto     # 20 testes
python tools/sources.py --days 1            # linha "catalogue: deferred tools", antes e depois
```
