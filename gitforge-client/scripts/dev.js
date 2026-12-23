// `npm run dev`: starts Next.js on the first free port from 3000 and points
// Electron (and, through it, the sidecar) at that address.
const net = require('net');
const path = require('path');
const concurrently = require('concurrently');

const isFree = port => new Promise((resolve) => {
  const server = net.createServer()
    .once('error', () => resolve(false))
    .once('listening', () => server.close(() => resolve(true)));
  server.listen(port);
});

(async () => {
  let port = 3000;
  while (port < 3100 && !(await isFree(port))) port++;
  const url = `http://localhost:${port}`;
  console.log(`GitForge dev server: ${url}`);

  concurrently(
    [
      { command: `next dev -p ${port}`, name: 'next' },
      { command: `wait-on ${url} && electron .`, name: 'electron', env: { GITFORGE_DEV_URL: url } },
    ],
    { cwd: path.join(__dirname, '..'), killOthersOn: ['success', 'failure'] },
  ).result.catch(() => process.exit(1));
})();
