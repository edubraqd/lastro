// Ferramentas que o app carrega em toda sessao e que quase nunca sao chamadas. Atras do
// ToolSearch elas continuam disponiveis pelo nome; so a definicao sai do prefixo, que e
// relido em cada chamada.
//
// Nomes exatos, sem padrao: com uma lista o motor filtra sozinho e chama o mod 12 vezes na
// abertura; com expressao regular ele chama para cada uma das ~1.900 descricoes (medido 28/12/2026).
//
// Criterio: usada em menos de 1% das sessoes principais de dezembro/2026 (2.212 sessoes).
// Ficaram de fora, de proposito: AskUserQuestion (adiar pode fazer o modelo perguntar menos),
// context7 e o navegador embutido (as instrucoes do app contam com eles ja carregados).
export const ADIAR: readonly string[] = [
  'Artifact',
  'ListAgents',
  'MarkChapter',
  'ReportFindings',
  'ScheduleWakeup',
  'SearchPlugins',
  'SuggestPluginInstall',
  'SuggestSkills',
  'Workflow',
  'mcp__ccd_session__dismiss_task',
  'mcp__ccd_session__hand_off_to_session',
  'mcp__ccd_session__read_widget_context',
  'mcp__claude-artifacts__edit_version',
  'mcp__claude-artifacts__get_artifact',
  'mcp__claude-artifacts__guide',
  'mcp__claude-artifacts__list_artifacts',
  'mcp__claude-artifacts__publish_files',
  'mcp__claude-artifacts__publish_version',
  'mcp__claude-artifacts__read_artifact',
  'mcp__visualize__read_me',
  'mcp__visualize__show_widget',
]

