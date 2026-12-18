# Orbe de voz para Claude Code

Un mod de Claude Code que muestra una esfera de partículas animada junto al chat y flotando sobre el escritorio, y lee en voz alta cada respuesta de Claude, con una voz neuronal en español que funciona sin internet.

- **Reposo:** gira lento y respira.
- **Pensando:** gira rápido y late.
- **Hablando:** ondula y, en la ventana grande, late con el volumen real de la voz.
- **Listo:** un destello breve al terminar.

La lectura empieza frase por frase, así que la voz arranca casi al instante. Si escribes o dictas mientras habla, se calla.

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

- `/orbe`: abre el panel con la esfera.
- `/orbe-flotante`: abre el orbe flotante, con fondo transparente y siempre encima. Se abre solo al iniciar Claude Code y se cierra al salir. Arrástralo con el mouse; con clic derecho cambias el tamaño o lo cierras.
- `/orbe-ventana`: abre la esfera grande en el navegador (60 cuadros por segundo; con el micrófono activado, reacciona a tu voz). Solo escucha en `127.0.0.1`.
- `/voz`: activa o silencia la lectura.
- `/voz-modelo`: pasa a la siguiente voz de Piper instalada.
- `/repetir`: vuelve a leer la última respuesta.

Para hablarle a Claude, usa el dictado propio de Claude Code (`/voice`).

## Licencia

MIT.
