import {rm, mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

export async function withTestDirectory(prefix, action) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await action(root);
  } finally {
    await rm(root, {recursive: true, force: true, maxRetries: 3});
  }
}

export function processClosed(child) {
  return new Promise(resolve => {
    child.once('close', (code, signal) => resolve({code, signal}));
  });
}

export async function stopProcess(child, closed) {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await closed;
}
