import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const folders = ['client', 'server', 'shared', 'scripts'];
for (const folder of folders) for (const file of fs.readdirSync(folder)) if (file.endsWith('.js')) execFileSync(process.execPath, ['--check', `${folder}/${file}`], { stdio: 'inherit' });
const shell = ['index.html', 'sw.js', 'manifest.json', 'icon.svg', 'privacy.html', ...['assets', 'client', 'shared'].flatMap(dir => fs.readdirSync(dir).map(file => `${dir}/${file}`))];
const bytes = shell.reduce((n, file) => n + fs.statSync(file).size, 0);
console.log(`Static shell: ${bytes} bytes (uncompressed; excludes API responses and on-demand photos).`);
if (bytes >= 1000000) process.exitCode = 1;
