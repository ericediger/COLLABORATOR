const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const size = bytes => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function projectFilesPanel(container, { api, notify, projectId = null, selectedIds, libraryOnly = false, initialTitle = '', onProjectChange = async () => {} }) {
  let project = null, selected = new Set(selectedIds || []), busy = false, loadError = null;
  const selections = new Map();
  container.innerHTML = `
    <div id="project-choice" ${libraryOnly || projectId ? '' : 'hidden'}>
      <label>Project<select data-project-select><option value="">New project / no files</option></select></label>
      <label data-new-project>New project name<input data-project-name maxlength="160" value="${escape(initialTitle)}" placeholder="Defaults to your first file name"></label>
      <p class="small muted">Choose files to share. You can reuse this library across sessions. Up to 20 files and 20 MB per run.</p>
    </div>
    <div class="file-drop" tabindex="0" role="button" aria-label="Upload project files">
      <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg>
      <div><strong>Drop files or <span>browse</span></strong><p>PDF, Word, Excel, text up to 10 MB · Images up to 5 MB</p></div>
      <input type="file" multiple data-upload hidden>
    </div>
    <p class="small" data-file-status role="status"></p><div data-file-list></div>
    <p class="small muted" data-summary></p>`;
  const find = s => container.querySelector(s), status = find('[data-file-status]');
  const setStatus = message => { status.textContent = message; };
  function updateSummary() {
    const summary = find('[data-summary]');
    const files = project?.files.filter(f => selected.has(f.id)) || [];
    summary.textContent = files.length && !libraryOnly ? `${files.length} selected · ${size(files.reduce((n,f) => n + f.size, 0))} · Sent to both collaborators` : '';
  }
  function renderFiles() {
    updateSummary();
    find('[data-file-list]').innerHTML = project?.files.length ? project.files.map(f => `<div class="file-row"><label class="check">${libraryOnly ? '' : `<input type="checkbox" data-file-id="${escape(f.id)}" ${selected.has(f.id) ? 'checked' : ''} ${f.kind === 'unsupported' ? 'disabled' : ''}>`}<span><strong>${escape(f.name)}</strong><br><span class="small muted">${size(f.size)} · ${f.kind === 'unsupported' ? 'Stored only' : f.kind === 'text' ? 'Text ready' : 'Visual input'}<br>${escape(f.note)}</span></span></label><div class="toolbar">${f.kind==='unsupported' && /\.(docx?|xlsx?|xlsm|xlsb)$/i.test(f.name) ? `<button type="button" class="text-link small" data-prepare-file="${escape(f.id)}">Read file</button>` : ''}<button type="button" class="text-link small" data-preview-file="${escape(f.id)}">Details</button><a class="text-link small" href="/api/files/${encodeURIComponent(f.id)}" download>Download</a><button type="button" class="text-link small" data-remove-file="${escape(f.id)}">Remove</button></div></div>`).join('') : '';
  }
  async function load(id, preserve = false) {
    if (project) selections.set(project.id, selected);
    project = id ? await api(`/api/projects/${id}`) : null;
    projectId = project?.id || null;
    loadError = null;
    if (!preserve) selected = selections.get(projectId) || new Set();
    selected = new Set(project?.files.filter(f => selected.has(f.id) && f.kind !== 'unsupported').map(f => f.id) || []);
    find('[data-new-project]').hidden = !!project;
    renderFiles();
  }
  async function refreshProjects() {
    const projects = await api('/api/projects');
    find('[data-project-select]').innerHTML = '<option value="">New project / no files</option>' + projects.map(p => `<option value="${escape(p.id)}" ${projectId === p.id ? 'selected' : ''}>${escape(p.name)}</option>`).join('');
  }
  async function perform(work) {
    if (busy) { notify('Wait for the previous file operation to finish.'); return; } busy = true;
    find('[data-project-select]').disabled = true;
    try { await work(); } catch (error) { setStatus(error.message); notify(error.message); }
    finally { busy = false; find('[data-project-select]').disabled = false; }
  }
  async function upload(files) {
    await perform(async () => {
      if (!project) {
        if (!files.length) return;
        const name = find('[data-project-name]').value.trim() || files[0].name.slice(0,160);
        project = await api('/api/projects', { name }); projectId = project.id; project.files = [];
        await refreshProjects(); find('[data-new-project]').hidden = true; await onProjectChange(projectId);
      }
      let added = 0; const errors = [];
      for (const file of files) {
        setStatus(`Uploading ${file.name}…`);
        try {
          if (file.size > 10 * 1024 * 1024) throw new Error('Exceeds 10 MB');
          const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('Unable to read file')); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(file); });
          const record = await api(`/api/projects/${projectId}/files`, { name: file.name, data });
          project.files.push(record); if (record.kind !== 'unsupported') selected.add(record.id); added++; renderFiles();
        } catch (error) { errors.push(`${file.name}: ${error.message}`); }
      }
      setStatus(`${added} file(s) added.${errors.length ? ' ' + errors.join(' · ') : ''}`);
    });
  }
  container.addEventListener('change', event => {
    if (event.target.matches('[data-project-select]')) void perform(async () => {
      try { await load(event.target.value); await onProjectChange(projectId); }
      catch (error) { loadError = error; throw error; }
    });
    if (event.target.matches('[data-upload]')) { void upload([...event.target.files]); event.target.value = ''; }
    if (event.target.dataset.fileId) {
      if (event.target.checked) selected.add(event.target.dataset.fileId);
      else selected.delete(event.target.dataset.fileId);
      updateSummary();
    }
  });
  const drop = find('.file-drop');
  drop.addEventListener('click', event => { if (event.target !== find('[data-upload]')) find('[data-upload]').click(); });
  drop.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); find('[data-upload]').click(); } });
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragging'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragging'));
  drop.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('dragging'); void upload([...event.dataTransfer.files]); });
  container.addEventListener('click', event => {
    const button = event.target.closest('button'); if (!button) return;
    if (button.dataset.prepareFile) void perform(async () => {
      setStatus('Reading document…');
      const record = await api(`/api/projects/${projectId}/prepare`, { fileId: button.dataset.prepareFile });
      project.files = project.files.map(f => f.id === record.id ? record : f); selected.add(record.id); renderFiles(); setStatus('Text ready. Open Details to inspect what both models will receive.');
    });
    if (button.dataset.previewFile) void perform(async () => {
      const preview = await api(`/api/files/${button.dataset.previewFile}/preview`);
      let details = button.closest('.file-row').querySelector('pre');
      if (details) { details.remove(); return; }
      details = document.createElement('pre'); details.className = 'file-preview'; details.textContent = preview.text || preview.note; button.closest('.file-row').append(details);
    });
    if (button.dataset.removeFile) void perform(async () => {
      project = await api(`/api/projects/${projectId}/remove`, { fileId: button.dataset.removeFile }); selected.delete(button.dataset.removeFile); renderFiles(); setStatus('File removed from the project.');
    });
  });
  const ready = (async () => { busy = true; try { await refreshProjects(); await load(projectId, selectedIds !== undefined); } catch (error) { loadError = error; setStatus(error.message); } finally { busy = false; } })();
  return { ready, selection() { if (busy) throw new Error('Wait for the file operation to finish before creating the run.'); if (loadError) throw loadError; return { projectId, fileIds: [...selected] }; } };
}

export function runFilesMarkup(run) {
  return `<details class="panel spacer"><summary>Project files · ${(run.fileManifest || []).length} included in this run</summary><p class="small muted">This selection is fixed for the run. Upload additional material in the project library and start a new run to use it.</p>${(run.fileManifest || []).map(f => `<p><a class="text-link" href="/api/files/${encodeURIComponent(f.id)}" download>${escape(f.name)}</a> <span class="small muted">${size(f.size)}</span></p>`).join('')}<button type="button" class="button" id="manage-project-files">Manage project library</button></details>`;
}
