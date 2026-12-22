import { startDashboard, stopOnSignals } from '../../main.ts';
import { fakeRunner } from './fakeRunner.ts';
const dashboard = await startDashboard({ home: process.argv[2]!, port: Number(process.argv[3]), runners: [fakeRunner], timings: { pollMs: 30, graceMs: Number(process.argv[4] ?? 1000) } });
stopOnSignals(dashboard);
console.log('ready');
