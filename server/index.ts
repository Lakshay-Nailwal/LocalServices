import path from 'node:path';
import { startDashboard, stopOnSignals } from './main.ts';
import { composeFor } from './core/containers.ts';
import { runners } from './runners/registry.ts';

const root = path.resolve(import.meta.dirname, '..');
const port = Number(process.env.DASHBOARD_PORT ?? 4400);
try {
  console.log('Starting the dashboard');
  const dashboard = await startDashboard({
    home: process.env.DASHBOARD_HOME ?? root, port, devPort: Number(process.env.DASHBOARD_DEV_PORT ?? 4402),
    clientDir: path.join(root, 'client', 'dist'), runners,
    log: (message) => console.log(message),
    compose: composeFor(path.join(root, 'docker', 'compose.yml')),
  });
  stopOnSignals(dashboard);
  console.log(`Dashboard loaded successfully. Open http://localhost:${port}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
