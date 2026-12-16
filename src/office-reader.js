import { Worker } from 'node:worker_threads';

export const officeExtensions = ['.doc', '.docx', '.xlsx', '.xls', '.xlsm', '.xlsb'];
let active = 0;
export function readOffice(bytes, extension) {
  if (active >= 2) return Promise.reject(new Error('Other documents are being read. Try this upload again shortly.'));
  active++;
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./office-worker.js', import.meta.url), {
      workerData: { bytes, extension }, env: {}, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 }
    });
    let settled = false;
    const finish = (error, result) => {
      if (settled) return; settled = true; clearTimeout(timer);
      const complete = () => { active--; if (error) reject(error); else resolve(result); };
      void worker.terminate().then(complete, complete);
    };
    const timer = setTimeout(() => finish(new Error('Document reading exceeded 20 seconds. Split the file or export it to PDF/CSV.')), 20000);
    worker.once('message', result => result.error ? finish(new Error(result.error)) : finish(null, result));
    worker.once('error', () => finish(new Error('Unable to read this Office file within the local processing limits. Try an unencrypted copy or export to PDF/CSV.')));
    worker.once('exit', () => { if (!settled) finish(new Error('Document reading stopped before completion. Try an unencrypted copy or export to PDF/CSV.')); });
  });
}
