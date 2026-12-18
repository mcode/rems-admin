const express = require('express');
const path = require('node:path');
const config = require('../../src/config.js').default;
const startBackend = require('../../src/main.js').default;

const frontend = express();
const frontendPort = Number(process.env.FRONTEND_PORT);
const frontendPath = path.resolve(__dirname, '../../frontend/dist');
const browserConfig = {
  RESOURCE_SERVER: config.fhirServerConfig.auth.resourceServer.replace(/\/?$/, '/'),
  VITE_AUTH: process.env.VITE_AUTH?.replace(/\/$/, ''),
  VITE_CLIENT: process.env.VITE_CLIENT,
  VITE_REALM: process.env.VITE_REALM
};

frontend.get('/runtime-config.js', (_request, response) => {
  response.set('Cache-Control', 'no-store');
  response.type('application/javascript');
  response.send('globalThis.REMS_ADMIN_CONFIG = ' + JSON.stringify(browserConfig) + ';\n');
});
frontend.use(express.static(frontendPath));

// The FHIR server loads these paths dynamically. The runtime contains compiled JavaScript.
for (const profile of Object.values(config.fhirServerConfig.profiles)) {
  profile.service = profile.service.replace(/\.ts$/, '.js');
}

async function start() {
  await startBackend();
  frontend.listen(frontendPort, '0.0.0.0', () => {
    console.log(`REMS Admin UI listening on port ${frontendPort}`);
  });
}

start().catch(error => {
  console.error(error);
  process.exit(1);
});
