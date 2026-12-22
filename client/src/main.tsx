import { createRoot } from 'react-dom/client';
import { listenForState } from './api.ts';
import { App } from './App.tsx';
import { DashboardClient } from './dashboardClient.ts';
import './index.css';

const client = new DashboardClient();
listenForState((state) => client.accept(state));
client.connect();
createRoot(document.getElementById('root')!).render(<App client={client} />);
