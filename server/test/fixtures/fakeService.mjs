// A stand-in for a real service. Usage: node fakeService.mjs key=value ...
import http from 'node:http';
import { spawn } from 'node:child_process';
const o = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const port = Number(process.env.SERVER_PORT ?? o.port);
console.log(`INFO fake pid=${process.pid}`);
if (o.child) {
  const child = spawn(process.execPath, [import.meta.filename, `port=${o.child}`], { stdio: 'inherit', env: { ...process.env, SERVER_PORT: o.child } });
  console.log(`INFO child pid=${child.pid}`);
}
if (o.ignoreTerm) process.on('SIGTERM', () => console.log('INFO ignoring stop'));
if (o.exit) setTimeout(() => process.exit(Number(o.exit)), Number(o.after ?? 0));
if (!o.noListen) setTimeout(() => http.createServer((req, res) => {
  if (req.url === '/env') return res.end(JSON.stringify({ env: process.env, cwd: process.cwd(), pid: process.pid }));
  if (req.url === '/call') {
    const call = http.request({ host: '127.0.0.1', port: o.proxy, path: `http://${o.host}/env` }, (r) => { r.resume(); res.end(String(r.statusCode)); });
    return call.end();
  }
  res.writeHead(Number(o.status ?? 200)).end('{"status":"UP"}');
}).listen(port, '127.0.0.1'), Number(o.delay ?? 0));
