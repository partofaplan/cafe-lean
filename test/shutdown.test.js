// The real entry point, run as a child process: state must be on disk when a container is stopped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const net = require('net');

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function waitForHealth(url) {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${url}/healthz`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('server did not start');
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`${signal} saves state and exits cleanly`, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-lean-shutdown-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
      stdio: 'ignore',
    });
    const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve({ code, sig })));
    t.after(() => child.kill('SIGKILL'));
    const url = `http://127.0.0.1:${port}`;
    await waitForHealth(url);

    const created = await (await fetch(`${url}/api/create-with-id`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ meetingId: 'SIGNAL1' }),
    })).json();
    assert.equal(created.meetingId, 'SIGNAL1');
    // Stop immediately, inside the save debounce window
    child.kill(signal);
    assert.deepEqual(await exited, { code: 0, sig: null });

    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.ok(saved.SIGNAL1);
    assert.deepEqual(fs.readdirSync(dataDir).filter((f) => f.endsWith('.tmp')), []);
  });
}

test('an unreadable state file is kept aside instead of being overwritten', async () => {
  const { startApp } = require('./helpers');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-lean-corrupt-'));
  fs.writeFileSync(path.join(dataDir, 'state.json'), '{"HALF": {"id": "HALF", "topics": [');
  const app = await startApp({ dataDir });
  await app.createMeeting('FRESH9');
  await app.stop();
  const files = fs.readdirSync(dataDir);
  const backup = files.find((f) => f.startsWith('state.json.corrupt-'));
  assert.ok(backup, files.join(', '));
  assert.equal(fs.readFileSync(path.join(dataDir, backup), 'utf8'), '{"HALF": {"id": "HALF", "topics": [');
  assert.ok(JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')).FRESH9);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
