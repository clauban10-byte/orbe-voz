import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { EstadoOrbe } from '../types'

// Orbe de voz: una esfera de partículas (esfera de Fibonacci, como el diseño del
// usuario) que gira en reposo, se acelera mientras Claude piensa y ondula mientras
// lee la respuesta en voz alta. En el panel se dibuja con braille (8 puntos por
// carácter) y en /orbe-ventana con canvas, reaccionando además al micrófono.
// La voz es la de Windows (sintetizador local, nada sale del equipo).

const PANEL = 'orbe-voz'
// Carpeta de la ventana: se fija en session.start con la carpeta real del mod ($.plugin.root).
let DIR_VENTANA = ''
const PUERTO = 47321
// Piper: voces neuronales locales (sin internet). Voces en C:/piper/voces/*.onnx (es_MX-claude-high instalada el 2026-12-18).
const PIPER = 'C:/piper/piper.exe'
const DIR_VOCES = 'C:/piper/voces'
const wavDe = (i: number) => `${DIR_VENTANA}/respuesta-${i % 2}.wav`
const archivoParar = () => `${DIR_VENTANA}/parar.txt`

const estado = atom({ plugin: 'orbe-voz', key: 'estado' } as const, 'reposo' as EstadoOrbe, { shape: 'estado-1' })
const cuadro = atom({ plugin: 'orbe-voz', key: 'cuadro' } as const, 0, { shape: 'cuadro-1' })
const vozActiva = atom({ plugin: 'orbe-voz', key: 'vozActiva' } as const, true, { shape: 'voz-1' })
const ultimo = atom({ plugin: 'orbe-voz', key: 'ultimo' } as const, '', { shape: 'ultimo-1' })

// Esfera de Fibonacci: puntos repartidos de forma pareja sobre la superficie.
const N_PARTICULAS = 520
const PARTICULAS: { x: number; y: number; z: number; lat: number }[] = []
{
  const aureo = (1 + Math.sqrt(5)) / 2
  for (let i = 0; i < N_PARTICULAS; i++) {
    const theta = (2 * Math.PI * i) / aureo
    const phi = Math.acos(1 - (2 * (i + 0.5)) / N_PARTICULAS)
    PARTICULAS.push({ x: Math.sin(phi) * Math.cos(theta), y: Math.sin(phi) * Math.sin(theta), z: Math.cos(phi), lat: phi })
  }
}

// Bits de cada punto dentro de un carácter braille (2 columnas x 4 filas).
const BITS_BRAILLE = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
]

// Un cuadro del orbe: líneas de braille, de cols x filas caracteres.
export function dibujarOrbe(est: EstadoOrbe, t: number, cols: number, filas: number): string[] {
  const anchoPx = cols * 2
  const altoPx = filas * 4
  const celdas = new Array<number>(cols * filas).fill(0)
  const giro = est === 'pensando' ? 0.32 : est === 'hablando' ? 0.12 : 0.07
  const rotY = t * giro
  const rotX = t * giro * 0.35
  const cY = Math.cos(rotY)
  const sY = Math.sin(rotY)
  const cX = Math.cos(rotX)
  const sX = Math.sin(rotX)
  // Radio en píxeles: los caracteres de terminal son el doble de altos que anchos,
  // y braille ya compensa (2x4), así que el mismo radio en x e y se ve redondo.
  const radio = Math.min(anchoPx / 2, altoPx / 2) * 0.86
  const respira = 1 + 0.03 * Math.sin(t * 0.15)
  for (const p of PARTICULAS) {
    const onda = est === 'hablando' ? Math.sin(p.lat * 6 - t * 0.9) * 0.07 : 0
    const pulso = est === 'pensando' ? 0.04 * Math.sin(t * 0.5) : 0
    const r = respira + onda + pulso
    const x1 = p.x * cY - p.z * sY
    const z1 = p.z * cY + p.x * sY
    const y2 = p.y * cX - z1 * sX
    const z2 = z1 * cX + p.y * sX
    // Solo la cara visible y un poco de la de atrás, para que se lea el volumen.
    if (z2 > 0.35) continue
    const escala = 2.6 / (2.6 + z2)
    const px = Math.round(anchoPx / 2 + x1 * radio * r * escala)
    const py = Math.round(altoPx / 2 + y2 * radio * r * escala)
    if (px < 0 || py < 0 || px >= anchoPx || py >= altoPx) continue
    const celda = Math.floor(py / 4) * cols + Math.floor(px / 2)
    celdas[celda] = (celdas[celda] ?? 0) | (BITS_BRAILLE[py % 4]?.[px % 2] ?? 0)
  }
  const lineas: string[] = []
  for (let f = 0; f < filas; f++) {
    let linea = ''
    for (let c = 0; c < cols; c++) {
      const bits = celdas[f * cols + c] ?? 0
      linea += bits ? String.fromCharCode(0x2800 + bits) : ' '
    }
    lineas.push(linea)
  }
  return lineas
}

// Lo que se lee en voz alta: la respuesta completa, sin código, tablas, enlaces,
// emojis ni marcas de formato (idea tomada de toSpeakableText de OpenUltron).
export function textoParaLeer(respuesta: string): string {
  const texto = respuesta
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter(l => !/^\s*\|/.test(l) && !/^\s*[-=]{3,}\s*$/.test(l))
    .map(l => {
      const limpia = l
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[*_`>~]/g, '')
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
        .trim()
      // Las líneas sin puntuación final (títulos, viñetas) terminan en pausa.
      return limpia && !/[.!?:;,…]$/.test(limpia) ? `${limpia}.` : limpia
    })
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return texto.length > 6000 ? `${texto.slice(0, 6000).replace(/\s+\S*$/, '')}...` : texto
}

// Trozos de una a pocas frases (~220 caracteres) para empezar a hablar enseguida.
export function trozosParaHablar(texto: string): string[] {
  const frases = texto.match(/[^.!?…]+[.!?…]+(?:\s+|$)|[^.!?…]+$/g) ?? [texto]
  const trozos: string[] = []
  let actual = ''
  for (const f of frases) {
    const frase = f.trim()
    if (!frase) continue
    // El primer trozo va solo, para que la voz parta lo antes posible.
    if (actual && (trozos.length === 0 || actual.length + frase.length > 220)) {
      trozos.push(actual)
      actual = frase
    } else actual = actual ? `${actual} ${frase}` : frase
  }
  if (actual) trozos.push(actual)
  return trozos
}

let vozEspanol: string | undefined
let detener: AbortController | undefined
let vocesPiper: string[] = []
// Hasta cuándo puede durar la lectura: si se pasa, el reloj del panel devuelve el orbe a reposo
// aunque el proceso de audio no haya avisado (evita que quede pegado en "hablando").
let hablandoHasta = 0
// El destello de "listo" dura 1,8 s y luego vuelve a reposo.
let listoHasta = 0
let vozPiper = 0

// Reproduce el WAV y se detiene si aparece el archivo de parada (así se puede cortar).
const SCRIPT_REPRODUCIR =
  '$b=[IO.File]::ReadAllBytes($env:ORBE_WAV); $tasa=[BitConverter]::ToInt32($b,28); $dur=($b.Length-44)/[double]$tasa; ' +
  '$p=New-Object Media.SoundPlayer $env:ORBE_WAV; $p.Play(); $sw=[Diagnostics.Stopwatch]::StartNew(); ' +
  'while ($sw.Elapsed.TotalSeconds -lt $dur) { if (Test-Path $env:ORBE_PARAR) { $p.Stop(); break }; Start-Sleep -Milliseconds 80 }'

// Habla con Piper por trozos: mientras suena un trozo se genera el siguiente.
// Devuelve false si no hay Piper o voz, para usar la voz de Windows.
async function hablarConPiper($: EngineInterface, texto: string, control: AbortController): Promise<boolean> {
  const modelo = vocesPiper[vozPiper]
  if (!modelo) return false
  const trozos = trozosParaHablar(texto)
  const wav = wavDe
  const generar = (i: number) =>
    $.process
      .run([PIPER, '--model', `${DIR_VOCES}/${modelo}`, '--output_file', wav(i)], { stdin: trozos[i] ?? '', timeoutMs: 120000 })
      .then(() => true, () => false)
  try { await $.fs.remove(archivoParar()) } catch { /* no estaba */ }
  let listo = await generar(0)
  if (!listo) return false
  for (let i = 0; i < trozos.length; i++) {
    if (control.signal.aborted || !listo) return true
    const siguiente = i + 1 < trozos.length ? generar(i + 1) : Promise.resolve(true)
    hablandoHasta = Date.now() + 5000 + (trozos[i]?.length ?? 0) * 90
    await ponerEstado($, 'hablando', { wav: wav(i).split('/').pop() ?? '', inicio: Date.now() })
    await $.process.run(['powershell', '-NoProfile', '-Command', SCRIPT_REPRODUCIR], {
      env: { ORBE_WAV: wav(i), ORBE_PARAR: archivoParar() },
      timeoutMs: 120000,
    }).catch(() => undefined)
    listo = await siguiente
  }
  return true
}

async function pararVoz($: EngineInterface) {
  detener?.abort()
  hablandoHasta = 0
  try { await $.fs.write(archivoParar(), '1') } catch { /* sin ventana */ }
}
let ventanaIniciada = false

// Cambia el estado en el panel y en la ventana (estado.json lo lee el servidor local).
// `audio` le dice a la ventana qué WAV está sonando y desde cuándo, para que el orbe
// lata con la voz real (la ventana lo analiza, no lo reproduce).
async function ponerEstado($: EngineInterface, est: EstadoOrbe, audio?: { wav: string; inicio: number }) {
  await update($, estado, () => est)
  if (est === 'listo') listoHasta = Date.now() + 1800
  try {
    await $.fs.write(`${DIR_VENTANA}/estado.json`, JSON.stringify({ estado: est, t: Date.now(), ...audio }))
  } catch {
    // Sin ventana abierta o sin permiso de escritura: el panel sigue funcionando.
  }
}

// Lectura en voz alta con la voz en español de Windows; si el sintetizador del
// motor no está disponible, se usa System.Speech de PowerShell (también local).
async function hablar($: EngineInterface, texto: string) {
  await pararVoz($)
  const control = new AbortController()
  detener = control
  // Estimación generosa: ~85 ms por carácter leído + 4 s para generar el audio.
  hablandoHasta = Date.now() + 4000 + texto.length * 85
  await ponerEstado($, 'hablando')
  try {
    if (await hablarConPiper($, texto, control)) return
    await $.audio.speak(texto, { voice: vozEspanol, signal: control.signal })
  } catch {
    if (!control.signal.aborted) {
      try {
        await $.process.run(
          [
            'powershell',
            '-NoProfile',
            '-Command',
            'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; if ($env:ORBE_VOZ) { try { $s.SelectVoice($env:ORBE_VOZ) } catch {} }; $s.Speak($env:ORBE_TEXTO)',
          ],
          { env: { ORBE_TEXTO: texto, ORBE_VOZ: vozEspanol ?? '' }, timeoutMs: 180000 },
        )
      } catch {
        // Sin voz disponible: el orbe solo vuelve a reposo.
      }
    }
  } finally {
    if (detener === control) {
      hablandoHasta = 0
      await ponerEstado($, control.signal.aborted ? 'reposo' : 'listo')
    }
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    DIR_VENTANA = `${$.plugin.root.replace(/\\/g, '/')}/ventana`
    // Tras una recarga del mod una lectura pudo quedar cortada: se parte en reposo.
    await ponerEstado($, 'reposo')
    await $.command.register({ name: 'orbe', description: 'Abre el panel con la esfera de voz' })
    await $.command.register({ name: 'orbe-ventana', description: 'Abre el orbe grande en una ventana del navegador (reacciona a tu voz)' })
    await $.command.register({ name: 'voz', description: 'Activa o desactiva la lectura en voz alta de las respuestas' })
    await $.command.register({ name: 'voz-modelo', description: 'Cambia a la siguiente voz de Piper instalada en C:/piper/voces' })
    await $.command.register({ name: 'repetir', description: 'Vuelve a leer en voz alta la última respuesta' })
    void $.ui.open({ id: PANEL, title: 'Orbe' })
    // ~25 cuadros por segundo en la terminal (la ventana del navegador va a 60).
    $.clock.every(40, async () => {
      await update($, cuadro, n => (n + 1) % 100000)
      if (Date.now() > hablandoHasta && (await read($, estado)) === 'hablando') {
        hablandoHasta = 0
        await ponerEstado($, 'reposo')
      }
      if (listoHasta && Date.now() > listoHasta) {
        listoHasta = 0
        if ((await read($, estado)) === 'listo') await ponerEstado($, 'reposo')
      }
    })
    // Voces de Piper disponibles y la elegida la última vez.
    try {
      const { stdout } = await $.process.run(
        ['powershell', '-NoProfile', '-Command', `Get-ChildItem -Path '${DIR_VOCES}' -Filter *.onnx -Name`],
        { timeoutMs: 15000 },
      )
      vocesPiper = stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      const guardada = await $.store.get('vozPiper')
      const i = typeof guardada === 'string' ? vocesPiper.indexOf(guardada) : -1
      vozPiper = i >= 0 ? i : 0
    } catch {
      vocesPiper = []
    }
    // Busca una voz instalada en español (Sabina, Helena, etc.).
    try {
      const { stdout } = await $.process.run(
        [
          'powershell',
          '-NoProfile',
          '-Command',
          "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo } | Where-Object { $_.Culture.Name -like 'es*' } | Select-Object -First 1 -ExpandProperty Name",
        ],
        { timeoutMs: 20000 },
      )
      const nombre = stdout.trim()
      if (nombre) vozEspanol = nombre
    } catch {
      // Sin PowerShell o sin voces: se usa la voz por defecto.
    }
    return next(e)
  })

  on('command.run', { command: 'orbe' }, async $ => {
    await $.ui.open({ id: PANEL, title: 'Orbe' })
    return { text: 'Orbe abierto.' }
  })

  on('command.run', { command: 'orbe-ventana' }, async $ => {
    if (!ventanaIniciada) {
      ventanaIniciada = true
      // Servidor local (solo 127.0.0.1) que vive lo que dure la sesión.
      $.process.spawn({ argv: ['node', `${DIR_VENTANA}/servidor.mjs`], env: { ORBE_PUERTO: String(PUERTO) } })
      await $.clock.sleep(600)
    }
    await ponerEstado($, await read($, estado))
    await $.process.run(['cmd', '/c', 'start', '', `http://127.0.0.1:${PUERTO}/`], { timeoutMs: 15000 })
    return { text: `Orbe abierto en el navegador (http://127.0.0.1:${PUERTO}). Activa el micrófono en la página para que reaccione a tu voz.` }
  })

  on('command.run', { command: 'voz' }, async $ => {
    const activa = await update($, vozActiva, v => !v)
    if (!activa) await pararVoz($)
    return { text: activa ? `Lectura en voz alta activada${vozEspanol ? ` (${vozEspanol})` : ''}.` : 'Lectura en voz alta desactivada.' }
  })

  on('command.run', { command: 'voz-modelo' }, async $ => {
    if (vocesPiper.length === 0) return { text: `No hay voces de Piper en ${DIR_VOCES}. Copia ahí los archivos .onnx y .onnx.json de cada voz.` }
    vozPiper = (vozPiper + 1) % vocesPiper.length
    const nombre = vocesPiper[vozPiper] ?? ''
    await $.store.set('vozPiper', nombre)
    void hablar($, 'Hola, esta es mi nueva voz.')
    return { text: `Voz de Piper: ${nombre.replace(/\.onnx$/, '')}` }
  })

  on('command.run', { command: 'repetir' }, async $ => {
    const texto = await read($, ultimo)
    if (!texto) return { text: 'Todavía no hay una respuesta para repetir.' }
    void hablar($, texto)
    return { text: 'Repitiendo la última respuesta.' }
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      await pararVoz($)
      await ponerEstado($, 'pensando')
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const resultado = await next(e)
    if (e.agentId) return resultado
    const texto = e.reason === 'answer' && !e.isAborted ? textoParaLeer(e.answer) : ''
    if (texto) await update($, ultimo, () => texto)
    if (texto && (await read($, vozActiva))) void hablar($, texto)
    else await ponerEstado($, texto ? 'listo' : 'reposo')
    return resultado
  })

  on('ui.render', { component: 'Pane', requestId: PANEL }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const est = await read($, estado)
    const t = await read($, cuadro)
    const voz = await read($, vozActiva)
    // Tamaño según el espacio del panel: hasta 56 columnas y 22 filas.
    const cols = Math.max(20, Math.min(56, (e.viewport?.columns ?? 44) - 4))
    const filas = Math.max(9, Math.min(22, Math.round(cols * 0.42), (e.viewport?.rows ?? 26) - 5))
    const color = est === 'pensando' ? 'magenta' : est === 'hablando' ? 'green' : est === 'listo' ? 'yellow' : 'cyan'
    const etiqueta = est === 'pensando' ? 'Pensando…' : est === 'hablando' ? 'Hablando…' : est === 'listo' ? 'Listo' : 'En reposo · barra espaciadora para dictar'
    return (
      <Box flexDirection="column" alignItems="center">
        {dibujarOrbe(est, t, cols, filas).map(linea => (
          <Text color={color}>{linea}</Text>
        ))}
        <Text bold color={color}>{etiqueta}</Text>
        <Text dimColor>{voz ? `Voz: ${vocesPiper[vozPiper]?.replace(/\.onnx$/, '') ?? vozEspanol ?? 'predeterminada'} · /voz silenciar · /repetir · /orbe-ventana` : 'Voz desactivada · /voz para activarla'}</Text>
      </Box>
    )
  })
}
