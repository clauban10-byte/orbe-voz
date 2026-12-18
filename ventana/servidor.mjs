// Servidor local mínimo del orbe: sirve la página y el estado que escribe el mod.
// Solo escucha en 127.0.0.1 (no se ve desde la red).
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = dirname(fileURLToPath(import.meta.url));
const PUERTO = Number(process.env.ORBE_PUERTO) || 47321;

createServer(async (req, res) => {
  try {
    // Se ignora la query (?modo=2d la lee la página, no el servidor).
    const ruta = (req.url ?? '').split('?')[0];
    if (ruta === '/' || ruta === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(await readFile(join(dir, 'orbe.html')));
      return;
    }
    // Interrupción por voz: la página pide callar al mod. Solo se acepta desde esta misma
    // página (Origin exacto), para que otra web no pueda callar el orbe.
    if (ruta === '/parar') {
      const origen = req.headers.origin;
      if (req.method !== 'POST' || (origen !== `http://127.0.0.1:${PUERTO}` && origen !== `http://localhost:${PUERTO}`)) {
        res.writeHead(403); res.end();
        return;
      }
      await writeFile(join(dir, 'parar.txt'), '1');
      res.writeHead(204); res.end();
      return;
    }
    if (req.url?.startsWith('/estado')) {
      let cuerpo = '{"estado":"reposo"}';
      try { cuerpo = await readFile(join(dir, 'estado.json'), 'utf8'); } catch {}
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(cuerpo || '{"estado":"reposo"}');
      return;
    }
    const m = /^\/audio\/(respuesta-[01]\.wav)$/.exec(req.url ?? '');
    if (m) {
      res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' });
      res.end(await readFile(join(dir, m[1])));
      return;
    }
    res.writeHead(404); res.end();
  } catch { res.writeHead(500); res.end(); }
}).listen(PUERTO, '127.0.0.1');
