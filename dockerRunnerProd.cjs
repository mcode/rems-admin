const { isIP } = require('node:net');
const { extname, join } = require('node:path');

async function check(port) {
  const url = `http://localhost:${port}/`;
  const response = await fetch(url, { method: 'HEAD' });
  if (!response.ok) {
    throw new Error(`${url} returned HTTP ${response.status}`);
  }
}

function allowedHostname(name = '') {
  const hostname = name.replace(/^\[|\]$/g, '').toLowerCase();
  const domains = ['localhost', 'mitre.org', 'elb.us-east-1.amazonaws.com'];
  return Boolean(isIP(hostname)) || domains.some(domain => hostname === domain || hostname.endsWith('.' + domain));
}

async function start() {
  const express = require('express');
  const config = require('./src/config').default;
  const startBackend = require('./src/main').default;
  for (const profile of Object.values(config.fhirServerConfig.profiles)) {
    profile.service = profile.service.replace(/\.ts$/, '.js');
  }
  await startBackend();

  const ui = express();
  const assets = join(__dirname, 'frontend', 'dist');
  ui.use((request, response, next) => {
    if (allowedHostname(request.hostname)) {
      return next();
    }
    response.sendStatus(403);
  });
  ui.get('/runtime-config.js', (_request, response) => {
    const settings = {
      RESOURCE_SERVER: config.fhirServerConfig.auth.resourceServer,
      VITE_AUTH: process.env.VITE_AUTH,
      VITE_CLIENT: process.env.VITE_CLIENT,
      VITE_REALM: process.env.VITE_REALM
    };
    response.set('Cache-Control', 'no-store');
    response.type('application/javascript').send(`globalThis.REMS_ADMIN_CONFIG = ${JSON.stringify(settings)};\n`);
  });
  ui.use(express.static(assets));
  ui.get('*', (request, response, next) => {
    if (extname(request.path) || !request.accepts('html')) {
      return next();
    }
    response.sendFile(join(assets, 'index.html'));
  });
  ui.listen(Number(process.env.FRONTEND_PORT));
}

const command = process.argv[2];
const run = command === 'healthcheck'
  ? Promise.all([check(process.env.PORT), check(process.env.FRONTEND_PORT)])
  : start();
run.catch(error => {
  console.error(error);
  process.exit(1);
});
