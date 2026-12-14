// /health responde 500 siempre: Hangar debe volver solo a la release anterior.
'use strict';
const http = require('node:http');
http
  .createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 500 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: req.url !== '/health', version: 'fallida' }));
  })
  .listen(Number(process.env.PORT || 3000), '127.0.0.1');
