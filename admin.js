(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const config = window.MEDISCAN_CONFIG || {};
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(config.supabaseUrl || '')
    && (/^sb_publishable_/i.test(config.supabasePublishableKey || '') || /^eyJ/.test(config.supabasePublishableKey || ''));
  const state = { clients: [], plans: [], schedules: [], doseLogs: [], uploads: [], messages: [], medicines: [], selectedClientId: null };
  let client = null;
  let currentUser = null;
  let activeMedicineId = null;

  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
  const dateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const readableMoment = value => value ? new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Never';
  const readableDate = value => value ? new Intl.DateTimeFormat([], { dateStyle: 'medium' }).format(new Date(`${value}T12:00:00`)) : 'Ongoing';
  const displayTime = value => new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(new Date(`2000-01-01T${String(value).slice(0, 5)}:00`));
  const typeName = value => ({ medicine_photo: 'Medicine photo', prescription: 'Prescription / medicine list', clinic_document: 'Clinic document' })[value] || 'Medical file';

  function setStatus(element, message, type = '') {
    if (!element) return;
    element.textContent = message;
    element.className = `form-status${type ? ` is-${type}` : ''}`;
  }
  function toast(title, message = '') {
    const item = document.createElement('div');
    item.className = 'toast';
    item.innerHTML = `<strong>${escapeHtml(title)}</strong>${message ? `<span>${escapeHtml(message)}</span>` : ''}`;
    $('#toastRegion').append(item);
    setTimeout(() => item.remove(), 4300);
  }
  function showLogin(message = '') {
    $('#loginView').hidden = false;
    $('#dashboardView').hidden = true;
    if (message) setStatus($('#loginStatus'), message, 'error');
  }
  function showDashboard() {
    $('#loginView').hidden = true;
    $('#dashboardView').hidden = false;
    $('#adminIdentity').textContent = `Signed in as ${currentUser.email}`;
  }

  async function verifyAdmin(user) {
    if (!user) return false;
    const { data, error } = await client.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return !error && Boolean(data);
  }

  async function acceptSession(session) {
    if (!session?.user) { showLogin(); return; }
    if (!(await verifyAdmin(session.user))) {
      await client.auth.signOut();
      showLogin('This account is not on the admin allowlist.');
      return;
    }
    currentUser = session.user;
    showDashboard();
    await refreshAll();
  }

  async function initialize() {
    if (!configured || !window.supabase?.createClient) {
      $('#setupNotice').hidden = false;
      $('#loginButton').disabled = true;
      setStatus($('#loginStatus'), 'Complete the Supabase setup steps before signing in.', 'error');
      return;
    }
    client = window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    const { data, error } = await client.auth.getSession();
    if (error) showLogin('Could not read the admin session. Please sign in again.');
    else await acceptSession(data.session);
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') showLogin();
      if (event === 'SIGNED_IN' && session?.user?.id !== currentUser?.id) setTimeout(() => acceptSession(session), 0);
    });
  }

  $('#loginForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!client) return;
    const button = $('#loginButton');
    button.disabled = true; button.textContent = 'Signing in…'; setStatus($('#loginStatus'), '');
    const { data, error } = await client.auth.signInWithPassword({ email: $('#adminEmail').value.trim().toLowerCase(), password: $('#adminPassword').value });
    if (error) setStatus($('#loginStatus'), error.message || 'Sign in failed.', 'error');
    else if (!(await verifyAdmin(data.user))) { await client.auth.signOut(); setStatus($('#loginStatus'), 'This account is not on the admin allowlist.', 'error'); }
    else { currentUser = data.user; $('#loginForm').reset(); showDashboard(); await refreshAll(); }
    button.disabled = false; button.textContent = 'Sign in securely';
  });
  $('#signOutButton').addEventListener('click', async () => { await client?.auth.signOut(); currentUser = null; showLogin(); });

  $$('.admin-tabs [data-tab]').forEach(button => button.addEventListener('click', () => {
    const tab = button.dataset.tab;
    $$('.admin-tabs [data-tab]').forEach(item => { const active = item === button; item.classList.toggle('is-active', active); item.setAttribute('aria-selected', String(active)); });
    $$('[data-panel]').forEach(panel => { const active = panel.dataset.panel === tab; panel.classList.toggle('is-active', active); panel.hidden = !active; });
  }));

  async function loadClients() {
    const since = new Date();
    since.setDate(since.getDate() - 7);
    const [profileResult, planResult, scheduleResult, logResult, uploadResult, adminResult] = await Promise.all([
      client.from('profiles').select('id,email,full_name,age,last_seen_at,created_at').order('created_at', { ascending: false }),
      client.from('user_medicines').select('id,user_id,source_upload_id,name,dose,instructions,source,start_date,end_date,active,created_at').order('created_at', { ascending: false }),
      client.from('medicine_schedules').select('id,user_id,user_medicine_id,time_of_day,enabled,days_of_week'),
      client.from('dose_logs').select('id,user_id,schedule_id,dose_date,status,taken_at,snoozed_until').gte('dose_date', dateKey(since)).order('dose_date', { ascending: false }).limit(1500),
      client.from('medical_uploads').select('id,user_id,storage_path,original_name,mime_type,size_bytes,upload_type,clinic_name,doctor_name,notes,review_status,review_notes,created_at,reviewed_at').order('created_at', { ascending: false }),
      client.from('admins').select('user_id')
    ]);
    const failed = [profileResult, planResult, scheduleResult, logResult, uploadResult, adminResult].find(result => result.error);
    if (failed) {
      $('#clientDirectory').innerHTML = `<div class="admin-empty">Could not load clients: ${escapeHtml(failed.error.message)}</div>`;
      return;
    }
    const adminIds = new Set((adminResult.data || []).map(item => item.user_id));
    state.clients = (profileResult.data || []).filter(profile => !adminIds.has(profile.id));
    state.plans = planResult.data || [];
    state.schedules = scheduleResult.data || [];
    state.doseLogs = logResult.data || [];
    state.uploads = uploadResult.data || [];
    $('#clientCount').textContent = String(state.clients.length);
    $('#activePlanCount').textContent = String(state.plans.filter(item => item.active && !adminIds.has(item.user_id)).length);
    $('#pendingReviewCount').textContent = String(state.uploads.filter(item => item.review_status === 'pending' && !adminIds.has(item.user_id)).length);
    renderClients();
  }

  function renderClients() {
    const term = $('#clientSearch').value.trim().toLowerCase();
    const visible = state.clients.filter(profile => !term || `${profile.full_name} ${profile.email}`.toLowerCase().includes(term));
    if (!visible.length) {
      $('#clientDirectory').innerHTML = `<div class="admin-empty">${term ? 'No clients match that search.' : 'No client accounts yet.'}</div>`;
      return;
    }
    $('#clientDirectory').innerHTML = visible.map(profile => {
      const plans = state.plans.filter(item => item.user_id === profile.id && item.active).length;
      const uploads = state.uploads.filter(item => item.user_id === profile.id);
      const pending = uploads.filter(item => item.review_status === 'pending').length;
      return `<button class="client-directory-card" type="button" data-client-id="${escapeHtml(profile.id)}"><span class="client-directory-person"><strong>${escapeHtml(profile.full_name || 'Unnamed client')}</strong><span>${escapeHtml(profile.email)} · Age ${escapeHtml(profile.age || '—')}</span></span><span class="client-directory-metric"><small>Active medicines</small><strong>${plans}</strong></span><span class="client-directory-metric"><small>Uploads</small><strong>${uploads.length}${pending ? ` · ${pending} pending` : ''}</strong></span><span class="client-directory-metric"><small>Last seen</small><strong>${escapeHtml(readableMoment(profile.last_seen_at))}</strong></span><span class="client-open">›</span></button>`;
    }).join('');
  }
  $('#clientSearch').addEventListener('input', renderClients);
  $('#clientDirectory').addEventListener('click', event => {
    const card = event.target.closest('[data-client-id]');
    if (card) openClient(card.dataset.clientId);
  });

  function renderClientPlan(clientId) {
    const plans = state.plans.filter(item => item.user_id === clientId);
    const logs = state.doseLogs.filter(item => item.user_id === clientId);
    $('#detailAdherence').innerHTML = `<article><small>Taken · 7 days</small><strong>${logs.filter(item => item.status === 'taken').length}</strong></article><article><small>Snoozed</small><strong>${logs.filter(item => item.status === 'snoozed').length}</strong></article><article><small>Skipped</small><strong>${logs.filter(item => item.status === 'skipped').length}</strong></article>`;
    if (!plans.length) { $('#detailPlan').innerHTML = '<div class="admin-empty">This client has not added a medicine yet.</div>'; return; }
    $('#detailPlan').innerHTML = plans.map(plan => {
      const schedule = state.schedules.find(item => item.user_medicine_id === plan.id);
      const latestLog = schedule ? logs.find(item => item.schedule_id === schedule.id) : null;
      return `<article class="detail-medicine"><div><h3>${escapeHtml(plan.name)} · ${escapeHtml(plan.dose)}</h3><p>${escapeHtml(plan.instructions || 'As directed')} · ${escapeHtml(plan.source)} · ${escapeHtml(readableDate(plan.start_date))} to ${escapeHtml(readableDate(plan.end_date))}${latestLog ? ` · Last log: ${escapeHtml(latestLog.status)} on ${escapeHtml(readableDate(latestLog.dose_date))}` : ''}</p></div><span>${plan.active ? (schedule ? escapeHtml(displayTime(schedule.time_of_day)) : 'No time') : 'Paused'}</span></article>`;
    }).join('');
  }

  async function renderClientUploads(clientId) {
    const uploads = state.uploads.filter(item => item.user_id === clientId);
    const logs = state.doseLogs.filter(item => item.user_id === clientId);
    if (!uploads.length) { $('#detailUploads').innerHTML = '<div class="admin-empty">This client has not uploaded a file.</div>'; return; }
    $('#detailUploads').innerHTML = '<div class="admin-empty">Creating private previews…</div>';
    const withUrls = await Promise.all(uploads.map(async upload => {
      const result = await client.storage.from('medical-uploads').createSignedUrl(upload.storage_path, 1800);
      return { ...upload, signed_url: result.data?.signedUrl || '' };
    }));
    $('#detailUploads').innerHTML = withUrls.map(upload => {
      const image = upload.mime_type.startsWith('image/');
      const preview = upload.signed_url ? `<a class="detail-file-preview" href="${escapeHtml(upload.signed_url)}" target="_blank" rel="noopener">${image ? `<img src="${escapeHtml(upload.signed_url)}" alt="${escapeHtml(upload.original_name)}">` : 'OPEN PDF'}</a>` : '<span class="detail-file-preview">NO PREVIEW</span>';
      return `<article class="detail-upload">${preview}<div class="detail-upload-copy"><h3>${escapeHtml(upload.original_name)}</h3><p>${escapeHtml(typeName(upload.upload_type))} · ${escapeHtml(readableMoment(upload.created_at))}</p>${upload.clinic_name || upload.doctor_name ? `<p>${escapeHtml(upload.clinic_name || 'Clinic not specified')}${upload.doctor_name ? ` · Dr. ${escapeHtml(upload.doctor_name)}` : ''}</p>` : ''}${upload.notes ? `<p><strong>Client note:</strong> ${escapeHtml(upload.notes)}</p>` : ''}<form class="review-form" data-review-upload="${escapeHtml(upload.id)}"><label><span>Status</span><select name="status"><option value="pending"${upload.review_status === 'pending' ? ' selected' : ''}>Pending</option><option value="reviewed"${upload.review_status === 'reviewed' ? ' selected' : ''}>Reviewed</option><option value="needs_information"${upload.review_status === 'needs_information' ? ' selected' : ''}>Needs information</option></select></label><label><span>Review note visible to client</span><input name="notes" maxlength="1600" value="${escapeHtml(upload.review_notes)}" placeholder="Optional note"></label><button type="submit">Save review</button></form></div></article>`;
    }).join('');
  }

  async function openClient(clientId) {
    const profile = state.clients.find(item => item.id === clientId);
    if (!profile) return;
    state.selectedClientId = clientId;
    const plans = state.plans.filter(item => item.user_id === clientId);
    const uploads = state.uploads.filter(item => item.user_id === clientId);
    $('#detailClientName').textContent = profile.full_name || 'Unnamed client';
    $('#detailClientMeta').textContent = `${profile.email} · Age ${profile.age || 'not provided'} · Joined ${readableDate(String(profile.created_at).slice(0, 10))}`;
    $('#detailSummary').innerHTML = `<article><small>Active medicines</small><strong>${plans.filter(item => item.active).length}</strong></article><article><small>Private uploads</small><strong>${uploads.length} · ${uploads.filter(item => item.review_status === 'pending').length} pending</strong></article><article><small>Taken · 7 days</small><strong>${logs.filter(item => item.status === 'taken').length}</strong></article><article><small>Last seen</small><strong>${escapeHtml(readableMoment(profile.last_seen_at))}</strong></article>`;
    $('#assignClientId').value = clientId;
    $('#assignStart').value = dateKey();
    $('#assignUpload').innerHTML = `<option value="">No related upload</option>${uploads.map(upload => `<option value="${escapeHtml(upload.id)}">${escapeHtml(upload.original_name)}</option>`).join('')}`;
    renderClientPlan(clientId);
    $('#clientDetailDialog').showModal();
    await renderClientUploads(clientId);
  }
  $('#closeClientDetail').addEventListener('click', () => $('#clientDetailDialog').close());
  $$('.detail-tabs [data-detail-tab]').forEach(button => button.addEventListener('click', () => {
    const tab = button.dataset.detailTab;
    $$('.detail-tabs [data-detail-tab]').forEach(item => item.classList.toggle('is-active', item === button));
    $$('[data-detail-panel]').forEach(panel => { panel.hidden = panel.dataset.detailPanel !== tab; });
  }));
  $('#clientDetailDialog').addEventListener('click', event => {
    if (event.target === $('#clientDetailDialog')) $('#clientDetailDialog').close();
  });
  $('#clientDetailDialog').addEventListener('submit', async event => {
    const form = event.target.closest('[data-review-upload]');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true; button.textContent = 'Saving…';
    const status = form.elements.status.value;
    const payload = { review_status: status, review_notes: form.elements.notes.value.trim(), reviewed_by: status === 'pending' ? null : currentUser.id, reviewed_at: status === 'pending' ? null : new Date().toISOString() };
    const { data, error } = await client.from('medical_uploads').update(payload).eq('id', form.dataset.reviewUpload).select().single();
    if (error) toast('Review update failed', error.message);
    else {
      state.uploads = state.uploads.map(item => item.id === data.id ? data : item);
      $('#pendingReviewCount').textContent = String(state.uploads.filter(item => item.review_status === 'pending').length);
      renderClients();
      toast('Review saved', 'The status and note are now visible to the client.');
      await renderClientUploads(state.selectedClientId);
    }
  });

  $('#assignMedicineForm').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('#assignButton');
    button.disabled = true; button.textContent = 'Assigning…'; setStatus($('#assignStatus'), '');
    const userId = $('#assignClientId').value;
    const medicineResult = await client.from('user_medicines').insert({ user_id: userId, source_upload_id: $('#assignUpload').value || null, name: $('#assignName').value.trim(), dose: $('#assignDose').value.trim(), instructions: $('#assignInstructions').value.trim() || 'As directed', source: 'admin', start_date: $('#assignStart').value, active: true, created_by: currentUser.id }).select().single();
    if (medicineResult.error) {
      setStatus($('#assignStatus'), medicineResult.error.message, 'error');
      button.disabled = false; button.textContent = 'Assign to client plan'; return;
    }
    const scheduleResult = await client.from('medicine_schedules').insert({ user_id: userId, user_medicine_id: medicineResult.data.id, time_of_day: $('#assignTime').value, days_of_week: [0,1,2,3,4,5,6], enabled: true }).select().single();
    if (scheduleResult.error) {
      await client.from('user_medicines').delete().eq('id', medicineResult.data.id);
      setStatus($('#assignStatus'), scheduleResult.error.message, 'error');
      button.disabled = false; button.textContent = 'Assign to client plan'; return;
    }
    state.plans.unshift(medicineResult.data); state.schedules.push(scheduleResult.data);
    $('#assignMedicineForm').reset(); $('#assignClientId').value = userId; $('#assignStart').value = dateKey(); $('#assignTime').value = '08:00';
    setStatus($('#assignStatus'), 'Medicine and daily reminder assigned.', 'success');
    button.disabled = false; button.textContent = 'Assign to client plan';
    $('#activePlanCount').textContent = String(state.plans.filter(item => item.active).length);
    renderClientPlan(userId); renderClients(); toast('Medicine assigned', 'It is now visible in the client dashboard.');
  });

  async function loadMessages() {
    const { data, error } = await client.from('contact_messages').select('id,name,email,message,status,created_at').order('created_at', { ascending: false }).limit(250);
    if (error) { $('#messageList').innerHTML = `<div class="admin-empty">Could not load enquiries: ${escapeHtml(error.message)}</div>`; return; }
    state.messages = data || []; renderMessages();
  }
  function renderMessages() {
    const filter = $('#messageFilter').value;
    const visible = state.messages.filter(message => filter === 'all' || message.status === filter);
    $('#messageCount').textContent = String(state.messages.length);
    $('#newMessageCount').textContent = `${state.messages.filter(message => message.status === 'new').length} new`;
    if (!visible.length) { $('#messageList').innerHTML = '<div class="admin-empty">No enquiries match this filter.</div>'; return; }
    $('#messageList').innerHTML = visible.map(message => `<article class="message-card"><div class="message-person"><strong>${escapeHtml(message.name)}</strong><a href="mailto:${encodeURIComponent(message.email)}">${escapeHtml(message.email)}</a><time datetime="${escapeHtml(message.created_at)}">${escapeHtml(readableMoment(message.created_at))}</time></div><p class="message-body">${escapeHtml(message.message)}</p><div class="message-actions"><span class="message-status ${escapeHtml(message.status)}">${escapeHtml(message.status)}</span><button type="button" data-message-action="reply" data-id="${escapeHtml(message.id)}">Reply</button>${message.status !== 'read' ? `<button type="button" data-message-action="read" data-id="${escapeHtml(message.id)}">Mark read</button>` : ''}${message.status !== 'archived' ? `<button type="button" data-message-action="archived" data-id="${escapeHtml(message.id)}">Archive</button>` : `<button type="button" data-message-action="read" data-id="${escapeHtml(message.id)}">Restore</button>`}</div></article>`).join('');
  }
  $('#messageFilter').addEventListener('change', renderMessages);
  $('#messageList').addEventListener('click', async event => {
    const button = event.target.closest('[data-message-action]');
    if (!button) return;
    const message = state.messages.find(item => item.id === button.dataset.id);
    if (!message) return;
    if (button.dataset.messageAction === 'reply') { location.href = `mailto:${message.email}?subject=${encodeURIComponent('Re: Your MediScan enquiry')}`; return; }
    button.disabled = true;
    const status = button.dataset.messageAction;
    const { error } = await client.from('contact_messages').update({ status }).eq('id', message.id);
    if (error) toast('Update failed', error.message); else { message.status = status; renderMessages(); toast('Enquiry updated', `Status changed to ${status}.`); }
  });

  async function loadMedicines() {
    const { data, error } = await client.from('medicines').select('id,name,category,strength,timing,summary,safety_note,source_url,is_published,updated_at').order('name');
    if (error) { $('#medicineAdminList').innerHTML = `<div class="admin-empty">Could not load medicine guides: ${escapeHtml(error.message)}</div>`; return; }
    state.medicines = data || []; renderMedicineList();
  }
  function renderMedicineList() {
    if (!state.medicines.length) { $('#medicineAdminList').innerHTML = '<div class="admin-empty">No medicine guides yet.</div>'; return; }
    $('#medicineAdminList').innerHTML = state.medicines.map(record => `<button class="medicine-admin-card${record.id === activeMedicineId ? ' is-active' : ''}" type="button" data-record-id="${escapeHtml(record.id)}"><div><strong>${escapeHtml(record.name)}</strong><span class="${record.is_published ? 'published' : ''}">${record.is_published ? 'Published' : 'Draft'}</span></div><p>${escapeHtml(record.summary)}</p></button>`).join('');
  }
  function resetEditor() {
    activeMedicineId = null; $('#medicineEditor').reset(); $('#medicineRecordId').value = ''; $('#editorMode').textContent = 'NEW RECORD'; $('#editorTitle').textContent = 'Create medicine guide'; $('#saveRecordButton').textContent = 'Save guide'; $('#deleteRecordButton').hidden = true; setStatus($('#editorStatus'), ''); renderMedicineList();
  }
  function populateEditor(record) {
    activeMedicineId = record.id; $('#medicineRecordId').value = record.id; $('#recordName').value = record.name || ''; $('#recordCategory').value = record.category || ''; $('#recordStrength').value = record.strength || ''; $('#recordTiming').value = record.timing || ''; $('#recordSummary').value = record.summary || ''; $('#recordSafety').value = record.safety_note || ''; $('#recordSource').value = record.source_url || ''; $('#recordPublished').checked = Boolean(record.is_published); $('#editorMode').textContent = 'EDIT RECORD'; $('#editorTitle').textContent = record.name; $('#saveRecordButton').textContent = 'Update guide'; $('#deleteRecordButton').hidden = false; setStatus($('#editorStatus'), ''); renderMedicineList();
  }
  $('#newMedicineButton').addEventListener('click', () => { resetEditor(); $('#recordName').focus(); });
  $('#medicineAdminList').addEventListener('click', event => { const record = state.medicines.find(item => item.id === event.target.closest('[data-record-id]')?.dataset.recordId); if (record) populateEditor(record); });
  $('#medicineEditor').addEventListener('submit', async event => {
    event.preventDefault(); const id = $('#medicineRecordId').value;
    const payload = { name: $('#recordName').value.trim(), category: $('#recordCategory').value.trim() || 'Medicine guide', strength: $('#recordStrength').value.trim() || 'Check your label', timing: $('#recordTiming').value.trim() || 'Follow your prescription label', summary: $('#recordSummary').value.trim(), safety_note: $('#recordSafety').value.trim(), source_url: $('#recordSource').value.trim() || null, is_published: $('#recordPublished').checked, updated_by: currentUser.id };
    const button = $('#saveRecordButton'); button.disabled = true; button.textContent = 'Saving…';
    const result = id ? await client.from('medicines').update(payload).eq('id', id).select().single() : await client.from('medicines').insert({ ...payload, created_by: currentUser.id }).select().single();
    if (result.error) setStatus($('#editorStatus'), result.error.message, 'error'); else { setStatus($('#editorStatus'), 'Medicine guide saved.', 'success'); await loadMedicines(); populateEditor(result.data); }
    button.disabled = false; button.textContent = id ? 'Update guide' : 'Save guide';
  });
  $('#deleteRecordButton').addEventListener('click', async () => {
    const id = $('#medicineRecordId').value; const record = state.medicines.find(item => item.id === id);
    if (!record || !confirm(`Delete the guide for ${record.name}?`)) return;
    const { error } = await client.from('medicines').delete().eq('id', id);
    if (error) setStatus($('#editorStatus'), error.message, 'error'); else { resetEditor(); await loadMedicines(); toast('Medicine guide deleted', `${record.name} was removed.`); }
  });

  async function loadSettings() {
    const { data, error } = await client.from('site_settings').select('key,value');
    if (error) { setStatus($('#settingsStatus'), error.message, 'error'); return; }
    const settings = Object.fromEntries((data || []).map(item => [item.key, item.value]));
    $('#settingEmail').value = settings.contact_email || 'dharmsenjaliya2@gmail.com'; $('#settingBadge').value = settings.hero_badge || 'Personal medicine tracking · Mobile ready'; $('#settingAnnouncement').value = settings.announcement || '';
  }
  $('#settingsEditor').addEventListener('submit', async event => {
    event.preventDefault(); const rows = [{ key: 'contact_email', value: $('#settingEmail').value.trim(), updated_by: currentUser.id }, { key: 'hero_badge', value: $('#settingBadge').value.trim(), updated_by: currentUser.id }, { key: 'announcement', value: $('#settingAnnouncement').value.trim(), updated_by: currentUser.id }];
    const button = $('#settingsEditor button[type="submit"]'); button.disabled = true; button.textContent = 'Saving…';
    const { error } = await client.from('site_settings').upsert(rows, { onConflict: 'key' }); setStatus($('#settingsStatus'), error ? error.message : 'Site settings saved.', error ? 'error' : 'success'); button.disabled = false; button.textContent = 'Save settings';
  });

  async function refreshAll() {
    if (!client || !currentUser) return;
    $('#refreshAdmin').disabled = true;
    await Promise.all([loadClients(), loadMessages(), loadMedicines(), loadSettings()]);
    $('#refreshAdmin').disabled = false;
  }
  $('#refreshAdmin').addEventListener('click', refreshAll);
  initialize();
})();
