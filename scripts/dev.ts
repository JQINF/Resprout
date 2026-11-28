import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const portArgument = args.find(argument => argument.startsWith('--port='));
const portIndex = args.indexOf('--port');
const port = Number(portArgument?.slice('--port='.length) ?? (portIndex >= 0 ? args[portIndex + 1] : 5173));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('开发服务器端口无效');
const apiToken = randomBytes(32).toString('base64url');
const env = {
  ...process.env,
  RESPROUT_API_TOKEN: apiToken,
  RESPROUT_ALLOWED_ORIGINS: [`http://127.0.0.1:${port}`, `http://localhost:${port}`].join(','),
};

const children: ChildProcess[] = [
  spawn(process.execPath, ['--watch', 'sidecar/index.ts'], { stdio: 'inherit', env }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', ...args, '--strictPort'], { stdio: 'inherit', env }),
];
let stopping = false;

function stop(code = 0): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
}

process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
for (const child of children) {
  child.on('error', error => {
    console.error(error.message);
    stop(1);
  });
  child.on('exit', code => {
    if (!stopping) stop(code ?? 0);
  });
}
