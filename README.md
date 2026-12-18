# Orbe de voz para Claude Code

Un mod de Claude Code que muestra una esfera de partículas animada junto al chat y flotando sobre el escritorio, y lee en voz alta cada respuesta de Claude, con una voz neuronal en español que funciona sin internet.

- **Reposo:** gira lento y respira.
- **Pensando:** gira rápido y late.
- **Hablando:** ondula y, en la ventana grande, late con el volumen real de la voz.
- **Listo:** un destello breve al terminar.
- **Error:** rojo, con un efecto de "glitch" al inicio; dura 1,8 s y luego vuelve al estado que corresponda. Se activa cuando falla una herramienta, un turno o la voz (no corta la lectura en curso).

La lectura empieza frase por frase, así que la voz arranca casi al instante. Si escribes o dictas mientras habla, se calla.

**Claves ocultas:** antes de leer en voz alta, el orbe reemplaza por "clave oculta" lo que parece un secreto: bloques PEM, claves `sk-`, `ghp_`, `AKIA`, `AIza`, `xox`, JWT, valores de `API_KEY=`, `password:`, `token:` y similares (se conserva el nombre), números de tarjeta (validados con Luhn) y cadenas largas aleatorias. Las rutas y los RUT no se tocan.

**Interrupción por voz:** si hablas mientras el orbe lee, se calla ("Te escuché: me callo"). Requiere abrir `/orbe-ventana` y activar el micrófono; la ventana detecta tu voz de forma sostenida (~450 ms) sobre el ruido ambiente y avisa al mod por una petición local `POST /parar`, aceptada solo desde esa misma página. Con parlantes la voz de Piper se cuela al micrófono, por eso el umbral es más alto mientras habla: habla con claridad o usa audífonos para mayor fiabilidad.

## Requisitos

- Windows 10 u 11 (usa PowerShell para reproducir el audio).
- Node.js, para la ventana grande del orbe.
- [Piper](https://github.com/rhasspy/piper) en `C:\piper`, con al menos una voz en `C:\piper\voces` (los archivos `.onnx` y `.onnx.json`, por ejemplo `es_MX-claude-high` desde `rhasspy/piper-voices` en Hugging Face). Sin Piper, usa la voz de Windows.

## Instalación

En Claude Code, en la terminal:

```
/plugin install orbe-voz --marketplace clauban10-byte/orbe-voz
```

Responde `y` para agregar el marketplace y elige el alcance de usuario. Desde una consola:

```
claude plugin install orbe-voz --marketplace clauban10-byte/orbe-voz
```

## Comandos

- `/orbe`: abre el panel con la esfera en la consola (opcional: ya no se abre solo).
- `/orbe-flotante`: abre el orbe flotante, con fondo transparente y siempre encima. Es lo único que se abre solo al iniciar Claude Code y se cierra al salir. Arrástralo con el mouse; con clic derecho cambias el tamaño o lo cierras.
- `/orbe-ventana`: abre la esfera grande en el navegador (60 cuadros por segundo, con una esfera WebGL2 de unas 24.000 partículas; si el navegador no soporta WebGL2 o se pierde el contexto, usa automáticamente el canvas 2D, y con `?modo=2d` en la dirección puedes forzarlo; con el micrófono activado, reacciona a tu voz). Solo escucha en `127.0.0.1`.
- `/voz`: activa o silencia la lectura.
- `/voz-modelo`: pasa a la siguiente voz de Piper instalada.
- `/repetir`: vuelve a leer la última respuesta.

Mientras el mod está cargado, el orbe agrega una regla al prompt de sistema de Claude: si no entiende con claridad lo que dictaste, te pregunta en vez de suponer, y si la acción es importante o ambigua, te repite lo que entendió y pide confirmación antes de actuar. En tareas simples y claras actúa sin preguntar.

Para hablarle a Claude, usa el dictado propio de Claude Code (`/voice`).

## Licencia

MIT.
