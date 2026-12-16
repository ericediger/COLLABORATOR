import { mkdirSync, openSync, closeSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export function acquireWorkspaceLock(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'server.lock');
  function create() {
    const fd = openSync(path, 'wx', 0o600);
    writeFileSync(fd, String(process.pid)); closeSync(fd);
  }
  try { create(); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(readFileSync(path, 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('Workspace lock is invalid. Check that no instance is running before removing data/server.lock.');
    let alive = true;
    try { process.kill(pid, 0); } catch (check) { if (check.code === 'ESRCH') alive = false; }
    if (alive) throw new Error('This workspace is already running. Open its local address instead of starting another instance.');
    unlinkSync(path); create();
  }
  return () => { try { if (readFileSync(path, 'utf8') === String(process.pid)) unlinkSync(path); } catch { /* A released lock needs no cleanup. */ } };
}
