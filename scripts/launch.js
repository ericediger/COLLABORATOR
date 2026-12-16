import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const child=spawn(process.execPath,['--env-file-if-exists=.env','src/server.js'],{cwd:root,stdio:['inherit','pipe','inherit']});
let opened=false;
child.stdout.on('data',chunk=>{
  process.stdout.write(chunk);
  const url=chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  if(url&&!opened){
    opened=true;
    const command=process.platform==='darwin'?'open':process.platform==='win32'?'cmd':'xdg-open';
    const args=process.platform==='win32'?['/c','start','',url]:[url];
    const browser=spawn(command,args,{stdio:'ignore'});browser.on('error',()=>console.log(`Open ${url} in your browser.`));browser.unref();
    console.log(`Workspace: ${resolve(process.env.COLLABORATOR_DATA_DIR||root+'data')}\nKeep this window open while working. Press Control+C to stop safely.`);
  }
});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
child.on('error',()=>{console.error('Unable to start the local app.');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code||0;});
