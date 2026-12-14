// Lee assets/config.json (lo escribe Hangar en cada deploy) y llama a la API del mismo entorno.
(async () => {
  const estado = document.getElementById('estado');
  try {
    const config = await (await fetch('assets/config.json', { cache: 'no-store' })).json();
    const api = await (await fetch(config.apiUrl)).json();
    estado.textContent = `API ${config.apiUrl}: entorno ${api.entorno}, versión ${api.version}`;
  } catch (err) {
    estado.textContent = `Error: ${err.message}`;
  }
})();
