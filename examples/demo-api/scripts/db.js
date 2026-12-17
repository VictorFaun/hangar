// Scripts de datos de demo-api: `node scripts/db.js sanitize` anonimiza y `node scripts/db.js seed` carga ejemplos.
// Hangar los corre con las credenciales del usuario de migraciones del entorno destino.
'use strict';
const mysql = require('mysql2/promise');

async function main(action) {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    // MySQL 8 (caching_sha2_password) por 127.0.0.1 sin TLS: la conexión no sale del servidor (D-091).
    allowPublicKeyRetrieval: true,
  });
  try {
    if (action === 'sanitize') await db.query("UPDATE notas SET texto = CONCAT('nota anonimizada ', id)");
    else if (action === 'seed') await db.query("INSERT INTO notas (texto) VALUES ('ejemplo 1'), ('ejemplo 2'), ('ejemplo 3')");
    else throw new Error(`acción desconocida: ${action}`);
  } finally {
    await db.end();
  }
}

main(process.argv[2]).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
