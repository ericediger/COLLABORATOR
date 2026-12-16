import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';
import { cleanConfig, cleanInstructions } from './contracts.js';
import { newConsensus, validateConsensusState } from './consensus.js';
import { ProjectStore } from './project-store.js';

export const now = () => new Date().toISOString();
export function event(s, type, message) { s.events.push({ id: randomUUID(), at: now(), type, message }); }
export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, updated TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS preferences (id TEXT PRIMARY KEY, body TEXT NOT NULL); PRAGMA user_version=1;');
    this.projects = new ProjectStore(this.db);
  }
  all() { return this.db.prepare('SELECT body FROM sessions ORDER BY updated DESC').all().map(row => JSON.parse(row.body)); }
  unchanged(id, since) {
    return this.db.prepare('SELECT updated FROM sessions WHERE id=?').get(id)?.updated === since;
  }
  get(id) { const row = this.db.prepare('SELECT body FROM sessions WHERE id=?').get(id); if (!row) throw new Error('Session not found'); return JSON.parse(row.body); }
  save(s) {
    // Polling uses updated as the change token, including successive writes in one millisecond.
    const time = Date.now(), previous = Date.parse(s.updated);
    s.updated = new Date(previous >= time && previous < time + 1000 ? previous + 1 : time).toISOString();
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, body=excluded.body')
      .run(s.id, s.updated, JSON.stringify(s));
    return s;
  }
  update(id, fn) { const s = this.get(id); fn(s); return this.save(s); }
  create(input) {
    const parent = input.parentId ? this.get(input.parentId) : null;
    const settings = parent ? this.getInstructionSettings(parent.id) : null;
    const sessionInstructions = settings?.instructions ?? cleanInstructions(input.instructions ?? this.getPreferences().instructions ?? '');
    const instructionOverride = input.instructionOverride == null ? null : cleanInstructions(input.instructionOverride);
    const config = cleanConfig({ ...input, instructions: instructionOverride ?? sessionInstructions });
    const projectId = config.mode === 'quick' ? null : input.projectId === undefined ? (parent ? this.getProjectSettings(parent.id).projectId : null) : input.projectId;
    // Branches share a library, never opt back into excluded or newly uploaded material.
    const inherited = parent && parent.projectId === projectId ? (parent.fileIds ?? []) : [];
    const files = this.projects.select(projectId, input.fileIds ?? (parent ? inherited : undefined));
    const s = { id: randomUUID(), schemaVersion: 1, created: now(), updated: now(), config,
      systemInstructionsVersion: 1, instructionOverride, projectId, fileIds: files.map(f => f.id), fileManifest: files,
      stage: 'draft', status: 'ready', epoch: 0, tasks: [], drafts: { A: [], B: [] }, reviews: {}, plan: [], discussion: [],
      decisions: [], clarifications: [], events: [], comparison: [], selected: null, editedDraft: null, preference: null,
      order: randomInt(2) ? ['A', 'B'] : ['B', 'A'], checkpointApproved: false, error: null };
    if (config.mode) s.consensus = newConsensus();
    if (config.webResearch) { if(!config.mode)throw new Error('Web research requires a consensus run');s.stage='research';s.researchRevision=1;s.research=[]; }
    s.instructionSessionId = settings?.id ?? s.id;
    if (!parent) { s.sessionInstructions = sessionInstructions; s.defaultProjectId = projectId; }
    else { s.parentId = parent.id; event(s, 'branched', `New run branched from “${parent.config.title}”. Earlier run remains unchanged.`); }
    event(s, 'created', config.demo ? 'Practice session created. All responses are simulated locally.' : 'Session created. Original inputs are immutable.');
    return this.save(s);
  }
  getInstructionSettings(id) {
    const run = this.get(id);
    const session = run.instructionSessionId && run.instructionSessionId !== run.id ? this.get(run.instructionSessionId) : run;
    return { id: session.id, instructions: session.sessionInstructions ?? session.config.instructions };
  }
  setSessionInstructions(id, instructions) {
    const value = cleanInstructions(instructions), settings = this.getInstructionSettings(id);
    this.update(settings.id, s => { s.sessionInstructions = value; event(s, 'session-instructions', 'Shared session instructions updated for future runs. Existing run instructions remain unchanged.'); });
    return this.getInstructionSettings(id);
  }
  getProjectSettings(id) {
    const root = this.get(this.getInstructionSettings(id).id);
    return { projectId: root.defaultProjectId === undefined ? root.projectId ?? null : root.defaultProjectId };
  }
  setProjectSettings(id, projectId) {
    if (projectId) this.projects.get(projectId);
    const rootId = this.getInstructionSettings(id).id;
    this.update(rootId, s => { s.defaultProjectId = projectId || null; });
    return this.getProjectSettings(id);
  }
  savePrompt({ name, instructions, remove = false }) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) throw new Error('Give the prompt a name of up to 80 characters.');
    const preferences = this.getPreferences();
    const prompts = (preferences.prompts || []).filter(p => p.name !== name.trim());
    if (remove !== true) {
      const text = cleanInstructions(instructions);
      if (!text) throw new Error('Enter your shared system prompt first.');
      prompts.push({name: name.trim(), instructions:text});
    }
    this.setPreferences({...preferences,prompts});
    return this.getPreferences();
  }
  setDefaultInstructions(instructions) {
    const preferences = { ...this.getPreferences(), instructions: cleanInstructions(instructions) };
    this.setPreferences(preferences); return preferences;
  }
  recover() {
    for (const session of this.all()) {
      if(session.facilitator?.requests.some(r=>r.status==='running'))this.update(session.id,s=>{for(const r of s.facilitator.requests)if(r.status==='running'){r.status='unknown';r.error='The service stopped before the facilitator response was saved. No guidance was sent.';}});
      if (session.status === 'running' || session.tasks.some(t => t.status === 'running')) this.update(session.id, s => {
        s.status = 'paused'; s.epoch++;
        for (const task of s.tasks) if (task.status === 'running') { task.status = 'unknown'; task.error = 'The app stopped before the result was recorded. A provider charge may have occurred.'; }
        event(s, 'recovered', 'Recovered after interruption. Completed work is retained. Resume explicitly to retry unfinished work.');
      });
    }
  }
  getPreferences() { const row = this.db.prepare("SELECT body FROM preferences WHERE id='default'").get(); return row ? JSON.parse(row.body) : {}; }
  setPreferences(value) { this.db.prepare("INSERT INTO preferences VALUES ('default', ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body").run(JSON.stringify(value)); }
  export() { return { format: 'collaborator-workspace', version: 2, projects: this.projects.export(), exported: now(), sessions: this.all(), preferences: this.getPreferences() }; }
  import(bundle) {
    if (bundle?.format !== 'collaborator-workspace' || ![1,2].includes(bundle.version) || !Array.isArray(bundle.sessions) || bundle.sessions.length > 500) throw new Error('Unsupported workspace backup');
    // Import data, never executable configuration or credentials. Strict structural checks precede one transaction.
    const projects = this.projects.prepareImport(bundle.version === 2 ? bundle.projects : []);
    const importedIds = new Map();
    for (const raw of bundle.sessions) {
      if (!raw || typeof raw.id !== 'string' || importedIds.has(raw.id)) throw new Error('Invalid or duplicate session ID in backup');
      importedIds.set(raw.id, randomUUID());
    }
    const restored = bundle.sessions.map(raw => {
      if (raw.schemaVersion !== 1 || !Array.isArray(raw.tasks) || !Array.isArray(raw.events) || !raw.drafts || !Array.isArray(raw.drafts.A) || !Array.isArray(raw.drafts.B)) throw new Error('Invalid session in backup');
      const s = structuredClone(raw);
      s.config = cleanConfig(s.config, { allowLegacyProvider: true });
      if (s.defaultProjectId) { if (!projects.projectMap.has(s.defaultProjectId)) throw new Error('Missing default project in backup'); s.defaultProjectId = projects.projectMap.get(s.defaultProjectId); }
      if (s.projectId) {
        const projectId = projects.projectMap.get(s.projectId);
        if (!projectId || !Array.isArray(s.fileIds) || s.fileIds.length > 20 || new Set(s.fileIds).size !== s.fileIds.length) throw new Error('Invalid run project files');
        const files = s.fileIds.map(id => { const file = projects.fileMap.get(id); if (!file || file.projectId !== projectId || file.kind === 'unsupported') throw new Error('Missing or invalid run file'); return file; });
        if (files.reduce((n, f) => n + f.size, 0) > 20 * 1024 * 1024) throw new Error('Imported run files exceed 20 MB');
        s.projectId = projectId; s.fileIds = files.map(f => f.id); s.fileManifest = files.map(({ bytes, text, ...meta }) => meta);
      } else { s.projectId = null; s.fileIds = []; s.fileManifest = []; }

      if (s.systemInstructionsVersion !== undefined && s.systemInstructionsVersion !== 1) throw new Error('Unsupported system instructions version');
      if (s.sessionInstructions !== undefined) s.sessionInstructions = cleanInstructions(s.sessionInstructions);
      if (s.instructionOverride != null) s.instructionOverride = cleanInstructions(s.instructionOverride);
      if (s.instructionSessionId) {
        const rootId = importedIds.get(s.instructionSessionId);
        if (rootId) s.instructionSessionId = rootId;
        else { s.instructionSessionId = importedIds.get(raw.id); s.sessionInstructions = s.config.instructions; }
      }
      if (s.parentId) s.parentId = importedIds.get(s.parentId) ?? null;
      if (!['draft','review','revise1','opening','response','resolution','checkpoint','revise2','final','synthesize','validate','negotiate','reconcile','research'].includes(s.stage)) throw new Error('Invalid session stage');
      for (const key of ['plan','discussion','decisions','clarifications','comparison']) if (!Array.isArray(s[key])) throw new Error(`Invalid ${key} in backup`);
      if (!s.reviews || typeof s.reviews !== 'object' || !['A,B', 'B,A'].includes(s.order?.join(',')) || !Number.isInteger(s.epoch)) throw new Error('Invalid session state');
      for (const t of s.tasks) if (!t || typeof t.id !== 'string' || !['A','B','C'].includes(t.actor) || !Number.isInteger(t.attempt) || !['running','completed','failed','unknown','stale'].includes(t.status)) throw new Error('Invalid task in backup');
      if(s.research !== undefined && (!Array.isArray(s.research)||s.research.some(r=>typeof r.report!=='string'||!Array.isArray(r.sources))))throw new Error('Invalid research records');
      if(s.researchRevision !== undefined && (!Number.isInteger(s.researchRevision)||s.researchRevision<1))throw new Error('Invalid research revision');
      if(s.researchReturnStage !== undefined && !['draft','synthesize'].includes(s.researchReturnStage))throw new Error('Invalid research continuation');
      if(s.facilitator !== undefined){
        if(!Array.isArray(s.facilitator.messages)||!Array.isArray(s.facilitator.requests)||s.facilitator.messages.some(m=>!['user','assistant','system'].includes(m.role)||typeof m.text!=='string'))throw new Error('Invalid facilitator history');
        for(const r of s.facilitator.requests)if(r.status==='running')r.status='unknown';
      }
      if (s.config.mode || s.consensus) validateConsensusState(s);
      else if (['synthesize','validate','negotiate','reconcile','research'].includes(s.stage)) throw new Error('Invalid legacy stage');
      s.id = importedIds.get(raw.id); s.epoch++; s.status = s.stage === 'final' ? 'complete' : 'paused';
      for (const task of s.tasks) if (task.status === 'running') task.status = 'unknown';
      event(s, 'imported', 'Imported as a separate session. Configure credentials on this computer before resuming.');
      return s;
    });
    this.db.exec('BEGIN');
    try { this.projects.restore(projects); for (const s of restored) this.save(s);
      const local = this.getPreferences();
      const prompts = local.prompts || [];
      for (const p of bundle.preferences?.prompts || []) {
        if (typeof p?.name !== 'string' || !p.name.trim() || p.name.length > 80 || typeof p.instructions !== 'string' || !p.instructions.trim()) throw new Error('Invalid saved prompt.');
        if (!prompts.some(existing => existing.name === p.name)) prompts.push({name:p.name, instructions:p.instructions});
      }
      if (prompts.length) this.setPreferences({...local,prompts});
      this.db.exec('COMMIT'); } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return restored.map(s => s.id);
  }
  close() { this.db.close(); }
}
