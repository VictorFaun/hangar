// API de ejemplo para probar Hangar. Lee todo de process.env (lo entrega PM2).
'use strict';
const http = require('node:http');

let pool;
function db() {
  if (!process.env.DB_NAME) return undefined;
  pool ??= require('mysql2/promise').createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    connectionLimit: 2,
    // MySQL 8 (caching_sha2_password) por 127.0.0.1 sin TLS: la conexión no sale del servidor (D-091).
    allowPublicKeyRetrieval: true,
  });
  return pool;
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/health') {
      const p = db();
      if (p) await p.query('SELECT 1');
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/archivos' && req.method === 'POST') {
      let size = 0;
      for await (const chunk of req) size += chunk.length;
      return json(res, 200, { recibido: size });
    }
    if (url.pathname === '/' || url.pathname === '/api') {
      const p = db();
      const [rows] = p ? await p.query('SELECT COUNT(*) AS n FROM notas').catch(() => [[{ n: null }]]) : [[{ n: null }]];
      return json(res, 200, { app: 'demo-api', entorno: process.env.APP_ENV, version: process.env.DEMO_VERSION || '1', notas: rows[0].n });
    }
    json(res, 404, { error: 'no existe' });
  } catch (err) {
    json(res, 500, { error: err.message });
  }
});

server.listen(Number(process.env.PORT || 3000), '127.0.0.1');
