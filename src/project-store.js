import { randomUUID, createHash } from 'node:crypto';
import { decodeUpload, MAX_TEXT_CHARS } from './files.js';

export class ProjectStore {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS project_files (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, metadata TEXT NOT NULL, original BLOB NOT NULL, extracted TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_project_files_project ON project_files(project_id);`);
  }
  list() { return this.db.prepare('SELECT * FROM projects ORDER BY created DESC').all(); }
  create(name) {
    if (typeof name !== 'string' || !name.trim() || name.length > 160) throw new Error('Enter a project name, at most 160 characters');
    const project = { id: randomUUID(), name: name.trim(), created: new Date().toISOString() };
    this.db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run(project.id, project.name, project.created);
    return project;
  }
  get(id) {
    const project = this.db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!project) throw new Error('Project not found');
    return { ...project, files: this.db.prepare('SELECT metadata FROM project_files WHERE project_id=?').all(id).map(r => JSON.parse(r.metadata)) };
  }
  add(projectId, file) {
    this.get(projectId);
    const used = this.db.prepare('SELECT COALESCE(SUM(length(original)), 0) AS bytes FROM project_files WHERE project_id=?').get(projectId).bytes;
    if (used + file.bytes.length > 100 * 1024 * 1024) throw new Error('This project has reached its 100 MB file limit');
    const { bytes, text, ...metadata } = file;
    const record = { ...metadata, id: randomUUID(), projectId, added: new Date().toISOString() };
    this.db.prepare('INSERT INTO project_files VALUES (?, ?, ?, ?, ?)').run(record.id, projectId, JSON.stringify(record), bytes, text || '');
    return record;
  }
  file(id) {
    const row = this.db.prepare('SELECT * FROM project_files WHERE id=?').get(id);
    if (!row) throw new Error('File not found');
    return { ...JSON.parse(row.metadata), bytes: Buffer.from(row.original), text: row.extracted };
  }
  select(projectId, fileIds) {
    if (!projectId) {
      if (fileIds?.length) throw new Error('Choose the project containing these files');
      return [];
    }
    const project = this.get(projectId);
    const ids = fileIds ?? project.files.filter(f => f.kind !== 'unsupported').map(f => f.id);
    if (!Array.isArray(ids) || ids.length > 20 || new Set(ids).size !== ids.length) throw new Error('Select at most 20 distinct files per run');
    const files = ids.map(id => { const f = project.files.find(f => f.id === id); if (!f) throw new Error('Selected file does not belong to this project'); if (f.kind === 'unsupported') throw new Error(`${f.name} is stored only; convert it to a supported format before including it`); return f; });
    if (files.reduce((n, f) => n + f.size, 0) > 20 * 1024 * 1024) throw new Error('Selected files exceed the 20 MB per-run limit');
    return files;
  }
  saveExtraction(projectId, id, extracted) {
    const file = this.file(id);
    if (file.projectId !== projectId || file.kind !== 'unsupported') throw new Error('Only stored-only files in this project can be prepared.');
    if (extracted.kind !== 'text' || extracted.sha256 !== file.sha256) throw new Error('Unable to prepare this file as text.');
    const { bytes, text, ...metadata } = { ...file, kind: extracted.kind, mime: extracted.mime, note: extracted.note, text: extracted.text };
    this.db.prepare('UPDATE project_files SET metadata=?, extracted=? WHERE id=?').run(JSON.stringify(metadata), text, id);
    return metadata;
  }
  remove(projectId, id, sessions) {
    const file = this.file(id);
    if (file.projectId !== projectId) throw new Error('File does not belong to this project');
    if (sessions.some(s => s.fileIds?.includes(id))) throw new Error('This file is part of a saved run. Keep it for that run’s history; exclude it when starting a new run.');
    this.db.prepare('DELETE FROM project_files WHERE id=?').run(id);
  }
  prepareImport(projects = []) {
    if (!Array.isArray(projects) || projects.length > 200) throw new Error('Invalid project backup');
    const projectMap = new Map(), fileMap = new Map(), restored = [];
    for (const raw of projects) {
      if (!raw || typeof raw.id !== 'string' || projectMap.has(raw.id) || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 160 || !Array.isArray(raw.files) || raw.files.length > 500) throw new Error('Invalid project backup');
      const project = { id: randomUUID(), name: raw.name, created: new Date().toISOString(), files: [] };
      projectMap.set(raw.id, project.id);
      let total = 0;
      for (const source of raw.files) {
        const { bytes, name } = decodeUpload(source);
        if (typeof source.id !== 'string' || fileMap.has(source.id) || !['text','pdf','image','unsupported'].includes(source.kind) || typeof source.text !== 'string' || source.text.length > MAX_TEXT_CHARS || typeof source.note !== 'string' || source.note.length > 3000) throw new Error('Invalid file in backup');
        const allowed = { text: ['text/plain'], pdf: ['application/pdf'], image: ['image/png','image/jpeg','image/webp','image/gif'], unsupported: ['application/octet-stream'] };
        if (!allowed[source.kind].includes(source.mime)) throw new Error('Invalid file media type');
        total += bytes.length;
        if (total > 100 * 1024 * 1024) throw new Error('Imported project exceeds 100 MB');
        const file = { id: randomUUID(), projectId: project.id, name, bytes, text: source.text, kind: source.kind, mime: source.mime, note: source.note, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), added: new Date().toISOString() };
        fileMap.set(source.id, file); project.files.push(file);
      }
      restored.push(project);
    }
    return { projectMap, fileMap, restored };
  }
  restore(prepared) {
    for (const project of prepared.restored) {
      this.db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run(project.id, project.name, project.created);
      for (const { bytes, text, ...meta } of project.files) this.db.prepare('INSERT INTO project_files VALUES (?, ?, ?, ?, ?)').run(meta.id, project.id, JSON.stringify(meta), bytes, text);
    }
  }
  export() {
    return this.list().map(p => ({ ...p, files: this.get(p.id).files.map(meta => {
      const { bytes, ...file } = this.file(meta.id); return { ...file, data: bytes.toString('base64') };
    }) }));
  }
}
