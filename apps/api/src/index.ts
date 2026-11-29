import 'dotenv/config';

// Calendar logic uses explicit UTC dates; the process zone only affects logs.
process.env.TZ = 'America/Sao_Paulo';

import('./app.js')
  .then(({ startServer }) => startServer())
  .catch((error) => {
    console.error('Fatal error starting server:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
