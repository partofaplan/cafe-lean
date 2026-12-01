const { createApp } = require('./src/app');

const PORT = process.env.PORT || 3000;
const instance = createApp();

instance.server.listen(PORT, '0.0.0.0', () => {
  console.log(`Lean Coffee running at http://localhost:${PORT}`);
});

// Containers are stopped with SIGTERM: save state before exiting so a redeploy
// or restart does not lose the last few seconds of a meeting.
let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, saving state and shutting down`);
  const force = setTimeout(() => process.exit(0), 5000);
  force.unref();
  instance.close().then(() => process.exit(0));
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
