(() => {
  'use strict';

  document.documentElement.classList.add('js');

  const STORAGE_KEY = 'mediscan_v5_schedule';
  const OLD_STORAGE_KEY = 'mediscan_v4_reminders';
  const DAY = 24 * 60 * 60 * 1000;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const escapeHtml = (value = '') => String(value).replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;'
  })[char]);

  function makeId() {
    return `med_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function dateKey(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function doseKey(id, date = new Date()) {
    return `${dateKey(date)}|${id}`;
  }

  function timeToDate(time, date = new Date()) {
    const [hours, minutes] = String(time).split(':').map(Number);
    const output = new Date(date);
    output.setHours(hours || 0, minutes || 0, 0, 0);
    return output;
  }

  function clock(date) {
    return new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(date);
  }

  function seedState() {
    const meds = [
      { id: 'sample_metformin', name: 'Metformin', dose: '500 mg', time: '08:00', instruction: 'With food' },
      { id: 'sample_amlodipine', name: 'Amlodipine', dose: '5 mg', time: '13:00', instruction: 'As directed' },
      { id: 'sample_atorvastatin', name: 'Atorvastatin', dose: '10 mg', time: '21:00', instruction: 'After food' }
    ];
    const state = { version: 5, meds, logs: {}, snoozes: {}, settings: { enabled: true, lead: 0 } };
    const firstPast = meds
      .map(medicine => ({ medicine, time: timeToDate(medicine.time) }))
      .filter(item => item.time < new Date())
      .sort((a, b) => a.time - b.time)[0];
    if (firstPast) state.logs[doseKey(firstPast.medicine.id)] = { status: 'taken', at: new Date().toISOString() };
    return state;
  }

  function normalizeState(candidate) {
    if (!candidate || !Array.isArray(candidate.meds)) return null;
    const meds = candidate.meds
      .filter(item => item && item.id && item.name && /^\d{2}:\d{2}$/.test(item.time || ''))
      .map(item => ({
        id: String(item.id).slice(0, 100),
        name: String(item.name).slice(0, 80),
        dose: String(item.dose || 'As directed').slice(0, 40),
        time: String(item.time),
        instruction: String(item.instruction || 'As directed').slice(0, 80)
      }));
    return {
      version: 5,
      meds,
      logs: candidate.logs && typeof candidate.logs === 'object' ? candidate.logs : {},
      snoozes: candidate.snoozes && typeof candidate.snoozes === 'object' ? candidate.snoozes : {},
      settings: {
        enabled: candidate.settings?.enabled !== false,
        lead: [0, 5, 10, 15, 30].includes(Number(candidate.settings?.lead)) ? Number(candidate.settings.lead) : 0
      }
    };
  }

  function loadState() {
    try {
      const current = normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));
      if (current) return current;
      const migrated = normalizeState(JSON.parse(localStorage.getItem(OLD_STORAGE_KEY)));
      if (migrated) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
        return migrated;
      }
    } catch (error) {
      console.warn('MediScan could not read saved schedule.', error);
    }
    const seeded = seedState();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded)); } catch (_) {}
    return seeded;
  }

  let state = loadState();
  let nextDose = null;
  let notified = new Set();
  let deferredInstallPrompt = null;

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (error) {
      showToast('Could not save', 'Browser storage is unavailable or full. Export a backup before closing this page.', 'error');
      return false;
    }
  }

  function todayDoses() {
    return state.meds.map(medicine => {
      const key = doseKey(medicine.id);
      return {
        key,
        medicine,
        scheduled: timeToDate(medicine.time),
        log: state.logs[key] || null,
        snooze: state.snoozes[key] ? new Date(state.snoozes[key]) : null
      };
    }).sort((a, b) => a.scheduled - b.scheduled);
  }

  function doseStatus(dose, now = new Date()) {
    if (dose.log?.status === 'taken') return 'taken';
    if (dose.snooze && dose.snooze > now) return 'snoozed';
    const difference = dose.scheduled - now;
    if (difference > 15 * 60 * 1000) return 'upcoming';
    if (difference >= -15 * 60 * 1000) return 'due';
    if (difference > -120 * 60 * 1000) return 'overdue';
    return 'missed';
  }

  const statusLabels = { taken: 'Taken', upcoming: 'Upcoming', due: 'Due now', overdue: 'Overdue', snoozed: 'Snoozed', missed: 'Missed' };

  function countdown(target) {
    const difference = target - new Date();
    const minutes = Math.max(0, Math.round(Math.abs(difference) / 60000));
    if (Math.abs(difference) < 60000) return 'Due now';
    if (difference < 0) return `${minutes} min overdue`;
    if (minutes < 60) return `Due in ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `Due in ${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`;
  }

  function findNextDose() {
    const now = new Date();
    const priorities = { due: 0, overdue: 1, snoozed: 2, upcoming: 3 };
    return todayDoses()
      .filter(dose => ['due', 'overdue', 'snoozed', 'upcoming'].includes(doseStatus(dose, now)))
      .sort((a, b) => {
        const statusDifference = priorities[doseStatus(a, now)] - priorities[doseStatus(b, now)];
        if (statusDifference) return statusDifference;
        const first = a.snooze && a.snooze > now ? a.snooze : a.scheduled;
        const second = b.snooze && b.snooze > now ? b.snooze : b.scheduled;
        return first - second;
      })[0] || null;
  }

  function pruneOldLogs() {
    const cutoff = Date.now() - (31 * DAY);
    for (const [key, value] of Object.entries(state.logs)) {
      if (value?.at && new Date(value.at).getTime() < cutoff) delete state.logs[key];
    }
    for (const [key, value] of Object.entries(state.snoozes)) {
      if (new Date(value).getTime() < Date.now() - DAY) delete state.snoozes[key];
    }
  }

  function renderSchedule() {
    const now = new Date();
    const doses = todayDoses();
    const formattedDate = new Intl.DateTimeFormat([], { weekday: 'long', month: 'long', day: 'numeric' }).format(now);
    $('#todayLabel').textContent = `${formattedDate} · ${clock(now)}`;
    $('#dateChip').textContent = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }).format(now);
    $('#previewDate').textContent = formattedDate;

    const timeline = $('#timeline');
    if (!doses.length) {
      timeline.innerHTML = '<div class="empty-state">No medicine is scheduled. Add your first reminder below.</div>';
    } else {
      timeline.innerHTML = doses.map(dose => {
        const status = doseStatus(dose, now);
        const isTaken = status === 'taken';
        const canSnooze = ['due', 'overdue', 'snoozed'].includes(status);
        const meta = `${dose.medicine.instruction}${status === 'snoozed' ? ` · until ${clock(dose.snooze)}` : ''}`;
        return `<article class="dose-row is-${status}">
          <time datetime="${escapeHtml(dose.medicine.time)}">${escapeHtml(clock(dose.scheduled))}</time>
          <span class="dose-point" aria-hidden="true"></span>
          <div class="dose-copy"><strong>${escapeHtml(dose.medicine.name)} · ${escapeHtml(dose.medicine.dose)}</strong><span>${escapeHtml(meta)}</span></div>
          <div class="dose-actions">
            <span class="status-chip is-${status}">${statusLabels[status]}</span>
            <button class="mini-button" type="button" data-action="${isTaken ? 'undo' : 'take'}" data-id="${escapeHtml(dose.medicine.id)}">${isTaken ? 'Undo' : 'Taken'}</button>
            ${canSnooze ? `<button class="mini-button" type="button" data-action="snooze" data-id="${escapeHtml(dose.medicine.id)}">Snooze</button>` : ''}
            <button class="mini-button" type="button" data-action="edit" data-id="${escapeHtml(dose.medicine.id)}">Edit</button>
            <button class="mini-button" type="button" data-action="remove" data-id="${escapeHtml(dose.medicine.id)}">Remove</button>
          </div>
        </article>`;
      }).join('');
    }

    const dueDoses = doses.filter(dose => dose.scheduled <= new Date(now.getTime() + 15 * 60000));
    const taken = doses.filter(dose => doseStatus(dose, now) === 'taken').length;
    const takenDue = dueDoses.filter(dose => doseStatus(dose, now) === 'taken').length;
    const adherence = dueDoses.length ? Math.round((takenDue / dueDoses.length) * 100) : 100;
    $('#statMedicines').textContent = String(state.meds.length);
    $('#statTaken').textContent = String(taken);
    $('#statAdherence').textContent = `${adherence}%`;
    $('#statAdherenceCaption').textContent = dueDoses.length ? `${takenDue} of ${dueDoses.length} due doses` : 'No dose due yet';
    renderNextDose();
    renderSettings();
  }

  function renderNextDose() {
    nextDose = findNextDose();
    const takeButton = $('#takeNext');
    const snoozeButton = $('#snoozeNext');
    if (!nextDose) {
      $('#nextTime').textContent = 'All done';
      $('#countdown').textContent = 'No more scheduled doses today';
      $('#nextTitle').textContent = state.meds.length ? 'Today is complete' : 'No medicine added';
      $('#nextMeta').textContent = state.meds.length ? 'Tomorrow will use the same schedule.' : 'Use the form to create your first reminder.';
      $('#statNext').textContent = 'All done';
      $('#statNextCaption').textContent = 'No more doses today';
      takeButton.disabled = true;
      snoozeButton.disabled = true;
      return;
    }
    const status = doseStatus(nextDose);
    const target = status === 'snoozed' && nextDose.snooze ? nextDose.snooze : nextDose.scheduled;
    $('#nextTime').textContent = clock(nextDose.scheduled);
    $('#countdown').textContent = countdown(target);
    $('#nextTitle').textContent = `${nextDose.medicine.name} · ${nextDose.medicine.dose}`;
    $('#nextMeta').textContent = `${nextDose.medicine.instruction}${status === 'snoozed' ? ` · snoozed until ${clock(nextDose.snooze)}` : ''}`;
    $('#statNext').textContent = clock(nextDose.scheduled);
    $('#statNextCaption').textContent = `${nextDose.medicine.name} · ${countdown(target)}`;
    takeButton.disabled = false;
    snoozeButton.disabled = !['due', 'overdue', 'snoozed'].includes(status);
  }

  function renderSettings() {
    const enabled = state.settings.enabled;
    $('#engineToggle').classList.toggle('is-on', enabled);
    $('#engineToggle').setAttribute('aria-checked', String(enabled));
    $('#leadTime').value = String(state.settings.lead);
    const browserEnabled = 'Notification' in window && Notification.permission === 'granted';
    $('#engineStatus').classList.toggle('is-off', !enabled);
    $('#engineStatus').textContent = enabled ? (browserEnabled ? 'Browser + in-app alerts active' : 'In-app reminders active') : 'Reminder engine paused';
  }

  function showToast(title, message, tone = '', dose = null) {
    const toast = document.createElement('div');
    toast.className = `toast${tone ? ` is-${tone}` : ''}`;
    toast.innerHTML = `<div class="toast-head"><div class="toast-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span></div><button class="toast-close" type="button" aria-label="Dismiss notification">×</button></div>${dose ? '<div class="toast-actions"><button class="button button-primary" type="button" data-toast-action="take">Mark taken</button><button class="button button-secondary" type="button" data-toast-action="snooze">Snooze 10m</button></div>' : ''}`;
    $('#toastRegion').appendChild(toast);
    $('.toast-close', toast).addEventListener('click', () => toast.remove());
    if (dose) {
      $('[data-toast-action="take"]', toast).addEventListener('click', () => { markTaken(dose.medicine.id); toast.remove(); });
      $('[data-toast-action="snooze"]', toast).addEventListener('click', () => { snoozeDose(dose.medicine.id); toast.remove(); });
    } else {
      window.setTimeout(() => toast.remove(), 5200);
    }
  }

  function markTaken(id) {
    const medicine = state.meds.find(item => item.id === id);
    if (!medicine) return;
    const key = doseKey(id);
    state.logs[key] = { status: 'taken', at: new Date().toISOString() };
    delete state.snoozes[key];
    saveState();
    renderSchedule();
    showToast('Dose marked taken', `${medicine.name} · ${medicine.dose}`);
  }

  function undoTaken(id) {
    delete state.logs[doseKey(id)];
    saveState();
    renderSchedule();
    showToast('Dose status cleared', 'The medicine is back in today’s timeline.');
  }

  function snoozeDose(id) {
    const medicine = state.meds.find(item => item.id === id);
    if (!medicine) return;
    const key = doseKey(id);
    state.snoozes[key] = new Date(Date.now() + 10 * 60000).toISOString();
    [...notified].filter(marker => marker.startsWith(key)).forEach(marker => notified.delete(marker));
    saveState();
    renderSchedule();
    showToast('Reminder snoozed', `${medicine.name} will alert again in 10 minutes.`);
  }

  function editMedicine(id) {
    const medicine = state.meds.find(item => item.id === id);
    if (!medicine) return;
    $('#editId').value = medicine.id;
    $('#medicineName').value = medicine.name;
    $('#medicineDose').value = medicine.dose;
    $('#medicineTime').value = medicine.time;
    $('#medicineInstruction').value = medicine.instruction;
    $('#formTitle').textContent = 'Edit medicine';
    $('#saveMedicine').textContent = 'Update schedule';
    $('#cancelEdit').hidden = false;
    $('#medicineName').focus({ preventScroll: true });
    $('.form-surface').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  }

  function clearMedicineForm() {
    $('#medicineForm').reset();
    $('#editId').value = '';
    $('#formTitle').textContent = 'Add a medicine';
    $('#saveMedicine').textContent = 'Add to schedule';
    $('#cancelEdit').hidden = true;
  }

  function removeMedicine(id) {
    const medicine = state.meds.find(item => item.id === id);
    if (!medicine || !window.confirm(`Remove ${medicine.name} from the schedule?`)) return;
    state.meds = state.meds.filter(item => item.id !== id);
    Object.keys(state.logs).filter(key => key.endsWith(`|${id}`)).forEach(key => delete state.logs[key]);
    Object.keys(state.snoozes).filter(key => key.endsWith(`|${id}`)).forEach(key => delete state.snoozes[key]);
    saveState();
    renderSchedule();
    showToast('Medicine removed', `${medicine.name} is no longer scheduled.`);
  }

  $('#timeline').addEventListener('click', event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const { action, id } = button.dataset;
    if (action === 'take') markTaken(id);
    if (action === 'undo') undoTaken(id);
    if (action === 'snooze') snoozeDose(id);
    if (action === 'edit') editMedicine(id);
    if (action === 'remove') removeMedicine(id);
  });

  $('#medicineForm').addEventListener('submit', event => {
    event.preventDefault();
    const id = $('#editId').value || makeId();
    const medicine = {
      id,
      name: $('#medicineName').value.trim(),
      dose: $('#medicineDose').value.trim(),
      time: $('#medicineTime').value,
      instruction: $('#medicineInstruction').value
    };
    if (!medicine.name || !medicine.dose || !/^\d{2}:\d{2}$/.test(medicine.time)) {
      showToast('Check the details', 'Medicine, dose, and time are required.', 'error');
      return;
    }
    const index = state.meds.findIndex(item => item.id === id);
    if (index >= 0) state.meds[index] = medicine;
    else state.meds.push(medicine);
    state.meds.sort((a, b) => a.time.localeCompare(b.time));
    saveState();
    clearMedicineForm();
    renderSchedule();
    showToast(index >= 0 ? 'Schedule updated' : 'Medicine added', `${medicine.name} is set for ${clock(timeToDate(medicine.time))}.`);
  });

  $('#cancelEdit').addEventListener('click', clearMedicineForm);
  $('#takeNext').addEventListener('click', () => nextDose && markTaken(nextDose.medicine.id));
  $('#snoozeNext').addEventListener('click', () => nextDose && snoozeDose(nextDose.medicine.id));
  $('#engineToggle').addEventListener('click', () => {
    state.settings.enabled = !state.settings.enabled;
    saveState();
    renderSettings();
    showToast(state.settings.enabled ? 'Reminders active' : 'Reminders paused', state.settings.enabled ? 'MediScan will check for due doses while it is open.' : 'Automatic in-app checks are paused.');
  });
  $('#leadTime').addEventListener('change', event => {
    state.settings.lead = Number(event.target.value);
    notified = new Set();
    saveState();
    showToast('Lead time updated', state.settings.lead ? `Alerts will appear ${state.settings.lead} minutes early.` : 'Alerts will appear at dose time.');
  });

  async function enableNotifications() {
    if (!('Notification' in window)) {
      showToast('Browser alerts unavailable', 'In-app reminders still work while MediScan is open.');
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      renderSettings();
      showToast(permission === 'granted' ? 'Browser alerts enabled' : 'Permission not granted', permission === 'granted' ? 'Use Test alert to confirm the notification.' : 'You can change notification permission in browser settings.');
    } catch (_) {
      showToast('Could not enable alerts', 'The browser did not complete the permission request.', 'error');
    }
  }

  function notifyDose(dose, test = false) {
    showToast(test ? 'Test reminder' : 'Time to take your medicine', `${dose.medicine.name} · ${dose.medicine.dose} · ${dose.medicine.instruction}`, '', dose);
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const notification = new Notification(test ? 'MediScan test alert' : 'MediScan reminder', {
          body: `${dose.medicine.name} ${dose.medicine.dose} · ${dose.medicine.instruction}`,
          tag: test ? `mediscan-test-${Date.now()}` : dose.key,
          icon: 'assets/icon.svg'
        });
        notification.onclick = () => { window.focus(); location.hash = '#reminders'; notification.close(); };
      } catch (_) {}
    }
  }

  function checkAlerts() {
    if (!state.settings.enabled) return;
    const now = new Date();
    const lead = Number(state.settings.lead || 0);
    todayDoses().forEach(dose => {
      if (dose.log) return;
      const snoozeReady = dose.snooze && dose.snooze <= now;
      const target = snoozeReady ? dose.snooze : new Date(dose.scheduled.getTime() - lead * 60000);
      const marker = `${dose.key}|${snoozeReady ? dose.snooze.toISOString() : `lead${lead}`}`;
      const difference = now - target;
      if (difference >= 0 && difference <= 15 * 60000 && !notified.has(marker)) {
        notified.add(marker);
        notifyDose(dose);
      }
    });
  }

  $('#enableAlerts').addEventListener('click', enableNotifications);
  $('#testAlert').addEventListener('click', () => {
    const dose = findNextDose() || todayDoses()[0];
    if (!dose) showToast('Nothing to test', 'Add a medicine before testing reminders.');
    else notifyDose(dose, true);
  });

  $('#exportData').addEventListener('click', () => {
    const payload = JSON.stringify({ ...state, exportedAt: new Date().toISOString() }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `mediscan-backup-${dateKey()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast('Backup exported', 'Keep the JSON file somewhere private and secure.');
  });

  $('#importData').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('File is too large');
      const imported = normalizeState(JSON.parse(await file.text()));
      if (!imported) throw new Error('Invalid MediScan backup');
      state = imported;
      notified = new Set();
      saveState();
      clearMedicineForm();
      renderSchedule();
      showToast('Backup imported', `${state.meds.length} medicine${state.meds.length === 1 ? '' : 's'} restored.`);
    } catch (error) {
      showToast('Import failed', error.message || 'Choose a valid MediScan JSON backup.', 'error');
    }
  });

  $('#resetData').addEventListener('click', () => {
    if (!window.confirm('Reset the reminder dashboard to the original sample?')) return;
    state = seedState();
    notified = new Set();
    saveState();
    clearMedicineForm();
    renderSchedule();
    showToast('Sample restored', 'The original three-medicine schedule is ready.');
  });

  const medicineLibrary = {
    metformin: { name: 'Metformin', category: 'Diabetes medicine', strength: 'Check your own label', timing: 'Follow your prescription label', summary: 'Metformin is a prescription medicine used for type 2 diabetes and some other clinician-diagnosed conditions.', safety: 'This overview cannot determine your dose or whether metformin is suitable for you. Ask your prescriber or pharmacist about personal guidance.', source: 'https://www.nhs.uk/medicines/metformin/' },
    amlodipine: { name: 'Amlodipine', category: 'Calcium-channel blocker', strength: 'Check your own label', timing: 'Follow your prescription label', summary: 'Amlodipine is used to lower high blood pressure and to help prevent angina attacks.', safety: 'Do not start, stop, or change a dose from this overview. Follow your prescription and qualified clinical advice.', source: 'https://www.nhs.uk/medicines/amlodipine/' },
    atorvastatin: { name: 'Atorvastatin', category: 'Statin', strength: 'Check your own label', timing: 'Follow your prescription label', summary: 'Atorvastatin is used to treat high cholesterol and help prevent heart attacks and strokes.', safety: 'This is general information, not a personal recommendation. Ask a clinician or pharmacist about interactions or symptoms.', source: 'https://www.nhs.uk/medicines/atorvastatin/' },
    paracetamol: { name: 'Paracetamol / acetaminophen', category: 'Pain and fever relief', strength: 'Check every product label', timing: 'Follow the package or prescription label', summary: 'Acetaminophen, also called paracetamol, is used to temporarily relieve pain and reduce fever.', safety: 'Taking too much can cause severe liver damage. Check combination-product ingredients and get urgent help after a possible overdose.', source: 'https://www.fda.gov/drugs/safe-use-over-counter-pain-relievers-and-fever-reducers/acetaminophen' }
  };

  async function queryPublicMedicine(rawQuery) {
    const normalizedQuery = rawQuery.toLowerCase();
    const key = normalizedQuery.includes('acetaminophen') ? 'paracetamol' : Object.keys(medicineLibrary).find(name => normalizedQuery.includes(name));
    if (key) return medicineLibrary[key];
    const client = publicSupabaseClient();
    if (client) {
      try {
        const { data, error } = await client.from('medicines').select('name,category,strength,timing,summary,safety_note,source_url').eq('is_published', true).ilike('name', `%${rawQuery.slice(0, 60)}%`).limit(1).maybeSingle();
        if (!error && data) return { name: data.name, category: data.category || 'Reviewed content', strength: data.strength || 'See official label', timing: data.timing || 'Follow your prescription', summary: data.summary || 'No public summary.', safety: data.safety_note || 'Follow the official label and professional advice.', source: data.source_url || '' };
      } catch (_) {}
    }
    return { name: rawQuery, category: 'Human review required', strength: 'Not verified', timing: 'Confirm with a clinician or pharmacist', summary: 'This medicine is not in the curated portfolio dataset, so MediScan will not invent a description.', safety: 'Use the official label, your prescription, and a qualified professional for medicine-specific guidance.' };
  }

  function renderMedicineCard(medicine) {
    $('#demoResults').innerHTML = `<article class="medicine-card">
      <div class="medicine-card-head"><strong>${escapeHtml(medicine.name)}</strong><span>${escapeHtml(medicine.category)}</span></div>
      <div class="medicine-fields">
        <div class="medicine-field"><small>Strength</small><span>${escapeHtml(medicine.strength)}</span></div>
        <div class="medicine-field"><small>Timing</small><span>${escapeHtml(medicine.timing)}</span></div>
        <div class="medicine-field full"><small>General overview</small><span>${escapeHtml(medicine.summary)}</span></div>
      </div>
      <div class="medicine-warning"><strong>Safety note:</strong> ${escapeHtml(medicine.safety)}</div>
      ${medicine.source ? `<a class="medicine-source" href="${escapeHtml(medicine.source)}" target="_blank" rel="noopener">Read the official source ↗</a>` : ''}
    </article>`;
  }

  $('#demoForm').addEventListener('submit', async event => {
    event.preventDefault();
    const query = $('#demoQuery').value.trim();
    if (!query) {
      showToast('Enter a medicine', 'Try one of the curated example buttons.');
      return;
    }
    const submit = $('#demoForm button[type="submit"]');
    submit.disabled = true;
    submit.textContent = 'Checking…';
    renderMedicineCard(await queryPublicMedicine(query));
    submit.disabled = false;
    submit.textContent = 'View card';
  });
  $$('.quick-tags [data-example]').forEach(button => button.addEventListener('click', () => {
    $('#demoQuery').value = button.dataset.example;
    $('#demoForm').requestSubmit();
  }));

  function validSupabaseConfig() {
    const config = window.MEDISCAN_CONFIG || {};
    const key = config.supabasePublishableKey || config.supabaseAnonKey || '';
    return /^https:\/\/.+\.supabase\.co$/.test(config.supabaseUrl || '') && /^(sb_publishable_|eyJ)/.test(key);
  }

  let cachedPublicClient;
  function publicSupabaseClient() {
    if (cachedPublicClient !== undefined) return cachedPublicClient;
    if (!validSupabaseConfig() || !window.supabase?.createClient) return (cachedPublicClient = null);
    const config = window.MEDISCAN_CONFIG;
    cachedPublicClient = window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey || config.supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    return cachedPublicClient;
  }

  $('#contactForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = $('#contactSubmit');
    const status = $('#contactStatus');
    const message = {
      name: $('#contactName').value.trim(),
      email: $('#contactEmail').value.trim(),
      message: $('#contactMessage').value.trim(),
      source: 'mediscan-portfolio'
    };
    if (!message.name || !/^\S+@\S+\.\S+$/.test(message.email) || !message.message) {
      status.className = 'form-status is-error';
      status.textContent = 'Please complete your name, valid email, and message.';
      return;
    }
    submit.disabled = true;
    submit.textContent = 'Sending…';
    status.className = 'form-status';
    status.textContent = '';
    const client = publicSupabaseClient();
    if (client) {
      try {
        const { error } = await client.from('contact_messages').insert(message);
        if (!error) {
          form.reset();
          status.className = 'form-status is-success';
          status.textContent = 'Message sent. Thank you—Dharm can review it in the admin inbox.';
          submit.disabled = false;
          submit.textContent = 'Send message';
          return;
        }
      } catch (_) {}
    }
    const subject = encodeURIComponent(`MediScan portfolio enquiry from ${message.name}`);
    const body = encodeURIComponent(`Name: ${message.name}\nEmail: ${message.email}\n\n${message.message}`);
    window.location.href = `mailto:dharmsenjaliya2@gmail.com?subject=${subject}&body=${body}`;
    status.className = 'form-status is-success';
    status.textContent = 'Your email app has been opened with the message ready to send.';
    submit.disabled = false;
    submit.textContent = 'Send message';
  });

  const menuButton = $('#menuButton');
  const mobileMenu = $('#mobileMenu');
  function closeMenu() {
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', 'Open menu');
    mobileMenu.hidden = true;
    document.body.classList.remove('menu-open');
  }
  menuButton.addEventListener('click', () => {
    const opening = menuButton.getAttribute('aria-expanded') !== 'true';
    menuButton.setAttribute('aria-expanded', String(opening));
    menuButton.setAttribute('aria-label', opening ? 'Close menu' : 'Open menu');
    mobileMenu.hidden = !opening;
    document.body.classList.toggle('menu-open', opening);
  });
  $$('#mobileMenu a').forEach(link => link.addEventListener('click', closeMenu));
  window.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  window.addEventListener('resize', () => { if (window.innerWidth > 760) closeMenu(); }, { passive: true });
  window.addEventListener('scroll', () => $('#siteHeader').classList.toggle('is-scrolled', window.scrollY > 16), { passive: true });

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    }), { threshold: 0.08, rootMargin: '0px 0px -30px' });
    $$('.reveal').forEach(element => observer.observe(element));
  } else {
    $$('.reveal').forEach(element => element.classList.add('is-visible'));
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    $$('.install-button').forEach(button => { button.hidden = false; });
  });
  $$('.install-button').forEach(button => button.addEventListener('click', async () => {
    if (!deferredInstallPrompt) {
      showToast('Install from your browser', 'Use “Add to Home Screen” or “Install app” in the browser menu.');
      return;
    }
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $$('.install-button').forEach(item => { item.hidden = true; });
  }));

  window.addEventListener('online', () => showToast('Back online', 'Connected features are available again.'));
  window.addEventListener('offline', () => showToast('You are offline', 'Your local schedule and reminder tools still work.'));

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  pruneOldLogs();
  saveState();
  renderSchedule();
  window.setInterval(renderNextDose, 1000);
  window.setInterval(() => { renderSchedule(); checkAlerts(); }, 15000);
  window.setTimeout(checkAlerts, 800);
  window.__MEDISCAN_READY = true;
})();
