import { mkdirSync, mkdtempSync, cpSync, copyFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const output = resolve(root,'release',version);
const name = `Collaborator-${process.platform}-${process.arch}`;
if (!existsSync(join(root,'docs/NODE-LICENSE'))) throw new Error('The Node.js distribution license must be present before bundling a runtime.');
mkdirSync(output, {recursive:true});
// A previous build may have been launched and acquired a private workspace.
const target = join(output, name);
const destination = existsSync(target) ? mkdtempSync(target+'-') : target;
if (destination === target) mkdirSync(destination);
const included = [
  'src','public','scripts','test','docs/NODE-LICENSE','package.json','package-lock.json',
  'node_modules','README.md','.env.example','Start Collaborator.command','Start Collaborator.cmd','start.sh'
];
for (const file of included) {
  cpSync(join(root,file), join(destination,file), {
    recursive:true, verbatimSymlinks:true,
    filter:source=>!['.DS_Store','.env','credentials.json','server.lock'].includes(basename(source))
      && !/\.(?:sqlite(?:-wal|-shm)?|log)$/i.test(source)
  });
}
mkdirSync(join(destination,'runtime'),{recursive:true});
const runtime=join(destination,'runtime',process.platform==='win32'?'node.exe':'node');
copyFileSync(process.execPath,runtime);chmodSync(runtime,0o755);
for(const file of ['Start Collaborator.command','start.sh'])chmodSync(join(destination,file),0o755);
copyFileSync(join(root,'docs/NODE-LICENSE'),join(destination,'runtime/LICENSE'));
writeFileSync(join(destination,'BUILD.json'),JSON.stringify({version,platform:process.platform,arch:process.arch,node:process.version,built:new Date().toISOString(),includesCredentials:false,includesUserData:false},null,2));
const check=spawnSync(runtime,['--input-type=module','-e',"import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(':memory:');console.log(db.prepare('select 1 as ok').get().ok);db.close()"],{encoding:'utf8'});
if(check.status!==0)throw new Error(check.stderr);
const readers=spawnSync(runtime,['--input-type=module','-e',"import {readUpload} from './src/files.js';import XLSX from 'xlsx';const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Portable reader check']]));const bytes=XLSX.write(book,{type:'buffer',bookType:'xlsx'});const result=await readUpload({name:'check.xlsx',data:bytes.toString('base64')});if(!result.text.includes('Portable reader check'))throw new Error('Bundled reader failed');"],{cwd:destination,encoding:'utf8'});
if(readers.status!==0)throw new Error(readers.stderr);
console.log(`Portable folder built and bundled SQLite runtime verified: ${destination}`);
