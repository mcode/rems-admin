const { request } = require('node:http');
const { request: requestHttps } = require('node:https');

function probe(port, secure = false) {
  return new Promise((resolve, reject) => {
    const send = secure ? requestHttps : request;
    const probeRequest = send({
      hostname: '127.0.0.1',
      port,
      path: '/',
      method: 'GET'
    }, response => {
      response.resume();
      if (response.statusCode >= 200 && response.statusCode < 300) {
        resolve();
      } else {
        reject(new Error(`HTTP ${response.statusCode} on port ${port}`));
      }
    });
    probeRequest.setTimeout(3000, () => probeRequest.destroy(new Error(`Port ${port} timed out`)));
    probeRequest.on('error', reject);
    probeRequest.end();
  });
}

Promise.all([
  probe(process.env.PORT, process.env.USE_HTTPS === 'true'),
  probe(process.env.FRONTEND_PORT)
]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
