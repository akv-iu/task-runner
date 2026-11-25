// Reuse the worktree's Vite configuration with this task's ports, without changing tracked files.
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { ports } = require('./ports');

function frontendOptions(root, env = process.env) {
  const { frontend, backend } = ports(env);
  const api = `http://localhost:${frontend}/api`;
  const proxy = {
    target: `http://localhost:${backend}`, changeOrigin: true, secure: false, ws: true,
    // Local evidence ports are outside the backend's production CORS allowlist.
    configure(server) {
      const stripOrigin = request => request.removeHeader('origin');
      server.on('proxyReq', stripOrigin);
      server.on('proxyReqWs', stripOrigin);
    },
  };
  return {
    root,
    server: { host: '127.0.0.1', port: frontend, strictPort: true,
      proxy: {
        '/api': { ...proxy, rewrite: requestPath => requestPath }, // Override the app's prefix-stripping rewrite.
        '/timer-service': { ...proxy },
        '/messaging-service': { ...proxy },
      } },
    define: { 'process.env.REACT_APP_API_URL': JSON.stringify(api),
      'process.env.REACT_APP_APIENDPOINT': JSON.stringify(api) },
  };
}

async function start() {
  const index = process.argv.indexOf('--frontend');
  if (index < 0 || !process.argv[index + 1]) throw new Error('usage: node evidence/frontend.js --frontend <worktree>');
  const root = path.resolve(process.argv[index + 1]);
  process.chdir(root);
  const requireFromWorktree = createRequire(path.join(root, 'package.json'));
  const { createServer } = await import(pathToFileURL(requireFromWorktree.resolve('vite')).href);
  const server = await createServer(frontendOptions(root));
  await server.listen();
  server.printUrls();
}
if (require.main === module) start().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { frontendOptions };
