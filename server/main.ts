import { existsSync } from 'node:fs';
import { loadConfig } from './config.ts';
import { createApp } from './app.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
const app = await createApp(config);
app.server.listen(config.PORT, () => console.log(`Krikbuzz Live on http://localhost:${config.PORT}`));

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 8000).unref();
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
