import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Store, event } from './store.js';
import { Credentials, ProviderClient } from './providers.js';
import { Workflow, usageSummary } from './workflow.js';
import { Facilitator, attentionFor, stateToken } from './facilitator.js';
import { candidate, jointlyApproved, isDirected, approvalsFor, roundLimit } from './consensus.js';
import { latestDraft } from './context.js';
import { acquireWorkspaceLock } from './lock.js';
import { readUpload } from './files.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const files = { '/': 'index.html', '/app.js': 'app.js', '/setup.js': 'setup.js', '/consensus-view.js': 'consensus-view.js', '/facilitator-view.js':'facilitator-view.js', '/models.js': 'models.js', '/project-files.js': 'project-files.js', '/style.css': 'style.css', '/theme.js': 'theme.js', '/icon.svg': 'icon.svg' };
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml' };
const summarize = s => ({ inFlight:s.tasks.some(t=>t.status==='running'), directed: !!s.consensus?.directed, id: s.id, title: s.config.title, status: s.status, stage: s.stage, updated: s.updated, demo: s.config.demo });
export function sessionView(s) { return { ...s, usage: usageSummary(s), roundLimit: s.consensus ? roundLimit(s) : null }; }

export function createApplication({ dataDir = resolve(process.env.COLLABORATOR_DATA_DIR || 'data'), store, client, credentials, allowedHosts = [] } = {}) {
  store ||= new Store(join(dataDir, 'workspace.sqlite'));
  credentials ||= new Credentials(dataDir);
  client ||= new ProviderClient(credentials);
  const workflow = new Workflow(store, client);
  const facilitator = new Facilitator(store,workflow,client);
  const view = s => ({ ...sessionView(s), activity:workflow.activityFor(s.id), attention:attentionFor(s),stateToken:stateToken(s),facilitatorConfigured:!!credentials.get('google'),instructionSettings: store.getInstructionSettings(s.id), projectSettings: store.getProjectSettings(s.id) });
  store.recover();
  const token = randomBytes(32).toString('hex');
  const send = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const port = server.address()?.port;
      const hosts = ['127.0.0.1', 'localhost', ...allowedHosts].map(name => `${name}:${port}`);
      if (!hosts.includes(req.headers.host)) return send(res, { error: 'Invalid host' }, 403);
      const origin = `http://${req.headers.host}`;
      if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return send(res, { error: 'Cross-origin requests are not permitted' }, 403);
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && files[url.pathname]) {
        const file = files[url.pathname];
        res.writeHead(200, { 'Content-Type': types[file.split('.').pop()] }); res.end(await readFile(publicDir + file)); return;
      }
      if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
        res.setHeader('Set-Cookie', `collaborator=${token}; HttpOnly; SameSite=Strict; Path=/`);
        return send(res, { version: '0.5.2', token, providers: credentials.status(), sessions: store.all().map(summarize), preferences: store.getPreferences(), projects: store.projects.list() });
      }
      if (!req.headers.cookie?.split(';').some(c => c.trim() === `collaborator=${token}`)) return send(res, { error: 'Reload the app to establish your local session' }, 401);
      if (req.method === 'POST' && req.headers['x-collaborator-token'] !== token) return send(res, { error: 'Invalid local session token. Reload the app.' }, 403);
      let body = {};
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, { error: 'JSON is required' }, 415);
        let length = 0; const chunks = [];
        for await (const chunk of req) { length += chunk.length; if (length > 200 * 1024 * 1024) { send(res, { error: 'Request exceeds the 200 MB request limit' }, 413); return; } chunks.push(chunk); }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return send(res, { error: 'Invalid JSON' }, 400); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, { error: 'Expected an object' }, 400);
      }
      if (url.pathname === '/api/projects') {
        if (req.method === 'GET') return send(res, store.projects.list());
        if (req.method === 'POST') return send(res, store.projects.create(body.name), 201);
      }
      const projectMatch = url.pathname.match(/^\/api\/projects\/([a-f0-9-]+)(?:\/(files|remove|prepare))?$/);
      if (projectMatch) {
        const [, projectId, action] = projectMatch;
        if (req.method === 'GET' && !action) return send(res, store.projects.get(projectId));
        if (req.method === 'POST' && action === 'files') return send(res, store.projects.add(projectId, await readUpload(body)), 201);
        if (req.method === 'POST' && action === 'prepare') {
          const file = store.projects.file(body.fileId);
          if (file.projectId !== projectId || file.kind !== 'unsupported') throw new Error('Choose a stored-only file in this project.');
          const extracted = await readUpload({ name: file.name, data: file.bytes.toString('base64') });
          return send(res, store.projects.saveExtraction(projectId, file.id, extracted));
        }
        if (req.method === 'POST' && action === 'remove') { store.projects.remove(projectId, body.fileId, store.all()); return send(res, store.projects.get(projectId)); }
      }
      const fileMatch = url.pathname.match(/^\/api\/files\/([a-f0-9-]+)(?:\/(preview))?$/);
      if (req.method === 'GET' && fileMatch) {
        const file = store.projects.file(fileMatch[1]);
        if (fileMatch[2]) return send(res, { name: file.name, kind: file.kind, note: file.note, text: file.text });
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}` });
        res.end(file.bytes); return;
      }
      if (req.method === 'GET' && url.pathname === '/api/sessions') return send(res, store.all().map(summarize));
      if (req.method === 'POST' && url.pathname === '/api/sessions') {
        const s = store.create({ ...body, mode: body.mode ?? 'thorough', webResearch:body.webResearch===true, unrestricted: body.unrestricted !== false });
        if (!s.config.demo) store.setPreferences({ ...store.getPreferences(), models: s.config.models });
        return send(res, view(s), 201);
      }
      if (req.method === 'POST' && url.pathname === '/api/preferences/prompts') return send(res, store.savePrompt(body));
      if (req.method === 'POST' && url.pathname === '/api/preferences/instructions') return send(res, store.setDefaultInstructions(body.instructions));
      if (req.method === 'POST' && url.pathname === '/api/credentials') { credentials.set(body.provider, body.key, body.remember === true); return send(res, credentials.status()); }
      if (req.method === 'GET' && url.pathname === '/api/models') return send(res, await client.models(url.searchParams.get('provider')));
      if (req.method === 'GET' && url.pathname === '/api/workspace/export') return send(res, store.export());
      if (req.method === 'POST' && url.pathname === '/api/workspace/import') return send(res, { ids: store.import(body) });
      const match = url.pathname.match(/^\/api\/sessions\/([a-f0-9-]+)(?:\/([a-z-]+))?$/);
      if (!match) return send(res, { error: 'Not found' }, 404);
      const [, id, action] = match;
      const since = url.searchParams.get('since');
      if (req.method === 'GET' && !action && since && store.unchanged(id, since)) {
        const activity = workflow.activityFor(id);
        return send(res, Object.keys(activity).length ? { unchanged:true, activity } : { unchanged:true });
      }
      const s = store.get(id);
      if (req.method === 'GET' && !action) return send(res, view(s));
      if (req.method === 'GET' && action === 'export') {
        const kind = url.searchParams.get('kind') || 'both';
        let markdown;
        if (s.consensus) {
          if (s.stage !== 'final' || (!jointlyApproved(s) && !isDirected(s))) throw new Error('The shared output has not yet been approved by both models');
          markdown = candidate(s).text;
          if (isDirected(s)) {
            const decision = s.decisions.find(d => d.id === s.consensus.directed.decisionId);
            const notes = approvalsFor(s).filter(r => r.decision !== 'approve').map(r =>
              `- ${s.config.models[r.actor].model} · ${r.reason}\n` + r.objections.map(o => `  - ${o.issue} — ${o.change}`).join('\n'));
            markdown += `\n\n---\n\n## User-directed outcome\n\n${decision.answer}\n\n### Remaining reservations\n\n${notes.join('\n')}`;
          }
        } else if (kind === 'selected') {
          if (!s.selected) throw new Error('Select a candidate first');
          markdown = s.selected === 'both' ? s.order.map((a,i) => `# Candidate ${i+1}\n\n${latestDraft(s,a)}`).join('\n\n---\n\n') : s.editedDraft ?? latestDraft(s, s.selected);
        } else markdown = s.order.map((a,i) => `# Candidate ${i+1}\n\n${latestDraft(s,a)}`).join('\n\n---\n\n');
        if (url.searchParams.get('record') === 'true') markdown += `\n\n---\n\n# Process record\n\n## Original brief\n\n${s.config.brief}\n\n## Decisions and history\n\n` + s.events.map(e => `- ${e.at}: ${e.message}`).join('\n') + `\n\n## Full session record\n\n\x60\x60\x60json\n${JSON.stringify(s, null, 2)}\n\x60\x60\x60\n`;
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="collaborator-drafts.md"' }); res.end(markdown); return;
      }
      if (req.method !== 'POST') return send(res, { error: 'Method not allowed' }, 405);
      if (action === 'project') { store.setProjectSettings(id, body.projectId); return send(res, view(store.get(id))); }
      if (action === 'instructions') { store.setSessionInstructions(id, body.instructions); return send(res, view(store.get(id))); }
      if(action==='facilitator-chat'){await facilitator.ask(id,body.message);return send(res,view(store.get(id)));}
      if(action==='facilitator-direct'){await facilitator.direct(id,body.message,body.expectedState);return send(res,view(store.get(id)));}
      if(action==='research')return send(res,view(workflow.enableResearch(id)));
      if (action === 'consensus') return send(res, view(workflow.enableConsensus(id)));
      if (action === 'start') return send(res, view(workflow.start(id)));
      if (action === 'pause' || action === 'stop') return send(res, view(workflow.pause(id, action === 'stop')));
      if (action === 'decision') return send(res, view(workflow.decide(id, body)));
      if (action === 'direction') return send(res, view(await workflow.direct(id, body)));
      if (action === 'compare') return send(res, view(workflow.compare(id, body.message || '', body.disclosePreference === true)));
      if (action === 'select') {
        if (s.consensus) throw new Error('Consensus output is approved as an exact version. Start a new run to revise it.');
        if (s.stage !== 'final') throw new Error('Complete the run before selecting a final candidate');
        if (body.preference !== undefined) {
          if (![null,'Candidate 1','Candidate 2','No preference'].includes(body.preference)) throw new Error('Invalid preference');
          return send(res, view(store.update(id, v => { v.preference = body.preference; })));
        }
        if (!['A','B','both'].includes(body.selected)) throw new Error('Select a candidate or keep both');
        if (body.editedDraft !== undefined && (typeof body.editedDraft !== 'string' || (!s.config.unrestricted && body.editedDraft.length > 250000))) throw new Error('Invalid edited draft');
        return send(res, view(store.update(id, v => { v.selected = body.selected; v.editedDraft = body.editedDraft ?? null; event(v, 'selected', `User selected ${body.selected === 'both' ? 'both candidates' : `Candidate ${v.order.indexOf(body.selected) + 1}`}${body.editedDraft !== undefined ? ' with manual edits' : ''}.`); })));
      }
      if (action === 'limits') {
        if (workflow.active.has(id)) throw new Error('Pause and let current requests settle before changing limits');
        if (body.unrestricted === true) return send(res, view(store.update(id, v => {
          Object.assign(v.config, { unrestricted: true, maxCalls: null, maxOutputTokens: null, costLimit: null });
          for (const model of Object.values(v.config.models).filter(Boolean)) model.contextChars = null;
          event(v, 'limits', 'App run caps removed: provider output/context limits apply. No request, spending, retry-count, or generation timeout cap.');
        })));
        const maxCalls = Number(body.maxCalls), maxOutputTokens = Number(body.maxOutputTokens), contextChars = Number(body.contextChars), costLimit = body.costLimit ? Number(body.costLimit) : null;
        if (!Number.isInteger(maxCalls) || maxCalls < s.tasks.length || maxCalls > 100 || maxCalls < 6 || !Number.isInteger(maxOutputTokens) || maxOutputTokens < 1024 || maxOutputTokens > 32000 || !Number.isInteger(contextChars) || contextChars < 10000 || contextChars > 2000000 || (costLimit !== null && (!Number.isFinite(costLimit) || costLimit < 0.01 || costLimit > 10000))) throw new Error('Invalid limits');
        if (costLimit && !usageSummary(s).pricingAvailable) throw new Error('A spending limit requires prices for all selected models. Branch with prices configured.');
        return send(res, view(store.update(id, v => { Object.assign(v.config, { unrestricted: false, maxCalls, maxOutputTokens, costLimit }); for (const model of Object.values(v.config.models).filter(Boolean)) model.contextChars = contextChars; event(v, 'limits', 'User explicitly updated request, output, input-size, and spending limits.'); })));
      }
      send(res, { error: 'Not found' }, 404);
    } catch (error) { if (!res.headersSent) send(res, { error: error.message || 'Request could not be completed' }, error.message === 'Session not found' ? 404 : 400); else res.end(); }
  });
  return { server, store, workflow, credentials, facilitator };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const releaseLock = acquireWorkspaceLock(resolve(process.env.COLLABORATOR_DATA_DIR || 'data'));
  process.once('exit', releaseLock);
  const host = process.env.HOST || '127.0.0.1';
  const allowedHosts = (process.env.COLLABORATOR_HOSTS || '').split(',').map(name => name.trim()).filter(Boolean);
  if (!['127.0.0.1', 'localhost', '0.0.0.0', '::'].includes(host) && !allowedHosts.includes(host)) allowedHosts.push(host);
  const app = createApplication({ allowedHosts });
  app.server.listen(Number(process.env.PORT || 4317), host, () => {
    const port = app.server.address().port;
    console.log(`Collaborator is ready at http://${['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host}:${port}`);
    for (const name of allowedHosts.filter(name => name !== host)) console.log(`Also reachable at http://${name}:${port}. Anyone on that network who can reach this computer can use this workspace.`);
  });
  app.server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? 'This port is already in use. An existing Collaborator window may already be available, or set PORT in .env.' : 'Unable to start the local server.'); process.exitCode = 1; });
  async function shutdown() {
    await app.facilitator.close();
    for (const id of app.workflow.active.keys()) app.workflow.pause(id, true);
    await Promise.allSettled([...app.workflow.active.values()]);
    app.server.close(() => { app.store.close(); process.exit(0); });
    app.server.closeIdleConnections();
  }
  process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
}
