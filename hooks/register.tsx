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

// Paletas por estado (las mismas de la ventana): color principal y secundario.
type RGB = [number, number, number]
export const PALETAS: Record<EstadoOrbe, { p: RGB; s: RGB; giro: number }> = {
  reposo: { p: [0, 240, 255], s: [138, 43, 226], giro: 0.07 },
  pensando: { p: [214, 150, 255], s: [90, 200, 255], giro: 0.32 },
  hablando: { p: [0, 255, 136], s: [0, 153, 255], giro: 0.12 },
  listo: { p: [255, 225, 120], s: [0, 240, 255], giro: 0.1 },
  error: { p: [255, 59, 74], s: [122, 0, 16], giro: 0.16 },
}

// Color y energía actuales: se acercan al estado de forma suave en cada cuadro.
const vivo = { p: [0, 240, 255] as RGB, s: [138, 43, 226] as RGB, energia: 0.1, rotY: 0, rotX: 0 }

// Latido de "listo": dos pulsos seguidos cada 1,2 s, como un corazón.
export function latido(): number {
  const f = (Date.now() % 1200) / 1200
  const pulso = (c: number) => Math.exp(-((f - c) ** 2) / 0.0018)
  return 0.25 + 0.75 * Math.max(pulso(0.12), 0.7 * pulso(0.3))
}

export function avanzarAnimacion(est: EstadoOrbe, t: number) {
  const pal = PALETAS[est]
  const k = 0.12
  for (let i = 0; i < 3; i++) {
    vivo.p[i] = (vivo.p[i] ?? 0) + ((pal.p[i] ?? 0) - (vivo.p[i] ?? 0)) * k
    vivo.s[i] = (vivo.s[i] ?? 0) + ((pal.s[i] ?? 0) - (vivo.s[i] ?? 0)) * k
  }
  const objetivo =
    est === 'hablando' ? 0.45 + 0.55 * Math.abs(Math.sin(t * 0.55) * Math.sin(t * 0.19 + 1))
    : est === 'pensando' ? 0.4 : est === 'listo' ? latido() : est === 'error' ? 0.7 : 0.1
  vivo.energia += (objetivo - vivo.energia) * (est === 'listo' ? 0.6 : 0.3)
  vivo.rotY += pal.giro
  vivo.rotX += pal.giro * 0.35
}

const hex = (c: RGB, f = 1) =>
  `#${c.map(v => Math.max(0, Math.min(255, Math.round(v * f))).toString(16).padStart(2, '0')).join('')}`

// Un tramo de texto de un mismo color dentro de una línea del orbe.
export type Tramo = { texto: string; color: string }

// Un cuadro del orbe en braille, coloreado por capas como en la ventana:
// cara trasera tenue, cara delantera brillante, partículas secundarias y anillos orbitales.
export function dibujarOrbe(est: EstadoOrbe, t: number, cols: number, filas: number, glitch = false): Tramo[][] {
  const anchoPx = cols * 2
  const altoPx = filas * 4
  const bits = new Array<number>(cols * filas).fill(0)
  // Capa de cada celda: 0 vacío, 1 atrás, 2 secundaria, 3 adelante, 4 anillo.
  const capa = new Array<number>(cols * filas).fill(0)
  const e = vivo.energia
  const cY = Math.cos(vivo.rotY), sY = Math.sin(vivo.rotY)
  const cX = Math.cos(vivo.rotX), sX = Math.sin(vivo.rotX)
  const radioMax = Math.min(anchoPx / 2, altoPx / 2)
  const radio = radioMax * 0.7
  const marcar = (px: number, py: number, c: number) => {
    if (px < 0 || py < 0 || px >= anchoPx || py >= altoPx) return
    const i = Math.floor(py / 4) * cols + Math.floor(px / 2)
    bits[i] = (bits[i] ?? 0) | (BITS_BRAILLE[py % 4]?.[px % 2] ?? 0)
    if (c > (capa[i] ?? 0)) capa[i] = c
  }
  const respira = 1 + 0.03 * Math.sin(t * 0.15) + e * 0.1
  PARTICULAS.forEach((p, n) => {
    const onda = est === 'hablando' ? Math.sin(p.lat * 6 - t * 0.9) * 0.06 * (0.5 + e) : 0
    const r = respira + onda
    const x1 = p.x * cY - p.z * sY
    const z1 = p.z * cY + p.x * sY
    const y2 = p.y * cX - z1 * sX
    const z2 = z1 * cX + p.y * sX
    const escala = 2.6 / (2.6 + z2)
    const px = Math.round(anchoPx / 2 + x1 * radio * r * escala)
    const py = Math.round(altoPx / 2 + y2 * radio * r * escala)
    marcar(px, py, z2 > 0.2 ? 1 : n % 4 === 0 ? 2 : 3)
  })
  // Anillos orbitales: arcos que giran rápido al pensar y crecen con la energía.
  for (let a = 0; a < 3; a++) {
    const rr = radioMax * (0.86 + a * 0.06 + e * 0.04)
    const ini = t * (est === 'pensando' ? 0.25 : 0.05) * (a % 2 ? -1 : 1) + a * 2.1
    const largo = est === 'pensando' ? Math.PI * 0.7 : Math.PI * (0.25 + e * 0.9)
    const pasos = Math.round(rr * largo * 1.5)
    for (let k = 0; k <= pasos; k++) {
      const ang = ini + (largo * k) / pasos
      marcar(Math.round(anchoPx / 2 + Math.cos(ang) * rr), Math.round(altoPx / 2 + Math.sin(ang) * rr * (0.94 - a * 0.04)), 4)
    }
  }
  // Efecto "glitch" del error: algunas filas se corren de lado y algunas columnas hacia arriba o abajo.
  if (glitch) {
    for (let f = 0; f < filas; f++) {
      if (Math.random() > 0.3) continue
      const d = Math.floor(Math.random() * 7) - 3
      if (d === 0) continue
      const bf = bits.slice(f * cols, (f + 1) * cols)
      const cf = capa.slice(f * cols, (f + 1) * cols)
      for (let c = 0; c < cols; c++) {
        const o = (((c - d) % cols) + cols) % cols
        bits[f * cols + c] = bf[o] ?? 0
        capa[f * cols + c] = cf[o] ?? 0
      }
    }
    for (let k = 0; k < Math.max(2, Math.round(cols / 10)); k++) {
      const c = Math.floor(Math.random() * cols)
      const d = Math.random() < 0.5 ? -1 : 1
      const bc = Array.from({ length: filas }, (_, f) => bits[f * cols + c] ?? 0)
      const cc = Array.from({ length: filas }, (_, f) => capa[f * cols + c] ?? 0)
      for (let f = 0; f < filas; f++) {
        const o = (((f - d) % filas) + filas) % filas
        bits[f * cols + c] = bc[o] ?? 0
        capa[f * cols + c] = cc[o] ?? 0
      }
    }
  }
  const colores = ['', hex(vivo.p, 0.45), hex(vivo.s, 1.1), hex(vivo.p, 0.85 + e * 0.3), hex(vivo.s, 0.9 + e * 0.3)]
  const lineas: Tramo[][] = []
  for (let f = 0; f < filas; f++) {
    const tramos: Tramo[] = []
    for (let c = 0; c < cols; c++) {
      const i = f * cols + c
      const b = bits[i] ?? 0
      const ch = b ? String.fromCharCode(0x2800 + b) : ' '
      const color = b ? (colores[capa[i] ?? 0] ?? '') : ''
      const ultimo = tramos[tramos.length - 1]
      if (ultimo && (ultimo.color === color || ch === ' ')) ultimo.texto += ch
      else tramos.push({ texto: ch, color })
    }
    lineas.push(tramos)
  }
  return lineas
}

// Cumple el algoritmo de Luhn (validación de números de tarjeta).
function cumpleLuhn(digitos: string): boolean {
  let suma = 0
  let doble = false
  for (let i = digitos.length - 1; i >= 0; i--) {
    let d = digitos.charCodeAt(i) - 48
    if (doble) { d *= 2; if (d > 9) d -= 9 }
    suma += d
    doble = !doble
  }
  return suma % 10 === 0
}

// Reemplaza por "clave oculta" lo que parece un secreto, para no leerlo en voz alta.
// Se aplica antes de las demás limpiezas, que podrían romper los patrones (guiones bajos, etc.).
export function ocultarSecretos(texto: string): string {
  const OCULTO = 'clave oculta'
  return texto
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g, OCULTO)
    .replace(/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, OCULTO)
    .replace(/\b(?:gh[pous]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, OCULTO)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, OCULTO)
    .replace(/\bAIza[0-9A-Za-z_-]{35}/g, OCULTO)
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, OCULTO)
    .replace(/\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g, OCULTO)
    // Asignaciones: se conserva el nombre y se oculta el valor (API_KEY=abc, "password": "x", token: x).
    .replace(
      // La palabra clave va sola o unida por _ . - (o pegada a api, access, auth...), para no tomar "monkey".
      /(?<![\w.-])(["']?(?:[\w.-]*[_.-]|api|access|auth|private|client|bearer)?(?:key|token|secret|passw(?:or)?d|pwd|contraseña)(?:[_.-][\w.-]*)?["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;"'}]+)/gi,
      (_t, nombre: string) => `${nombre}${OCULTO}`,
    )
    // Tarjetas: 13 a 19 dígitos (con espacios o guiones) que pasen Luhn.
    .replace(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, m => {
      const d = m.replace(/[ -]/g, '')
      return d.length >= 13 && d.length <= 19 && cumpleLuhn(d) ? OCULTO : m
    })
    // Cadenas largas aleatorias: 32+ caracteres hex, o base64 con letras y números mezclados.
    .replace(/[A-Za-z0-9+_-]{32,}={0,2}/g, m => {
      const hex = /^[0-9a-fA-F]+$/.test(m)
      const mezcla = /\d/.test(m) && /[a-z]/.test(m) && /[A-Z]/.test(m)
      return hex || mezcla ? OCULTO : m
    })
}

// Prepara el texto para que Piper (voz es_MX, espeak) lo diga natural: rutas, comandos,
// hashes, versiones, identificadores y símbolos se convierten en palabras o se descartan.
// Se aplica por línea, ANTES de quitar las marcas de formato (el código en línea y los _ importan).
export function normalizarParaVoz(texto: string): string {
  const antes = (s: string, i: number, re: RegExp) => re.test(s.slice(0, i))
  const limpiaNombre = (n: string) => n.replace(/^\.+/, '').replace(/[-_.]+/g, ' ').trim()
  const ES_ARCHIVO = /^(.+)\.([A-Za-z][A-Za-z0-9]{0,5})$/
  // Convierte una ruta en "el archivo X" / "la carpeta X" (o solo el nombre si ya lo dice antes).
  const leerRuta = (ruta: string, i: number, s: string, valida: boolean): string => {
    const cola = /[.-]+$/.exec(ruta)?.[0] ?? ''
    const r = cola ? ruta.slice(0, -cola.length) : ruta
    if (!valida || !r) return ruta
    const ultimo = r.split(/[\\/]/).filter(Boolean).pop() ?? ''
    const arch = ES_ARCHIVO.exec(ultimo)
    const nombre = limpiaNombre(arch ? arch[1] ?? ultimo : ultimo)
    if (!nombre) return ruta
    const ya = antes(s, i, /(?:archivo|carpeta|directorio)\s*$/i)
    const prefijo = ya ? '' : arch ? 'el archivo ' : 'la carpeta '
    return `${prefijo}${nombre}${cola.startsWith('.') ? '.' : ''}`
  }
  const unidad = (n: string, u: string): string => {
    const uno = n === '1'
    const t: Record<string, [string, string]> = {
      MB: ['mega', 'megas'], GB: ['giga', 'gigas'], KB: ['kilobyte', 'kilobytes'], kB: ['kilobyte', 'kilobytes'],
      ms: ['milisegundo', 'milisegundos'], s: ['segundo', 'segundos'],
      fps: ['cuadro por segundo', 'cuadros por segundo'], FPS: ['cuadro por segundo', 'cuadros por segundo'],
    }
    return `${n} ${t[u]?.[uno ? 0 : 1] ?? u}`
  }
  return texto
    .replace(/[*`]/g, '')
    // Rutas con letra de unidad (C:/whisper, C:\Users\x).
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][\w.\\/-]*/g, (m, i: number, s: string) => leerRuta(m, i, s, true))
    // Rutas relativas/absolutas: solo si lo parecen (extensión, 3+ tramos o inicio ./ ~/ /).
    .replace(/(?<![\w.:\\/~-])(?:~[\\/]|\.{1,2}[\\/]|[\\/])?[\w.-]+(?:[\\/][\w.-]+)+/g, (m, i: number, s: string) => {
      const pref = /^(?:~[\\/]|\.{1,2}[\\/]|[\\/])/.test(m)
      const segs = m.replace(/^(?:~[\\/]|\.{1,2}[\\/]|[\\/])/, '').replace(/[.-]+$/, '').split(/[\\/]/)
      const valida =
        !/[^\x00-\x7f]/.test(m) &&
        /[A-Za-z]/.test(segs[segs.length - 1] ?? '') &&
        (pref || segs.length >= 3 || segs.some(g => ES_ARCHIVO.test(g)))
      return leerRuta(m, i, s, valida)
    })
    // Nombres de archivo sueltos con extensión conocida (register.tsx).
    .replace(/(?<![\w.-])[\w-]+\.(?:tsx?|mts|json|md|py|html|css|txt|pdf|docx|xlsx|pptx|exe|bat|ps1|ya?ml)(?![\w-])/g,
      (m, i: number, s: string) => leerRuta(m, i, s, true))
    // Comandos con barra (/orbe-ventana): "el comando orbe ventana".
    .replace(/(?<![\w.:\\/~-])\/([A-Za-z][\w-]*)(?![\w\\/])/g, (_m, nombre: string, i: number, s: string) =>
      `${antes(s, i, /(?:comando|ventana)\s*$/i) ? '' : 'el comando '}${nombre.replace(/[-_]+/g, ' ')}`)
    // Query sobrante (?modo=2d) -> "modo 2D".
    .replace(/\?([A-Za-z][\w-]*)=([\w.-]+)/g, (_m, k: string, v: string) =>
      ` ${k.replace(/[-_]/g, ' ')} ${/^\d+[a-z]$/i.test(v) ? v.toUpperCase() : v}`)
    // Hashes (7-40 hex con letra y dígito): se quitan junto con "commit"; limpia paréntesis y comas vacíos.
    .replace(/(?:\b(?:commit|hash|sha)\s+)?\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi, '')
    .replace(/\(\s*,\s*/g, '(')
    .replace(/,\s*\)/g, ')')
    .replace(/\(\s*\)/g, '')
    // Versiones: v0.4.0 / 0.4.0 -> "versión 0 punto 4 punto 0" (sin tocar 24.000.000 ni fechas).
    .replace(/(?<![\w.,])(v)?(\d+(?:\.\d+)+)(?![\w]|[.,]\d)/gi, (m, v: string | undefined, num: string, i: number, s: string) => {
      const p = num.split('.')
      if (!v && (p.length !== 3 || p.slice(1).every(x => x.length === 3) || p[2]?.length === 4)) return m
      return `${antes(s, i, /versi[oó]n\s*$/i) ? '' : 'versión '}${p.join(' punto ')}`
    })
    // Símbolos.
    .replace(/\s*(?:→|->|=>|⇒)\s*/g, ' y pasa a ')
    .replace(/(\d)\s*[–—]\s*(?=\d)/g, '$1 a ')
    .replace(/\s*[—–·•|]\s*/g, ', ')
    .replace(/[~≈]\s?(?=\d)/g, 'unos ')
    .replace(/(\d)\s?(MB|GB|KB)\/s\b/g, (_m, n: string, u: string) => `${unidad(n, u)} por segundo`)
    .replace(/(\d{2,})\s?[x×]\s?(?=\d{2,})/g, '$1 por ')
    .replace(/(?<![\w])[x×]\s?(?!86\b|64\b|32\b)(\d+(?:[.,]\d+)?)(?![\w])/g, 'por $1')
    .replace(/(\d[\d.,]*)\s?%/g, '$1 por ciento')
    .replace(/(\d[\d.,]*)\s?(MB|GB|KB|kB|ms|fps|FPS|s)(?![\w/])/g, (_m, n: string, u: string) => unidad(n, u))
    .replace(/(\d)\s*\+\s*(?=\d)/g, '$1 más ')
    .replace(/(?<![<>=!])=(?![=>])/g, ' igual a ')
    .replace(/&/g, ' y ')
    .replace(/@/g, ' arroba ')
    .replace(/([\p{L}])\((s|es)\)/gu, '$1$2')
    .replace(/\s*[(]\s*/g, ', ')
    .replace(/\s*[)]/g, ',')
    .replace(/[“”«»„"‘’]/g, '')
    .replace(/(?<![\p{L}\d])'|'(?![\p{L}\d])/gu, '')
    // Identificadores camelCase y snake_case -> palabras.
    .replace(/\b[A-Za-z][A-Za-z0-9_]*\b/g, tok => {
      const camel = /^[a-z]/.test(tok) && /[a-z0-9][A-Z]/.test(tok)
      if (!tok.includes('_') && !camel) return tok
      return tok
        .replace(/(?<=[a-z0-9])(?=[A-Z])/g, '_')
        .split('_')
        .filter(Boolean)
        .map(w => (/^[A-Z][a-z0-9]+$/.test(w) ? w.toLowerCase() : w))
        .join(' ')
    })
    .replace(/\by\/o\b/gi, 'y o')
    .replace(/\b([A-Z]{2,})\/([A-Z]{2,})\b/g, '$1 $2')
    .replace(/(\p{L})\/(?=\p{L})/gu, '$1 o ')
    .replace(/_/g, ' ')
    // Cierre: espacios, comas dobles, espacio antes de puntuación.
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*,){2,}/g, ',')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*([.!?;:])/g, '$1')
    .replace(/^[\s,]+/, '')
    .trim()
}

// Lo que se lee en voz alta: la respuesta completa, sin código, tablas, enlaces,
// emojis ni marcas de formato (idea tomada de toSpeakableText de OpenUltron).
export function textoParaLeer(respuesta: string): string {
  const texto = ocultarSecretos(respuesta)
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter(l => !/^\s*\|/.test(l) && !/^\s*[-=]{3,}\s*$/.test(l))
    .map(l => {
      const limpia = normalizarParaVoz(l
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/https?:\/\/\S+/g, ''))
        .replace(/[*`>~]/g, '')
        .replace(/_/g, ' ')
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
// El destello de "listo" dura 3,5 s y luego vuelve a reposo.
let listoHasta = 0
let vozPiper = 0
// Estado "de fondo": el que se mostraría si no hubiera un error en curso.
let fondo: EstadoOrbe = 'reposo'
let fondoAudio: { wav: string; inicio: number } | undefined
// El error tapa todo durante 1,8 s; los primeros 300 ms llevan efecto glitch.
const DURACION_ERROR = 1800
const DURACION_GLITCH = 300
let errorInicio = 0
let errorHasta = 0
// Verdadero entre turn.start y turn.complete del hilo principal.
let turnoEnCurso = false
// Resultados de herramientas con error que ya se marcaron (por tool_use_id).
const erroresVistos = new Set<string>()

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
    // Si la ventana pidió callar (parar.txt), no se reproducen las frases siguientes.
    if (await $.fs.exists(archivoParar()).catch(() => false)) { control.abort(); return true }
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

// Escribe el estado visible en el panel y en la ventana (estado.json lo lee el servidor local).
async function publicarEstado($: EngineInterface, est: EstadoOrbe, audio?: { wav: string; inicio: number }) {
  await update($, estado, () => est)
  try {
    await $.fs.write(`${DIR_VENTANA}/estado.json`, JSON.stringify({ estado: est, t: Date.now(), ...audio }))
  } catch {
    // Sin ventana abierta o sin permiso de escritura: el panel sigue funcionando.
  }
}

// Cambia el estado en el panel y en la ventana. `audio` le dice a la ventana qué WAV
// está sonando y desde cuándo, para que el orbe lata con la voz real (la ventana lo
// analiza, no lo reproduce). Mientras dure un error, los demás estados solo se guardan
// como estado de fondo y se muestran cuando el error vence.
async function ponerEstado($: EngineInterface, est: EstadoOrbe, audio?: { wav: string; inicio: number }) {
  if (est === 'error') {
    errorInicio = Date.now()
    errorHasta = errorInicio + DURACION_ERROR
    await publicarEstado($, 'error')
    return
  }
  fondo = est
  fondoAudio = audio
  if (est === 'listo') listoHasta = Date.now() + 3500
  if (errorHasta > Date.now()) return
  await publicarEstado($, est, audio)
}

// Al vencer el error vuelve el estado que corresponde: hablando si la voz sigue,
// pensando si el turno sigue en curso, y si no, reposo (o listo si aún dura su destello).
async function terminarError($: EngineInterface) {
  errorHasta = 0
  const ahora = Date.now()
  if (fondo === 'hablando' && hablandoHasta > ahora) return publicarEstado($, 'hablando', fondoAudio)
  if (turnoEnCurso) {
    fondo = 'pensando'
    return publicarEstado($, 'pensando')
  }
  if (fondo === 'listo' && listoHasta > ahora) return publicarEstado($, 'listo')
  fondo = 'reposo'
  return publicarEstado($, 'reposo')
}

// Busca en los últimos mensajes resultados de herramientas con error aún no marcados.
async function revisarErrores($: EngineInterface) {
  try {
    const mensajes = await $.session.messages({ last: 2 })
    if ('deny' in mensajes) return
    let nuevo = false
    for (const m of mensajes) {
      for (const r of m.toolResults ?? []) {
        if (r.isError && !erroresVistos.has(r.tool_use_id)) {
          erroresVistos.add(r.tool_use_id)
          nuevo = true
        }
      }
    }
    if (erroresVistos.size > 500) erroresVistos.clear()
    if (nuevo) await ponerEstado($, 'error')
  } catch {
    // Sin acceso al historial: no se marca el error.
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
  let fallo = false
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
        // Sin voz disponible: se avisa con el estado de error (si no fue una parada).
        fallo = !control.signal.aborted
      }
    }
  } finally {
    if (detener === control) {
      hablandoHasta = 0
      await ponerEstado($, control.signal.aborted ? 'reposo' : 'listo')
      if (fallo) await ponerEstado($, 'error')
    }
  }
}

// Abre el orbe flotante (ventana transparente, siempre encima y arrastrable).
// Corre aparte con PowerShell; si ya está abierto, la ventana nueva se cierra sola.
async function abrirFlotante($: EngineInterface) {
  await $.process.run(
    [
      'powershell',
      '-NoProfile',
      '-Command',
      "Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile','-WindowStyle','Hidden','-Command','$c=[IO.File]::ReadAllText($env:ORBE_CS); Add-Type -TypeDefinition $c -ReferencedAssemblies System.Windows.Forms,System.Drawing; [OrbeFlotante]::Correr($env:ORBE_DIR)'",
    ],
    { env: { ORBE_CS: `${DIR_VENTANA}/OrbeFlotante.cs`, ORBE_DIR: DIR_VENTANA }, timeoutMs: 20000 },
  )
}

// Regla que el orbe suma al prompt de sistema mientras está cargado.
const REGLA_ACLARAR =
  'Regla del orbe de voz: el usuario suele dictar por voz y el dictado puede cambiar palabras. Si no entiendes con claridad lo que pidió, o una palabra parece mal transcrita, no supongas: pregúntale de nuevo, en corto, qué quiso decir. Si sí lo entendiste pero la acción es importante, difícil de deshacer o admite más de una lectura, repítele en una frase lo que entendiste y pide que lo confirme antes de actuar. Para tareas simples y claras, actúa sin pedir confirmación.'

export const register: Register = on => {
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!('sections' in r)) return r
    return { ...r, sections: [...r.sections, { id: 'orbe-voz:aclarar', scope: 'session', text: REGLA_ACLARAR }] }
  })

  on('session.start', async ($, e, next) => {
    DIR_VENTANA = `${$.plugin.root.replace(/\\/g, '/')}/ventana`
    // Tras una recarga del mod una lectura pudo quedar cortada: se parte en reposo.
    turnoEnCurso = false
    errorHasta = 0
    await ponerEstado($, 'reposo')
    void abrirFlotante($).catch(() => undefined)
    await $.command.register({ name: 'orbe', description: 'Abre el panel con la esfera de voz' })
    await $.command.register({ name: 'orbe-flotante', description: 'Abre el orbe flotante transparente (arrástralo; clic derecho para tamaño o cerrar)' })
    await $.command.register({ name: 'orbe-ventana', description: 'Abre el orbe grande en una ventana del navegador (reacciona a tu voz)' })
    await $.command.register({ name: 'voz', description: 'Activa o desactiva la lectura en voz alta de las respuestas' })
    await $.command.register({ name: 'voz-modelo', description: 'Cambia a la siguiente voz de Piper instalada en C:/piper/voces' })
    await $.command.register({ name: 'repetir', description: 'Vuelve a leer en voz alta la última respuesta' })
    // El panel de la consola ya no se abre solo: es opcional (/orbe).
    // ~25 cuadros por segundo en la terminal (la ventana del navegador va a 60).
    $.clock.every(40, async () => {
      const n = await update($, cuadro, v => (v + 1) % 100000)
      avanzarAnimacion(await read($, estado), n)
      const ahora = Date.now()
      if (errorHasta && ahora > errorHasta) await terminarError($)
      if (fondo === 'hablando' && hablandoHasta && ahora > hablandoHasta) {
        hablandoHasta = 0
        await ponerEstado($, 'reposo')
      }
      if (listoHasta && ahora > listoHasta) {
        listoHasta = 0
        if (fondo === 'listo') await ponerEstado($, 'reposo')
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

  on('command.run', { command: 'orbe-flotante' }, async $ => {
    await ponerEstado($, await read($, estado))
    await abrirFlotante($)
    return { text: 'Orbe flotante abierto. Arrástralo donde quieras; clic derecho para cambiar el tamaño o cerrarlo.' }
  })

  // Al cerrar Claude Code, el orbe flotante se cierra solo.
  on('session.end', async ($, e, next) => {
    try {
      await $.fs.write(`${DIR_VENTANA}/estado.json`, JSON.stringify({ estado: 'apagado', t: Date.now() }))
    } catch {
      // Sin carpeta: no hay orbe que cerrar.
    }
    return next(e)
  })

  on('command.run', { command: 'orbe' }, async $ => {
    await $.ui.open({ id: PANEL, title: 'Orbe' })
    return { text: 'Orbe abierto.' }
  })

  on('command.run', { command: 'orbe-ventana' }, async $ => {
    // El servidor corre aparte (Start-Process), así sigue vivo aunque el mod se recargue.
    // Si ya responde, no se lanza otro.
    await $.process.run(
      [
        'powershell',
        '-NoProfile',
        '-Command',
        "try { Invoke-WebRequest ('http://127.0.0.1:' + $env:ORBE_PUERTO + '/estado') -UseBasicParsing -TimeoutSec 2 | Out-Null } catch { Start-Process node -ArgumentList ('\"' + $env:ORBE_SERVIDOR + '\"') -WindowStyle Hidden; Start-Sleep -Milliseconds 900 }",
      ],
      { env: { ORBE_PUERTO: String(PUERTO), ORBE_SERVIDOR: `${DIR_VENTANA}/servidor.mjs` }, timeoutMs: 20000 },
    )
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
      turnoEnCurso = true
      await pararVoz($)
      await ponerEstado($, 'pensando')
    }
    return next(e)
  })

  // Cada paso del modelo con index > 0 viene después de resultados de herramientas:
  // se revisan en segundo plano (sin esperar) por si alguna falló.
  on('turn.step', async function* ($, e, next) {
    if (!e.agentId && e.index > 0) void revisarErrores($)
    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const resultado = await next(e)
    if (e.agentId) return resultado
    turnoEnCurso = false
    if (e.reason === 'error') {
      await ponerEstado($, 'reposo')
      await ponerEstado($, 'error')
      return resultado
    }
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
    // Tamaño según el espacio del panel: hasta 60 columnas y 24 filas.
    const cols = Math.max(20, Math.min(60, (e.viewport?.columns ?? 44) - 4))
    const filas = Math.max(9, Math.min(24, Math.round(cols * 0.42), (e.viewport?.rows ?? 26) - 5))
    const color = hex(vivo.p, 1)
    const etiqueta = est === 'error' ? ' ERROR ' : est === 'pensando' ? ' PENSANDO ' : est === 'hablando' ? ' HABLANDO ' : est === 'listo' ? ' LISTO ' : ' EN REPOSO '
    return (
      <Box flexDirection="column" alignItems="center">
        {dibujarOrbe(est, t, cols, filas, est === 'error' && Date.now() - errorInicio < DURACION_GLITCH).map(tramos => (
          <Text>
            {tramos.map(tr => (tr.color ? <Text color={tr.color}>{tr.texto}</Text> : tr.texto))}
          </Text>
        ))}
        <Text bold color="#0b0d14" backgroundColor={color}>{etiqueta}</Text>
        <Text dimColor>{voz ? `Voz: ${vocesPiper[vozPiper]?.replace(/\.onnx$/, '') ?? vozEspanol ?? 'predeterminada'} · /voz · /repetir · /orbe-flotante` : 'Voz desactivada · /voz para activarla'}</Text>
      </Box>
    )
  })
}
