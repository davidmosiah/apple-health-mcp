import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const host = '127.0.0.1';
// Pick an ephemeral port on the same interface as the server. A random
// application port can be occupied or rejected by fetch before any request.
const probe = createServer();
probe.listen(0, host);
await once(probe, 'listening');
const { port } = probe.address();
await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));

const child = spawn(process.execPath, ['dist/index.js'], {
  env: {
    ...process.env,
    APPLE_HEALTH_MCP_TRANSPORT: 'http',
    APPLE_HEALTH_MCP_HOST: host,
    APPLE_HEALTH_MCP_PORT: String(port)
  },
  stdio: ['ignore', 'ignore', 'pipe']
});

let bindFailed = false;
let started = false;
let spawnError;
child.on('error', error => { spawnError = error.code ?? 'unknown'; });
child.stderr.setEncoding('utf8');
let tail = '';
child.stderr.on('data', chunk => {
  tail = (tail + chunk).slice(-2048);
  bindFailed ||= tail.includes('EADDRINUSE');
  started ||= tail.includes('HTTP transport listening');
});

try {
  const response = await waitForHealth();
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.name, 'apple-health-mcp-server');
  console.log(JSON.stringify({ ok: true, transport: 'http', port }, null, 2));
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
}

async function waitForHealth() {
  const deadline = Date.now() + 20000;
  let lastResult = 'waiting for server startup';
  while (Date.now() < deadline) {
    if (spawnError || child.exitCode !== null || child.signalCode !== null) {
      const reason = bindFailed ? 'port in use' : (spawnError ?? child.signalCode ?? child.exitCode);
      throw new Error(`HTTP child exited before health check on port ${port} (${reason}).`);
    }
    // Only query the listener after this child reports that it owns the port.
    if (started) {
      try {
        const response = await fetch(`http://${host}:${port}/health`, {
          signal: AbortSignal.timeout(2000),
          redirect: 'error'
        });
        if (response.ok) return response;
        lastResult = `HTTP ${response.status}`;
        await response.body?.cancel();
      } catch (error) {
        lastResult = error.cause?.code ?? error.name;
      }
    }
    await sleep(100);
  }
  throw new Error(`HTTP health check timed out on port ${port} (${lastResult}).`);
}
