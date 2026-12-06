const logger = require('./logger.js');
const app = require('./service.js');

process.on('uncaughtException', (err) => {
  logger.log('error', 'exception', { message: err.message, stack: err.stack, kind: 'uncaughtException' });
  setTimeout(() => process.exit(1), 1000); // give the log a moment to send
});

process.on('unhandledRejection', (reason) => {
  logger.log('error', 'exception', { message: reason?.message ?? String(reason), stack: reason?.stack, kind: 'unhandledRejection' });
});

const port = process.argv[2] || 4000;

app.listen(port, () => {
  console.log(`Server started on port ${port}`);
});
