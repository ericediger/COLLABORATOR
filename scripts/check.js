import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
let count = 0;
for (const directory of ['src', 'public', 'scripts', 'test']) {
  for (const file of readdirSync(directory).filter(name => name.endsWith('.js'))) {
    const path = join(directory, file);
    const result = spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' });
    if (result.status !== 0) { console.error(result.stderr); process.exit(1); }
    const source = readFileSync(path, 'utf8');
    if (/\beval\s*\(/.test(source)) throw new Error(`Dynamic evaluation is prohibited: ${path}`);
    count++;
  }
}
console.log(`Syntax and static safety checks passed for ${count} JavaScript files. No external lint/typecheck dependencies are installed.`);
