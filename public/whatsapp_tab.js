let _waEmployees = [];
let _waSites = [];

function _fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function _esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function initWhatsappTab() {
  const end = new Date();
  const start = new Date();
  start.setDate(start.getDate() - 14);
  document.getElementById('wa-start-date').value = _fmtDate(start);
  document.getElementById('wa-end-date').value = _fmtDate(end);

  try {
    const [emps, sites] = await Promise.all([
      fetch('/api/employees').then(r => r.json()),
      fetch('/api/sites').then(r => r.json())
    ]);
    _waEmployees = Array.isArray(emps) ? emps.filter(e => e && e.status !== 'inactive').sort((a, b) => (a.name || '').localeCompare(b.name || '')) : [];
    _waSites = Array.isArray(sites) ? sites : [];
  } catch (e) {
    console.error('Failed to load directory:', e);
  }

  await Promise.all([loadWhatsappPunches(), loadWhatsappPending()]);
}

async function loadWhatsappPunches() {
  const startDate = document.getElementById('wa-start-date')?.value || '';
  const endDate = document.getElementById('wa-end-date')?.value || '';
  const search = document.getElementById('wa-search')?.value.trim() || '';
  const body = document.getElementById('wa-punches-body');
  const countEl = document.getElementById('wa-punches-count');

  const params = new URLSearchParams({ source: 'WhatsApp', limit: '500' });
  if (startDate) params.set('startDate', startDate);
  if (endDate) params.set('endDate', endDate);
  if (search) params.set('search', search);

  try {
    const res = await fetch(`/api/punches/by-source?${params.toString()}`).then(r => r.json());
    const rows = res.items || [];
    if (countEl) countEl.textContent = `${rows.length} WhatsApp punch(es) found`;
    if (rows.length === 0) {
      body.innerHTML = '<tr><td colspan="6" style="text-align:center;">No WhatsApp punches match the current filter.</td></tr>';
      return;
    }
    body.innerHTML = rows.map(r => {
      const t = r.time ? new Date(r.time).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : '—';
      const badgeColor = r.type === 'out' ? '#f59e0b' : '#10b981';
      return `
        <tr>
          <td>${_esc(r.date)}</td>
          <td>${_esc(t)}</td>
          <td><strong>${_esc(r.employee_name || r.employee_id)}</strong>${r.user_id ? ` <span style="opacity:.65;font-size:.78em;">(${_esc(r.user_id)})</span>` : ''}</td>
          <td><span style="color:${badgeColor};font-weight:700;">${_esc(String(r.type || '').toUpperCase())}</span></td>
          <td>${_esc(r.site_name || '—')}</td>
          <td style="max-width:420px;white-space:normal;word-break:break-word;font-size:.82rem;">${_esc(r.message_text || '—')}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#ef4444;">Failed to load punches: ${_esc(err.message)}</td></tr>`;
  }
}

async function loadWhatsappPending() {
  const body = document.getElementById('wa-pending-body');
  const countEl = document.getElementById('wa-pending-count');
  try {
    const res = await fetch('/api/pending?page=1&limit=100').then(r => r.json());
    const items = (res.items || []).filter(m => m && m.type !== 'selfie_verification');
    if (countEl) countEl.textContent = `${res.total || items.length} pending`;
    if (items.length === 0) {
      body.innerHTML = '<tr><td colspan="5" style="text-align:center;">All WhatsApp messages resolved!</td></tr>';
      return;
    }

    const empOptions = _waEmployees.map(e => `<option value="${_esc(e.id)}">${_esc(e.name)} (${_esc(e.userId || e.id)})</option>`).join('');
    const siteOptions = _waSites.map(s => `<option value="${_esc(s.id)}">${_esc(s.name)}</option>`).join('');

    body.innerHTML = items.map(m => {
      const ts = m.timestamp ? new Date(m.timestamp).toLocaleString() : '—';
      const dateVal = m.timestamp ? m.timestamp.slice(0, 10) : _fmtDate(new Date());
      const hint = m.senderNameHint ? `<div style="font-size:.75em;opacity:.75;">${_esc(m.senderNameHint)}</div>` : '';
      return `
        <tr id="wa-pending-${_esc(m.id)}">
          <td style="font-size:.8rem;white-space:nowrap;">${_esc(ts)}</td>
          <td style="font-family:monospace;font-size:.8rem;">${_esc(m.sender || 'Unknown')}${hint}</td>
          <td style="max-width:300px;white-space:normal;word-break:break-word;font-size:.82rem;">${_esc(m.messageText || '')}</td>
          <td style="font-size:.78rem;color:#f59e0b;">${_esc(m.reason || '')}</td>
          <td style="min-width:310px;">
            <div style="display:flex;flex-direction:column;gap:5px;">
              <select class="form-control" id="wa-emp-${_esc(m.id)}" style="font-size:.78rem;padding:4px;">
                <option value="">-- Select Employee --</option>
                ${empOptions}
              </select>
              <div style="display:flex;gap:5px;">
                <select class="form-control" id="wa-site-${_esc(m.id)}" style="font-size:.78rem;padding:4px;flex:1;">
                  ${siteOptions}
                </select>
                <select class="form-control" id="wa-action-${_esc(m.id)}" style="font-size:.78rem;padding:4px;width:72px;">
                  <option value="in">IN</option>
                  <option value="out">OUT</option>
                </select>
                <input type="time" class="form-control" id="wa-time-${_esc(m.id)}" value="09:00" style="font-size:.78rem;padding:4px;width:96px;">
              </div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <label style="font-size:.74rem;display:flex;align-items:center;gap:4px;margin:0;cursor:pointer;">
                  <input type="checkbox" id="wa-link-${_esc(m.id)}" checked>
                  Save sender phone/LID to worker
                </label>
                <button class="btn btn-primary btn-xs" onclick="resolveWhatsappPending('${_esc(m.id)}', '${_esc(dateVal)}')">Resolve</button>
              </div>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#ef4444;">Failed to load pending: ${_esc(err.message)}</td></tr>`;
  }
}

window.resolveWhatsappPending = async function(messageId, date) {
  const employeeId = document.getElementById(`wa-emp-${messageId}`)?.value;
  const siteId = document.getElementById(`wa-site-${messageId}`)?.value;
  const action = document.getElementById(`wa-action-${messageId}`)?.value || 'in';
  const time = document.getElementById(`wa-time-${messageId}`)?.value || '09:00';
  const linkSenderPhone = document.getElementById(`wa-link-${messageId}`)?.checked || false;

  if (!employeeId) {
    alert('Select an employee first.');
    return;
  }

  try {
    const resp = await fetch('/api/pending/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId, employeeId, siteId, action, time: `${time}:00`, date, linkSenderPhone })
    });
    const out = await resp.json();
    if (!resp.ok || !out.success) {
      alert(out.error || 'Failed to resolve message.');
      return;
    }
    const row = document.getElementById(`wa-pending-${messageId}`);
    if (row) row.remove();
    loadWhatsappPunches();
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
};

document.addEventListener('DOMContentLoaded', initWhatsappTab);
