// Records when it ran. Usage: node fakeBuild.mjs <ok|fail|ms> <name> <record file>
import { appendFileSync } from 'node:fs';
const [mode, name, file] = process.argv.slice(2);
const note = (what) => appendFileSync(file, `${what} ${name}\n`);
note('start');
console.log(`INFO building ${name} env=${JSON.stringify(process.env)}`);
setTimeout(() => { note('end'); process.exit(mode === 'fail' ? 1 : 0); }, Number(mode) || 0);
