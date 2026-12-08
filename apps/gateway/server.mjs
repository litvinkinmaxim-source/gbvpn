/**
 * Gateway for the published image: one port, two processes.
 *
 *   /health, /sub/*, /internal/*, /admin/*, /webhooks/*  -> API   (127.0.0.1:8081)
 *   everything else                                      -> Next  (127.0.0.1:3002)
 *
 * A server app on the platform must listen on $PORT, and the cabinet should be
 * what a visitor sees, so the two processes are started here and proxied.
 * Compose deployments keep them as separate services (see docker-compose.yml).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';

const PORT = Number(process.env.PORT || 8080);
const API_PORT = Number(process.env.API_INTERNAL_PORT || 8081);
const WEB_PORT = Number(process.env.WEB_INTERNAL_PORT || 3002);

const API_ROUTES = [/^\/health\/?$/, /^\/sub\//, /^\/internal\//, /^\/admin\//, /^\/webhooks\//];

const children = [];

function run(name, command, args, env = {}) {
  const child = spawn(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  child.on('exit', (code, signal) => {
    console.error(`[gateway] ${name} exited (code=${code} signal=${signal})`);
    // The API without a database still answers /health, so a crash here is a
    // real problem: bring the whole container down and let the platform restart.
    process.exit(1);
  });
  children.push(child);
  return child;
}

run('api', 'node', ['--import', 'tsx', 'apps/api/src/server.ts'], { PORT: String(API_PORT) });

// pnpm keeps `next` inside apps/web/node_modules; find its bin wherever installed.
const nextBin = [
  'apps/web/node_modules/next/dist/bin/next',
  'node_modules/next/dist/bin/next',
].find((candidate) => existsSync(candidate));
if (!nextBin) {
  console.error('[gateway] next binary not found; run from the repository root after install');
  process.exit(1);
}
run('web', 'node', [nextBin, 'start', 'apps/web', '-p', String(WEB_PORT)]);

function waitForPort(port, timeoutMs = 30_000) {
  const started = Date.now();
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeoutMs) resolve(false);
        else setTimeout(attempt, 300);
      });
    };
    attempt();
  });
}

function proxy(targetPort, req, res) {
  const upstream = http.request(
    {
      host: '127.0.0.1',
      port: targetPort,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, 'x-forwarded-host': req.headers.host ?? '' },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('service is starting');
  });
  req.pipe(upstream);
}

await Promise.all([waitForPort(API_PORT), waitForPort(WEB_PORT)]);

http
  .createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const toApi = API_ROUTES.some((re) => re.test(path));
    proxy(toApi ? API_PORT : WEB_PORT, req, res);
  })
  .listen(PORT, '0.0.0.0', () => {
    console.log(`[gateway] listening on ${PORT}; api ${API_PORT}, web ${WEB_PORT}`);
  });

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
    process.exit(0);
  });
}