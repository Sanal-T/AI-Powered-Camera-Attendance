(() => {
  const el = id => document.getElementById(id);
  const table = document.querySelector('#wa table');
  const dialog = el('review');
  const form = el('assignment');
  const fields = form.elements;
  const day = date => Number.isNaN(date.getTime()) ? '' : new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const today = new Date();
  const start = new Date(today);
  start.setDate(start.getDate() - 6);
  const views = {
    recorded: { from: day(start), to: day(today), query: '', page: 0 },
    pending: { from: '', to: '', query: '', page: 0 }
  };
  const size = 25;
  const senders = new Map();
  function senderInfo(item) {
    const id = JSON.stringify([item.sender,item.senderJid]);
    if (senders.has(id)) return senders.get(id);
    const lid = whatsappPhones.lidOf(item.sender, item.senderJid);
    const phone = whatsappPhones.key(item.sender, item.senderJid);
    if (!state.employees.length) return {phone,label:'Directory unavailable'};
    const owners = whatsappPhones.matches(item.sender, state.employees, item.senderJid);
    const active = owners.filter(e => e.status === 'active');
    const employee = active.length === 1 ? active[0] : null;
    const label = employee?.name || (active.length > 1 ? 'Shared number' :
      owners.length ? 'Inactive employee' : phone ? 'Phone not registered' : lid ? 'Unregistered WhatsApp ID' : 'Phone unavailable');
    const info = {phone,lid,label,employee,canLink:!!(phone || lid) && !owners.length};
    senders.set(id,info);
    return info;
  }
  document.addEventListener('directory-loaded', () => {
    senders.clear();
    if (mode === 'pending') render();
  });
  let mode = 'recorded';
  let selected;
  let saving = false;

  async function api(url, options) {
    const res = await fetch(url, options);
    if (res.redirected || res.status === 401) throw Error('Session expired. Sign in again.');
    const data = await res.json();
    if (!res.ok || data.success === false) throw Error(data.error || 'Request failed. Please retry.');
    return data;
  }

  async function pendingMessages() {
    const items = new Map();
    let page = 1;
    let pages;
    do {
      const response = await api('/api/pending?limit=200&page=' + page);
      pages = response.pages;
      for (const m of response.items) {
        if (m && m.type !== 'selfie_verification') items.set(m.id, m);
      }
    } while (++page <= pages);
    return [...items.values()];
  }

  async function load(key) {
    const view = views[key];
    view.generation = (view.generation || 0) + 1;
    const request = view.generation;
    view.loading = true;
    view.error = '';
    render();
    try {
      const params = new URLSearchParams({ source: 'WhatsApp', limit: '100000' });
      if (view.from) params.set('startDate', view.from);
      if (view.to) params.set('endDate', view.to);
      const rows = key === 'pending' ? await pendingMessages() :
        (await api('/api/punches/by-source?' + params)).items;
      if (view.generation === request) view.rows = rows;
    } catch (err) {
      if (view.generation === request) view.error = err.message;
    } finally {
      if (view.generation === request) {
        view.loading = false;
        render();
      }
    }
  }

  function cell(row, text, cls = '', tag = 'td') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text ?? '—';
    row.append(node);
    return node;
  }

  function renderRow(item) {
    const row = table.tBodies[0].insertRow();
    const pending = mode === 'pending';
    const time = new Date(pending ? item.timestamp : item.time);
    const date = pending ? time : new Date(item.date + 'T00:00:00');
    const when = cell(row, date.toLocaleDateString('en-GB', {day:'numeric',month:'short',year:'numeric'}));
    cell(when, time.toLocaleTimeString('en-US', {hour:'2-digit',minute:'2-digit'}), '', 'small');
    const person = cell(row, '');
    if (pending) {
      const sender = senderInfo(item);
      cell(person, sender.phone || item.senderNameHint || (sender.lid ? 'ID ' + sender.lid : 'Unknown sender'), '', 'strong');
      cell(person, sender.label, '', 'small');
      cell(row, item.assignment ? [item.extractedName,item.extractedSite,item.assignment.workDate].join(' · ') : item.messageText, 'wa-message');
      cell(row, item.reason, 'wa-reason');
      const button = cell(cell(row,''), 'Review', 'btn btn-secondary', 'button');
      button.onclick = () => review(item);
    } else {
      cell(person, item.employee_name || item.employee_id, '', 'strong');
      if (item.user_id) cell(person, 'ID ' + item.user_id, '', 'small');
      const out = item.type === 'out';
      cell(cell(row,''), out ? 'Check-out' : 'Check-in', out ? 'wa-type wa-out' : 'wa-type', 'span');
      cell(row, item.site_name || '—');
      cell(row, item.message_text || '—', 'wa-message');
    }
  }

  function render() {
    const view = views[mode];
    const pending = mode === 'pending';
    const term = view.query.trim().toLowerCase();
    const invalid = view.from && view.to && view.to < view.from;
    const results = (view.rows || []).filter(r => {
      if (pending) {
        const date = r.assignment?.workDate || day(new Date(r.timestamp));
        if ((view.from && date < view.from) || (view.to && date > view.to)) return false;
        const sender = senderInfo(r);
        if (/^[+()\d .-]+$/.test(term) && sender.phone && whatsappPhones.key(term) === sender.phone) return true;
        return [sender.label, sender.phone, r.sender, r.senderNameHint, r.extractedName, r.extractedSite, r.messageText, r.reason].join(' ').toLowerCase().includes(term);
      }
      if (el('kind').value && r.type !== el('kind').value) return false;
      return [r.employee_name,r.user_id,r.site_name,r.message_text].join(' ').toLowerCase().includes(term);
    });
    for (const [key, data] of Object.entries(views)) {
      el(key).setAttribute('aria-pressed', key === mode);
      el(key).querySelector('span').textContent = data.error ? '!' : data.rows?.length ?? '…';
    }
    el('refresh').disabled = Object.values(views).some(v => v.loading);
    const headers = pending ? ['Received','Sender','Message','Reason','Action'] :
      ['Date & time','Employee','Punch','Work site','WhatsApp message'];
    table.tHead.replaceChildren();
    const heading = table.tHead.insertRow();
    headers.forEach(title => cell(heading,title,'','th').scope = 'col');
    table.tBodies[0].replaceChildren();
    table.setAttribute('aria-busy', !!view.loading);
    const pages = Math.ceil(results.length / size);
    view.page = Math.min(view.page, Math.max(0,pages-1));
    const offset = view.page * size;
    const message = invalid ? 'Choose an end date on or after the start date.' : view.error ||
      (view.loading && !view.rows ? 'Loading…' : !results.length ?
        (pending && !view.rows?.length ? 'No messages need review.' : 'No matches. Try a different date range or clear filters.') : '');
    if (message) cell(table.tBodies[0].insertRow(),message,'wa-empty').colSpan = headers.length;
    else results.slice(offset,offset+size).forEach(renderRow);
    el('range').textContent = message ? '' : (view.loading ? 'Updating…' :
      (offset+1) + '–' + Math.min(offset+size,results.length) + ' of ' + results.length + (pending ? ' messages' : ' punches'));
    el('page').textContent = message ? '' : (view.page+1) + ' / ' + pages;
    el('prev').disabled = !!message || !view.page;
    el('next').disabled = !!message || view.page+1 >= pages;
  }

  function switchView(key) {
    mode = key;
    el('feedback').hidden = true;
    for (const id of ['from','to','query']) el(id).value = views[key][id];
    el('direction').hidden = key === 'pending';
    el('query').placeholder = key === 'pending' ? 'Sender, message or reason' : 'Employee, ID, site or message';
    document.querySelector('.wa-scroll').scrollTop = 0;
    render();
  }

  function review(item) {
    selected = item;
    form.reset();
    el('problem').hidden = true;
    const sender = senderInfo(item);
    el('original').textContent = [sender.label, sender.phone || item.senderNameHint || sender.lid || item.sender,item.messageText,item.reason].join('\n');
    const employees = state.employees.filter(e => e.status !== 'inactive').sort((a,b)=>a.name.localeCompare(b.name));
    fields.employeeId.replaceChildren(new Option('Select employee',''), ...employees.map(e=>new Option(e.name + ' · ' + (e.userId || e.id),e.id)));
    fields.siteId.replaceChildren(new Option('Select site',''), ...state.sites.map(s=>new Option(s.name,s.id)));
    fields.employeeId.onchange = () => {
      fields.siteId.value = employees.find(e=>e.id===fields.employeeId.value)?.siteId || '';
    };
    fields.date.value = day(new Date(item.timestamp));
    fields.action.value = ['in','out'].includes(item.extractedAction) ? item.extractedAction : '';
    fields.linkSenderPhone.disabled = !!item.assignment || !sender.canLink;
    fields.linkSenderPhone.onchange = () => {
      form.querySelector('[type=submit]').textContent = fields.linkSenderPhone.checked ?
        'Assign & save sender' : 'Save punch';
    };
    // A bare time can be a self-report. Never preselect a supervisor for a named worker.
    const clock = String(item.messageText || '').trim().match(/^(\d{1,2})[:.]([0-5]\d)\s*(am|pm)?$/i);
    if (!item.assignment && clock && sender.employee) {
      const hour = Number(clock[1]);
      const period = clock[3]?.toLowerCase();
      if (period ? hour >= 1 && hour <= 12 : hour <= 23) {
        fields.employeeId.value = sender.employee.id;
        fields.employeeId.onchange();
        const h = period ? hour % 12 + (period === 'pm' ? 12 : 0) : hour;
        fields.time.value = String(h).padStart(2,'0') + ':' + clock[2];
      }
    }
    fields.action.onchange = () => {
      el('note').textContent = fields.action.value === 'out' ?
        'Without an existing attendance record, this also creates an 08:00 check-in.' :
        'This saves one punch. Only link a sender who reports their own attendance.';
    };
    fields.action.onchange();
    const job = item.assignment;
    for (const name of ['date','time','action','siteId','linkSenderPhone']) {
      fields[name].closest('label').hidden = !!job || (name === 'linkSenderPhone' && !sender.canLink);
      if (name !== 'linkSenderPhone') fields[name].disabled = !!job;
    }
    el('review-title').textContent = job ? 'Review site shift' : 'Resolve message';
    form.querySelector('[type=submit]').textContent = job ? 'Save shift' : 'Save punch';
    if (job) {
      const time = t => new Date(t).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
      el('original').textContent = [item.extractedName,job.workDate,job.extractedSite,
        time(job.checkInTime)+' – '+time(job.checkOutTime),job.travelHours+' h travel',item.reason].join('\n');
      el('note').textContent = 'This saves the reported shift and travel together. The sender remains separate.';
    }
    if (!employees.length || !state.sites.length) {
      el('problem').textContent = 'Employee or site list unavailable. Reload the page to retry.';
      el('problem').hidden = false;
    }
    dialog.showModal();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const payload = Object.fromEntries(new FormData(form));
    payload.messageId = selected.id;
    if (selected.assignment) payload.action = 'site_shift';
    else payload.time += ':00';
    payload.linkSenderPhone = !selected.assignment && fields.linkSenderPhone.checked;
    const submit = form.querySelector('[type=submit]');
    saving = submit.disabled = el('cancel').disabled = true;
    submit.textContent = 'Saving…';
    try {
      const latest = await pendingMessages();
      if (!latest.some(m=>m.id === selected.id)) throw Error('Message already resolved. Close and refresh the log.');
      await api('/api/pending/resolve', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      dialog.close();
      el('feedback').textContent = 'Attendance saved for ' + fields.employeeId.selectedOptions[0].textContent + '.';
      el('feedback').hidden = false;
      if (payload.linkSenderPhone) loadDatabaseCore();
      refresh();
    } catch (error) {
      el('problem').textContent = error.message;
      el('problem').hidden = false;
    } finally {
      saving = submit.disabled = el('cancel').disabled = false;
      if (selected.assignment) submit.textContent = 'Save shift';
      else fields.linkSenderPhone.onchange();
    }
  };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !dialog.open && innerWidth <= 760 &&
        !document.documentElement.classList.contains('sidebar-collapsed')) toggleSidebar();
  });
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  el('cancel').onclick = () => dialog.close();
  const refresh = () => Promise.all([load('recorded'),load('pending')]);
  el('refresh').onclick = () => Promise.all([loadDatabaseCore(),refresh()]);
  for (const key of Object.keys(views)) el(key).onclick = () => switchView(key);
  function filter(id) {
    const view = views[mode];
    view.page = 0;
    for (const field of ['from','to','query']) view[field] = el(field).value;
    document.querySelector('.wa-scroll').scrollTop = 0;
    if (mode === 'recorded' && ['from','to','reset'].includes(id)) {
      view.rows = null;
      load(mode);
    } else render();
  }
  el('query').oninput = () => filter('query');
  for (const id of ['from','to','kind']) el(id).onchange = () => filter(id);
  el('reset').onclick = () => {
    for (const id of ['from','to','query','kind']) el(id).value = '';
    filter('reset');
  };
  for (const id of ['prev','next']) el(id).onclick = () => {
    views[mode].page += id === 'next' ? 1 : -1;
    render();
    document.querySelector('.wa-scroll').scrollTop = 0;
    el('wa').scrollIntoView({block:'nearest'});
  };
  document.addEventListener('DOMContentLoaded', () => {
    switchView(location.hash === '#pending' ? 'pending' : 'recorded');
    refresh();
    if (typeof socket !== 'undefined' && socket) {
      let timer;
      const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(refresh, 750);
      };
      socket.on('attendance_updated',schedule);
      socket.on('pending_updated',schedule);
      socket.io?.on('reconnect',schedule);
    }
  });
})();
