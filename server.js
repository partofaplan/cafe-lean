const { createApp } = require('./src/app');

const PORT = process.env.PORT || 3000;
const { server } = createApp();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Lean Coffee running at http://localhost:${PORT}`);
});
