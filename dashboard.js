(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const config = window.MEDISCAN_CONFIG || {};
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(config.supabaseUrl || '')
    && (/^sb_publishable_/i.test(config.supabasePublishableKey || '') || /^eyJ/.test(config.supabasePublishableKey || ''));
  const state = { user: null, profile: null, medicines: [], schedules: [], logs: [], uploads: [], library: [], next: null };
  let client = null;
  let reminderTimer = null;
  let selectedMedicalFile = null;

  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
  const dateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const readableDate = value => new Intl.DateTimeFormat([], { dateStyle: 'medium' }).format(new Date(`${value}T12:00:00`));
  const readableMoment = value => new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
  const typeName = value => ({ medicine_photo: 'Medicine photo', prescription: 'Prescription / medicine list', clinic_document: 'Clinic document' })[value] || 'Medical file';
  const uniqueFileId = () => {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };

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
    window.setTimeout(() => item.remove(), 4300);
  }

  function timeDate(time, base = new Date()) {
    const [hours, minutes] = String(time || '00:00').split(':').map(Number);
    const result = new Date(base);
    result.setHours(hours || 0, minutes || 0, 0, 0);
    return result;
  }

  function displayTime(time) {
    return new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(timeDate(time));
  }

  function getSchedule(medicineId) {
    return state.schedules.find(item => item.user_medicine_id === medicineId);
  }

  function getTodayPlan() {
    const today = dateKey();
    const weekday = new Date().getDay();
    const now = new Date();
    return state.schedules
      .filter(schedule => schedule.enabled && (schedule.days_of_week || []).includes(weekday))
      .map(schedule => {
        const medicine = state.medicines.find(item => item.id === schedule.user_medicine_id);
        if (!medicine || !medicine.active || medicine.start_date > today || (medicine.end_date && medicine.end_date < today)) return null;
        const log = state.logs.find(item => item.schedule_id === schedule.id && item.dose_date === today);
        let dueAt = timeDate(schedule.time_of_day);
        if (log?.status === 'snoozed' && log.snoozed_until && new Date(log.snoozed_until) > now) dueAt = new Date(log.snoozed_until);
        const difference = dueAt.getTime() - now.getTime();
        let status = 'later';
        if (log?.status === 'taken') status = 'taken';
        else if (log?.status === 'skipped') status = 'skipped';
        else if (log?.status === 'snoozed' && new Date(log.snoozed_until) > now) status = 'snoozed';
        else if (difference < -30 * 60000) status = 'overdue';
        else if (difference <= 5 * 60000) status = 'due';
        return { schedule, medicine, log, dueAt, status };
      })
      .filter(Boolean)
      .sort((a, b) => a.dueAt - b.dueAt);
  }

  function renderHeader() {
    const name = state.profile?.full_name || state.user?.user_metadata?.full_name || 'Client';
    const firstName = name.split(/\s+/)[0] || 'there';
    const hour = new Date().getHours();
    const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    $('#headerName').textContent = name;
    $('#clientAvatar').textContent = name.charAt(0).toUpperCase() || 'M';
    $('#welcomeHeading').textContent = `${greeting}, ${firstName}.`;
    $('#todayText').textContent = new Intl.DateTimeFormat([], { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()).toUpperCase();
  }

  function renderOverview() {
    const plan = getTodayPlan();
    const completed = plan.filter(item => item.status === 'taken').length;
    const pendingUploads = state.uploads.filter(item => item.review_status === 'pending').length;
    const next = plan.find(item => !['taken', 'skipped'].includes(item.status));
    state.next = next || null;
    $('#todayDoseCount').textContent = String(plan.length);
    $('#takenDoseCount').textContent = String(completed);
    $('#pendingUploadCount').textContent = String(pendingUploads);
    $('#adherenceCaption').textContent = plan.length ? `${Math.round((completed / plan.length) * 100)}% completed today` : 'Nothing scheduled';

    if (next) {
      const timing = displayTime(`${String(next.dueAt.getHours()).padStart(2, '0')}:${String(next.dueAt.getMinutes()).padStart(2, '0')}`);
      $('#nextDoseStat').textContent = timing;
      $('#nextDoseCaption').textContent = next.medicine.name;
      $('#nextDoseTime').textContent = timing;
      $('#nextDoseName').textContent = next.medicine.name;
      $('#nextDoseMeta').textContent = `${next.medicine.dose} · ${next.medicine.instructions || 'As directed'}`;
      $('#takeNextButton').disabled = false;
      $('#snoozeNextButton').disabled = false;
    } else {
      $('#nextDoseStat').textContent = 'Clear';
      $('#nextDoseCaption').textContent = plan.length ? 'All doses handled' : 'No medicine today';
      $('#nextDoseTime').textContent = '—';
      $('#nextDoseName').textContent = plan.length ? 'Today is complete' : 'No dose scheduled';
      $('#nextDoseMeta').textContent = plan.length ? 'Your logged doses are up to date.' : 'Add a medicine and reminder time to begin.';
      $('#takeNextButton').disabled = true;
      $('#snoozeNextButton').disabled = true;
    }

    if (!plan.length) {
      $('#todayTimeline').innerHTML = '<div class="client-empty">No medicines are scheduled today. Add one from your official label to start.</div>';
      return;
    }
    $('#todayTimeline').innerHTML = plan.map(item => {
      const time = displayTime(item.schedule.time_of_day);
      const meta = `${item.medicine.dose} · ${item.medicine.instructions || 'As directed'}`;
      const actions = item.status === 'taken'
        ? `<span class="client-dose-status">Taken</span><button type="button" data-dose-action="undo" data-schedule-id="${escapeHtml(item.schedule.id)}">Undo</button>`
        : item.status === 'skipped'
          ? `<span class="client-dose-status">Skipped</span><button type="button" data-dose-action="undo" data-schedule-id="${escapeHtml(item.schedule.id)}">Undo</button>`
          : `<button class="primary" type="button" data-dose-action="taken" data-schedule-id="${escapeHtml(item.schedule.id)}">Taken</button><button type="button" data-dose-action="snoozed" data-schedule-id="${escapeHtml(item.schedule.id)}">+10m</button>`;
      return `<article class="client-dose is-${escapeHtml(item.status)}"><time>${escapeHtml(time)}</time><span class="client-dose-point"></span><div class="client-dose-copy"><strong>${escapeHtml(item.medicine.name)}</strong><span>${escapeHtml(meta)}${item.status === 'snoozed' ? ` · Snoozed until ${escapeHtml(displayTime(`${String(item.dueAt.getHours()).padStart(2, '0')}:${String(item.dueAt.getMinutes()).padStart(2, '0')}`))}` : ''}</span></div><div class="client-dose-actions">${actions}</div></article>`;
    }).join('');
  }

  function renderMedicines() {
    if (!state.medicines.length) {
      $('#medicinePlanList').innerHTML = '<div class="client-empty">Your medicine plan is empty. Add the first entry using your prescription or package label.</div>';
      return;
    }
    $('#medicinePlanList').innerHTML = state.medicines.map(medicine => {
      const schedule = getSchedule(medicine.id);
      const source = ({ admin: 'Admin reviewed', prescription: 'Prescription', library: 'Medicine guide', self: 'Added by you' })[medicine.source] || 'Personal entry';
      return `<article class="plan-card${medicine.active ? '' : ' is-paused'}"><div class="plan-card-head"><div><h2>${escapeHtml(medicine.name)}</h2><p>${escapeHtml(medicine.dose)}</p></div><span class="plan-state${medicine.active ? '' : ' paused'}">${medicine.active ? 'Active' : 'Paused'}</span></div><div class="plan-meta"><div><small>Reminder</small><strong>${schedule ? escapeHtml(displayTime(schedule.time_of_day)) : 'Not set'}</strong></div><div><small>Source</small><strong>${escapeHtml(source)}</strong></div><div><small>Starts</small><strong>${escapeHtml(readableDate(medicine.start_date))}</strong></div><div><small>Ends</small><strong>${medicine.end_date ? escapeHtml(readableDate(medicine.end_date)) : 'Ongoing'}</strong></div></div><p class="plan-instruction">${escapeHtml(medicine.instructions || 'As directed')}</p><div class="plan-actions"><button type="button" data-plan-action="edit" data-id="${escapeHtml(medicine.id)}">Edit</button><button type="button" data-plan-action="toggle" data-id="${escapeHtml(medicine.id)}">${medicine.active ? 'Pause' : 'Resume'}</button><button class="delete" type="button" data-plan-action="delete" data-id="${escapeHtml(medicine.id)}">Delete</button></div></article>`;
    }).join('');
  }

  function renderUploads() {
    if (!state.uploads.length) {
      $('#uploadList').innerHTML = '<div class="client-empty">No files yet. Upload a current medicine photo or a clinic medicine list for organized review.</div>';
      return;
    }
    $('#uploadList').innerHTML = state.uploads.map(upload => {
      const isImage = upload.mime_type.startsWith('image/');
      const preview = upload.signed_url
        ? `<a class="upload-preview" href="${escapeHtml(upload.signed_url)}" target="_blank" rel="noopener">${isImage ? `<img src="${escapeHtml(upload.signed_url)}" alt="Preview of ${escapeHtml(upload.original_name)}">` : 'PDF'}</a>`
        : '<span class="upload-preview">FILE</span>';
      return `<article class="upload-card">${preview}<div class="upload-copy"><strong>${escapeHtml(upload.original_name)}</strong><span>${escapeHtml(typeName(upload.upload_type))} · ${escapeHtml(readableMoment(upload.created_at))}</span><div class="review-chip ${escapeHtml(upload.review_status)}">${escapeHtml(upload.review_status.replace('_', ' '))}</div>${upload.review_notes ? `<small><strong>Admin note:</strong> ${escapeHtml(upload.review_notes)}</small>` : ''}</div><button class="upload-delete" type="button" data-upload-delete="${escapeHtml(upload.id)}" aria-label="Delete ${escapeHtml(upload.original_name)}">×</button></article>`;
    }).join('');
  }

  function renderLibrary() {
    const term = ($('#librarySearch')?.value || '').trim().toLowerCase();
    const visible = state.library.filter(item => !term || `${item.name} ${item.category} ${item.summary}`.toLowerCase().includes(term));
    if (!visible.length) {
      $('#clientLibrary').innerHTML = '<div class="client-empty">No source-linked medicine guide matches that search. MediScan will not invent information for an unknown medicine.</div>';
      return;
    }
    $('#clientLibrary').innerHTML = visible.map(item => `<article class="guide-card"><header><h2>${escapeHtml(item.name)}</h2><span>${escapeHtml(item.category)}</span></header><p>${escapeHtml(item.summary)}</p><div class="guide-safety"><strong>Safety:</strong> ${escapeHtml(item.safety_note)}</div><div class="guide-actions"><button class="button button-primary" type="button" data-library-add="${escapeHtml(item.id)}">Add to my plan</button>${item.source_url ? `<a class="button button-secondary" href="${escapeHtml(item.source_url)}" target="_blank" rel="noopener">Official source ↗</a>` : ''}</div></article>`).join('');
  }

  function renderProfile() {
    $('#profileName').value = state.profile?.full_name || '';
    $('#profileAge').value = state.profile?.age || '';
    $('#profileEmail').value = state.user?.email || state.profile?.email || '';
  }

  function renderAll() {
    renderHeader();
    renderOverview();
    renderMedicines();
    renderUploads();
    renderLibrary();
    renderProfile();
  }

  async function ensureProfile() {
    const { data, error } = await client.from('profiles').select('id,email,full_name,age,consent_at,last_seen_at,created_at').eq('id', state.user.id).maybeSingle();
    if (error) throw error;
    if (data) {
      state.profile = data;
      await client.from('profiles').update({ last_seen_at: new Date().toISOString(), email: state.user.email || data.email }).eq('id', state.user.id);
      return;
    }
    const metadata = state.user.user_metadata || {};
    const fallback = { id: state.user.id, email: state.user.email || '', full_name: metadata.full_name || '', age: Number(metadata.age) || null, last_seen_at: new Date().toISOString() };
    const created = await client.from('profiles').insert(fallback).select().single();
    if (created.error) throw created.error;
    state.profile = created.data;
  }

  async function loadData() {
    await ensureProfile();
    const today = dateKey();
    const [medicineResult, scheduleResult, logResult, uploadResult, libraryResult] = await Promise.all([
      client.from('user_medicines').select('id,user_id,library_id,source_upload_id,name,dose,instructions,source,start_date,end_date,active,created_at').order('created_at', { ascending: false }),
      client.from('medicine_schedules').select('id,user_id,user_medicine_id,time_of_day,days_of_week,enabled').order('time_of_day'),
      client.from('dose_logs').select('id,user_id,schedule_id,dose_date,status,taken_at,snoozed_until,note').eq('dose_date', today),
      client.from('medical_uploads').select('id,user_id,storage_path,original_name,mime_type,size_bytes,upload_type,clinic_name,doctor_name,notes,review_status,review_notes,created_at').order('created_at', { ascending: false }),
      client.from('medicines').select('id,name,category,strength,timing,summary,safety_note,source_url').eq('is_published', true).order('name')
    ]);
    const failed = [medicineResult, scheduleResult, logResult, uploadResult, libraryResult].find(result => result.error);
    if (failed) throw failed.error;
    state.medicines = medicineResult.data || [];
    state.schedules = scheduleResult.data || [];
    state.logs = logResult.data || [];
    state.library = libraryResult.data || [];
    state.uploads = await Promise.all((uploadResult.data || []).map(async upload => {
      const signed = await client.storage.from('medical-uploads').createSignedUrl(upload.storage_path, 3600);
      return { ...upload, signed_url: signed.data?.signedUrl || '' };
    }));
    renderAll();
  }

  function switchView(view) {
    const valid = ['overview', 'medicines', 'uploads', 'library', 'profile'];
    if (!valid.includes(view)) view = 'overview';
    $$('[data-view]').forEach(panel => {
      const active = panel.dataset.view === view;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
    });
    $$('[data-view-button]').forEach(button => button.classList.toggle('is-active', button.dataset.viewButton === view));
    try { history.replaceState(null, '', view === 'overview' ? window.location.pathname : `#${view}`); } catch { /* embedded previews may not own history */ }
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  async function saveDose(scheduleId, action) {
    const existing = state.logs.find(item => item.schedule_id === scheduleId && item.dose_date === dateKey());
    if (action === 'undo') {
      if (!existing) return;
      const { error } = await client.from('dose_logs').delete().eq('id', existing.id);
      if (error) return toast('Could not update dose', error.message);
      state.logs = state.logs.filter(item => item.id !== existing.id);
      renderOverview();
      toast('Dose reset', 'The dose is waiting again.');
      return;
    }
    const payload = {
      user_id: state.user.id,
      schedule_id: scheduleId,
      dose_date: dateKey(),
      status: action,
      taken_at: action === 'taken' ? new Date().toISOString() : null,
      snoozed_until: action === 'snoozed' ? new Date(Date.now() + 10 * 60000).toISOString() : null
    };
    const { data, error } = await client.from('dose_logs').upsert(payload, { onConflict: 'schedule_id,dose_date' }).select().single();
    if (error) return toast('Could not update dose', error.message);
    state.logs = state.logs.filter(item => item.schedule_id !== scheduleId || item.dose_date !== dateKey());
    state.logs.push(data);
    renderOverview();
    toast(action === 'taken' ? 'Dose marked taken' : 'Reminder snoozed', action === 'taken' ? 'Today’s progress was saved.' : 'We will check again in 10 minutes while MediScan is active.');
  }

  function openMedicine(medicine = null, library = null) {
    const form = $('#medicineDialogForm');
    form.reset();
    setStatus($('#planStatus'), '');
    $('#planMedicineId').value = medicine?.id || '';
    $('#planLibraryId').value = medicine?.library_id || library?.id || '';
    $('#planName').value = medicine?.name || library?.name || '';
    $('#planDose').value = medicine?.dose || '';
    $('#planInstructions').value = medicine?.instructions || library?.timing || 'As directed';
    $('#planTime').value = getSchedule(medicine?.id)?.time_of_day?.slice(0, 5) || '08:00';
    $('#planStart').value = medicine?.start_date || dateKey();
    $('#planEnd').value = medicine?.end_date || '';
    $('#planEnd').min = $('#planStart').value;
    $('#medicineDialogKicker').textContent = medicine ? 'EDIT MEDICINE' : library ? 'FROM MEDICINE GUIDE' : 'NEW MEDICINE';
    $('#medicineDialogTitle').textContent = medicine ? medicine.name : 'Add to my plan';
    $('#savePlanButton').textContent = medicine ? 'Update medicine' : 'Save medicine';
    $('#medicineDialog').showModal();
    window.setTimeout(() => $('#planName').focus(), 50);
  }

  async function saveMedicinePlan() {
    const form = $('#medicineDialogForm');
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const button = $('#savePlanButton');
    const id = $('#planMedicineId').value;
    const libraryId = $('#planLibraryId').value || null;
    const medicinePayload = {
      user_id: state.user.id,
      name: $('#planName').value.trim(),
      dose: $('#planDose').value.trim(),
      instructions: $('#planInstructions').value.trim() || 'As directed',
      start_date: $('#planStart').value,
      end_date: $('#planEnd').value || null,
      active: true
    };
    button.disabled = true;
    button.textContent = 'Saving…';
    setStatus($('#planStatus'), '');
    let medicine;
    if (id) {
      const result = await client.from('user_medicines').update(medicinePayload).eq('id', id).select().single();
      if (result.error) {
        setStatus($('#planStatus'), result.error.message, 'error');
        button.disabled = false;
        button.textContent = 'Update medicine';
        return;
      }
      medicine = result.data;
    } else {
      const result = await client.from('user_medicines').insert({ ...medicinePayload, library_id: libraryId, source: libraryId ? 'library' : 'self', created_by: state.user.id }).select().single();
      if (result.error) {
        setStatus($('#planStatus'), result.error.message, 'error');
        button.disabled = false;
        button.textContent = 'Save medicine';
        return;
      }
      medicine = result.data;
    }
    const currentSchedule = getSchedule(id || medicine.id);
    const schedulePayload = { user_id: state.user.id, user_medicine_id: medicine.id, time_of_day: $('#planTime').value, days_of_week: [0, 1, 2, 3, 4, 5, 6], enabled: true };
    const scheduleResult = currentSchedule
      ? await client.from('medicine_schedules').update(schedulePayload).eq('id', currentSchedule.id).select().single()
      : await client.from('medicine_schedules').insert(schedulePayload).select().single();
    if (scheduleResult.error) {
      if (!id) await client.from('user_medicines').delete().eq('id', medicine.id);
      setStatus($('#planStatus'), scheduleResult.error.message, 'error');
      button.disabled = false;
      button.textContent = id ? 'Update medicine' : 'Save medicine';
      return;
    }
    $('#medicineDialog').close();
    await loadData();
    toast(id ? 'Medicine updated' : 'Medicine added', `${medicine.name} is in your personal plan.`);
    button.disabled = false;
  }

  async function requestNotifications() {
    if (!('Notification' in window)) return toast('Alerts unavailable', 'This browser does not support notifications.');
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      toast('Browser alerts enabled', 'Keep MediScan open or installed for best-effort reminders.');
      try {
        const registration = await navigator.serviceWorker?.ready;
        await registration?.showNotification('MediScan alerts are ready', { body: 'Dose reminders will appear while the app is active.', icon: 'assets/icon.svg', tag: 'mediscan-ready' });
      } catch { /* permission is still enabled */ }
    } else toast('Alerts not enabled', 'You can change notification permission in browser settings.');
  }

  async function reminderCheck() {
    renderOverview();
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const next = state.next;
    if (!next || next.status === 'later') return;
    const marker = `mediscan:${state.user.id}:${dateKey()}:${next.schedule.id}:${next.dueAt.getTime()}`;
    try {
      if (localStorage.getItem(marker)) return;
      localStorage.setItem(marker, '1');
    } catch { /* private browsing may limit local storage */ }
    const title = `${next.medicine.name} reminder`;
    const options = { body: `${next.medicine.dose} · ${next.medicine.instructions || 'Follow your label'}`, icon: 'assets/icon.svg', tag: marker };
    try {
      const registration = await navigator.serviceWorker?.ready;
      if (registration) await registration.showNotification(title, options);
      else new Notification(title, options);
    } catch { /* notification failures never block tracking */ }
  }

  async function signOut() {
    if (reminderTimer) window.clearInterval(reminderTimer);
    await client.auth.signOut();
    window.location.replace('signin.html');
  }

  async function initialize() {
    if (!configured || !window.supabase?.createClient) {
      $('#clientBoot').hidden = true;
      $('#clientSetup').hidden = false;
      return;
    }
    client = window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    const { data, error } = await client.auth.getSession();
    if (error || !data.session) {
      window.location.replace('signin.html');
      return;
    }
    state.user = data.session.user;
    try {
      await loadData();
    } catch (loadError) {
      $('#clientBoot').hidden = true;
      $('#clientSetup').hidden = false;
      $('#clientSetup h1').textContent = 'Dashboard setup is incomplete';
      $('#clientSetup p').textContent = loadError.message || 'Run the supplied Supabase schema, then refresh this page.';
      return;
    }
    $('#clientBoot').hidden = true;
    $('#clientApp').hidden = false;
    switchView(location.hash.slice(1) || 'overview');
    reminderTimer = window.setInterval(reminderCheck, 30000);
    reminderCheck();
    client.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') window.location.replace('signin.html'); });
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  document.addEventListener('click', async event => {
    const viewButton = event.target.closest('[data-view-button]');
    if (viewButton) switchView(viewButton.dataset.viewButton);
    const goButton = event.target.closest('[data-go]');
    if (goButton) switchView(goButton.dataset.go);
    if (event.target.closest('[data-open-medicine]')) openMedicine();

    const doseButton = event.target.closest('[data-dose-action]');
    if (doseButton) {
      doseButton.disabled = true;
      await saveDose(doseButton.dataset.scheduleId, doseButton.dataset.doseAction);
    }
    const planButton = event.target.closest('[data-plan-action]');
    if (planButton) {
      const medicine = state.medicines.find(item => item.id === planButton.dataset.id);
      if (!medicine) return;
      if (planButton.dataset.planAction === 'edit') openMedicine(medicine);
      if (planButton.dataset.planAction === 'toggle') {
        planButton.disabled = true;
        const { error } = await client.from('user_medicines').update({ active: !medicine.active }).eq('id', medicine.id);
        if (error) toast('Could not update medicine', error.message);
        else { medicine.active = !medicine.active; renderMedicines(); renderOverview(); }
      }
      if (planButton.dataset.planAction === 'delete' && confirm(`Delete ${medicine.name} and its reminder history?`)) {
        planButton.disabled = true;
        const { error } = await client.from('user_medicines').delete().eq('id', medicine.id);
        if (error) toast('Could not delete medicine', error.message);
        else { await loadData(); toast('Medicine deleted', `${medicine.name} was removed.`); }
      }
    }
    const libraryButton = event.target.closest('[data-library-add]');
    if (libraryButton) openMedicine(null, state.library.find(item => item.id === libraryButton.dataset.libraryAdd));

    const uploadButton = event.target.closest('[data-upload-delete]');
    if (uploadButton) {
      const upload = state.uploads.find(item => item.id === uploadButton.dataset.uploadDelete);
      if (!upload || !confirm(`Delete ${upload.original_name}?`)) return;
      uploadButton.disabled = true;
      const removedRow = await client.from('medical_uploads').delete().eq('id', upload.id);
      if (removedRow.error) return toast('Could not delete upload', removedRow.error.message);
      const removedFile = await client.storage.from('medical-uploads').remove([upload.storage_path]);
      state.uploads = state.uploads.filter(item => item.id !== upload.id);
      renderUploads(); renderOverview();
      toast('Upload deleted', removedFile.error ? 'The record was removed; storage cleanup may need admin review.' : 'The private file and record were removed.');
    }
  });

  $('#medicineDialogForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (event.submitter?.value === 'cancel') { $('#medicineDialog').close(); return; }
    await saveMedicinePlan();
  });
  $('#planStart').addEventListener('change', () => { $('#planEnd').min = $('#planStart').value; });
  $('#takeNextButton').addEventListener('click', () => state.next && saveDose(state.next.schedule.id, 'taken'));
  $('#snoozeNextButton').addEventListener('click', () => state.next && saveDose(state.next.schedule.id, 'snoozed'));
  $('#todayTimeline').addEventListener('click', () => {});
  $('#librarySearch').addEventListener('input', renderLibrary);
  $('#enableNotifications').addEventListener('click', requestNotifications);
  $('#profileNotifications').addEventListener('click', requestNotifications);
  $('#signOutButton').addEventListener('click', signOut);
  $('#profileSignOut').addEventListener('click', signOut);

  function selectMedicalFile(input) {
    selectedMedicalFile = input.files[0] || null;
    $('#fileLabel').textContent = selectedMedicalFile ? selectedMedicalFile.name : 'Choose a medicine photo or document';
    $('#uploadDrop').classList.toggle('has-file', Boolean(selectedMedicalFile));
  }
  $('#medicalFile').addEventListener('change', event => selectMedicalFile(event.currentTarget));
  $('#cameraFile').addEventListener('change', event => selectMedicalFile(event.currentTarget));

  $('#uploadForm').addEventListener('submit', async event => {
    event.preventDefault();
    const file = selectedMedicalFile;
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
    if (!file) return setStatus($('#uploadStatus'), 'Choose a file first.', 'error');
    if (!allowed.includes(file.type)) return setStatus($('#uploadStatus'), 'Use JPEG, PNG, WEBP, HEIC, HEIF, or PDF.', 'error');
    if (file.size > 8 * 1024 * 1024) return setStatus($('#uploadStatus'), 'The file must be 8 MB or smaller.', 'error');
    const button = $('#uploadButton');
    button.disabled = true;
    button.textContent = 'Uploading securely…';
    setStatus($('#uploadStatus'), '');
    const safeName = file.name.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '-').slice(-120) || 'medical-file';
    const path = `${state.user.id}/${dateKey()}/${uniqueFileId()}-${safeName}`;
    const stored = await client.storage.from('medical-uploads').upload(path, file, { cacheControl: '3600', upsert: false, contentType: file.type });
    if (stored.error) {
      setStatus($('#uploadStatus'), stored.error.message, 'error');
      button.disabled = false; button.textContent = 'Upload securely';
      return;
    }
    const recorded = await client.from('medical_uploads').insert({
      user_id: state.user.id,
      storage_path: path,
      original_name: file.name.slice(0, 200),
      mime_type: file.type,
      size_bytes: file.size,
      upload_type: $('#uploadType').value,
      clinic_name: $('#clinicName').value.trim(),
      doctor_name: $('#doctorName').value.trim(),
      notes: $('#uploadNotes').value.trim(),
      review_status: 'pending'
    }).select().single();
    if (recorded.error) {
      await client.storage.from('medical-uploads').remove([path]);
      setStatus($('#uploadStatus'), recorded.error.message, 'error');
      button.disabled = false; button.textContent = 'Upload securely';
      return;
    }
    $('#uploadForm').reset();
    selectedMedicalFile = null;
    $('#fileLabel').textContent = 'Choose a medicine photo or document';
    $('#uploadDrop').classList.remove('has-file');
    setStatus($('#uploadStatus'), 'Upload saved privately and queued for review.', 'success');
    button.disabled = false; button.textContent = 'Upload securely';
    await loadData();
    toast('Upload complete', 'The file is waiting for admin review.');
  });

  $('#profileForm').addEventListener('submit', async event => {
    event.preventDefault();
    const name = $('#profileName').value.trim().replace(/\s+/g, ' ');
    const age = Number($('#profileAge').value);
    if (name.length < 2) return setStatus($('#profileStatus'), 'Enter your full name.', 'error');
    if (!Number.isInteger(age) || age < 1 || age > 120) return setStatus($('#profileStatus'), 'Enter an age from 1 to 120.', 'error');
    const button = $('#profileForm button[type="submit"]');
    button.disabled = true; button.textContent = 'Saving…';
    const { data, error } = await client.from('profiles').update({ full_name: name, age }).eq('id', state.user.id).select().single();
    if (error) setStatus($('#profileStatus'), error.message, 'error');
    else { state.profile = data; renderHeader(); setStatus($('#profileStatus'), 'Profile saved.', 'success'); }
    button.disabled = false; button.textContent = 'Save profile';
  });

  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user) reminderCheck(); });
  initialize();
})();
