import { createRoot } from 'react-dom/client';
import { listenForState } from './api.ts';
import { App } from './App.tsx';
import { DashboardClient } from './dashboardClient.ts';
import { applyTheme, savedTheme } from './themes.ts';
import './index.css';

applyTheme(savedTheme(), false);

const client = new DashboardClient();
listenForState((state) => client.accept(state));
client.connect();
createRoot(document.getElementById('root')!).render(<App client={client} />);
