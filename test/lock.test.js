import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireWorkspaceLock } from '../src/lock.js';

test('a second process instance cannot open or recover an active workspace', t => {
  const directory=mkdtempSync(join(tmpdir(),'collaborator-lock-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const release=acquireWorkspaceLock(directory);
  assert.throws(()=>acquireWorkspaceLock(directory),/already running/);
  release();
  const releaseAgain=acquireWorkspaceLock(directory);releaseAgain();
});
