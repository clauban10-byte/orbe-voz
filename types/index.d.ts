export type EstadoOrbe = 'reposo' | 'pensando' | 'hablando' | 'listo' | 'error'

declare module 'claude-code' {
  interface PluginState {
    'orbe-voz': {
      estado: Shaped<EstadoOrbe>
      cuadro: Shaped<number>
      vozActiva: Shaped<boolean>
      ultimo: Shaped<string>
    }
  }
}
