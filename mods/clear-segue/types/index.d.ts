// `sid`: o id da sessao que nasceu do /clear, gravado pelo session.load.
export type Armed = { cwd: string; at: number; handoff?: string; sid?: string }

// Clear pedido e ainda nao feito. `fase`: 'fila' espera o turno em curso
// acabar para pedir o handoff; 'gravando' espera o turno que grava.
export type Pendente = { seguir: boolean; fase: 'fila' | 'gravando' }

declare module 'claude-code' {
  interface PluginState {
    'clear-segue': {
      isArmed: boolean
      isStale: boolean
      pendente: Pendente | null
      obras: number[]
      ctx: number | null
      limite: { window: number; raw: number } | null
      respondeu: number | null
      frio: boolean
      gravado: string | null
    }
  }
}
