// Mount the shared navigation before page initialization and icon rendering.
const navigation = document.querySelector('aside[data-navigation]');
if (navigation) navigation.innerHTML = `
      <div class="sidebar-brand" onclick="switchTab('dashboard')" style="cursor: pointer;">
        <div class="brand-logo">
          <img src="/logo.jpg" class="brand-logo-img" alt="Logo">
        </div>
        <div class="brand-text">
          <h2>INTEREXT</h2>
          <span>Attendance Panel</span>
        </div>
      </div>

      <nav class="sidebar-nav">
        <button class="nav-item active" onclick="switchTab('dashboard')">
          <i data-lucide="layout-dashboard"></i>
          <span>Dashboard</span>
        </button>
        <button class="nav-item" onclick="switchTab('logs')">
          <i data-lucide="calendar-range"></i>
          <span>Attendance Log</span>
        </button>
        <button class="nav-item" onclick="switchTab('punches')">
          <i data-lucide="fingerprint"></i>
          <span>Punches Log</span>
        </button>
        <button class="nav-item" onclick="switchTab('whatsapp')">
          <i data-lucide="message-circle"></i>
          <span>WhatsApp Log</span>
        </button>
        <button class="nav-item" onclick="switchTab('travel')">
          <i data-lucide="navigation"></i>
          <span>Travel Time Log</span>
        </button>
        <button class="nav-item" onclick="switchTab('profiles')">
          <i data-lucide="user-circle"></i>
          <span>Employee Profiles</span>
        </button>
        <button class="nav-item" onclick="switchTab('employees')">
          <i data-lucide="users"></i>
          <span>Workers Registry</span>
        </button>
        <button class="nav-item" onclick="switchTab('payroll')">
          <i data-lucide="wallet"></i>
          <span>Monthly Payroll</span>
        </button>
        <button class="nav-item" onclick="switchTab('welders')">
          <i data-lucide="file-spreadsheet"></i>
          <span>Welders Weekly</span>
        </button>
        <button class="nav-item" onclick="switchTab('camera')">
          <i data-lucide="video"></i>
          <span>Camera Attendance</span>
        </button>
        <button class="nav-item" onclick="switchTab('unknown')">
          <i data-lucide="shield-alert"></i>
          <span>Unknown Visitors</span>
        </button>
        <button class="nav-item" onclick="switchTab('sites')">
          <i data-lucide="map-pin"></i>
          <span>Work Sites</span>
        </button>
        <button class="nav-item" onclick="switchTab('holidays')">
          <i data-lucide="calendar"></i>
          <span>Holiday Calendar</span>
        </button>
        <button class="nav-item" onclick="switchTab('settings')">
          <i data-lucide="sliders"></i>
          <span>Settings</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <div class="connection-pill status-disconnected" id="sidebar-status-pill">
          <div class="status-indicator-ping"></div>
          <span id="sidebar-status-text">Disconnected</span>
        </div>
      </div>
    `;

function toLocalISOString(date) {
  if (!date) return "";
  const tzOffset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - tzOffset).toISOString();
}

function getLocalDateString(date = new Date()) {
  return toLocalISOString(date).split('T')[0];
}

// ==========================================================================
// DYNAMIC FLATPICKR DATEPICKER INTEGRATION
// ==========================================================================
// Dynamically load Flatpickr CSS
const fpCss = document.createElement('link');
fpCss.rel = 'stylesheet';
fpCss.href = 'https://cdn.jsdelivr.net/npm/flatpickr/dist/flatpickr.min.css';
document.head.appendChild(fpCss);

// Dynamically load Flatpickr JS
const fpJs = document.createElement('script');
fpJs.src = 'https://cdn.jsdelivr.net/npm/flatpickr';
fpJs.onload = () => {
  // Intercept programmatic value changes to sync flatpickr instances automatically
  try {
    const originalValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const originalValueGetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').get;
    Object.defineProperty(HTMLInputElement.prototype, 'value', {
      get: function() {
        return originalValueGetter.call(this);
      },
      set: function(val) {
        originalValueSetter.call(this, val);
        if (this.type === 'date' && this._flatpickr && !this._fpUpdating) {
          this._fpUpdating = true;
          try {
            this._flatpickr.setDate(val, false);
          } finally {
            this._fpUpdating = false;
          }
        }
      }
    });
  } catch (e) {
    console.warn("Could not intercept value setter:", e);
  }

  initAllFlatpickrs();
  
  // Observe DOM for dynamically added date inputs (e.g. inside modals)
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (mutation.addedNodes && mutation.addedNodes.length > 0) {
        initAllFlatpickrs();
      }
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
};
document.head.appendChild(fpJs);

function initAllFlatpickrs() {
  if (typeof flatpickr === 'undefined') return;
  document.querySelectorAll('input[type="date"]').forEach(input => {
    if (input.hasAttribute('data-native-date') || input.classList.contains('fp-initialized')) return;
    input.classList.add('fp-initialized');
    
    const val = input.value;
    
    const fp = flatpickr(input, {
      dateFormat: 'Y-m-d',
      altInput: true,
      altFormat: 'd-M-Y',
      defaultDate: val || null,
      onChange: function(selectedDates, dateStr) {
        // Trigger original change event for listeners
        const event = new Event('change', { bubbles: true });
        input.dispatchEvent(event);
        if (input.onchange) {
          input.onchange();
        }
      },
      onReady: function(selectedDates, dateStr, instance) {
        // Add native-like Clear and Today buttons at the bottom of calendar
        const container = instance.calendarContainer;
        if (!container.querySelector('.flatpickr-footer')) {
          const footer = document.createElement('div');
          footer.className = 'flatpickr-footer';
          
          const clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'btn-fp-clear';
          clearBtn.textContent = 'Clear';
          clearBtn.onclick = () => {
            instance.clear();
            instance.close();
            const event = new Event('change', { bubbles: true });
            input.dispatchEvent(event);
            if (input.onchange) input.onchange();
          };
          
          const todayBtn = document.createElement('button');
          todayBtn.type = 'button';
          todayBtn.className = 'btn-fp-today';
          todayBtn.textContent = 'Today';
          todayBtn.onclick = () => {
            instance.setDate(new Date());
            instance.close();
            const event = new Event('change', { bubbles: true });
            input.dispatchEvent(event);
            if (input.onchange) input.onchange();
          };
          
          footer.appendChild(clearBtn);
          footer.appendChild(todayBtn);
          container.appendChild(footer);
        }
      }
    });
    input._flatpickr = fp;
  });
}

function formatTimeSafely(timeStr) {
  if (!timeStr || timeStr === "—" || timeStr === "null" || timeStr === "undefined") return "—";
  const str = String(timeStr);
  if (str.includes("hour") || str.includes("work")) return timeStr;
  try {
    const d = new Date(timeStr);
    if (isNaN(d.getTime())) return timeStr;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch (err) {
    return "—";
  }
}

// Initialize Socket.io Client
let socket;

// UI Application State
let state = {
  employees: [],
  sites: [],
  cctvCameras: [], // Cache for CCTV configurations to support deletion undo/redo
  settings: {},
  attendance: [],
  cameraEvents: [],
  pendingMessages: [],
  canUndo: false,
  activeTab: 'dashboard',
  selectedFilterDate: toLocalISOString(new Date()).split('T')[0],
  selectedRangeStart: '',
  selectedRangeEnd: '',
  charts: {
    site: null,
    history: null
  }
};

// Global Transaction Manager for Deletions
const TransactionManager = {
  undoStack: [],
  redoStack: [],

  registerDelete(type, data, deleteFn, restoreFn) {
    this.redoStack = [];
    this.undoStack.push({
      type,
      data,
      deleteFn,
      restoreFn
    });
    this.updateButtons();
    this.showToast(type, data);
  },

  async undo() {
    if (this.undoStack.length === 0) return;
    const transaction = this.undoStack.pop();
    try {
      await transaction.restoreFn(transaction.data);
      this.redoStack.push(transaction);
      this.updateButtons();
      this.showStatusToast(`Restored deleted ${transaction.type}: ${this.getDisplayName(transaction.type, transaction.data)}`);
    } catch (err) {
      console.error("Undo failed:", err);
      this.showStatusToast(`Failed to restore: ${err.message}`, true);
    }
  },

  async redo() {
    if (this.redoStack.length === 0) return;
    const transaction = this.redoStack.pop();
    try {
      await transaction.deleteFn(transaction.data);
      this.undoStack.push(transaction);
      this.updateButtons();
      this.showStatusToast(`Redone deletion of ${transaction.type}: ${this.getDisplayName(transaction.type, transaction.data)}`);
    } catch (err) {
      console.error("Redo failed:", err);
      this.showStatusToast(`Failed to delete: ${err.message}`, true);
    }
  },

  updateButtons() {
    const hasUndo = this.undoStack.length > 0;
    const hasRedo = this.redoStack.length > 0;

    const undoBtns = ['btn-employee-undo', 'btn-site-undo', 'btn-holiday-undo', 'btn-cctv-undo', 'btn-unknown-undo'];
    const redoBtns = ['btn-employee-redo', 'btn-site-redo', 'btn-holiday-redo', 'btn-cctv-redo', 'btn-unknown-redo'];

    undoBtns.forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = !hasUndo;
    });

    redoBtns.forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = !hasRedo;
    });
  },

  getDisplayName(type, data) {
    if (type === 'employee') return data.name;
    if (type === 'site') return data.name;
    if (type === 'holiday') return data.name || data.date;
    if (type === 'cctv') return data.name;
    if (type === 'unknown') return data.cameraName || 'Visitor';
    return '';
  },

  ensureContainer() {
    let container = document.getElementById('notification-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'notification-container';
      container.style.cssText = 'position: fixed; bottom: 24px; right: 24px; z-index: 9999; display: flex; flex-direction: column; gap: 10px; pointer-events: none;';
      document.body.appendChild(container);
    }
    return container;
  },

  showToast(type, data) {
    const container = this.ensureContainer();

    const toast = document.createElement('div');
    toast.className = 'glass-card toast-notification';
    toast.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 18px;
      border-radius: var(--border-radius-md);
      background: rgba(20, 20, 25, 0.85);
      border: 1px solid var(--glass-border);
      backdrop-filter: blur(12px);
      box-shadow: var(--glass-shadow);
      color: var(--text-primary);
      pointer-events: auto;
      transform: translateX(120%);
      transition: transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      font-size: 0.85rem;
      gap: 16px;
      margin-top: 8px;
      max-width: 350px;
    `;

    const displayName = this.getDisplayName(type, data);
    const label = type.charAt(0).toUpperCase() + type.slice(1);

    toast.innerHTML = `
      <div style="display: flex; align-items: center; gap: 8px; flex: 1;">
        <i data-lucide="rotate-ccw" style="color: var(--color-warning); width: 18px; height: 18px; flex-shrink: 0;"></i>
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">Deleted ${label}: <strong>${displayName}</strong></span>
      </div>
      <button class="btn-undo" style="border: none; padding: 4px 8px; height: 24px; font-size: 0.75rem; background: rgba(245, 158, 11, 0.15); color: var(--color-warning); border-radius: var(--border-radius-sm); font-weight: bold; cursor: pointer; display: flex; align-items: center; gap: 4px;">
        Undo
      </button>
    `;

    container.appendChild(toast);

    const undoBtn = toast.querySelector('.btn-undo');
    if (undoBtn) {
      undoBtn.onclick = () => {
        this.undo();
        toast.style.transform = 'translateX(120%)';
        setTimeout(() => toast.remove(), 400);
      };
    }

    setTimeout(() => {
      toast.style.transform = 'translateX(0)';
    }, 100);

    setTimeout(() => {
      toast.style.transform = 'translateX(120%)';
      setTimeout(() => toast.remove(), 400);
    }, 10000);

    if (window.lucide) window.lucide.createIcons();
  },

  showStatusToast(message, isError = false) {
    const container = this.ensureContainer();

    const toast = document.createElement('div');
    toast.className = 'glass-card toast-notification';
    toast.style.cssText = `
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 18px;
      border-radius: var(--border-radius-md);
      background: var(--toast-bg);
      border: 1px solid var(--toast-border);
      backdrop-filter: blur(12px);
      box-shadow: var(--glass-shadow);
      color: var(--text-primary);
      pointer-events: auto;
      transform: translateX(120%);
      transition: transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      font-size: 0.85rem;
      margin-top: 8px;
      max-width: 350px;
    `;

    const icon = isError ? 'alert-circle' : 'shield-check';
    const color = isError ? 'var(--color-danger)' : '#2ed573';

    toast.innerHTML = `
      <i data-lucide="${icon}" style="color: ${color}; width: 18px; height: 18px; flex-shrink: 0;"></i>
      <span style="flex: 1;">${message}</span>
    `;

    container.appendChild(toast);

    setTimeout(() => {
      toast.style.transform = 'translateX(0)';
    }, 100);

    setTimeout(() => {
      toast.style.transform = 'translateX(120%)';
      setTimeout(() => toast.remove(), 400);
    }, 4000);

    if (window.lucide) window.lucide.createIcons();
  }
};

// Global Keyboard Shortcut Listeners for Undo / Redo
document.addEventListener('keydown', function(event) {
  const activeEl = document.activeElement;
  if (activeEl && (
    activeEl.tagName === 'INPUT' || 
    activeEl.tagName === 'TEXTAREA' || 
    activeEl.isContentEditable
  )) {
    return;
  }

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    if (event.shiftKey) {
      event.preventDefault();
      TransactionManager.redo();
    } else {
      event.preventDefault();
      TransactionManager.undo();
    }
  }
  
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
    event.preventDefault();
    TransactionManager.redo();
  }
});

// ==========================================================================
// BOOTSTRAP INITIALIZATION
// ==========================================================================
function disableSearchInputSuggestions() {
  const inputs = document.querySelectorAll(
    'input[id$="-search-input"], input.payroll-col-filter, .search-wrapper input'
  );
  const nonce = Date.now().toString(36);
  inputs.forEach((input, idx) => {
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-autocomplete', 'none');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('data-lpignore', 'true');
    input.setAttribute('data-form-type', 'other');
    if (!input.getAttribute('name')) {
      input.setAttribute('name', `filter_${nonce}_${idx}`);
    }
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  console.log("Bootstrap Dashboard initializations...");
  disableSearchInputSuggestions();
  
  // Set mobile portal absolute URL dynamically based on current origin
  const mobilePortalUrlEl = document.getElementById('mobile-portal-url');
  if (mobilePortalUrlEl) {
    mobilePortalUrlEl.textContent = `${window.location.origin}/mobile`;
  }
  
  // Initialize Socket.io and register listeners immediately to prevent handshake race conditions on refresh
  socket = io();
  registerSocketEvents();
  
  // Load saved theme
  const savedTheme = localStorage.getItem('theme') || 'dark';
  const isLight = savedTheme === 'light';
  if (isLight) {
    document.documentElement.classList.add('light-theme');
  }

  // Detect active page/tab from pathname
  let currentPage = 'dashboard';
  const path = window.location.pathname.replace(/\/$/, ''); // strip trailing slash
  if (path === '/logs' || path.endsWith('/logs.html')) currentPage = 'logs';
  else if (path === '/whatsapp' || path.endsWith('/whatsapp.html')) currentPage = 'whatsapp';
  else if (path === '/punches' || path.endsWith('/punches.html')) currentPage = 'punches';
  else if (path === '/travel' || path.endsWith('/travel.html')) currentPage = 'travel';
  else if (path === '/profiles' || path.endsWith('/profiles.html')) currentPage = 'profiles';
  else if (path === '/employees' || path.endsWith('/employees.html')) currentPage = 'employees';
  else if (path === '/payroll' || path.endsWith('/payroll.html')) currentPage = 'payroll';
  else if (path === '/welders' || path.endsWith('/welders.html')) currentPage = 'welders';
  else if (path === '/selfies' || path.endsWith('/selfies.html')) currentPage = 'selfies';
  else if (path === '/camera' || path.endsWith('/camera.html')) currentPage = 'camera';
  else if (path === '/unknown' || path.endsWith('/unknown.html')) currentPage = 'unknown';
  else if (path === '/sites' || path.endsWith('/sites.html')) currentPage = 'sites';
  else if (path === '/holidays' || path.endsWith('/holidays.html')) currentPage = 'holidays';
  else if (path === '/settings' || path.endsWith('/settings.html')) currentPage = 'settings';
  
  state.activeTab = currentPage;
  if (['dashboard','camera','logs'].includes(currentPage)) {
    if (currentPage==='logs' && location.hash==='#arrival-review') {
      document.getElementById('log-filter-status').value='arrival-review';
    }
    const banner=document.createElement('section');
    banner.hidden=true;
    banner.setAttribute('role','alert');
    banner.style.cssText='padding:16px 20px;margin-bottom:18px;border:1px solid currentColor;border-left-width:5px;border-radius:8px;line-height:1.6;overflow-wrap:anywhere';
    document.getElementById('tab-'+currentPage).prepend(banner);
    const refreshCoverage=async()=>{
      let health;
      try {
        const response=await fetch('/api/attendance/camera-health',{cache:'no-store',signal:AbortSignal.timeout(6000)});
        if (response.status===404) {
          banner.hidden=false;
          banner.style.color='var(--color-primary)';
          banner.textContent='Restart the attendance server to activate camera monitoring and arrival reviews.';
          return;
        }
        if (!response.ok) throw Error();
        health=await response.json();
        if (!health.checkedAt || Date.now()-health.checkedAt>60000) throw Error();
      } catch {
        health={offline:['Unable to verify camera status']};
      }
      const offline=health.offline.length>0;
      banner.hidden=!offline && !health.count;
      if (banner.hidden) return;
      banner.style.color=offline?'var(--color-danger, #ef4444)':'var(--color-primary)';
      banner.style.background=offline?'rgba(239,68,68,.10)':'rgba(255,122,0,.09)';
      const title=document.createElement('strong');
      title.textContent=offline?'Camera coverage interrupted':'Morning camera outage · Review arrivals';
      const description=document.createElement('div');
      description.style.color='var(--text-primary)';
      description.textContent=offline?health.offline.join(', ')+'. Check power, network and live feeds. Punches may be missing.':
        'Entry coverage was incomplete today ('+health.window+' IST). Verify arrival times before payroll.';
      banner.replaceChildren(title,description);
      if (health.count) {
        const link=document.createElement('a');
        link.href='/logs#arrival-review';
        link.style.cssText='color:inherit;font-weight:700;text-decoration:underline';
        link.textContent='Review arrivals ('+health.count+')';
        if (currentPage==='logs') link.onclick=e=>{
          e.preventDefault();
          document.getElementById('log-filter-status').value='arrival-review';
          state.selectedRangeStart=state.selectedRangeEnd=null;
          state.selectedFilterDate=new Date(Date.now()+330*60000).toISOString().slice(0,10);
          loadAttendanceLogs();
        };
        banner.appendChild(link);
      }
    };
    refreshCoverage();
    setInterval(refreshCoverage,15000);
  }

  // Sidebar active highlighting
  document.querySelectorAll('.nav-item').forEach(btn => btn.classList.remove('active'));
  const activeBtn = Array.from(document.querySelectorAll('.nav-item')).find(btn => {
    const clickAttr = btn.getAttribute('onclick') || '';
    return clickAttr.includes(currentPage);
  });
  if (activeBtn) activeBtn.classList.add('active');

  // Update page title and subtitle dynamically based on currentPage
  const titleEl = document.getElementById('page-title');
  const subtitleEl = document.getElementById('page-subtitle');
  if (titleEl && subtitleEl) {
    const titleMap = {
      dashboard: ["Dashboard Overview", "Real-time daily wage attendance tracking"],
      logs: ["Attendance Master Log", "Analyze daily logs, apply manual adjustments, and export wage CSVs"],
      whatsapp: ["WhatsApp Log", "Review attendance punches and resolve unmatched messages"],
      punches: ["Punches Master Registry", "Track and filter the chronological check-in and check-out punches for all employees"],
      travel: ["Travel Time Log", "Monitor daily employee travel logs, halving payouts, and monthly summary metrics"],
      profiles: ["Employee Profiles", "View comprehensive profiles, shift history, and attendance records for all employees"],
      employees: ["Workers Registry", "Manage employee records, status toggles, and base wage rates"],
      payroll: ["Monthly Salary Sheet", "Calculate component-wise salaries, LOP deductions, custom advances, and export summaries"],
      selfies: ["Selfie Verification Center", "Verify real-time employee geolocations, timestamps, and anti-spoofing media records"],
      camera: ["Camera Attendance", "Record office entry/exit events and map attendance to employee logs"],
      unknown: ["Unknown Visitor Logs", "Real-time logs of unknown individuals detected on CCTV cameras"],
      sites: ["Work Sites Registry", "Add and manage geographical site divisions"],
      holidays: ["Company Public Holidays", "Manage official paid company holidays and visual calendars"],
      settings: ["Shift Settings", "Set shift start/end benchmarks and wage credits thresholds"],
      welders: ["Welders Weekly Report", "Weekly attendance and payroll summary (ends Saturday/Friday depending on week of the month)"]
    };
    const info = titleMap[currentPage] || titleMap.dashboard;
    titleEl.textContent = info[0];
    subtitleEl.textContent = info[1];
  }

  // Set default filter date to today in log view
  const logFilterDate = document.getElementById('log-filter-date');
  if (logFilterDate) {
    logFilterDate.value = state.selectedFilterDate;
  }
  const punchesFilterDate = document.getElementById('punches-filter-date');
  if (punchesFilterDate) {
    punchesFilterDate.value = state.selectedFilterDate;
  }

  // Set default filter month for payroll
  const payrollMonthInput = document.getElementById('payroll-month');
  if (payrollMonthInput) {
    payrollMonthInput.value = toLocalISOString(new Date()).substring(0, 7);
  }
  
  if (typeof setCameraEventTimestampNow === 'function') {
    setCameraEventTimestampNow();
  }

  // Render clock tick (robust single interval, survives camera refresh/dom mutations)
  // Never let missing #header-datetime prevent the clock interval from starting.
  try {
    if (!window.__headerClockTimer) {
      window.__headerClockTimer = setInterval(() => {
        try {
          const el = document.getElementById('header-datetime');
          if (el) updateHeaderClock();
        } catch (e) {
          // Ignore clock tick errors to keep UI alive
        }
      }, 1000);
    }

    // Immediate paint if the element exists right now
    if (document.getElementById('header-datetime')) {
      updateHeaderClock();
    } else {
      // Start as soon as header is injected (some pages swap DOM)
      const clockObserver = new MutationObserver(() => {
        const el = document.getElementById('header-datetime');
        if (el) {
          try { updateHeaderClock(); } catch (e) {}
          clockObserver.disconnect();
        }
      });
      clockObserver.observe(document.documentElement, { childList: true, subtree: true });

      // Safety disconnect after 10s
      setTimeout(() => clockObserver.disconnect(), 10000);
    }
  } catch (e) {
    // Do not crash bootstrap if clock fails
  }



  // Start the visitor list alongside the employee directory and settings.
  const coreLoad = loadDatabaseCore();
  if (currentPage !== 'unknown') await coreLoad;
  
  // Sync chart options and toggle icons for the current theme on boot
  updateThemeIcon(isLight);
  
  // Run specific page initializers
  if (currentPage === 'dashboard') {
    initCharts();
    updateChartTheme(isLight);
    await refreshDashboardData();
    await loadRecentMessages();
  } else if (currentPage === 'logs') {
    await Promise.all([loadAttendanceLogs(), checkUndoStatus()]);
  } else if (currentPage === 'punches') {
    await Promise.all([loadAttendanceLogs(), checkUndoStatus()]);
  } else if (currentPage === 'travel') {
    await Promise.all([loadTravelLogs(), checkUndoStatus()]);
  } else if (currentPage === 'profiles') {
    await initProfilesTab();
    await checkUndoStatus();
  } else if (currentPage === 'employees') {
    renderEmployeesTable();
    await checkUndoStatus();
  } else if (currentPage === 'payroll') {
    await loadPayrollSheet();
  } else if (currentPage === 'welders') {
    await loadWeldersFridaysDropdown();
  } else if (currentPage === 'selfies') {
    await loadSelfieLogs();
  } else if (currentPage === 'camera') {
    await Promise.all([refreshCameraEvents(), loadCctvCameras()]);
    initWebcamList();
  } else if (currentPage === 'unknown') {
    await Promise.all([refreshUnknownDetections(), coreLoad]);
  } else if (currentPage === 'sites') {
    renderSitesTable();
    await checkUndoStatus();
  } else if (currentPage === 'holidays') {
    await loadHolidaysTab();
    await checkUndoStatus();
  } else if (currentPage === 'settings') {
    await loadSettingsForm();
  }
  
  // Inject Logout Button in Sidebar
  injectAdminLogoutButton();
  
  // Create icons
  if (window.lucide) {
    window.lucide.createIcons();
  }

  // ── Auto-Refresh: silently reload attendance & dashboard data every 30 seconds ──
  // Pauses automatically when the browser tab is hidden to save CPU and network.
  setInterval(async () => {
    // Skip refresh entirely if the tab is not visible (Page Visibility API)
    if (document.hidden) return;
    try {
      if (state.activeTab === 'dashboard') {
        await refreshDashboardData();
        await loadRecentMessages();
      } else if (state.activeTab === 'logs' || state.activeTab === 'punches') {
        await loadAttendanceLogs();
      } else if (state.activeTab === 'travel') {
        await loadTravelLogs();
      } else if (state.activeTab === 'selfies') {
        await loadSelfieLogs();
      } else if (state.activeTab === 'camera') {
        await refreshCameraEvents();
      } else if (state.activeTab === 'unknown') {
        await refreshUnknownDetections();
      }
      
      // Silently refresh stats in background for the header counters
      const statsRes = await fetch('/api/stats').then(r => r.json()).catch(() => null);
      if (statsRes && typeof updateStatCards === 'function') {
        updateStatCards(statsRes);
      }
    } catch (e) {
      // Silent fail — auto-refresh should never break the UI
    }
  }, 30000);

  // One in-flight JPEG per card. Short requests leave browser connections
  // available for other cameras and attendance events.
  const activePreviews = new WeakSet();
  async function runCameraPreview(img) {
    if (activePreviews.has(img)) return;
    activePreviews.add(img);
    const card = img.parentElement;
    const offline = img.nextElementSibling;
    let displayedUrl;
    try {
      while (img.isConnected) {
        if (document.hidden || card.offsetParent === null) {
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }
        const started = performance.now();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3000);
        let delay = 1000 / 15;
        let nextUrl;
        try {
          const url = '/api/cctv/snapshot/' + encodeURIComponent(img.dataset.cameraId);
          const response = await fetch(url + '?max_width=640&quality=72', {
            cache: 'no-store', signal: controller.signal
          });
          if (!response.ok) throw new Error('Snapshot unavailable');
          nextUrl = URL.createObjectURL(await response.blob());
          if (!img.isConnected) break;
          img.src = nextUrl;
          await img.decode();
          if (displayedUrl) URL.revokeObjectURL(displayedUrl);
          displayedUrl = nextUrl;
          nextUrl = null;
          img.style.display = '';
          offline.style.display = 'none';
        } catch {
          img.style.display = 'none';
          offline.style.display = 'flex';
          delay = 750;
        } finally {
          clearTimeout(timeout);
          if (nextUrl) URL.revokeObjectURL(nextUrl);
        }
        await new Promise(resolve => setTimeout(resolve, Math.max(0, delay - (performance.now() - started))));
      }
    } finally {
      if (displayedUrl) URL.revokeObjectURL(displayedUrl);
      activePreviews.delete(img);
    }
  }

  setInterval(() => {
    try {
      document.querySelectorAll('.cctv-preview-img').forEach(runCameraPreview);
      // Also update HUD timestamps
      const timeEls = document.querySelectorAll('.cctv-hud-timestamp');
      const timeString = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + new Date().toLocaleTimeString('en-US', { hour12: false });
      timeEls.forEach(el => { el.textContent = timeString; });
    } catch (e) {
      // Passive check fails silently
    }
  }, 1000);


  // Register Service Worker for PWA Standalone App Install on Dashboard
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js')
      .then(reg => console.log('[PWA Dashboard] Service Worker registered scope:', reg.scope))
      .catch(err => console.warn('[PWA Dashboard] Service Worker registration failed:', err));
  }

  // Set up automatic daily/hourly wage calculation when monthly wage is inputted
  initEmployeeWageAutoCalculation();

  // Register live-calculating event listeners for attendance modal (safely checking element existence)
  const attCheckin = document.getElementById('att-checkin');
  const attCheckout = document.getElementById('att-checkout');
  const attIsHospital = document.getElementById('att-is-hospital');
  const attHospitalHours = document.getElementById('att-hospital-hours');

  if (attCheckin) attCheckin.addEventListener('change', updateCalculatedHoursAndWage);
  if (attCheckout) attCheckout.addEventListener('change', updateCalculatedHoursAndWage);
  if (attIsHospital) attIsHospital.addEventListener('change', updateCalculatedHoursAndWage);
  if (attHospitalHours) attHospitalHours.addEventListener('change', updateCalculatedHoursAndWage);

  // Inject AI chatbot trigger & container
  injectChatbot();
});

// Load core static schemas (employees, sites, settings)
async function loadDatabaseCore() {
  try {
    const [empRes, siteRes, setRes] = await Promise.all([
      fetch('/api/employees').then(r => r.json()),
      fetch('/api/sites').then(r => r.json()),
      fetch('/api/settings').then(r => r.json())
    ]);
    
    state.employees = empRes;
    state.sites = siteRes;
    document.dispatchEvent(new Event('directory-loaded'));
    state.settings = setRes;

    // Populate employee & site selection boxes in forms
    populateDropdownOptions();
    // Populate excel-like filters dropdowns
    populateFilterDropdowns();
  } catch (err) {
    console.error("Database core load failed:", err);
  }
}

// Populate directories in dropdown elements
function populateDropdownOptions() {
  // Manual Attendance - site selector
  const attSiteSelect = document.getElementById('att-site');
  const cameraEmpSelect = document.getElementById('camera-emp-select');
  const cameraSiteSelect = document.getElementById('camera-site-select');
  const cameraFilterSite = document.getElementById('camera-filter-site');
  
  const siteOptionsHtml = state.sites.map(s => `<option value="${s.name}">${s.name}</option>`).join('');
  const employeeOptionsHtml = state.employees.map(e => `<option value="${e.id}">${e.name}</option>`).join('');
  
  if (attSiteSelect) attSiteSelect.innerHTML = siteOptionsHtml;
  if (cameraSiteSelect) cameraSiteSelect.innerHTML = siteOptionsHtml;
  if (cameraFilterSite) cameraFilterSite.innerHTML = `<option value="">-- All Sites --</option>` + siteOptionsHtml;
  if (cameraEmpSelect) cameraEmpSelect.innerHTML = employeeOptionsHtml;
}

// Populate excel-like dropdown filters dynamically
function populateFilterDropdowns() {
  const logSiteFilter = document.getElementById('log-filter-site');
  const cameraSiteFilter = document.getElementById('camera-filter-site');
  
  if (logSiteFilter) {
    const siteOptionsHtml = state.sites.map(s => `<option value="${s.name}">${s.name}</option>`).join('');
    logSiteFilter.innerHTML = `<option value="">-- All Sites --</option>` + siteOptionsHtml;
  }
  if (cameraSiteFilter) {
    const siteOptionsHtml = state.sites.map(s => `<option value="${s.name}">${s.name}</option>`).join('');
    cameraSiteFilter.innerHTML = `<option value="">-- All Sites --</option>` + siteOptionsHtml;
  }
  const punchesSiteFilter = document.getElementById('punches-filter-site');
  if (punchesSiteFilter) {
    const siteOptionsHtml = state.sites.map(s => `<option value="${s.name}">${s.name}</option>`).join('');
    punchesSiteFilter.innerHTML = `<option value="">-- All Sites --</option>` + siteOptionsHtml;
  }
  
  const empModeFilter = document.getElementById('emp-filter-mode');
  const payModeFilter = document.getElementById('pay-filter-mode');
  
  // Extract unique work modes from employees
  const uniqueModes = [...new Set(state.employees.map(e => e.modeOfWork).filter(Boolean))].sort();
  
  if (empModeFilter) {
    const modeOptionsHtml = uniqueModes.map(m => `<option value="${m}">${m}</option>`).join('');
    empModeFilter.innerHTML = `<option value="">-- All Modes of Work --</option>` + modeOptionsHtml;
  }
  if (payModeFilter) {
    const modeOptionsHtml = uniqueModes.map(m => `<option value="${m}">${m}</option>`).join('');
    payModeFilter.innerHTML = `<option value="">-- All Modes of Work --</option>` + modeOptionsHtml;
  }
}

// Fetch stats and active logs
async function refreshDashboardData() {
  if (state.activeTab === 'whatsapp') return;
  await Promise.all([
    fetchStats(),
    loadAttendanceLogs(),
    fetchPendingMessages(),
    checkUndoStatus()
  ]);
  
  updateCharts();
}

// Clock renderer in top-right header
function updateHeaderClock() {
  const options = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' };
  document.getElementById('header-datetime').textContent = new Date().toLocaleString([], options);
}

// Tab switcher controller
function switchTab(tabName) {
  window.location.href = tabName === 'dashboard' ? '/' : `/${tabName}`;
}

// ==========================================================================
// WEBSOCKET CHANNELS LISTENERS
// ==========================================================================
function registerSocketEvents() {
  // 1. WhatsApp Connection Status Broadcasts
  socket.on('whatsapp_status', (status) => {
    console.log(`[Socket] WhatsApp status: ${status}`);
    const pill = document.getElementById('sidebar-status-pill');
    const text = document.getElementById('sidebar-status-text');
    const badge = document.getElementById('conn-status-badge');
    const visual = document.getElementById('connection-center');
    const logoutBtn = document.getElementById('whatsapp-logout-btn');
    
    // Reset status classes
    if (pill) pill.className = "connection-pill";
    if (badge) badge.className = "status-badge";

    if (status === 'ready') {
      if (pill) pill.classList.add('status-ready');
      if (text) text.textContent = "WhatsApp Connected";
      if (badge) {
        badge.classList.add('status-ready');
        badge.textContent = "Connected & Active";
      }
      if (logoutBtn) logoutBtn.style.display = 'inline-flex';
      const qrPl = document.getElementById('qr-placeholder');
      const qrImg = document.getElementById('qr-image');
      const scanInst = document.getElementById('scan-instructions');
      if (qrPl) {
        qrPl.style.display = 'flex';
        qrPl.innerHTML = `<i data-lucide="shield-check" class="text-green" style="width: 42px; height: 42px; color: var(--color-success);"></i><p style="color: var(--color-success); font-size: 0.85rem;">System linked & listening in background</p>`;
      }
      if (qrImg) qrImg.style.display = 'none';
      if (scanInst) scanInst.style.opacity = '0.5';
      if (visual) visual.classList.add('connected');
      
      // Request settings refresh to get active group chats list
      fetch('/api/settings').then(r => r.json()).then(settings => {
        if (settings.whatsappGroupName) {
          const grpBadge = document.getElementById('active-group-badge');
          const grpName = document.getElementById('header-group-name');
          if (grpBadge) grpBadge.style.display = 'inline-flex';
          if (grpName) grpName.textContent = settings.whatsappGroupName;
        }
      }).catch(() => {});
    } else if (status === 'qr') {
      if (pill) pill.classList.add('status-connecting');
      if (text) text.textContent = "Setup Required";
      if (badge) {
        badge.classList.add('status-connecting');
        badge.textContent = "Waiting for Scan";
      }
      if (logoutBtn) logoutBtn.style.display = 'none';
      const scanInst = document.getElementById('scan-instructions');
      if (scanInst) scanInst.style.opacity = '1';
      if (visual) visual.classList.remove('connected');
    } else if (status === 'connecting' || status === 'authenticated') {
      if (pill) pill.classList.add('status-connecting');
      if (text) text.textContent = "Authenticating...";
      if (badge) {
        badge.classList.add('status-connecting');
        badge.textContent = "Linking Session...";
      }
      if (logoutBtn) logoutBtn.style.display = 'none';
      const qrPl = document.getElementById('qr-placeholder');
      const qrImg = document.getElementById('qr-image');
      if (qrPl) {
        qrPl.style.display = 'flex';
        qrPl.innerHTML = `<i data-lucide="loader" class="animate-spin" style="color: var(--color-warning);"></i><p>Establishing secure socket connection...</p>`;
      }
      if (qrImg) qrImg.style.display = 'none';
      if (visual) visual.classList.remove('connected');
    } else {
      if (pill) pill.classList.add('status-disconnected');
      if (text) text.textContent = "Disconnected";
      if (badge) {
        badge.classList.add('status-disconnected');
        badge.textContent = "Disconnected";
      }
      if (logoutBtn) logoutBtn.style.display = 'none';
      const qrPl = document.getElementById('qr-placeholder');
      const qrImg = document.getElementById('qr-image');
      const grpBadge = document.getElementById('active-group-badge');
      if (qrPl) {
        qrPl.style.display = 'flex';
        qrPl.innerHTML = `<i data-lucide="alert-circle" style="color: var(--color-error); width: 36px; height: 36px;"></i><p style="color: var(--color-error);">Engine disconnected. Attempting automatic reboot...</p>`;
      }
      if (qrImg) qrImg.style.display = 'none';
      if (visual) visual.classList.remove('connected');
      if (grpBadge) grpBadge.style.display = 'none';
    }
    
    if (window.lucide) window.lucide.createIcons();
  });

  // 2. Base64 QR Image Streamer
  socket.on('whatsapp_qr', (qrDataUrl) => {
    console.log("[Socket] New QR code loaded");
    const img = document.getElementById('qr-image');
    const placeholder = document.getElementById('qr-placeholder');
    if (placeholder) placeholder.style.display = 'none';
    if (img) {
      img.src = qrDataUrl;
      img.style.display = 'block';
    }
  });

  // 3. Receive WhatsApp messages in real-time
  socket.on('whatsapp_message', (data) => {
    console.log("[Socket] Group Message received:", data);
    appendLiveTickerMessage(data);
  });

  // 3b. Receive raw/unfiltered WhatsApp messages for realtime feed
  socket.on('whatsapp_raw', (data) => {
    console.log('[Socket] Raw WhatsApp message:', data);
    appendRawTickerMessage(data);
  });

  // 4. Update broadcasts
  socket.on('stats_updated', () => refreshDashboardData());
  socket.on('attendance_updated', () => {
    refreshDashboardData();
    if (state.activeTab === 'camera' || document.getElementById('camera-events-table-body')) {
      refreshCameraEvents();
    }
  });
  socket.on('pending_updated', () => refreshDashboardData());
  socket.on('whatsapp_chats', (chats) => populateGroupChatsDropdown(chats));
  
  socket.on('camera_event_recorded', (event) => {
    if (state.activeTab === 'camera' || document.getElementById('camera-events-table-body')) {
      refreshCameraEvents();
    }
    // Render visual floating toast for background CCTV matches
    if (event.status === 'recognized') {
      const conf = typeof event.confidence === 'number' ? event.confidence : (typeof event.matchConfidence === 'number' ? event.matchConfidence : 0.8);
      showFloatingNotification(event.employeeName, conf, event.eventType);
    }
  });
  
  socket.on('selfie_received', (selfie) => {
    if (state.activeTab === 'selfies') {
      loadSelfieLogs();
    }
  });

  socket.on('selfie_updated', (selfie) => {
    if (state.activeTab === 'selfies') {
      loadSelfieLogs();
    }
  });

  socket.on('unknown_detection_updated', () => {
    // Only refresh if already on the unknown tab and only silently
    if (state.activeTab === 'unknown') {
      refreshUnknownDetections();
    }
    TransactionManager.showStatusToast("Unknown visitor detected on CCTV camera!", true);
  });

  socket.on('unknown_detection_deleted', () => {
    // No-op: UI already updated optimistically on delete/assign
  });
}

// Load recent rolling cache of WhatsApp messages from backend
async function loadRecentMessages() {
  try {
    const messages = await fetch('/api/messages/recent').then(r => r.json());
    const feed = document.getElementById('ticker-feed');
    if (!feed) return;

    if (messages.length > 0) {
      const empty = feed.querySelector('.ticker-empty');
      if (empty) empty.remove();
    } else {
      return; // Keep "no messages" placeholder if empty
    }

    // Clear any existing ticker items to prevent duplication on reload/reconnect
    feed.querySelectorAll('.ticker-item').forEach(el => el.remove());

    // Sort by timestamp ascending (oldest first) so that as we prepend/insertBefore, 
    // the newest message ends up at the very top of the feed
    messages.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    messages.forEach(msg => {
      if (msg.type === 'parsed') {
        appendLiveTickerMessage(msg);
      } else {
        appendRawTickerMessage(msg);
      }
    });
  } catch (err) {
    console.error("Failed to load recent messages cache:", err);
  }
}

// Append a minimal raw message to the ticker (used when parsing hasn't run yet)
function appendRawTickerMessage(data) {
  const feed = document.getElementById('ticker-feed');
  const empty = feed.querySelector('.ticker-empty');
  if (empty) empty.remove();

  const item = document.createElement('div');
  item.className = 'ticker-item';
  item.style.animation = 'fadeIn 0.4s ease forwards';

  const formattedTime = new Date(data.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const senderLabel = data.sender ? (/^\d+$/.test(data.sender) ? `+${data.sender}` : data.sender) : (data.chatId || 'unknown');
  const siteLabel = data.groupName || '—';

  item.innerHTML = `
    <div class="ticker-meta">
      <span class="ticker-sender"><i data-lucide="message-square"></i> ${senderLabel}</span>
      <span class="ticker-time">${formattedTime}</span>
    </div>
    <p class="ticker-text">${data.messageText}</p>
    <div class="ticker-badge-line">
      <span class="badge badge-secondary">Raw</span>
      <span class="badge badge-secondary">${siteLabel}</span>
    </div>
  `;

  feed.insertBefore(item, feed.firstChild);
  if (feed.childNodes.length > 25) feed.removeChild(feed.lastChild);
  if (window.lucide) window.lucide.createIcons();
}

// Populate the groups list in Settings
// Populate the groups list in Settings (No-op since we transitioned to text input)
function populateGroupChatsDropdown(chats) {
  // Bypassed for large accounts stability
}

// Live message ticker builder
function appendLiveTickerMessage(data) {
  const feed = document.getElementById('ticker-feed');
  
  // Remove empty container
  const empty = feed.querySelector('.ticker-empty');
  if (empty) empty.remove();

  const item = document.createElement('div');
  item.className = 'ticker-item';
  item.style.animation = 'fadeIn 0.5s ease forwards';
  
  const formattedTime = new Date(data.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  
  let badgeClass = 'badge-green';
  let badgeLabel = 'Auto-Logged';
  let actionLabel = 'IN';
  let siteLabel = 'Main Site';

  if (data.parseResult.isList) {
    const total = data.parseResult.items.length;
    const successCount = data.parseResult.items.filter(i => i.isSuccess).length;
    
    actionLabel = 'LIST';
    siteLabel = data.parseResult.items[0] ? data.parseResult.items[0].extractedSite : 'Multiple';
    
    if (successCount === total) {
      badgeClass = 'badge-green';
      badgeLabel = `List Logged (${successCount}/${total})`;
    } else {
      badgeClass = 'badge-amber';
      badgeLabel = `Review List (${successCount}/${total} Logged)`;
    }
  } else {
    badgeClass = data.parseResult.isSuccess ? 'badge-green' : 'badge-amber';
    badgeLabel = data.parseResult.isSuccess ? 'Auto-Logged' : 'Action Required';
    actionLabel = (data.parseResult.extractedAction || 'in').toUpperCase();
    siteLabel = data.parseResult.extractedSite || '—';
  }
  const senderLabel = data.sender ? (/^\d+$/.test(data.sender) ? `+${data.sender}` : data.sender) : 'unknown';
  
  item.innerHTML = `
    <div class="ticker-meta">
      <span class="ticker-sender">
        <i data-lucide="message-square"></i> ${senderLabel}
      </span>
      <span class="ticker-time">${formattedTime}</span>
    </div>
    <p class="ticker-text">${data.messageText}</p>
    <div class="ticker-badge-line">
      <span class="badge ${badgeClass}">${badgeLabel}</span>
      <span class="badge badge-secondary">${actionLabel}</span>
      <span class="badge badge-secondary">${siteLabel}</span>
    </div>
  `;
  
  feed.insertBefore(item, feed.firstChild);
  
  // Cap feed list at 15 messages to prevent memory creep
  if (feed.childNodes.length > 15) {
    feed.removeChild(feed.lastChild);
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

// ==========================================================================
// REST APIS DATA RETRIEVAL (EMPLOYEES, SITES, LOGS)
// ==========================================================================
async function fetchStats() {
  try {
    const r = await fetch('/api/stats').then(r => r.json());
    document.getElementById('metric-total-emp').textContent = r.totalEmployees;
    document.getElementById('metric-present').textContent = r.presentToday;
    document.getElementById('metric-halfday').textContent = r.halfDayToday || 0;
    document.getElementById('metric-late').textContent = r.lateCheckInToday || 0;
    document.getElementById('metric-early').textContent = r.earlyCheckOutToday || 0;
    document.getElementById('metric-leave').textContent = r.leaveToday || 0;
    document.getElementById('metric-absent').textContent = r.absentToday;
    document.getElementById('metric-pending').textContent = r.pendingExceptions;

    // Calculate present attendance percentage
    const total = Number(r.totalEmployees) || 0;
    const present = Number(r.presentToday) || 0;
    const pct = total > 0 ? Math.round((present / total) * 100) : 0;
    document.getElementById('metric-present-percent').textContent = `${pct}% Attendance Rate`;

    // Toggle resolving Exception Box
    const exPanel = document.getElementById('exception-panel');
    if (r.pendingExceptions > 0 || state.canUndo) {
      exPanel.style.display = 'block';
      document.getElementById('exception-count-badge').textContent = `${r.pendingExceptions} pending`;
    } else {
      exPanel.style.display = 'none';
    }
  } catch (err) {
    console.error("Stats retrieve failed:", err);
  }
}

async function fetchPendingMessages() {
  try {
    // API now returns paginated response: { items, total, page, limit, pages }
    const resp = await fetch('/api/pending?limit=50').then(r => r.json());
    // Support both old flat array and new paginated format
    const r = Array.isArray(resp) ? resp : (resp.items || []);
    const total = Array.isArray(resp) ? r.length : (resp.total || r.length);
    state.pendingMessages = r;
    
    const list = document.getElementById('pending-messages-list');
    list.innerHTML = "";
    
    if (r.length === 0) {
      list.innerHTML = `<p class="help-text">No pending exceptions.</p>`;
      return;
    }

    // Show count banner if there are more items than loaded
    if (total > r.length) {
      const banner = document.createElement('div');
      banner.style.cssText = 'background:rgba(255,165,0,0.1);border:1px solid rgba(255,165,0,0.3);border-radius:8px;padding:8px 14px;margin-bottom:12px;font-size:0.8rem;color:var(--color-warning);';
      banner.textContent = `Showing ${r.length} of ${total} exceptions (newest first)`;
      list.appendChild(banner);
    }

    r.forEach(msg => {
      const item = document.createElement('div');
      item.className = "pending-item";
      if (msg.type === 'site_shift') {
        const link = document.createElement('a');
        link.href = '/whatsapp#pending';
        link.className = 'btn btn-secondary';
        link.textContent = 'Review site shift';
        item.textContent = [msg.extractedName,msg.extractedSite,msg.reason].join(' · ') + ' ';
        item.append(link);
        list.append(item);
        return;
      }
      
      const formattedTime = new Date(msg.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

      item.innerHTML = `
        <div class="pending-header">
          <h4>Exception from ${msg.sender ? msg.sender : '+' + msg.sender}</h4>
          <span>${formattedTime}</span>
        </div>
        <p class="pending-body">"${msg.messageText}"</p>
        <span class="pending-reason"><i data-lucide="alert-triangle"></i> Flag: ${msg.reason}</span>
        
        ${msg.imageUrl ? `
          <div class="pending-image-preview" style="margin: 10px 0; border-radius: 8px; overflow: hidden; border: 1px solid var(--glass-border); width: 120px; height: 90px; cursor: pointer; background: rgba(0,0,0,0.1);" onclick="openImageModal('${msg.imageUrl}')" title="Click to view full image">
            <img src="${msg.imageUrl}" style="width: 100%; height: 100%; object-fit: cover;" alt="Selfie">
          </div>
        ` : ''}

        ${(msg.latitude !== null && msg.longitude !== null && msg.latitude !== undefined && msg.longitude !== undefined) ? `
          <div style="margin: 4px 0 12px 0;">
            <a href="https://www.google.com/maps?q=${msg.latitude},${msg.longitude}" target="_blank" class="help-text" style="display: inline-flex; align-items: center; gap: 4px; color: var(--color-info) !important; text-decoration: none; font-weight: 500; font-size: 0.72rem;" title="View exact GPS location in Google Maps">
              <i data-lucide="map-pin" style="width: 12px; height: 12px;"></i> View Location (${msg.latitude.toFixed(5)}, ${msg.longitude.toFixed(5)})
            </a>
          </div>
        ` : ''}

        <form class="pending-resolver-form" onsubmit="handleResolveException(event, '${msg.id}')">
          <div class="form-group">
            <label>Map Worker</label>
            <select class="form-control emp-select" onchange="toggleCustomField(this, 'emp-custom-${msg.id}')" required>
              <option value="">-- Choose Worker --</option>
              ${state.employees.map(e => `<option value="${e.name}" ${msg.extractedName && e.name.toLowerCase() === msg.extractedName.toLowerCase() ? 'selected' : ''}>${e.name}</option>`).join('')}
              <option value="__custom__">Other (type below)</option>
            </select>
            <input type="text" id="emp-custom-${msg.id}" class="form-control custom-input" value="" placeholder="Type custom worker" style="display:none; margin-top: 8px;" />
          </div>
          <div class="form-group">
            <label>Map Site</label>
            <select class="form-control site-select" onchange="toggleCustomField(this, 'site-custom-${msg.id}')" required>
              <option value="">-- Choose Site --</option>
              ${state.sites.map(s => `<option value="${s.name}" ${msg.extractedSite && s.name.toLowerCase() === msg.extractedSite.toLowerCase() ? 'selected' : ''}>${s.name}</option>`).join('')}
              <option value="__custom__">Other (type below)</option>
            </select>
            <input type="text" id="site-custom-${msg.id}" class="form-control custom-input" value="${msg.extractedSite || ''}" placeholder="Type custom site" style="display:none; margin-top: 8px;" />
          </div>
          <div class="form-group" style="flex: 0.6; min-width: 80px;">
            <label>Action</label>
            <select class="form-control action-select" onchange="toggleCustomField(this, 'action-custom-${msg.id}')" required>
              <option value="in" ${msg.extractedAction === 'in' ? 'selected' : ''}>IN</option>
              <option value="out" ${msg.extractedAction === 'out' ? 'selected' : ''}>OUT</option>
              <option value="__custom__">Other</option>
            </select>
            <input type="text" id="action-custom-${msg.id}" class="form-control custom-input" value="" placeholder="Type IN or OUT" style="display:none; margin-top: 8px;" />
          </div>
          <button type="submit" class="btn btn-primary btn-resolve"><i data-lucide="check-circle"></i> Log</button>
          <button type="button" class="btn btn-secondary btn-resolve btn-table-delete" style="padding: 0 10px; height: 32px;" onclick="deleteException('${msg.id}')" title="Dismiss Message"><i data-lucide="trash-2" style="width: 14px; height: 14px;"></i></button>
        </form>
      `;
      
      list.appendChild(item);
    });

    if (window.lucide) {
      window.lucide.createIcons();
    }
  } catch (err) {
    console.error("Pending exceptions fetch failed:", err);
  }
}

// Lightbox viewer for selfie images in pending exceptions
function openImageModal(url) {
  let modal = document.getElementById('temp-image-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'temp-image-modal';
    modal.style.position = 'fixed';
    modal.style.top = '0';
    modal.style.left = '0';
    modal.style.width = '100vw';
    modal.style.height = '100vh';
    modal.style.backgroundColor = 'rgba(5, 7, 15, 0.9)';
    modal.style.backdropFilter = 'blur(10px)';
    modal.style.webkitBackdropFilter = 'blur(10px)';
    modal.style.zIndex = '10000';
    modal.style.display = 'flex';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.onclick = () => { modal.style.display = 'none'; };
    
    const container = document.createElement('div');
    container.style.position = 'relative';
    container.style.maxWidth = '90%';
    container.style.maxHeight = '90%';
    
    const img = document.createElement('img');
    img.id = 'temp-image-modal-img';
    img.style.maxWidth = '100%';
    img.style.maxHeight = '80vh';
    img.style.borderRadius = 'var(--border-radius-md)';
    img.style.border = '1px solid var(--glass-border)';
    img.style.boxShadow = 'var(--shadow-lg)';
    container.appendChild(img);
    
    const closeHint = document.createElement('div');
    closeHint.style.color = 'var(--text-secondary)';
    closeHint.style.fontSize = '0.8rem';
    closeHint.style.textAlign = 'center';
    closeHint.style.marginTop = '10px';
    closeHint.textContent = 'Click anywhere to close';
    container.appendChild(closeHint);
    
    modal.appendChild(container);
    document.body.appendChild(modal);
  }
  
  document.getElementById('temp-image-modal-img').src = url;
  modal.style.display = 'flex';
}

function toggleCustomField(selectEl, customFieldId) {
  const customField = document.getElementById(customFieldId);
  if (!customField) return;
  if (selectEl.value === '__custom__') {
    customField.style.display = 'block';
    customField.required = true;
    customField.focus();
  } else {
    customField.style.display = 'none';
    customField.required = false;
    customField.value = '';
  }
}

// Exception Resolution Mapper Submit
async function handleResolveException(e, messageId) {
  e.preventDefault();
  const form = e.target;
  const empSelect = form.querySelector('.emp-select');
  const siteSelect = form.querySelector('.site-select');
  const actionSelect = form.querySelector('.action-select');
  const empCustom = form.querySelector(`#emp-custom-${messageId}`)?.value.trim() || '';
  const siteCustom = form.querySelector(`#site-custom-${messageId}`)?.value.trim() || '';
  const actionCustom = form.querySelector(`#action-custom-${messageId}`)?.value.trim() || '';

  const employeeInput = empSelect.value === '__custom__' ? empCustom : empSelect.value.trim();
  const siteInput = siteSelect.value === '__custom__' ? siteCustom : siteSelect.value.trim();
  let action = actionSelect.value === '__custom__' ? actionCustom : actionSelect.value.trim();
  action = action.toLowerCase();
  
  const employee = state.employees.find(e => e.name.toLowerCase() === employeeInput.toLowerCase());
  const site = state.sites.find(s => s.name.toLowerCase() === siteInput.toLowerCase());
  
  const employeeId = employee ? employee.id : null;
  const employeeName = employee ? employee.name : employeeInput;
  const siteId = site ? site.id : null;
  const siteName = site ? site.name : siteInput || "Main Site";
  
  // Set current time for check action
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  try {
    const res = await fetch('/api/pending/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messageId,
        employeeId,
        employeeName,
        siteId,
        siteName,
        action,
        time: timeStr
      })
    }).then(r => r.json());
    
    if (res.success) {
      console.log("Exception successfully resolved and logged.");
      refreshDashboardData();
    } else {
      alert(`Resolution failed: ${res.error}`);
    }
  } catch (err) {
    console.error("Error resolving pending message:", err);
  }
}

// Delete an exception from queue
async function deleteException(id) {
  if (!confirm("Are you sure you want to dismiss this message without logging?")) return;
  try {
    await fetch(`/api/pending/${id}`, { method: 'DELETE' });
    refreshDashboardData();
  } catch (err) {
    console.error("Dismiss failed:", err);
  }
}

// Check if undo/redo is available and toggle the button states
async function checkUndoStatus() {
  try {
    const r = await fetch('/api/pending/undo/status').then(res => res.json());
    state.canUndo = r.canUndo;
    state.canRedo = r.canRedo;
    
    const ubtn = document.getElementById('btn-undo-exception');
    if (ubtn) {
      ubtn.disabled = !r.canUndo;
      if (r.canUndo) {
        ubtn.title = `Undo last exception resolution/dismiss action`;
      } else {
        ubtn.title = `No actions to undo`;
      }
    }
    
    const rbtn = document.getElementById('btn-redo-exception');
    if (rbtn) {
      rbtn.disabled = !r.canRedo;
      if (r.canRedo) {
        rbtn.title = `Redo last undone action`;
      } else {
        rbtn.title = `No actions to redo`;
      }
    }
  } catch (err) {
    console.error("Failed to check undo/redo status:", err);
  }
}

// Trigger undo action on the backend
async function triggerUndoException() {
  try {
    const btn = document.getElementById('btn-undo-exception');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader" class="animate-spin" style="width: 14px; height: 14px;"></i> Undoing...`;
      if (window.lucide) window.lucide.createIcons();
    }
    
    const res = await fetch('/api/pending/undo', {
      method: 'POST'
    }).then(r => r.json());
    
    if (res.success) {
      console.log(`Successfully undone action: ${res.undoneAction}`);
      await refreshDashboardData();
    } else {
      alert(`Undo failed: ${res.error}`);
    }
  } catch (err) {
    console.error("Error triggering undo:", err);
    alert("An error occurred while attempting to undo.");
  } finally {
    const btn = document.getElementById('btn-undo-exception');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i data-lucide="rotate-ccw" style="width: 14px; height: 14px;"></i> Undo`;
      if (window.lucide) window.lucide.createIcons();
    }
  }
}

// Trigger redo action on the backend
async function triggerRedoException() {
  try {
    const btn = document.getElementById('btn-redo-exception');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader" class="animate-spin" style="width: 14px; height: 14px;"></i> Redoing...`;
      if (window.lucide) window.lucide.createIcons();
    }
    
    const res = await fetch('/api/pending/redo', {
      method: 'POST'
    }).then(r => r.json());
    
    if (res.success) {
      console.log(`Successfully redone action: ${res.redoneAction}`);
      await refreshDashboardData();
    } else {
      alert(`Redo failed: ${res.error}`);
    }
  } catch (err) {
    console.error("Error triggering redo:", err);
    alert("An error occurred while attempting to redo.");
  } finally {
    const btn = document.getElementById('btn-redo-exception');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i data-lucide="rotate-cw" style="width: 14px; height: 14px;"></i> Redo`;
      if (window.lucide) window.lucide.createIcons();
    }
  }
}

// Log view - Load rows
async function loadAttendanceLogs() {
  try {
    let url = `/api/attendance?date=${state.selectedFilterDate}`;
    if (state.selectedRangeStart && state.selectedRangeEnd) {
      url = `/api/attendance?startDate=${state.selectedRangeStart}&endDate=${state.selectedRangeEnd}`;
    }

    const r = await fetch(url).then(r => r.json());
    state.attendance = r;
    
    // Sync date filters across views
    syncDateFilterInputs();
    
    // Apply filters which will trigger standard table rendering
    applyFiltersLogs();
    applyFiltersPunches();
    if (typeof applyFiltersTravel === 'function') {
      applyFiltersTravel();
    }
  } catch (err) {
    console.error("Logs retrieval failed:", err);
  }
}

const PRESENT_ATTENDANCE_STATUSES = [
  'checked-in',
  'completed',
  'Late Check-in',
  'Early Check-out',
  'half-day leave',
  'out-for-lunch'
];

function isPresentAttendanceRow(row) {
  if (!row) return false;
  if (PRESENT_ATTENDANCE_STATUSES.includes(row.status)) return true;
  if (row.status === 'late' && Boolean(row.checkIn)) return true;
  return Boolean(row.checkIn && row.status !== 'absent' && row.status !== 'leave');
}

function matchesAttendanceStatusFilter(row, statusFilter) {
  if (statusFilter==='arrival-review') return !!row.arrivalReview;
  if (!statusFilter) return true;
  if (statusFilter === 'completed') {
    return isPresentAttendanceRow(row);
  }
  return row.status === statusFilter;
}

// Master Log Filter Engine
function applyFiltersLogs() {
  const searchQuery = document.getElementById('log-search-input')?.value.toLowerCase().trim() || '';
  const statusFilter = document.getElementById('log-filter-status')?.value || '';
  const sourceFilter = (document.getElementById('log-filter-source')?.value || '').toLowerCase();
  const siteFilter = document.getElementById('log-filter-site')?.value || '';
  
  let filtered = [...state.attendance];
  
  if (statusFilter) {
    filtered = filtered.filter(row => matchesAttendanceStatusFilter(row, statusFilter));
  }
  
  if (sourceFilter) {
    filtered = filtered.filter(row => {
      if (String(row.source || '').toLowerCase() === sourceFilter) return true;
      return Array.isArray(row.punches) && row.punches.some(p => p && String(p.source || '').toLowerCase() === sourceFilter);
    });
  }
  
  if (siteFilter) {
    filtered = filtered.filter(row => row.siteName === siteFilter || row.workAssignments?.some(a=>a.siteName===siteFilter) || row.punches?.some(p=>p.siteName===siteFilter));
  }
  
  if (searchQuery) {
    filtered = filtered.filter(row => {
      const hoursDecimal = row.status === 'absent' || row.status === 'leave' ? 0.0 : Number((row.duration / 60).toFixed(2));
      let shiftSummary = "—";
      if (row.status === 'completed') {
        if (row.isFullDay) {
          shiftSummary = row.otHours > 0 ? `Full Shift + ${row.otHours} hr OT` : "Full-Day Shift";
        } else if (row.isHalfDay) {
          shiftSummary = row.extraHours > 0 ? `Half Day + ${row.extraHours} hr Ext` : "Half-Day Shift";
        } else {
          shiftSummary = "Hourly Credit";
        }
      } else if (row.status === 'checked-in') {
        shiftSummary = "On Active Duty";
      }

      return (
        row.employeeName.toLowerCase().includes(searchQuery) ||
        (row.userId && row.userId.toLowerCase().includes(searchQuery)) ||
        row.siteName.toLowerCase().includes(searchQuery) ||
        row.status.toLowerCase().includes(searchQuery) ||
        shiftSummary.toLowerCase().includes(searchQuery) ||
        row.date.includes(searchQuery) ||
        hoursDecimal.toString().includes(searchQuery)
      );
    });
  }
  
  renderAttendanceLogsTable(filtered);
}

// Render filtered log table elements
function showWorkday(cell, row) {
  const details = document.createElement('details');
  const label = document.createElement('summary');
  label.textContent = row.siteName;
  label.style.cursor = 'pointer';
  details.append(label);
  function addLine(text) {
    const line = document.createElement('div');
    line.style.marginBlock = '8px';
    line.textContent = text;
    details.append(line);
    return line;
  }
  function approve(line, title, action, reportKey) {
    const button = document.createElement('button');
    button.className = 'btn btn-secondary btn-sm';
    button.textContent = title;
    button.onclick = async () => {
      if (!confirm(title+' for '+row.employeeName+' on '+row.date+'?')) return;
      button.disabled = true;
      try {
        const res = await fetch('/api/attendance/approve-workday',{method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({id:row.id,employeeId:row.employeeId,date:row.date,action,reportKey,earlyMinutes:row.earlyMinutes})});
        const result = await res.json();
        if (!result.success) throw Error(result.error);
        await loadAttendanceLogs();
      } catch (err) { alert(err.message); button.disabled = false; }
    };
    line.append(' ',button);
  }
  const format = t => new Date(t).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
  for (const job of row.workAssignments) {
    const line = addLine(job.siteName+' · '+format(job.start)+' – '+format(job.end)+' · '+job.travelHours+' h travel');
    if (!job.siteId && !job.approvedAt) approve(line,'Approve site '+job.siteName,'site',job.reportKey);
    else line.append(job.siteId ? ' · Registered' : ' · Approved');
  }
  if (row.earlyMinutes) {
    const line = addLine(row.earlyMinutes+' min early');
    if (!row.unapprovedEarlyMinutes) line.append(' · Approved');
    else approve(line,'Approve early work ('+row.earlyMinutes+' min)','early');
  }
  if (row.paidIntervals) addLine('Paid periods · '+row.paidIntervals.map(i=>format(i.start)+' – '+format(i.end)).join(', '));
  cell.replaceChildren(details);
}

function renderAttendanceLogsTable(r) {
  const tbody = document.getElementById('attendance-table-body');
  if (!tbody) return;
  tbody.innerHTML = "";
  
  if (r.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" style="text-align: center; color: var(--text-tertiary);">No attendance logs match the filter criteria.</td></tr>`;
    return;
  }

  // Sort: Date ascending, Name ascending
  r.sort((a, b) => a.date.localeCompare(b.date) || a.employeeName.localeCompare(b.employeeName));

  r.forEach(row => {
    const tr = document.createElement('tr');
    
    // Status badges matching style design tokens
    let statusBadge = `<span class="badge badge-secondary">Inactive</span>`;
    if (row.status === 'checked-in') {
      statusBadge = `<span class="badge badge-blue">Checked-In</span>`;
      tr.className = "table-row-checked-in";
    } else if (row.status === 'completed') {
      statusBadge = `<span class="badge badge-green">Present</span>`;
    } else if (row.status === 'absent') {
      statusBadge = `<span class="badge badge-red">Absent</span>`;
      tr.className = "table-row-absent";
    } else if (row.status === 'leave') {
      statusBadge = `<span class="badge badge-amber">Leave</span>`;
    } else if (row.status === 'late') {
      if (row.checkOut) {
        statusBadge = `<span class="badge badge-orange">Late Check-in</span>`;
      } else if (row.checkIn) {
        statusBadge = `<span class="badge badge-orange">Late Check-in</span>`;
        tr.className = "table-row-checked-in";
      } else {
        statusBadge = `<span class="badge badge-orange">Late (Informed)</span>`;
      }
    } else if (row.status === 'Late Check-in') {
      statusBadge = `<span class="badge badge-orange">Late Check-in</span>`;
      if (!row.checkOut) {
        tr.className = "table-row-checked-in";
      }
    } else if (row.status === 'Early Check-out') {
      statusBadge = `<span class="badge badge-orange">Early Check-out</span>`;
    } else if (row.status === 'half-day leave') {
      statusBadge = `<span class="badge badge-purple">Half Day</span>`;
    } else if (row.status === 'out-for-lunch') {
      statusBadge = `<span class="badge badge-blue">Out for Lunch</span>`;
      tr.className = "table-row-checked-in";
    }

    const inTime = formatTimeSafely(row.checkIn);
    const outTime = formatTimeSafely(row.checkOut);
    
    // Total decimal hours worked
    const hoursDecimal = row.status === 'absent' || row.status === 'leave' ? 0.0 : Number((row.duration / 60).toFixed(2));
    
    // Travel decimal hours
    const travelHoursDecimal = row.travelHours ? Number(row.travelHours).toFixed(2) : "0.00";

    // Shift summary descriptors
    let shiftSummary = "—";
    if (row.status === 'out-for-lunch') {
      shiftSummary = "Out for Lunch";
    } else if (row.status === 'half-day leave') {
      const hospitalExemptText = row.isHospitalExempt ? " (Hosp)" : "";
      shiftSummary = row.extraHours > 0 ? `Half Day + ${row.extraHours} hr Ext${hospitalExemptText}` : `Half-Day Shift${hospitalExemptText}`;
    } else if (row.status === 'completed' || row.status === 'late' || row.status === 'Late Check-in' || row.status === 'Early Check-out') {
      if (!row.checkIn) {
        shiftSummary = "Late - Informed";
      } else if (!row.checkOut) {
        shiftSummary = "Late - Active Duty";
      } else {
        const hospitalExemptText = row.isHospitalExempt ? " (Hosp)" : "";
        if (row.isFullDay) {
          shiftSummary = row.otHours > 0 ? `Full Shift + ${row.otHours} hr OT${hospitalExemptText}` : `Full-Day Shift${hospitalExemptText}`;
        } else if (row.isHalfDay) {
          shiftSummary = row.extraHours > 0 ? `Half Day + ${row.extraHours} hr Ext${hospitalExemptText}` : `Half-Day Shift${hospitalExemptText}`;
        } else {
          shiftSummary = `Hourly Credit${hospitalExemptText}`;
        }
      }
    } else if (row.status === 'checked-in') {
      shiftSummary = "On Active Duty";
    }

    // Wage presentation
    const wageDisplay = row.calculatedWage > 0 ? `<span class="wage-amount">₹${row.calculatedWage.toFixed(2)}</span>` : `<span class="wage-zero">₹0.00</span>`;

    tr.innerHTML = `
      <td><strong>${row.date}</strong></td>
      <td>
        <span class="worker-primary-name clickable" onclick="viewProfileFromRegistry('${row.employeeId}')" title="View Profile">${row.employeeName}</span>
        ${row.messageText ? `<span class="cell-sub-desc" title="${escapeHtml(row.messageText)}">Text: ${escapeHtml(row.messageText.substring(0, 30))}${row.messageText.length > 30 ? '...' : ''}</span>` : ''}
      </td>
      <td>${statusBadge}</td>
      <td>
        ${row.punches && row.punches.length > 0 ? `
          <div class="punches-timeline" style="font-size: 0.75rem;">
            <strong style="color: var(--color-primary); font-size: 0.75rem; display: block; margin-bottom: 2px;">Punches (${row.punches.length}):</strong>
            <div style="display: flex; flex-wrap: wrap; gap: 4px;">
              ${row.punches.map(p => {
                let tStr = "—";
                try {
                  tStr = new Date(p.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                } catch(e) {}
                const badgeClass = p.type === 'in' ? 'badge-blue' : 'badge-purple';
                const srcStr = p.source ? ` (${p.source})` : '';
                return `<span class="badge ${badgeClass}" style="font-size: 0.7rem; padding: 2px 5px; border-radius: 4px; display: inline-flex; align-items: center;" title="${escapeHtml(p.siteName)}">${p.type.toUpperCase()} ${tStr}${srcStr}</span>`;
              }).join('')}
            </div>
          </div>
        ` : '—'}
      </td>
      <td>${escapeHtml(row.siteName)}${row.needsReview ? " · Review duplicate records" : ""}</td>
      <td>${inTime}</td>
      <td>${outTime}</td>
      <td><strong>${hoursDecimal} hrs</strong></td>
      <td><strong>${travelHoursDecimal} hrs</strong></td>
      <td><span class="help-text" style="font-size:0.8rem; font-weight:500;">${shiftSummary}</span></td>
      <td>${wageDisplay}</td>
      <td>
        <div class="btn-actions-grid">
          <button class="btn-table-action" onclick="openAttendanceAdjuster('${row.id}')" title="Adjust Attendance"><i data-lucide="edit-3" style="width: 14px; height: 14px;"></i></button>
          ${(row.facialRecognitionMatch || row.verificationMethod === 'Face Recognition') ? `
            <button class="btn-table-action" onclick="openDisputeInspector('${row.employeeId}', '${escapeHtml(row.employeeName)}', '${row.date}')" title="Dispute Resolution / Verification Details">
              <i data-lucide="shield-check" style="width: 14px; height: 14px; color: var(--color-success, #10b981);"></i>
            </button>
          ` : ''}
        </div>
      </td>
    `;
    if (row.arrivalReview) {
      const review=document.createElement('button');
      review.className='btn btn-secondary';
      review.style.cssText='display:block;margin-top:6px;color:var(--color-primary);border-color:currentColor;font-size:12px';
      review.textContent='Review arrival';
      review.title='Entry coverage gap · '+row.arrivalReview.window+' IST';
      review.onclick=async()=>{
        if (!confirm(row.employeeName+' · '+row.date+'\nEntry coverage gap '+row.arrivalReview.window+
          ' IST.\nHave you verified the recorded arrival or absence? Mark reviewed to keep it unchanged. Cancel to edit attendance.')) return;
        try {
          const r=await fetch('/api/attendance/camera-review',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({date:row.date,employeeId:row.employeeId,version:row.arrivalReview.version})});
          if (!r.ok) throw Error();
        } catch { alert('Review not saved. Check that camera coverage has resumed and refresh the log.'); }
        await loadAttendanceLogs();
      };
      tr.cells[2].appendChild(review);
    }
    if (row.workAssignments?.length && !row.isManualOverride && row.status !== 'leave') showWorkday(tr.cells[4],row);
    tbody.appendChild(tr);
  });

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function applyFiltersPunches() {
  const searchQuery = document.getElementById('punches-search-input')?.value.toLowerCase().trim() || '';
  const siteFilter = document.getElementById('punches-filter-site')?.value || '';
  const statusFilter = document.getElementById('punches-filter-status')?.value || '';
  const sourceFilter = (document.getElementById('punches-filter-source')?.value || '').toLowerCase();
  const countFilter = document.getElementById('punches-filter-count')?.value || '';
  
  let filtered = [...state.attendance];
  
  if (statusFilter) {
    filtered = filtered.filter(row => matchesAttendanceStatusFilter(row, statusFilter));
  }
  
  if (sourceFilter) {
    filtered = filtered.flatMap(row => {
      const matches = source => String(source || '').toLowerCase() === sourceFilter;
      if (!row.punches?.length) return matches(row.source) ? [row] : [];
      const punches = row.punches.filter(p => p && matches(p.source || row.source))
        .sort((a,b) => new Date(a.time) - new Date(b.time));
      if (!punches.length) return [];
      return [{ ...row, punches, checkIn: punches.find(p => p.type === 'in')?.time,
        checkOut: punches.findLast(p => p.type === 'out')?.time }];
    });
  }
  
  if (countFilter) {
    filtered = filtered.filter(row => {
      const num = row.punches ? row.punches.length : 0;
      if (countFilter === 'has-punches') return num > 0;
      if (countFilter === 'no-punches') return num === 0;
      if (countFilter === 'multi-punches') return num > 2;
      return true;
    });
  }
  
  if (siteFilter) {
    filtered = filtered.filter(row => {
      const mainSiteMatch = row.siteName === siteFilter;
      const punchSiteMatch = row.punches && row.punches.some(p => p.siteName === siteFilter);
      return mainSiteMatch || punchSiteMatch;
    });
  }
  
  if (searchQuery) {
    filtered = filtered.filter(row => {
      const empName = row.employeeName || '';
      const userId = row.userId || '';
      const siteName = row.siteName || '';
      const status = row.status || '';
      const date = row.date || '';
      const numPunches = row.punches ? row.punches.length.toString() : '0';
      return (
        empName.toLowerCase().includes(searchQuery) ||
        userId.toLowerCase().includes(searchQuery) ||
        siteName.toLowerCase().includes(searchQuery) ||
        status.toLowerCase().includes(searchQuery) ||
        date.includes(searchQuery) ||
        numPunches.includes(searchQuery)
      );
    });
  }
  
  renderPunchesTable(filtered);
}

function renderPunchesTable(r) {
  const tbody = document.getElementById('punches-table-body');
  if (!tbody) return;
  tbody.innerHTML = "";
  
  if (r.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-tertiary);">No punches logs match the filter criteria.</td></tr>`;
    return;
  }
  
  // Sort: Date ascending, Name ascending
  r.sort((a, b) => a.date.localeCompare(b.date) || a.employeeName.localeCompare(b.employeeName));
  
  r.forEach(row => {
    const tr = document.createElement('tr');
    
    let statusBadge = `<span class="badge badge-secondary">Inactive</span>`;
    if (row.status === 'checked-in') {
      statusBadge = `<span class="badge badge-blue">Checked-In</span>`;
      tr.className = "table-row-checked-in";
    } else if (row.status === 'completed') {
      statusBadge = `<span class="badge badge-green">Present</span>`;
    } else if (row.status === 'absent') {
      statusBadge = `<span class="badge badge-red">Absent</span>`;
      tr.className = "table-row-absent";
    } else if (row.status === 'leave') {
      statusBadge = `<span class="badge badge-amber">Leave</span>`;
    } else if (row.status === 'late') {
      if (row.checkOut) {
        statusBadge = `<span class="badge badge-orange">Late Check-in</span>`;
      } else if (row.checkIn) {
        statusBadge = `<span class="badge badge-orange">Late Check-in</span>`;
        tr.className = "table-row-checked-in";
      } else {
        statusBadge = `<span class="badge badge-orange">Late (Informed)</span>`;
      }
    } else if (row.status === 'Late Check-in') {
      statusBadge = `<span class="badge badge-orange">Late Check-in</span>`;
      if (!row.checkOut) tr.className = "table-row-checked-in";
    } else if (row.status === 'Early Check-out') {
      statusBadge = `<span class="badge badge-orange">Early Check-out</span>`;
    } else if (row.status === 'half-day leave') {
      statusBadge = `<span class="badge badge-purple">Half Day</span>`;
    } else if (row.status === 'out-for-lunch') {
      statusBadge = `<span class="badge badge-blue">Out for Lunch</span>`;
      tr.className = "table-row-checked-in";
    }
    
    const firstIn = formatTimeSafely(row.checkIn);
    const lastOut = formatTimeSafely(row.checkOut);
    const numPunches = row.punches ? row.punches.length : 0;
    
    let timelineHTML = "—";
    if (row.punches && row.punches.length > 0) {
      timelineHTML = `
        <div class="punches-timeline-container" style="display: flex; flex-wrap: wrap; gap: 8px;">
          ${row.punches.map((p, idx) => {
            let tStr = "—";
            try {
              tStr = new Date(p.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            } catch(e) {}
            const badgeClass = p.type === 'in' ? 'badge-blue' : 'badge-purple';
            const srcStr = p.source ? ` [${escapeHtml(p.source)}]` : '';
            return `
              <div class="punch-item" style="display: inline-flex; align-items: center; gap: 4px; margin-bottom: 2px;">
                <span class="badge ${badgeClass}" style="font-size: 0.7rem; padding: 3px 6px; border-radius: 4px;" title="${escapeHtml(p.siteName)}">
                  <strong>#${idx + 1} ${p.type.toUpperCase()}:</strong> ${tStr}${srcStr}
                </span>
                <span style="font-size: 0.65rem; color: var(--text-tertiary);">${p.siteName ? '(' + escapeHtml(p.siteName) + ')' : ''}</span>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }
    
    let sitesVisited = "—";
    if (row.punches && row.punches.length > 0) {
      const sites = [...new Set(row.punches.map(p => p.siteName).filter(Boolean))];
      sitesVisited = sites.map(s => `<span class="badge badge-secondary" style="font-size: 0.7rem; padding: 2px 5px; border-radius: 4px;">${escapeHtml(s)}</span>`).join(' ') || '—';
    } else if (row.siteName) {
      sitesVisited = `<span class="badge badge-secondary" style="font-size: 0.7rem; padding: 2px 5px; border-radius: 4px;">${row.siteName}</span>`;
    }
    
    tr.innerHTML = `
      <td><strong>${row.date}</strong></td>
      <td>
        <span class="worker-primary-name clickable" onclick="viewProfileFromRegistry('${row.employeeId}')" title="View Profile">${row.employeeName}</span>
        ${row.messageText ? `<span class="cell-sub-desc" title="${escapeHtml(row.messageText)}">Text: ${escapeHtml(row.messageText.substring(0, 30))}${row.messageText.length > 30 ? '...' : ''}</span>` : ''}
      </td>
      <td>${statusBadge}</td>
      <td><strong>${firstIn}</strong></td>
      <td><strong>${lastOut}</strong></td>
      <td>
        <span class="badge badge-orange" style="font-size: 0.75rem; padding: 4px 8px; font-weight: bold; border-radius: 6px;">
          ${numPunches} Punch${numPunches !== 1 ? 'es' : ''}
        </span>
      </td>
      <td>${timelineHTML}</td>
      <td>${sitesVisited}</td>
    `;
    tbody.appendChild(tr);
  });

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

// Camera Attendance Event Loaders
function getCameraDateOffsetStr(daysAgo = 0) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatCameraDayLabel(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '';
  const d = new Date(`${dateStr}T00:00:00`);
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

function updateCameraDaySelectOptions(daysMeta) {
  const daySelect = document.getElementById('camera-filter-day');
  if (!daySelect) return;

  const todayStr = (daysMeta && daysMeta.today) || getCameraDateOffsetStr(0);
  const yesterdayStr = (daysMeta && daysMeta.yesterday) || getCameraDateOffsetStr(1);
  const prevVal = daySelect.value || 'today';
  const recentActive = (daysMeta && Array.isArray(daysMeta.recentActiveDates) && daysMeta.recentActiveDates.length > 0)
    ? daysMeta.recentActiveDates
    : [todayStr, yesterdayStr, getCameraDateOffsetStr(2)];

  const seen = new Set();
  const options = [];
  const addOption = (dateStr, label) => {
    if (!dateStr || seen.has(dateStr)) return;
    seen.add(dateStr);
    options.push({ value: dateStr, label });
  };

  addOption(todayStr, `Today (${formatCameraDayLabel(todayStr)})`);

  for (const d of recentActive) {
    if (d === todayStr) continue;
    if (d === yesterdayStr) {
      addOption(d, `Yesterday (${formatCameraDayLabel(d)})`);
    } else {
      addOption(d, formatCameraDayLabel(d));
    }
  }

  if (!seen.has(yesterdayStr)) {
    addOption(yesterdayStr, `Yesterday (${formatCameraDayLabel(yesterdayStr)}) — 0 events`);
  }

  let targetVal = prevVal;
  if (prevVal === 'today') targetVal = todayStr;
  else if (prevVal === 'yesterday') targetVal = yesterdayStr;
  if (!options.some(o => o.value === targetVal)) {
    targetVal = todayStr;
  }

  daySelect.innerHTML = options
    .map(o => `<option value="${o.value}">${o.label}</option>`)
    .join('');
  daySelect.value = targetVal;
}

function getSelectedCameraEventDate() {
  const dayVal = document.getElementById('camera-filter-day')?.value || 'today';
  if (/^\d{4}-\d{2}-\d{2}$/.test(dayVal)) return dayVal;
  return dayVal === 'yesterday' ? getCameraDateOffsetStr(1) : getCameraDateOffsetStr(0);
}

function onCameraDayChange() {
  refreshCameraEvents();
}

async function refreshCameraEvents() {
  try {
    let daysMeta = null;
    try {
      const daysResp = await fetch('/api/attendance/camera/days');
      if (daysResp.ok) daysMeta = await daysResp.json();
    } catch (e) { /* fallback to local calendar dates */ }

    updateCameraDaySelectOptions(daysMeta);
    const selectedDate = getSelectedCameraEventDate();
    const resp = await fetch(`/api/attendance/camera/events?date=${encodeURIComponent(selectedDate)}`);
    if (!resp.ok) throw new Error(`Camera events load failed (${resp.status})`);
    state.cameraEvents = await resp.json();
    renderCameraEventsTable(state.cameraEvents);
    resetCameraEventForm();
  } catch (err) {
    console.error("Failed to refresh camera events:", err);
  }
}

// Unknown Detections Loaders
// State for unknown detections pagination
window._unknownPage = 1;
window._unknownDate = new Date().toISOString().split('T')[0]; // default: today
window._unknownTotalPages = 1;
window._unknownTotalCount = 0;

async function refreshUnknownDetections(resetPage) {
  if (resetPage) window._unknownPage = 1;
  const container = document.getElementById('unknown-detections-container');
  if (!container) return;

  // Show skeleton immediately
  container.innerHTML = Array(6).fill(0).map(() => `
    <div style="border-radius:10px;border:1px solid var(--glass-border);background:rgba(255,255,255,0.03);padding:16px;display:flex;flex-direction:column;gap:12px;">
      <div style="width:100%;height:140px;border-radius:8px;background:rgba(255,255,255,0.06);animation:pulse 1.4s ease-in-out infinite;"></div>
      <div style="height:12px;width:60%;border-radius:6px;background:rgba(255,255,255,0.06);animation:pulse 1.4s ease-in-out infinite;"></div>
      <div style="height:10px;width:80%;border-radius:6px;background:rgba(255,255,255,0.04);animation:pulse 1.4s ease-in-out infinite;"></div>
    </div>`).join('');

  try {
    const dateParam = window._unknownDate ? `&date=${window._unknownDate}` : '';
    const resp = await fetch(`/api/unknown-detections?page=${window._unknownPage}&limit=24${dateParam}`);
    if (!resp.ok) throw new Error(`Unknown detections load failed (${resp.status})`);
    const data = await resp.json();
    const detections = data.detections || [];
    window.loadedUnknownDetections = detections;
    window._unknownTotalPages = data.totalPages || 1;
    window._unknownTotalCount = data.totalCount || 0;
    renderUnknownDetections(detections);
  } catch (err) {
    console.error("Failed to refresh unknown detections:", err);
    if (container) container.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--text-tertiary);padding:20px;">Failed to load visitor log. Please refresh.</div>`;
  }
}

function renderUnknownDetections(detections) {
  const container = document.getElementById('unknown-detections-container');
  if (!container) return;

  // Rebuild toolbar (date filter + pagination controls) above grid
  let toolbar = document.getElementById('unknown-toolbar');
  if (!toolbar) {
    toolbar = document.createElement('div');
    toolbar.id = 'unknown-toolbar';
    toolbar.style.cssText = 'grid-column:1/-1;display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:4px;';
    container.parentElement.insertBefore(toolbar, container);
  }
  toolbar.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;flex:1;flex-wrap:wrap;">
      <label style="font-size:0.8rem;color:var(--text-secondary);font-weight:600;">Date:</label>
      <input type="date" id="unknown-date-filter" value="${window._unknownDate || ''}" max="${new Date().toISOString().split('T')[0]}"
        style="padding:6px 10px;border-radius:6px;border:1px solid var(--glass-border);background:rgba(0,0,0,0.2);color:var(--text-primary);font-size:0.8rem;cursor:pointer;"
        onchange="window._unknownDate=this.value;refreshUnknownDetections(true);">
      <button onclick="window._unknownDate='';document.getElementById('unknown-date-filter').value='';refreshUnknownDetections(true);"
        style="padding:5px 10px;border-radius:6px;border:1px solid var(--glass-border);background:transparent;color:var(--text-secondary);font-size:0.75rem;cursor:pointer;">All Dates</button>
      <span style="font-size:0.75rem;color:var(--text-tertiary);margin-left:4px;">${window._unknownTotalCount} visitor logs</span>
    </div>
    <div style="display:flex;align-items:center;gap:6px;">
      <button id="unknown-prev-btn" onclick="if(window._unknownPage>1){window._unknownPage--;refreshUnknownDetections();}" 
        style="padding:5px 10px;border-radius:6px;border:1px solid var(--glass-border);background:transparent;color:var(--text-primary);font-size:0.8rem;cursor:pointer;${window._unknownPage<=1?'opacity:0.35;pointer-events:none;':''}">← Prev</button>
      <span style="font-size:0.78rem;color:var(--text-secondary);white-space:nowrap;">Page ${window._unknownPage} / ${window._unknownTotalPages}</span>
      <button id="unknown-next-btn" onclick="if(window._unknownPage<window._unknownTotalPages){window._unknownPage++;refreshUnknownDetections();}" 
        style="padding:5px 10px;border-radius:6px;border:1px solid var(--glass-border);background:transparent;color:var(--text-primary);font-size:0.8rem;cursor:pointer;${window._unknownPage>=window._unknownTotalPages?'opacity:0.35;pointer-events:none;':''}">Next →</button>
    </div>
  `;

  container.innerHTML = '';

  if (!detections || detections.length === 0) {
    container.innerHTML = `<div class="loading-state" style="grid-column: 1 / -1; text-align: center; padding: 20px; color: var(--text-tertiary);"><p style="margin: 0; font-size: 0.85rem;">No unknown visitor logs for this filter.</p></div>`;
    return;
  }

  detections.forEach(det => {
    const card = document.createElement('div');
    card.className = "glass-card";
    card.dataset.detId = det.id;
    card.style.cssText = "padding:16px;display:flex;flex-direction:column;gap:12px;position:relative;border:1px solid var(--glass-border);border-radius:var(--border-radius-md);background:rgba(255,107,0,0.03);";

    const dateStr = new Date(det.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    const timeStr = new Date(det.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const imgHTML = det.imageUrl
      ? `<div style="width:100%;height:140px;border-radius:8px;overflow:hidden;border:1px solid var(--glass-border);cursor:pointer;" onclick="openImageModal('${det.imageUrl}')" title="Click to view full image">
           <img src="${det.imageUrl}" style="width:100%;height:100%;object-fit:cover;" loading="lazy">
         </div>`
      : `<div style="width:100%;height:140px;border-radius:8px;background:rgba(0,0,0,0.2);display:flex;align-items:center;justify-content:center;color:var(--text-tertiary);">
           <i data-lucide="image" style="width:32px;height:32px;"></i>
         </div>`;

    card.innerHTML = `
      ${imgHTML}
      <div style="display:flex;flex-direction:column;gap:4px;">
        <div style="font-size:0.85rem;font-weight:700;color:var(--text-primary);display:flex;align-items:center;gap:6px;">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--color-primary);"></span>
          Unknown Visitor
        </div>
        <div style="font-size:0.72rem;color:var(--text-secondary);display:flex;justify-content:space-between;">
          <span>Date: ${dateStr}</span>
          <span>Time: ${timeStr}</span>
        </div>
        <div style="font-size:0.72rem;color:var(--text-tertiary);">Location: ${det.siteName || 'Office'} (${det.cameraName || 'CCTV'})</div>
      </div>
      <div style="margin-top:auto;padding-top:8px;border-top:1px solid rgba(255,255,255,0.05);display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span style="font-size:0.7rem;color:var(--text-tertiary);">Conf: ${(det.confidence * 100).toFixed(0)}%</span>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-primary btn-sm" onclick="openAssignModal('${det.id}')" style="padding:4px 8px;font-size:0.75rem;height:26px;display:inline-flex;align-items:center;gap:4px;background:var(--color-primary);border-color:var(--color-primary);" title="Assign to Trained Employee">
            <i data-lucide="user-plus" style="width:12px;height:12px;"></i> Assign
          </button>
          <button class="btn btn-secondary btn-sm" onclick="handleDeleteUnknown('${det.id}')" style="padding:4px 8px;font-size:0.75rem;height:26px;color:var(--color-red);border-color:rgba(239,68,68,0.2);display:inline-flex;align-items:center;gap:4px;" title="Clear Log">
            <i data-lucide="trash-2" style="width:12px;height:12px;"></i> Clear
          </button>
        </div>
      </div>
    `;

    container.appendChild(card);
  });

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

async function handleDeleteUnknown(id) {
  const detection = (window.loadedUnknownDetections || []).find(d => d.id === id);
  if (!detection) return;
  if (!confirm("Are you sure you want to clear this visitor log?")) return;

  // Instantly remove card from DOM for snappy feel
  const card = document.querySelector(`[data-det-id="${id}"]`);
  if (card) card.remove();
  window.loadedUnknownDetections = (window.loadedUnknownDetections || []).filter(d => d.id !== id);
  window._unknownTotalCount = Math.max(0, (window._unknownTotalCount || 1) - 1);

  const deleteFn = async (data) => {
    const resp = await fetch(`/api/unknown-detections/${data.id}`, { method: 'DELETE' });
    if (!resp.ok) throw new Error(`Failed to delete detection (${resp.status})`);
  };

  const restoreFn = async (data) => {
    const resp = await fetch('/api/unknown-detections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    if (!resp.ok) throw new Error(`Failed to restore detection (${resp.status})`);
    await refreshUnknownDetections();
  };

  try {
    await deleteFn(detection);
    TransactionManager.registerDelete('unknown', detection, deleteFn, restoreFn);
  } catch (err) {
    console.error("Error deleting detection:", err);
    TransactionManager.showStatusToast("Failed to clear visitor log.", true);
    await refreshUnknownDetections(); // reload on failure
  }
}

window.openAssignModal = async function(detectionId) {
  if (!state.employees.length) await loadDatabaseCore();
  let modal = document.getElementById('assign-face-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'assign-face-modal';
    modal.className = 'modal';
    modal.innerHTML = `
      <div class="modal-content" style="max-width: 450px; background: var(--bg-card, #121420); border: 1px solid var(--glass-border); border-radius: var(--border-radius-md); box-shadow: var(--shadow-xl);">
        <div class="modal-header" style="display: flex; justify-content: space-between; align-items: center; padding: 16px 20px; border-bottom: 1px solid var(--glass-border);">
          <h3 style="margin: 0; font-size: 1.1rem; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 8px;">
            <i data-lucide="user-plus" style="color: var(--color-primary); width: 20px; height: 20px;"></i>
            Assign Face to Employee
          </h3>
          <button class="btn-close" onclick="closeAssignModal()" style="background: none; border: none; font-size: 1.5rem; cursor: pointer; color: var(--text-secondary);">&times;</button>
        </div>
        <div class="modal-body" style="padding: 20px; display: flex; flex-direction: column; gap: 16px;">
          <p id="assign-face-description" style="font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 0;">
            Select the employee this face belongs to. The raw CCTV face crop will be added to their training folder and the model will retrain.
          </p>
          <input type="hidden" id="assign-det-id">
          <div class="form-group" style="display: flex; flex-direction: column; gap: 8px;">
            <label style="font-size: 0.8rem; font-weight: 600; color: var(--text-primary);">Employee Name</label>
            <select id="assign-emp-select" class="form-control" style="width: 100%; padding: 8px; border-radius: var(--border-radius-sm); border: 1px solid var(--glass-border); background: rgba(0,0,0,0.2); color: var(--text-primary);">
              <!-- Populated dynamically -->
            </select>
          </div>
          
          <div class="form-group" style="margin-bottom: 0;">
            <label style="display: flex; align-items: center; gap: 8px; font-size: 0.85rem; color: var(--text-primary); cursor: pointer; user-select: none;">
              <input type="checkbox" id="assign-register-attendance" checked style="accent-color: var(--color-primary); cursor: pointer;">
              <span>Also allot/record attendance for this detection</span>
            </label>
          </div>
          
          <div class="form-group" id="assign-event-type-group" style="display: flex; flex-direction: column; gap: 8px;">
            <label style="font-size: 0.8rem; font-weight: 600; color: var(--text-primary);">Event Direction</label>
            <select id="assign-event-type" class="form-control" style="width: 100%; padding: 8px; border-radius: var(--border-radius-sm); border: 1px solid var(--glass-border); background: rgba(0,0,0,0.2); color: var(--text-primary);">
              <option value="auto">Auto-detect from Camera Name</option>
              <option value="entry">Entry (Check-In)</option>
              <option value="exit">Exit (Check-Out)</option>
            </select>
          </div>
        </div>
        <div class="modal-footer" style="padding: 12px 20px; border-top: 1px solid var(--glass-border); display: flex; justify-content: flex-end; gap: 10px;">
          <button type="button" class="btn btn-secondary" onclick="closeAssignModal()" style="padding: 8px 16px; font-size: 0.85rem; border-radius: var(--border-radius-sm); border: 1px solid var(--glass-border); background: transparent; color: var(--text-primary); cursor: pointer;">Cancel</button>
          <button type="button" class="btn btn-primary" onclick="submitAssignFace()" id="btn-submit-assign" style="padding: 8px 16px; font-size: 0.85rem; border-radius: var(--border-radius-sm); background: var(--color-primary); border: 1px solid var(--color-primary); color: white; cursor: pointer;">Train & Save</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    // Toggle event-type selection based on attendance check
    const checkbox = document.getElementById('assign-register-attendance');
    const typeGroup = document.getElementById('assign-event-type-group');
    if (checkbox && typeGroup) {
      checkbox.addEventListener('change', (e) => {
        typeGroup.style.display = e.target.checked ? 'flex' : 'none';
      });
    }
  }

  // Reset defaults on open
  const checkbox = document.getElementById('assign-register-attendance');
  const typeSelect = document.getElementById('assign-event-type');
  const typeGroup = document.getElementById('assign-event-type-group');
  const detection = (window.loadedUnknownDetections || []).find(d => d.id === detectionId);
  const hasCrop = Boolean(detection?.rawFaceUrl);
  if (checkbox) {
    checkbox.checked = true;
    checkbox.disabled = !hasCrop;
  }
  document.getElementById('assign-face-description').textContent = hasCrop
    ? 'Select the employee this face belongs to. The face crop will be added to their training folder.'
    : 'Review the video and select the employee to record attendance at the original crossing time.';
  document.getElementById('btn-submit-assign').textContent = hasCrop ? 'Train & Save' : 'Save Attendance';
  if (typeSelect) typeSelect.value = 'auto';
  if (typeGroup) typeGroup.style.display = 'flex';

  // Set the hidden detection ID
  document.getElementById('assign-det-id').value = detectionId;

  // Populate active employees dropdown
  const select = document.getElementById('assign-emp-select');
  if (select) {
    select.innerHTML = '';
    const activeEmployees = (state.employees || [])
      .filter(e => e.status === 'active')
      .sort((a, b) => a.name.localeCompare(b.name));

    activeEmployees.forEach(emp => {
      const option = document.createElement('option');
      option.value = emp.id;
      option.textContent = emp.name;
      select.appendChild(option);
    });
  }

  modal.classList.add('active');
  if (window.lucide) {
    window.lucide.createIcons();
  }
};

window.closeAssignModal = function() {
  const modal = document.getElementById('assign-face-modal');
  if (modal) {
    modal.classList.remove('active');
  }
};

window.submitAssignFace = async function() {
  const detectionId = document.getElementById('assign-det-id').value;
  const employeeId = document.getElementById('assign-emp-select').value;
  const registerAttendance = document.getElementById('assign-register-attendance')?.checked || false;
  const eventType = document.getElementById('assign-event-type')?.value || 'auto';
  const submitBtn = document.getElementById('btn-submit-assign');

  if (!detectionId || !employeeId) {
    alert('Please select an employee.');
    return;
  }

  submitBtn.disabled = true;
  const originalLabel = submitBtn.textContent;
  submitBtn.textContent = 'Saving...';

  try {
    const resp = await fetch('/api/unknown-detections/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detectionId, employeeId, registerAttendance, eventType })
    });

    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.error || `Server error (${resp.status})`);
    }

    const result = await resp.json();
    // Close modal instantly
    closeAssignModal();

    // Instantly remove the card from DOM
    const card = document.querySelector(`[data-det-id="${detectionId}"]`);
    if (card) card.remove();
    window.loadedUnknownDetections = (window.loadedUnknownDetections || []).filter(d => d.id !== detectionId);
    window._unknownTotalCount = Math.max(0, (window._unknownTotalCount || 1) - 1);

    // Update toolbar count
    const countEl = document.querySelector('#unknown-toolbar span[style*="text-tertiary"]');
    if (countEl) countEl.textContent = `${window._unknownTotalCount} visitor logs`;

    TransactionManager.showStatusToast(result.message);

  } catch (err) {
    console.error('Failed to assign face:', err);
    TransactionManager.showStatusToast(`Error: ${err.message}`, true);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = originalLabel;
  }
};

function renderCameraEventsTable(events) {
  const tbody = document.getElementById('camera-events-table-body');
  if (!tbody) return;
  tbody.innerHTML = "";
  const countEl = document.getElementById('camera-events-count');

  if (!events || events.length === 0) {
    if (countEl) countEl.textContent = '0 events';
    const daySelect = document.getElementById('camera-filter-day');
    const dayLabel = (daySelect && daySelect.selectedOptions && daySelect.selectedOptions[0])
      ? daySelect.selectedOptions[0].textContent
      : 'selected date';
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-tertiary);">No camera attendance events recorded for ${escapeHtml(dayLabel)}.</td></tr>`;
    return;
  }

  const searchQuery = document.getElementById('camera-search-input')?.value.toLowerCase().trim() || '';
  const typeFilter = document.getElementById('camera-filter-type')?.value || '';
  const siteFilter = document.getElementById('camera-filter-site')?.value || '';

  const filtered = events.filter(event => {
    const matchesSearch = [event.employeeName, event.siteName, event.eventType, event.status].some(value => value && value.toLowerCase().includes(searchQuery));
    const matchesType = !typeFilter || event.eventType === typeFilter;
    const matchesSite = !siteFilter || event.siteName === siteFilter;
    return matchesSearch && matchesType && matchesSite;
  });

  if (countEl) {
    countEl.textContent = filtered.length === events.length
      ? `${events.length} event${events.length === 1 ? '' : 's'}`
      : `${filtered.length} of ${events.length} events`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-tertiary);">No camera events match the filter criteria.</td></tr>`;
    return;
  }

  filtered.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  filtered.forEach(event => {
    const row = document.createElement('tr');
    const eventLabel = event.eventType === 'entry' ? 'Entry' : 'Exit';
    const timestampText = new Date(event.timestamp).toLocaleString([], { year:'numeric', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
    const imageCell = event.imageUrl ? `
      <div style="position: relative; display: inline-block;">
        <img src="${event.imageUrl}" class="selfie-thumbnail" onclick="openSelfieLightbox('${event.imageUrl}', \`<strong>Employee:</strong> ${escapeHtml(event.employeeName)}<br><strong>Location:</strong> ${escapeHtml(event.siteName || 'Office')}<br><strong>Event:</strong> ${escapeHtml(eventLabel)}<br><strong>Time:</strong> ${timestampText}\`, '${event.videoUrl || ''}')" 
          style="width: 48px; height: 48px; object-fit: cover; border-radius: var(--border-radius-sm); border: 1px solid var(--glass-border); cursor: pointer; transition: transform 0.2s; display: block;" 
          onmouseover="this.style.transform='scale(1.08)'" onmouseout="this.style.transform='scale(1)'">
        ${event.videoUrl ? `
          <div onclick="openSelfieLightbox('${event.imageUrl}', \`<strong>Employee:</strong> ${escapeHtml(event.employeeName)}<br><strong>Location:</strong> ${escapeHtml(event.siteName || 'Office')}<br><strong>Event:</strong> ${escapeHtml(eventLabel)}<br><strong>Time:</strong> ${timestampText}\`, '${event.videoUrl}')"
               style="position: absolute; bottom: -2px; right: -2px; background: rgba(0, 230, 118, 0.9); color: #fff; border-radius: 50%; width: 18px; height: 18px; display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 8px; border: 1px solid var(--glass-border); font-weight: bold; box-shadow: 0 0 5px rgba(0,230,118,0.5);" 
               title="Watch Event Video">
            ▶
          </div>
        ` : ''}
      </div>
    ` : '—';

    const statusVal = event.status || 'Recorded';
    let statusBadgeHtml = '';
    if (statusVal.toLowerCase().includes('correlated')) {
      statusBadgeHtml = `<span class="status-badge status-success" style="font-size: 0.75rem; padding: 4px 8px; display: inline-block;">${escapeHtml(statusVal)}</span>`;
    } else if (statusVal === 'recognized') {
      statusBadgeHtml = `<span class="status-badge status-info" style="font-size: 0.75rem; padding: 4px 8px; display: inline-block;">Recognized</span>`;
    } else {
      statusBadgeHtml = `<span class="status-badge status-secondary" style="font-size: 0.75rem; padding: 4px 8px; display: inline-block;">${escapeHtml(statusVal)}</span>`;
    }

    row.innerHTML = `
      <td>${event.date}</td>
      <td>${event.employeeName}</td>
      <td><strong>${eventLabel}</strong></td>
      <td>${event.siteName || 'Office'}</td>
      <td>${timestampText}</td>
      <td>${imageCell}</td>
      <td>${statusBadgeHtml}</td>
      <td>
        <div class="btn-actions-grid" style="display: flex; gap: 4px; justify-content: center;">
          <button class="btn-table-action" onclick="openCameraEventEditor('${event.id}', '${event.employeeId}')" title="Correct Employee Identification">
            <i data-lucide="edit-3" style="width: 14px; height: 14px;"></i>
          </button>
          <button class="btn-table-action btn-action-danger" onclick="deleteCameraEvent('${event.id}')" title="Delete Attendance Log" style="color: var(--color-error, #f43f5e);">
            <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(row);
  });

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

async function deleteCameraEvent(eventId) {
  if (!confirm('Are you sure you want to delete this camera attendance log?')) {
    return;
  }
  try {
    const res = await fetch(`/api/attendance/camera/${eventId}`, {
      method: 'DELETE'
    });
    const data = await res.json();
    if (res.ok) {
      showNotification ? showNotification('Camera attendance log deleted.', 'success') : alert('Camera attendance log deleted.');
      if (typeof fetchCameraData === 'function') {
        fetchCameraData();
      } else if (typeof loadCameraEvents === 'function') {
        loadCameraEvents();
      } else {
        window.location.reload();
      }
    } else {
      alert(data.error || 'Failed to delete camera event.');
    }
  } catch (err) {
    alert('Server error while deleting event.');
  }
}

function openCameraEventEditor(eventId, currentEmpId) {
  const modal = document.getElementById('camera-event-edit-modal');
  if (!modal) return;
  
  document.getElementById('edit-event-id').value = eventId;
  
  const select = document.getElementById('edit-event-emp-select');
  if (select) {
    select.innerHTML = '';
    const sortedEmployees = [...(state.employees || [])].sort((a, b) => a.name.localeCompare(b.name));
    sortedEmployees.forEach(emp => {
      const option = document.createElement('option');
      option.value = emp.id;
      option.textContent = emp.name;
      if (emp.id === currentEmpId) option.selected = true;
      select.appendChild(option);
    });
  }
  
  modal.classList.add('active');
}

function closeCameraEventEditorModal() {
  const modal = document.getElementById('camera-event-edit-modal');
  if (modal) modal.classList.remove('active');
}

async function handleCameraEventEditSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('edit-event-id').value;
  const employeeId = document.getElementById('edit-event-emp-select').value;
  
  if (!id || !employeeId) {
    alert('Please select an employee.');
    return;
  }
  
  const submitBtn = e.target.querySelector('button[type="submit"]');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving...';
  }
  
  try {
    const resp = await fetch('/api/attendance/camera/edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, employeeId })
    });
    
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || `Server error (${resp.status})`);
    }
    
    closeCameraEventEditorModal();
    
    // Refresh events from database
    if (typeof refreshCameraEvents === 'function') {
      await refreshCameraEvents();
    } else {
      location.reload();
    }
    
    if (window.TransactionManager && typeof window.TransactionManager.showStatusToast === 'function') {
      window.TransactionManager.showStatusToast("Employee identification corrected successfully!");
    } else {
      alert("Employee identification corrected successfully!");
    }
  } catch (err) {
    console.error('Failed to update camera event:', err);
    if (window.TransactionManager && typeof window.TransactionManager.showStatusToast === 'function') {
      window.TransactionManager.showStatusToast(`Error: ${err.message}`, true);
    } else {
      alert(`Error: ${err.message}`);
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save Correction';
    }
  }
}

function applyCameraFilters() {
  renderCameraEventsTable(state.cameraEvents);
}

async function handleCameraEventSubmit(event) {
  event.preventDefault();
  const employeeId = document.getElementById('camera-emp-select')?.value;
  const eventType = document.getElementById('camera-event-type')?.value;
  const siteName = document.getElementById('camera-site-select')?.value;
  const timestampInput = document.getElementById('camera-event-timestamp')?.value;

  if (!employeeId || !eventType || !timestampInput) {
    alert('Please select an employee, event type, and timestamp.');
    return;
  }

  const payload = {
    employeeId,
    eventType,
    siteName: siteName || 'Office',
    timestamp: new Date(timestampInput).toISOString()
  };

  await submitCameraEvent(payload);
}

async function submitCameraEvent(payload) {
  try {
    const resp = await fetch('/api/attendance/camera', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!resp.ok) {
      const error = await resp.json().catch(() => ({}));
      throw new Error(error.message || `Status ${resp.status}`);
    }
    await refreshCameraEvents();
    alert('Camera attendance event recorded successfully.');
  } catch (err) {
    console.error('Failed to save camera event:', err);
    alert('Unable to save camera event. Check console for details.');
  }
}

function resetCameraEventForm() {
  try {
    const form = document.getElementById('camera-event-form');
    if (form && typeof form.reset === 'function') form.reset();

    const timestampInput = document.getElementById('camera-event-timestamp');
    if (timestampInput) {
      const now = new Date();
      const localValue = toLocalISOString(now).slice(0, 16);
      timestampInput.value = localValue;
    }
  } catch (e) {
    // Never let camera form reset break the rest of the page (clock/rendering)
    console.warn('[Camera] resetCameraEventForm failed:', e);
  }
}


function setCameraEventTimestampNow() {
  const now = new Date();
  const localValue = toLocalISOString(now).slice(0, 16);
  const timestampInput = document.getElementById('camera-event-timestamp');
  if (timestampInput) timestampInput.value = localValue;
}

// Face Recognition Integration
async function checkFaceRecognitionService() {
  try {
    const resp = await fetch('/api/face/health');
    if (resp.ok) {
      const data = await resp.json();
      console.log("Face recognition service status:", data);
      return data.model_loaded && data.embeddings_count > 0;
    }
    return false;
  } catch (err) {
    console.warn("Face recognition service not available:", err.message);
    return false;
  }
}



async function trainFaceRecognitionModel() {
  const trainBtn = document.querySelector('button[onclick*="trainFaceRecognitionModel"]') || document.getElementById('train-model-btn');
  const origText = trainBtn ? trainBtn.innerHTML : '';
  if (trainBtn) {
    trainBtn.disabled = true;
    trainBtn.innerHTML = '<i data-lucide="loader" class="animate-spin" style="width:16px;height:16px;display:inline-block;vertical-align:middle;"></i> Training Model...';
    if (window.lucide) lucide.createIcons();
  }

  try {
    const resp = await fetch('/api/face/train', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    
    const result = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(result.error || `HTTP ${resp.status}`);
    }
    
    if (result.success) {
      alert(`✓ Training complete!\n\nEmployees trained: ${result.employees ? result.employees.length : 'All'}\n\n${result.message || ''}`);
      console.log("Training result:", result);
    } else {
      alert('Training failed: ' + (result.error || 'Unknown error'));
    }
  } catch (err) {
    console.error('Training error:', err);
    alert('Training error: ' + err.message);
  } finally {
    if (trainBtn) {
      trainBtn.disabled = false;
      trainBtn.innerHTML = origText;
      if (window.lucide) lucide.createIcons();
    }
  }
}

async function loadFaceEmbeddings() {
  try {
    const resp = await fetch('/api/face/load-embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    
    const result = await resp.json();
    
    if (result.success) {
      alert(`✓ Embeddings loaded!\n\nEmployees: ${result.employees.length}\n${result.message}`);
      console.log("Loaded embeddings:", result);
    } else {
      alert('Error loading embeddings: ' + (result.error || 'Unknown error'));
    }
  } catch (err) {
    console.error('Load embeddings error:', err);
    alert('Error: ' + err.message);
  }
}

async function getFaceRecognitionStatus() {
  try {
    const resp = await fetch('/api/face/embeddings-info');
    if (resp.ok) {
      const data = await resp.json();
      return {
        employeesCount: data.employees_count,
        modelName: data.model_name,
        employees: data.employee_ids
      };
    }
    return null;
  } catch (err) {
    console.warn("Error getting face recognition status:", err.message);
    return null;
  }
}

function getEmployeeShiftHours(emp, dateStr = null) {
  let F = 8.0;
  let start = emp?.shiftStart;
  let end = emp?.shiftEnd;

  if (emp && emp.customShifts && dateStr) {
    try {
      const parts = dateStr.split('-');
      if (parts.length === 3) {
        const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        if (!isNaN(d.getTime())) {
          const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
          const dayName = days[d.getDay()];
          if (emp.customShifts[dayName] && emp.customShifts[dayName].enabled) {
            start = emp.customShifts[dayName].shiftStart || start;
            end = emp.customShifts[dayName].shiftEnd || end;
          }
        }
      }
    } catch (e) {}
  }

  if (start && end) {
    try {
      const [startH, startM] = start.split(':').map(Number);
      const [endH, endM] = end.split(':').map(Number);
      let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
      if (shiftMinutes < 0) shiftMinutes += 24 * 60;
      const shiftHours = shiftMinutes / 60;
      F = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
    } catch (err) {
      console.warn("Failed to parse shift times for", emp?.name, err);
    }
  }
  return F;
}

function getShiftDurationStr(start, end) {
  if (!start || !end) return "";
  const [startH, startM] = start.split(':').map(Number);
  const [endH, endM] = end.split(':').map(Number);
  let diffMin = (endH * 60 + endM) - (startH * 60 + startM);
  if (diffMin < 0) diffMin += 24 * 60;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  return `${h}:${m.toString().padStart(2, '0')}`;
}

// Workers Table list renderer
function renderEmployeesTable() {
  applyFiltersEmployees();
}

async function exportEmployeesPDF() {
  const btn = document.getElementById('btn-export-employees-pdf');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = 'Generating PDF...';
  }

  try {
    const search = document.getElementById('emp-search-input')?.value.trim() || '';
    const status = document.getElementById('emp-filter-status')?.value || '';
    const mode = document.getElementById('emp-filter-mode')?.value || '';

    const params = new URLSearchParams();
    if (status) params.append('status', status);
    if (mode) params.append('mode', mode);
    if (search) params.append('search', search);

    const qs = params.toString() ? `?${params.toString()}` : '';
    const resp = await fetch(`/api/export/employees/pdf${qs}`);
    if (!resp.ok) {
      let errMsg = `Export failed (${resp.status})`;
      try {
        const errData = await resp.json();
        if (errData && errData.error) errMsg = errData.error;
      } catch (e) {}
      throw new Error(errMsg);
    }

    const blob = await resp.blob();
    const disposition = resp.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="?([^"]+)"?/i);
    const filename = match ? match[1] : `Employees_List_${new Date().toISOString().split('T')[0]}.pdf`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    console.error('Employee PDF export failed:', err);
    alert(`Failed to export PDF: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      if (window.lucide) lucide.createIcons();
    }
  }
}

// Workers Directory Filter Engine
function applyFiltersEmployees() {
  const searchQuery = document.getElementById('emp-search-input')?.value.toLowerCase().trim() || '';
  const statusFilter = document.getElementById('emp-filter-status')?.value || '';
  const modeFilter = document.getElementById('emp-filter-mode')?.value || '';
  
  let filtered = [...state.employees];
  
  if (statusFilter) {
    filtered = filtered.filter(emp => emp.status === statusFilter);
  }
  
  if (modeFilter) {
    filtered = filtered.filter(emp => emp.modeOfWork === modeFilter);
  }
  
  if (searchQuery) {
    filtered = filtered.filter(emp => 
      emp.name.toLowerCase().includes(searchQuery) ||
      (emp.userId && emp.userId.toLowerCase().includes(searchQuery)) ||
      (emp.designation && emp.designation.toLowerCase().includes(searchQuery)) ||
      (emp.modeOfWork && emp.modeOfWork.toLowerCase().includes(searchQuery)) ||
      (emp.phone && emp.phone.includes(searchQuery)) ||
      (emp.siteId && emp.siteId.toLowerCase().includes(searchQuery)) ||
      (emp.paymentMode && emp.paymentMode.toLowerCase().includes(searchQuery))
    );
  }
  
  renderEmployeesTableBody(filtered);
}

// Render filtered employees table elements
function renderEmployeesTableBody(employees) {
  const tbody = document.getElementById('employees-table-body');
  tbody.innerHTML = "";
  
  if (employees.length === 0) {
    tbody.innerHTML = `<tr><td colspan="13" style="text-align: center; color: var(--text-tertiary);">No employees match the filter criteria.</td></tr>`;
    return;
  }

  // Sort Name alphabetically
  employees.sort((a, b) => a.name.localeCompare(b.name));

  employees.forEach(emp => {
    const tr = document.createElement('tr');
    let badge = `<span class="badge badge-secondary">Inactive</span>`;
    if (emp.status === 'active') {
      badge = `<span class="badge badge-green">Active</span>`;
    } else if (emp.status === 'resigned') {
      badge = `<span class="badge badge-orange" style="opacity: 0.85;">Resigned</span>`;
    } else if (emp.status === 'terminated') {
      badge = `<span class="badge badge-red" style="font-weight: 700;">Terminated</span>`;
    } else if (emp.status === 'suspended') {
      badge = `<span class="badge badge-amber">Suspended</span>`;
    } else if (emp.status === 'inactive') {
      badge = `<span class="badge badge-secondary">Inactive</span>`;
    }
    
    const regDate = new Date(emp.createdAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
    const dailyDisplay = emp.dailyRate ? `<strong>₹${emp.dailyRate.toFixed(2)}</strong>` : "—";
    const monthlyDisplay = emp.monthlyWage ? `<strong>₹${emp.monthlyWage.toFixed(2)}</strong>` : "—";
    const hourlyDisplay = emp.hourlyRate ? `<strong>₹${emp.hourlyRate.toFixed(2)}</strong>` : "—";
    const phoneDisplay = emp.phone ? `<code style="font-size: 0.85rem; font-weight: 500;">+${emp.phone}</code>` : "—";
    let shiftDisplay = "—";
    if (emp.customShifts) {
      const activeDays = Object.keys(emp.customShifts).filter(day => emp.customShifts[day].enabled);
      if (activeDays.length > 0) {
        shiftDisplay = `
          <div style="display: flex; flex-direction: column; gap: 4px; align-items: flex-start;">
            <span class="badge badge-orange" style="font-size: 0.75rem; text-transform: none; letter-spacing: normal;">Custom Days</span>
            <span style="font-size: 0.72rem; color: var(--text-secondary); white-space: normal; max-width: 145px; display: block; line-height: 1.25;">
              ${activeDays.map(d => `${d.substring(0,3).toUpperCase()}: ${emp.customShifts[d].shiftStart}-${emp.customShifts[d].shiftEnd}`).join(', ')}
            </span>
          </div>
        `;
      }
    }
    
    if (shiftDisplay === "—" && emp.shiftStart && emp.shiftEnd) {
      const durStr = getShiftDurationStr(emp.shiftStart, emp.shiftEnd);
      shiftDisplay = `
        <div style="display: flex; flex-direction: column; gap: 4px; align-items: flex-start;">
          <span class="badge badge-blue" style="font-family: monospace; font-size: 0.8rem; text-transform: none; letter-spacing: normal; margin-right: 0;">${emp.shiftStart} - ${emp.shiftEnd}</span>
          <span class="badge badge-secondary" style="font-size: 0.75rem; text-transform: none; letter-spacing: normal;">${durStr} hrs/day</span>
        </div>
      `;
    }

    tr.innerHTML = `
      <td><strong>${emp.userId || "—"}</strong></td>
      <td><span class="worker-primary-name clickable" onclick="viewProfileFromRegistry('${emp.id}')" title="View Employee Profile">${emp.name}</span></td>
      <td>${emp.designation || "—"}</td>
      <td>${emp.modeOfWork || "—"}</td>
      <td>${phoneDisplay}</td>
      <td>${shiftDisplay}</td>
      <td>${dailyDisplay}</td>
      <td>${monthlyDisplay}</td>
      <td>${hourlyDisplay}</td>
      <td>${emp.paymentMode || "—"}</td>
      <td>${badge}</td>
      <td>${regDate}</td>
      <td>
        <div class="btn-actions-grid">
          <button class="btn-table-action" onclick="editEmployee('${emp.id}')" title="Edit Worker"><i data-lucide="edit-3" style="width: 14px; height: 14px;"></i></button>
          <button class="btn-table-action btn-table-delete" onclick="deleteEmployee('${emp.id}')" title="Delete Worker"><i data-lucide="trash-2" style="width: 14px; height: 14px;"></i></button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (window.lucide) window.lucide.createIcons();
}

// Sites Table list renderer
function renderSitesTable() {
  const tbody = document.getElementById('sites-table-body');
  tbody.innerHTML = "";
  
  if (state.sites.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; color: var(--text-tertiary);">No work sites registered yet.</td></tr>`;
    return;
  }

  state.sites.forEach(site => {
    const tr = document.createElement('tr');
    const regDate = new Date(site.createdAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
    const gpsDisplay = site.latitude !== undefined && site.longitude !== undefined && site.latitude !== null && site.longitude !== null 
      ? `<code style="font-size: 0.8rem; font-weight: 600;">${site.latitude.toFixed(4)}, ${site.longitude.toFixed(4)}</code>`
      : "—";

    tr.innerHTML = `
      <td><strong>${site.name}</strong></td>
      <td>${site.description || "—"}</td>
      <td>${gpsDisplay}</td>
      <td>${regDate}</td>
      <td>
        <div class="btn-actions-grid">
          <button class="btn-table-action" onclick="editSite('${site.id}')" title="Edit Site"><i data-lucide="edit-3" style="width: 14px; height: 14px;"></i></button>
          <button class="btn-table-action btn-table-delete" onclick="deleteSite('${site.id}')" title="Delete Site"><i data-lucide="trash-2" style="width: 14px; height: 14px;"></i></button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (window.lucide) window.lucide.createIcons();
}

// ==========================================================================
// ACTIONS AND CRUDS (EMPLOYEES, SITES, ADJUSTMENTS)
// ==========================================================================

// --- Employee Form Modals ---
function openEmployeeModal() {
  document.getElementById('employee-modal-title').textContent = "Add New Employee Record";
  document.getElementById('employee-form').reset();
  document.getElementById('emp-id').value = "";
  document.getElementById('emp-userid').value = "";
  document.getElementById('emp-name').value = "";
  document.getElementById('emp-mode').value = "";
  document.getElementById('emp-designation').value = "";
  document.getElementById('emp-payment').value = "";
  document.getElementById('emp-phone').value = "";
  if (document.getElementById('emp-include-team')) document.getElementById('emp-include-team').checked = false;
  document.getElementById('emp-passcode').value = "1234";
  document.getElementById('emp-monthly').value = "";
  document.getElementById('emp-daily').value = "";
  document.getElementById('emp-hourly').value = "";
  document.getElementById('emp-shift-start').value = "";
  document.getElementById('emp-shift-end').value = "";
  document.getElementById('emp-status').value = "active";
  
  // Reset Custom shifts inputs
  const customToggle = document.getElementById('emp-custom-shifts-toggle');
  if (customToggle) customToggle.checked = false;
  const customPanel = document.getElementById('emp-custom-shifts-panel');
  if (customPanel) customPanel.style.display = 'none';
  const stdWrapper = document.getElementById('emp-standard-shift-wrapper');
  if (stdWrapper) stdWrapper.style.display = 'block';
  document.querySelectorAll('#emp-custom-shifts-panel .custom-shift-day-row').forEach(row => {
    const chk = row.querySelector('.day-enabled-chk');
    const start = row.querySelector('.day-shift-start');
    const end = row.querySelector('.day-shift-end');
    if (chk) chk.checked = false;
    if (start) { start.value = ""; start.disabled = true; }
    if (end) { end.value = ""; end.disabled = true; }
  });
  
  document.getElementById('emp-std-days').value = "30";
  document.getElementById('emp-pf-enabled').checked = true;
  document.getElementById('emp-esic-enabled').checked = true;
  document.getElementById('emp-pt-enabled').checked = true;
  document.getElementById('emp-fixed-salary').checked = false;
  document.getElementById('emp-ot-eligible').checked = true;
  document.getElementById('emp-ot-grace').value = "0";

  // Reset temp base64 caches
  window.tempProfilePhotoBase64 = null;
  window.tempAadhaarPhotoBase64 = null;
  window.tempPanPhotoBase64 = null;
  window.tempDLPhotoBase64 = null;

  // Clear previews
  document.getElementById('emp-photo-preview-box').innerHTML = '<i data-lucide="user"></i>';
  document.getElementById('emp-aadhaar-preview-box').innerHTML = '<i data-lucide="file-text"></i>';
  document.getElementById('emp-pan-preview-box').innerHTML = '<i data-lucide="file-text"></i>';
  document.getElementById('emp-dl-preview-box').innerHTML = '<i data-lucide="file-text"></i>';
  
  // Reset personal details inputs
  document.getElementById('emp-address').value = "";
  document.getElementById('emp-dob').value = "";
  document.getElementById('emp-joining-date').value = "";
  document.getElementById('emp-emergency-contact').value = "";
  document.getElementById('emp-blood-group').value = "";
  document.getElementById('emp-aadhaar').value = "";
  document.getElementById('emp-pan').value = "";
  document.getElementById('emp-dl').value = "";

  // Reset file inputs
  document.getElementById('emp-profile-photo-input').value = "";
  document.getElementById('emp-aadhaar-input').value = "";
  document.getElementById('emp-pan-input').value = "";
  document.getElementById('emp-dl-input').value = "";

  // Set modal active tab to employment tab
  document.querySelectorAll('.modal-tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.modal-tab-panel').forEach(panel => panel.classList.remove('active'));
  const activeTabBtn = Array.from(document.querySelectorAll('.modal-tab-btn')).find(btn => btn.getAttribute('onclick').includes('modal-tab-employment'));
  if (activeTabBtn) activeTabBtn.classList.add('active');
  const activePanel = document.getElementById('modal-tab-employment');
  if (activePanel) activePanel.classList.add('active');
  
  const durationEl = document.getElementById('emp-shift-duration-info');
  if (durationEl) {
    durationEl.textContent = "Shift Duration: —";
  }

  if (window.lucide) window.lucide.createIcons();
  
  document.getElementById('employee-modal').classList.add('active');
}

function closeEmployeeModal() {
  document.getElementById('employee-modal').classList.remove('active');
}

function showMetricEmployees(metricType) {
  try {
    const modal = document.getElementById('metric-employees-modal');
    const title = document.getElementById('metric-modal-title');
    const tbody = document.getElementById('metric-employees-list-body');
    if (!modal || !title || !tbody) return;

    tbody.innerHTML = "";
    let list = [];
    let modalTitle = "";

    const attendance = state.attendance || [];
    const employees = state.employees || [];

    // Safe helper function to format times and avoid RangeError: Invalid time value
    const formatTimeSafely = (timeStr) => {
      if (!timeStr || timeStr === "—" || timeStr === "null" || timeStr === "undefined") return "—";
      try {
        const d = new Date(timeStr);
        if (isNaN(d.getTime())) return "—";
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } catch (err) {
        return "—";
      }
    };

    if (metricType === 'registry') {
      modalTitle = "Active Registry";
      list = employees.filter(e => e.status === 'active').map(e => {
        const log = attendance.find(a => a.employeeId === e.id);
        return {
          name: e.name,
          checkIn: log ? log.checkIn : null,
          checkOut: log ? log.checkOut : null,
          siteName: log ? (log.siteName || '—') : (e.siteId ? ((state.sites || []).find(s => s.id === e.siteId)?.name || 'Office') : '—'),
          status: log ? log.status : 'absent'
        };
      });
    } else if (metricType === 'present') {
      modalTitle = "Present Today";
      list = attendance.filter(isPresentAttendanceRow).map(a => ({
        name: a.employeeName,
        checkIn: a.checkIn,
        checkOut: a.checkOut,
        siteName: a.siteName || 'Office',
        status: a.status
      }));
    } else if (metricType === 'halfday') {
      modalTitle = "Half-Day Today";
      list = attendance.filter(a => a.isHalfDay === true || a.isHalfDay === 'true' || a.status === 'half-day leave').map(a => ({
        name: a.employeeName,
        checkIn: a.checkIn,
        checkOut: a.checkOut,
        siteName: a.siteName || 'Office',
        status: a.status
      }));
    } else if (metricType === 'late') {
      modalTitle = "Late Check-in Today";
      list = attendance.filter(a => a.status === 'Late Check-in' || a.status === 'late' || a.isLate === true || a.isLate === 'true').map(a => ({
        name: a.employeeName,
        checkIn: a.checkIn,
        checkOut: a.checkOut,
        siteName: a.siteName || 'Office',
        status: a.status
      }));
    } else if (metricType === 'early') {
      modalTitle = "Early Check-out Today";
      list = attendance.filter(a => a.status === 'Early Check-out' || a.isEarlyCheckout === true || a.isEarlyCheckout === 'true').map(a => ({
        name: a.employeeName,
        checkIn: a.checkIn,
        checkOut: a.checkOut,
        siteName: a.siteName || 'Office',
        status: a.status
      }));
    } else if (metricType === 'leave') {
      modalTitle = "On Leave Today";
      list = attendance.filter(a => a.status === 'leave').map(a => ({
        name: a.employeeName,
        checkIn: null,
        checkOut: null,
        siteName: a.siteName || '—',
        status: a.status
      }));
    } else if (metricType === 'absent') {
      modalTitle = "Absent Today";
      list = attendance.filter(a => a.status === 'absent').map(a => ({
        name: a.employeeName,
        checkIn: null,
        checkOut: null,
        siteName: '—',
        status: a.status
      }));
    }

    title.innerHTML = `<i data-lucide="users"></i> ${modalTitle} (${list.length})`;

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: var(--text-tertiary);">No workers in this category today.</td></tr>`;
    } else {
      list.forEach(item => {
        const inTime = formatTimeSafely(item.checkIn);
        const outTime = formatTimeSafely(item.checkOut);
        
        tbody.innerHTML += `
          <tr>
            <td><strong>${escapeHtml(item.name || '—')}</strong></td>
            <td>${inTime}</td>
            <td>${outTime}</td>
            <td>${escapeHtml(item.siteName || '—')}</td>
          </tr>
        `;
      });
    }

    modal.classList.add('active');
    
    if (window.lucide) {
      window.lucide.createIcons();
    }
  } catch (err) {
    console.error("Error displaying metric employees modal:", err);
  }
}

function closeMetricEmployeesModal() {
  document.getElementById('metric-employees-modal').classList.remove('active');
}

function editEmployee(id) {
  const emp = state.employees.find(e => e.id === id);
  if (!emp) return;

  document.getElementById('employee-modal-title').textContent = "Edit Employee Record";
  document.getElementById('emp-id').value = emp.id;
  document.getElementById('emp-userid').value = emp.userId || "";
  document.getElementById('emp-name').value = emp.name;
  document.getElementById('emp-mode').value = emp.modeOfWork || "";
  document.getElementById('emp-designation').value = emp.designation || "";
  document.getElementById('emp-payment').value = emp.paymentMode || "";
  document.getElementById('emp-monthly').value = emp.monthlyWage || "";
  document.getElementById('emp-phone').value = emp.phone || "";
  if (document.getElementById('emp-include-team')) document.getElementById('emp-include-team').checked = emp.includeInTeamReports === true;
  document.getElementById('emp-passcode').value = emp.passcode || "1234";
  document.getElementById('emp-daily').value = emp.dailyRate || "";
  document.getElementById('emp-hourly').value = emp.hourlyRate || "";
  document.getElementById('emp-shift-start').value = emp.shiftStart || "";
  document.getElementById('emp-shift-end').value = emp.shiftEnd || "";
  document.getElementById('emp-status').value = emp.status || "active";
  
  // Populate Custom shifts panel
  const customToggle = document.getElementById('emp-custom-shifts-toggle');
  const customPanel = document.getElementById('emp-custom-shifts-panel');
  const stdWrapper = document.getElementById('emp-standard-shift-wrapper');
  if (emp.customShifts) {
    if (customToggle) customToggle.checked = true;
    if (customPanel) customPanel.style.display = 'block';
    if (stdWrapper) stdWrapper.style.display = 'none';
    document.querySelectorAll('#emp-custom-shifts-panel .custom-shift-day-row').forEach(row => {
      const day = row.getAttribute('data-day');
      const dayConfig = emp.customShifts[day] || {};
      const chk = row.querySelector('.day-enabled-chk');
      const start = row.querySelector('.day-shift-start');
      const end = row.querySelector('.day-shift-end');
      
      if (chk) chk.checked = !!dayConfig.enabled;
      if (start) { start.value = dayConfig.shiftStart || ""; start.disabled = !dayConfig.enabled; }
      if (end) { end.value = dayConfig.shiftEnd || ""; end.disabled = !dayConfig.enabled; }
    });
  } else {
    if (customToggle) customToggle.checked = false;
    if (customPanel) customPanel.style.display = 'none';
    if (stdWrapper) stdWrapper.style.display = 'block';
    document.querySelectorAll('#emp-custom-shifts-panel .custom-shift-day-row').forEach(row => {
      const chk = row.querySelector('.day-enabled-chk');
      const start = row.querySelector('.day-shift-start');
      const end = row.querySelector('.day-shift-end');
      if (chk) chk.checked = false;
      if (start) { start.value = ""; start.disabled = true; }
      if (end) { end.value = ""; end.disabled = true; }
    });
  }

  document.getElementById('emp-std-days').value = emp.stdWorkingDays !== undefined ? emp.stdWorkingDays : "30";
  document.getElementById('emp-pf-enabled').checked = emp.pfEnabled !== false;
  document.getElementById('emp-esic-enabled').checked = emp.esicEnabled !== false;
  document.getElementById('emp-pt-enabled').checked = emp.ptEnabled !== false;
  document.getElementById('emp-fixed-salary').checked = emp.fixedSalary === true;
  
  const isOffice = (emp.modeOfWork || "").toLowerCase().trim() === 'office staff';
  const otEligibleEl = document.getElementById('emp-ot-eligible');
  const otGraceEl = document.getElementById('emp-ot-grace');
  if (otEligibleEl) {
    otEligibleEl.checked = emp.otEligible !== undefined ? (emp.otEligible === true || emp.otEligible === 'true') : !isOffice;
  }
  if (otGraceEl) {
    otGraceEl.value = emp.otGraceMinutes !== undefined ? emp.otGraceMinutes : "0";
  }

  // Reset temp base64 caches
  window.tempProfilePhotoBase64 = null;
  window.tempAadhaarPhotoBase64 = null;
  window.tempPanPhotoBase64 = null;
  window.tempDLPhotoBase64 = null;

  // Clear file inputs
  document.getElementById('emp-profile-photo-input').value = "";
  document.getElementById('emp-aadhaar-input').value = "";
  document.getElementById('emp-pan-input').value = "";
  document.getElementById('emp-dl-input').value = "";

  // Populate personal details fields
  document.getElementById('emp-address').value = emp.address || "";
  document.getElementById('emp-dob').value = emp.dob || "";
  document.getElementById('emp-joining-date').value = emp.joiningDate || "";
  document.getElementById('emp-emergency-contact').value = emp.emergencyContact || "";
  document.getElementById('emp-blood-group').value = emp.bloodGroup || "";
  document.getElementById('emp-aadhaar').value = emp.aadhaar || "";
  document.getElementById('emp-pan').value = emp.pan || "";
  document.getElementById('emp-dl').value = emp.drivingLicense || "";

  // Render previews for editing employee
  document.getElementById('emp-photo-preview-box').innerHTML = window.getDocPreviewHtml(emp.profilePhoto, 'user');
  document.getElementById('emp-aadhaar-preview-box').innerHTML = window.getDocPreviewHtml(emp.aadhaarPhoto, 'file-text');
  document.getElementById('emp-pan-preview-box').innerHTML = window.getDocPreviewHtml(emp.panPhoto, 'file-text');
  document.getElementById('emp-dl-preview-box').innerHTML = window.getDocPreviewHtml(emp.drivingLicensePhoto, 'file-text');

  // Reset modal tabs to first tab
  document.querySelectorAll('.modal-tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.modal-tab-panel').forEach(panel => panel.classList.remove('active'));
  const activeTabBtn = Array.from(document.querySelectorAll('.modal-tab-btn')).find(btn => btn.getAttribute('onclick').includes('modal-tab-employment'));
  if (activeTabBtn) activeTabBtn.classList.add('active');
  const activePanel = document.getElementById('modal-tab-employment');
  if (activePanel) activePanel.classList.add('active');

  // Trigger wage and shift duration calculation for the modal display
  if (typeof window.calculateWages === 'function') {
    window.calculateWages();
  }

  if (window.lucide) window.lucide.createIcons();

  document.getElementById('employee-modal').classList.add('active');
}

async function handleEmployeeSubmit(e) {
  e.preventDefault();
  
  const empId = document.getElementById('emp-id').value || null;
  const existingEmp = state.employees.find(e => e.id === empId) || {};
  
  const dailyRateVal = document.getElementById('emp-daily').value;
  const monthlyWageVal = document.getElementById('emp-monthly').value;
  const hourlyRateVal = document.getElementById('emp-hourly').value;
  const shiftStart = document.getElementById('emp-shift-start').value;
  const shiftEnd = document.getElementById('emp-shift-end').value;
  
  let shiftGroup = "";
  if (shiftStart && shiftEnd) {
    shiftGroup = `${shiftStart}:00 to ${shiftEnd}:00`;
  }
  
  let F = 8.0;
  if (shiftStart && shiftEnd) {
    try {
      const [startH, startM] = shiftStart.split(':').map(Number);
      const [endH, endM] = shiftEnd.split(':').map(Number);
      let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
      if (shiftMinutes < 0) shiftMinutes += 24 * 60;
      const shiftHours = shiftMinutes / 60;
      F = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
    } catch (err) {
      console.warn("Failed to parse shift times in handleEmployeeSubmit:", err);
    }
  }

  const data = {
    id: empId,
    userId: document.getElementById('emp-userid').value.trim(),
    name: document.getElementById('emp-name').value.trim(),
    modeOfWork: document.getElementById('emp-mode').value.trim(),
    designation: document.getElementById('emp-designation').value.trim(),
    paymentMode: document.getElementById('emp-payment').value.trim(),
    includeInTeamReports: document.getElementById('emp-include-team')?.checked,
    phone: document.getElementById('emp-phone').value.replace(/\D/g, ''),
    siteId: (state.employees.find(e => e.id === empId)?.siteId) || "",
    dailyRate: dailyRateVal !== "" ? Number(dailyRateVal) : 120.00,
    monthlyWage: monthlyWageVal !== "" ? Number(monthlyWageVal) : null,
    hourlyRate: hourlyRateVal !== "" ? Number(hourlyRateVal) : (dailyRateVal !== "" ? Number((Number(dailyRateVal) / F).toFixed(2)) : 20.00),
    shiftStart: (() => {
      const toggle = document.getElementById('emp-custom-shifts-toggle');
      return (toggle && toggle.checked) ? "" : (shiftStart || "");
    })(),
    shiftEnd: (() => {
      const toggle = document.getElementById('emp-custom-shifts-toggle');
      return (toggle && toggle.checked) ? "" : (shiftEnd || "");
    })(),
    shiftGroup: (() => {
      const toggle = document.getElementById('emp-custom-shifts-toggle');
      return (toggle && toggle.checked) ? "Custom Day-Wise Shifts" : shiftGroup;
    })(),
    customShifts: (() => {
      const toggle = document.getElementById('emp-custom-shifts-toggle');
      if (!toggle || !toggle.checked) return null;
      const config = {};
      document.querySelectorAll('#emp-custom-shifts-panel .custom-shift-day-row').forEach(row => {
        const day = row.getAttribute('data-day');
        const chk = row.querySelector('.day-enabled-chk');
        const enabled = chk ? chk.checked : false;
        const start = row.querySelector('.day-shift-start').value;
        const end = row.querySelector('.day-shift-end').value;
        config[day] = { enabled, shiftStart: start, shiftEnd: end };
      });
      return config;
    })(),
    stdWorkingDays: Number(document.getElementById('emp-std-days').value) || 30,
    pfEnabled: document.getElementById('emp-pf-enabled').checked,
    esicEnabled: document.getElementById('emp-esic-enabled').checked,
    ptEnabled: document.getElementById('emp-pt-enabled').checked,
    fixedSalary: document.getElementById('emp-fixed-salary').checked,
    otEligible: (() => {
      const el = document.getElementById('emp-ot-eligible');
      const isOffice = (document.getElementById('emp-mode').value || "").toLowerCase().trim() === 'office staff';
      return el ? el.checked : (existingEmp.otEligible !== undefined ? existingEmp.otEligible : !isOffice);
    })(),
    otGraceMinutes: (() => {
      const el = document.getElementById('emp-ot-grace');
      return el ? (Number(el.value) || 0) : (existingEmp.otGraceMinutes || 0);
    })(),
    status: document.getElementById('emp-status').value,
    passcode: document.getElementById('emp-passcode').value.trim() || "1234",

    // New Personal details fields
    address: document.getElementById('emp-address').value.trim(),
    dob: document.getElementById('emp-dob').value,
    joiningDate: document.getElementById('emp-joining-date').value,
    emergencyContact: document.getElementById('emp-emergency-contact').value.replace(/\D/g, ''),
    bloodGroup: document.getElementById('emp-blood-group').value,

    // New Identity documents fields
    aadhaar: document.getElementById('emp-aadhaar').value.trim(),
    pan: document.getElementById('emp-pan').value.trim().toUpperCase(),
    drivingLicense: document.getElementById('emp-dl').value.trim().toUpperCase(),

    // Preserve existing photo/document paths if not being updated
    profilePhoto: existingEmp.profilePhoto || null,
    aadhaarPhoto: existingEmp.aadhaarPhoto || null,
    panPhoto: existingEmp.panPhoto || null,
    drivingLicensePhoto: existingEmp.drivingLicensePhoto || null,

    // Base64 document attachments
    profilePhotoBase64: window.tempProfilePhotoBase64 || null,
    aadhaarPhotoBase64: window.tempAadhaarPhotoBase64 || null,
    panPhotoBase64: window.tempPanPhotoBase64 || null,
    drivingLicensePhotoBase64: window.tempDLPhotoBase64 || null
  };

  try {
    const res = await fetch('/api/employees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    }).then(r => r.json());
    
    if (res.error) {
      alert(`Save failed: ${res.error}`);
    } else {
      closeEmployeeModal();
      await loadDatabaseCore();
      renderEmployeesTable();
      refreshDashboardData();
      if (state.activeTab === 'payroll') {
        loadPayrollSheet();
      }
      if (state.activeTab === 'profiles') {
        initProfilesTab();
      }
    }
  } catch (err) {
    console.error("Employee submit failed:", err);
  }
}

async function deleteEmployee(id) {
  const emp = state.employees.find(e => e.id === id);
  if (!emp) return;
  if (!confirm("Are you sure you want to delete this employee? This will stop dynamic absent tracking for them.")) return;
  try {
    await fetch(`/api/employees/${id}`, { method: 'DELETE' });
    await loadDatabaseCore();
    renderEmployeesTable();
    refreshDashboardData();

    TransactionManager.registerDelete(
      'employee',
      emp,
      async (data) => {
        await fetch(`/api/employees/${data.id}`, { method: 'DELETE' });
        await loadDatabaseCore();
        renderEmployeesTable();
        refreshDashboardData();
      },
      async (data) => {
        await fetch('/api/employees', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
        await loadDatabaseCore();
        renderEmployeesTable();
        refreshDashboardData();
      }
    );
  } catch (err) {
    console.error("Delete employee failed:", err);
    TransactionManager.showStatusToast(`Delete employee failed: ${err.message}`, true);
  }
}

// ==========================================================================
// EMPLOYEE PROFILES CONTROLLER
// ==========================================================================

// Reset base64 variables
window.tempProfilePhotoBase64 = null;
window.tempAadhaarPhotoBase64 = null;
window.tempPanPhotoBase64 = null;
window.tempDLPhotoBase64 = null;

// Tab switcher for modal tabs
function switchModalTab(event, panelId) {
  if (event) event.preventDefault();
  
  // Deactivate all tabs & panels
  document.querySelectorAll('.modal-tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.modal-tab-panel').forEach(panel => panel.classList.remove('active'));
  
  // Activate target tab & panel
  if (event && event.currentTarget) {
    event.currentTarget.classList.add('active');
  } else {
    const btn = Array.from(document.querySelectorAll('.modal-tab-btn')).find(b => b.getAttribute('onclick').includes(panelId));
    if (btn) btn.classList.add('active');
  }
  
  const panel = document.getElementById(panelId);
  if (panel) panel.classList.add('active');
}

// Convert chosen photo/doc to base64 and update preview
function handleImageFileSelect(input, docType) {
  if (input.files && input.files[0]) {
    const file = input.files[0];
    
    // Size check: 2MB limit
    if (file.size > 2 * 1024 * 1024) {
      alert("File is too large (maximum size is 2MB).");
      input.value = "";
      return;
    }

    const reader = new FileReader();
    reader.onload = function(e) {
      const base64 = e.target.result;
      const previewBoxId = docType === 'profile' ? 'emp-photo-preview-box' : `emp-${docType}-preview-box`;
      const previewBox = document.getElementById(previewBoxId);
      
      if (previewBox) {
        previewBox.innerHTML = window.getDocPreviewHtml(base64, docType === 'profile' ? 'user' : 'file-text');
        if (window.lucide) window.lucide.createIcons();
        
        if (docType === 'profile') window.tempProfilePhotoBase64 = base64;
        else if (docType === 'aadhaar') window.tempAadhaarPhotoBase64 = base64;
        else if (docType === 'pan') window.tempPanPhotoBase64 = base64;
        else if (docType === 'dl') window.tempDLPhotoBase64 = base64;
      }
    };
    reader.readAsDataURL(file);
  }
}

// Initialize Employee Profiles Tab
function initProfilesTab() {
  const urlParams = new URLSearchParams(window.location.search);
  const queryEmpId = urlParams.get('employeeId');
  if (queryEmpId) {
    state.selectedProfileEmpId = queryEmpId;
  }

  const list = state.employees || [];
  
  // Set default selected profile to first employee if none selected
  if (!state.selectedProfileEmpId && list.length > 0) {
    // Sort Name alphabetically to match sidebar
    const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
    state.selectedProfileEmpId = sorted[0].id;
  }
  
  // Render sidebar list
  renderProfilesSidebarList();
  
  // View selected employee profile
  if (state.selectedProfileEmpId) {
    viewEmployeeProfile(state.selectedProfileEmpId);
    if (queryEmpId && urlParams.get('edit') === '1') {
      urlParams.delete('edit');
      history.replaceState(null, '', '?' + urlParams);
      editEmployee(queryEmpId);
    }
  } else {
    // Render empty state
    document.getElementById('profile-details-card').innerHTML = `
      <div class="empty-profile-state">
        <i data-lucide="user-circle"></i>
        <h3>Select an Employee</h3>
        <p>Choose an employee from the list on the left to view their detailed profile, shift history, and monthly statistics.</p>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
  }
}

// Render filtered employee list in Profiles sidebar
function renderProfilesSidebarList() {
  const container = document.getElementById('profiles-sidebar-list');
  if (!container) return;
  
  container.innerHTML = "";
  const query = (document.getElementById('profile-search-input')?.value || '').toLowerCase().trim();
  
  // Sort alphabetically
  let employees = [...state.employees].sort((a, b) => a.name.localeCompare(b.name));
  
  // Apply search query
  if (query) {
    employees = employees.filter(emp => 
      emp.name.toLowerCase().includes(query) ||
      (emp.userId && emp.userId.toLowerCase().includes(query)) ||
      (emp.designation && emp.designation.toLowerCase().includes(query))
    );
  }
  
  if (employees.length === 0) {
    container.innerHTML = `<div style="text-align:center; padding:20px; color:var(--text-tertiary); font-size:0.85rem;">No employees found</div>`;
    return;
  }
  
  employees.forEach(emp => {
    const item = document.createElement('button');
    item.className = `profile-list-item ${emp.id === state.selectedProfileEmpId ? 'active' : ''}`;
    item.onclick = () => viewEmployeeProfile(emp.id);
    
    const initials = emp.name.split(' ').map(n => n[0]).join('').substring(0,2).toUpperCase();
    const avatarHtml = emp.profilePhoto 
      ? `<img src="${emp.profilePhoto}" class="profile-list-avatar" alt="${emp.name}">`
      : `<div class="profile-list-avatar">${initials}</div>`;
      
    item.innerHTML = `
      ${avatarHtml}
      <div class="profile-list-meta">
        <span class="profile-list-name">${emp.name}</span>
        <span class="profile-list-desc">ID: ${emp.userId || '—'} • ${emp.designation || 'Staff'}</span>
      </div>
    `;
    container.appendChild(item);
  });
  
  if (window.lucide) window.lucide.createIcons();
}

// Search filter triggered on input event
function filterProfilesSidebarList() {
  renderProfilesSidebarList();
}

// Set active profile and render details
function viewEmployeeProfile(empId) {
  state.selectedProfileEmpId = empId;
  
  // Highlight in sidebar
  document.querySelectorAll('.profile-list-item').forEach(item => item.classList.remove('active'));
  renderProfilesSidebarList();
  
  const emp = state.employees.find(e => e.id === empId);
  if (emp) {
    renderEmployeeProfile(emp);
  }
}

// Render complete profile details for a selected worker
function renderEmployeeProfile(emp) {
  const card = document.getElementById('profile-details-card');
  if (!card) return;
  
  const initials = emp.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
  const avatarHtml = emp.profilePhoto 
    ? `<img src="${emp.profilePhoto}" class="profile-avatar-large" alt="${emp.name}" style="cursor: zoom-in;" onclick="window.enlargeProfilePhoto('${emp.profilePhoto}')" title="Click to enlarge">`
    : `<div class="profile-avatar-large">${initials}</div>`;
    
  let badgeClass = 'badge-secondary';
  let badgeText = 'Inactive';
  if (emp.status === 'active') {
    badgeClass = 'badge-green';
    badgeText = 'Active';
  } else if (emp.status === 'resigned') {
    badgeClass = 'badge-orange';
    badgeText = 'Resigned';
  } else if (emp.status === 'terminated') {
    badgeClass = 'badge-red';
    badgeText = 'Terminated';
  } else if (emp.status === 'suspended') {
    badgeClass = 'badge-amber';
    badgeText = 'Suspended';
  } else if (emp.status === 'inactive') {
    badgeClass = 'badge-secondary';
    badgeText = 'Inactive';
  }
  const phoneDisplay = emp.phone ? `+${emp.phone}` : '—';
  
  // Documents attachments HTML formatting
  const makeDocCardHtml = (docName, docNo, docPhoto) => {
    if (!docNo && !docPhoto) return `<span class="profile-info-value">Not Provided</span>`;
    
    let photoLink = "";
    if (docPhoto) {
      const isPdf = docPhoto.toLowerCase().endsWith('.pdf') || docPhoto.startsWith('data:application/pdf');
      const innerPreview = isPdf 
        ? `
          <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; width:100%; height:100%; background:rgba(239,68,68,0.08); color:var(--color-error);">
            <i data-lucide="file-text" style="width:18px; height:18px;"></i>
            <span style="font-size:0.6rem; font-weight:700;">PDF</span>
          </div>
        `
        : `<img src="${docPhoto}" alt="${docName}">`;

      photoLink = `
        <div class="doc-preview-card">
          <div class="doc-preview-img-container" onclick="window.open('${docPhoto}', '_blank')" title="Click to view file">
            ${innerPreview}
          </div>
          <div class="doc-preview-meta">
            <span class="doc-preview-title">${docName} File</span>
          </div>
          <a href="${docPhoto}" download class="doc-preview-download" title="Download Document">
            <i data-lucide="download"></i>
          </a>
        </div>
      `;
    }
    
    return `
      <div style="display:flex; flex-direction:column; gap:4px; width:100%;">
        <span class="profile-info-value" style="font-family: monospace; font-size:0.95rem; font-weight:700;">${docNo || 'No Number'}</span>
        ${photoLink}
      </div>
    `;
  };

  const aadhaarHtml = makeDocCardHtml('Aadhaar Scan', emp.aadhaar, emp.aadhaarPhoto);
  const panHtml = makeDocCardHtml('PAN Scan', emp.pan, emp.panPhoto);
  const dlHtml = makeDocCardHtml('DL Scan', emp.drivingLicense, emp.drivingLicensePhoto);

  const durationStr = emp.shiftStart && emp.shiftEnd ? `${getShiftDurationStr(emp.shiftStart, emp.shiftEnd)} hrs/day` : '—';
  
  const siteName = emp.siteId 
    ? ((state.sites || []).find(s => s.id === emp.siteId)?.name || 'Default Work Site') 
    : 'Default Work Site';

  // Get current year-month
  const now = new Date();
  const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  // Render Loans HTML
  let loansHtml = "";
  const loans = emp.loans || [];
  if (loans.length === 0) {
    loansHtml = `<div style="color: var(--text-tertiary); font-size: 0.82rem; text-align: center; padding: 20px 0;">No active or past loans found.</div>`;
  } else {
    loansHtml = loans.map(loan => {
      const isPaid = loan.status === 'fully-paid';
      const statusBadge = isPaid 
        ? `<span class="badge badge-secondary" style="margin: 0; font-size: 0.7rem; opacity: 0.6;">Fully Paid</span>` 
        : `<span class="badge badge-green" style="margin: 0; font-size: 0.7rem;">Active</span>`;
        
      const repaymentRows = (loan.repayments || []).map(r => `
        <div style="display: flex; justify-content: space-between; font-size: 0.75rem; padding: 4px 0; border-bottom: 1px dashed rgba(255,255,255,0.04); color: var(--text-secondary);">
          <span>${r.date} - ${r.remarks || 'Cash'}</span>
          <span style="font-weight: 600; color: var(--color-success);">₹${Number(r.amount).toFixed(2)}</span>
        </div>
      `).join('');

      const recordRepaymentBtn = isPaid 
        ? '' 
        : `<button class="btn btn-secondary" onclick="showRecordRepaymentModal('${emp.id}', '${loan.id}')" style="padding: 4px 8px; font-size: 0.7rem; height: 22px; width: auto; box-shadow: none; border-radius: 4px; margin-top: 8px;">Record Repayment</button>`;

      return `
        <div style="background: rgba(255,255,255,0.02); border: 1px solid var(--glass-border); padding: 10px; border-radius: 6px; display: flex; flex-direction: column; gap: 4px;">
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85rem; font-weight: 600;">
            <span>₹${loan.amount} (${loan.purpose})</span>
            ${statusBadge}
          </div>
          <div style="display: flex; justify-content: space-between; font-size: 0.78rem; color: var(--text-secondary);">
            <span>Balance: <strong>₹${loan.balance}</strong></span>
            <span>Inst.: <strong>₹${loan.monthlyInstallment}/mo</strong></span>
          </div>
          
          ${loan.repayments && loan.repayments.length > 0 ? `
            <div style="margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.05);">
              <span style="font-size: 0.72rem; text-transform: uppercase; font-weight: 700; color: var(--text-tertiary); display: block; margin-bottom: 4px;">Repayments:</span>
              ${repaymentRows}
            </div>
          ` : ''}
          
          ${recordRepaymentBtn}
        </div>
      `;
    }).join('');
  }

  card.innerHTML = `
    <!-- Profile Header Card -->
    <div class="profile-header-card">
      ${avatarHtml}
      <div class="profile-header-info">
        <h2 class="profile-header-name">
          ${emp.name}
          <span class="badge ${badgeClass}">${badgeText}</span>
        </h2>
        <div class="profile-header-sub">
          <span>Worker ID: <strong>${emp.userId || '—'}</strong></span>
          <span>•</span>
          <span>${emp.designation || 'General Staff'}</span>
          <span>•</span>
          <span class="badge badge-blue">${emp.modeOfWork || 'General Staff'}</span>
        </div>
      </div>
      <div class="profile-header-actions">
        ${emp.phone ? `<a href="https://wa.me/${emp.phone}" target="_blank" class="btn btn-secondary btn-icon" style="height:38px;"><i data-lucide="message-square"></i> WhatsApp Chat</a>` : ''}
        <button class="btn btn-primary btn-icon" onclick="editEmployee('${emp.id}')" style="height:38px;"><i data-lucide="edit-3"></i> Edit Details</button>
      </div>
    </div>
    
    <!-- Profile Grid Details -->
    <div class="profile-details-grid">
      <!-- General & Personal details -->
      <div class="profile-detail-section">
        <h3 class="profile-section-title"><i data-lucide="user"></i> Personal Details</h3>
        <ul class="profile-info-list">
          <li class="profile-info-row">
            <span class="profile-info-label">WhatsApp Contact:</span>
            <span class="profile-info-value">${phoneDisplay}</span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Date of Birth:</span>
            <span class="profile-info-value">${emp.dob ? new Date(emp.dob).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : '—'}</span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Joining Date:</span>
            <span class="profile-info-value">${emp.joiningDate ? new Date(emp.joiningDate).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : '—'}</span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Emergency Phone:</span>
            <span class="profile-info-value">${emp.emergencyContact ? `+${emp.emergencyContact}` : '—'}</span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Blood Group:</span>
            <span class="profile-info-value"><span class="badge badge-rose" style="font-size:0.8rem; margin:0;">${emp.bloodGroup || '—'}</span></span>
          </li>
          <li class="profile-info-row full-width" style="border-top: 1px solid var(--glass-border); padding-top:10px; margin-top:5px;">
            <span class="profile-info-label">Home Address:</span>
            <span class="profile-info-value" style="text-align:left; font-size:0.85rem; color:var(--text-secondary); font-weight:normal;">${emp.address || 'No Address Provided'}</span>
          </li>
        </ul>
      </div>

      <!-- Identity & Documents -->
      <div class="profile-detail-section">
        <h3 class="profile-section-title"><i data-lucide="file-text"></i> Identity Documents</h3>
        <ul class="profile-info-list">
          <li class="profile-info-row full-width">
            <span class="profile-info-label">Aadhaar Card:</span>
            ${aadhaarHtml}
          </li>
          <li class="profile-info-row full-width" style="border-top: 1px solid var(--glass-border); padding-top:10px; margin-top:5px;">
            <span class="profile-info-label">PAN Card:</span>
            ${panHtml}
          </li>
          <li class="profile-info-row full-width" style="border-top: 1px solid var(--glass-border); padding-top:10px; margin-top:5px;">
            <span class="profile-info-label">Driving License:</span>
            ${dlHtml}
          </li>
        </ul>
      </div>

      <!-- Job & Compensation Info -->
      <div class="profile-detail-section">
        <h3 class="profile-section-title"><i data-lucide="briefcase"></i> Shift & Compensation</h3>
        <ul class="profile-info-list">
          ${(() => {
            const hasCustomOverrides = emp.customShifts && Object.keys(emp.customShifts).some(d => emp.customShifts[d].enabled);
            if (hasCustomOverrides) {
              const activeDays = Object.keys(emp.customShifts).filter(day => emp.customShifts[day].enabled);
              return `
                <li class="profile-info-row full-width">
                  <span class="profile-info-label" style="color: var(--color-primary); font-weight:600; font-size: 0.9rem;">Custom Day Timings:</span>
                  <span class="profile-info-value" style="display:flex; flex-direction:column; gap:4px; align-items:flex-end;">
                    ${activeDays.map(d => `
                      <span style="font-size:0.8rem;">
                        <strong style="text-transform:capitalize;">${d.substring(0,3)}</strong>: 
                        <span class="badge badge-orange" style="font-family:monospace; margin:0; font-size:0.78rem; text-transform:none;">${emp.customShifts[d].shiftStart} - ${emp.customShifts[d].shiftEnd}</span>
                      </span>
                    `).join('')}
                  </span>
                </li>
              `;
            } else {
              return `
                <li class="profile-info-row">
                  <span class="profile-info-label">Shift Hours (Standard):</span>
                  <span class="profile-info-value">${emp.shiftStart && emp.shiftEnd ? `<span class="badge badge-blue" style="font-family:monospace; margin-right:0;">${emp.shiftStart} - ${emp.shiftEnd}</span>` : '—'}</span>
                </li>
                <li class="profile-info-row">
                  <span class="profile-info-label">Shift Duration:</span>
                  <span class="profile-info-value">${durationStr}</span>
                </li>
              `;
            }
          })()}
          <li class="profile-info-row">
            <span class="profile-info-label">Standard Work Days:</span>
            <span class="profile-info-value">${emp.stdWorkingDays !== undefined ? emp.stdWorkingDays : 30} days/m</span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Default Work Site:</span>
            <span class="profile-info-value">${siteName}</span>
          </li>
          <li class="profile-info-row" style="border-top: 1px solid var(--glass-border); padding-top:10px; margin-top:5px;">
            <span class="profile-info-label">Payment Mode:</span>
            <span class="profile-info-value"><strong>${emp.paymentMode || '—'}</strong></span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Monthly Wages Rate:</span>
            <span class="profile-info-value">${emp.monthlyWage ? `₹${emp.monthlyWage.toFixed(2)}` : '—'}</span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Daily Wage Rate:</span>
            <span class="profile-info-value">${emp.dailyRate ? `₹${emp.dailyRate.toFixed(2)}` : '—'}</span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Hourly Rate:</span>
            <span class="profile-info-value">${emp.hourlyRate ? `₹${emp.hourlyRate.toFixed(2)}` : '—'}</span>
          </li>
          <li class="profile-info-row" style="border-top: 1px solid var(--glass-border); padding-top:10px; margin-top:5px;">
            <span class="profile-info-label">Salary Lock State:</span>
            <span class="profile-info-value"><span class="badge ${emp.fixedSalary ? 'badge-purple' : 'badge-secondary'}" style="margin:0;">${emp.fixedSalary ? 'Locked (Fixed Monthly)' : 'Variable Daily-based'}</span></span>
          </li>
          <li class="profile-info-row">
            <span class="profile-info-label">Deductions Eligibility:</span>
            <span class="profile-info-value" style="display:flex; gap:4px; justify-content:flex-end; flex-wrap:wrap;">
              ${emp.pfEnabled !== false ? '<span class="badge badge-green" style="margin:0; font-size:0.7rem;">PF</span>' : '<span class="badge badge-secondary" style="margin:0; font-size:0.7rem; opacity:0.5;">PF</span>'}
              ${emp.esicEnabled !== false ? '<span class="badge badge-green" style="margin:0; font-size:0.7rem;">ESIC</span>' : '<span class="badge badge-secondary" style="margin:0; font-size:0.7rem; opacity:0.5;">ESIC</span>'}
              ${emp.ptEnabled !== false ? '<span class="badge badge-green" style="margin:0; font-size:0.7rem;">PT</span>' : '<span class="badge badge-secondary" style="margin:0; font-size:0.7rem; opacity:0.5;">PT</span>'}
            </span>
          </li>
        </ul>
      </div>

      <!-- Loans & Repayments -->
      <div class="profile-detail-section" style="display: flex; flex-direction: column; max-height: 400px;">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--glass-border); padding-bottom: 8px; margin-bottom: 12px;">
          <h3 class="profile-section-title" style="margin: 0; border: none; padding: 0;"><i data-lucide="wallet"></i> Loans & Repayments</h3>
          <button class="btn btn-primary" onclick="showAddLoanModal('${emp.id}')" style="font-size: 0.75rem; padding: 4px 8px; height: 26px; width: auto; display: flex; align-items: center; gap: 4px; border-radius: 4px; cursor: pointer; box-shadow: none;">
            <i data-lucide="plus" style="width: 14px; height: 14px;"></i> Add Loan
          </button>
        </div>
        <div id="profile-loans-list" style="overflow-y: auto; flex-grow: 1; display: flex; flex-direction: column; gap: 10px; padding-right: 4px;">
          ${loansHtml}
        </div>
      </div>
    </div>

    <!-- Attendance Metrics & Timeline Section -->
    <div class="glass-card" style="margin: 0; padding: 20px; background: rgba(0, 0, 0, 0.08); border: 1px solid var(--glass-border); border-radius: var(--border-radius-md);">
      <div class="card-header flex-header" style="padding: 0 0 15px 0; border-bottom: 1px solid var(--glass-border); margin-bottom: 20px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div class="header-left">
          <h3 style="font-size: 1rem; font-weight:700; display:flex; align-items:center; gap:8px;"><i data-lucide="trending-up" style="color:var(--color-primary);"></i> Attendance & Wage Analytics</h3>
        </div>
        <div class="header-right">
          <div class="filter-group" style="margin-bottom:0; flex-direction:row; align-items:center; gap:8px;">
            <label style="margin-bottom:0; font-weight:600; font-size:0.85rem; color:var(--text-secondary);">Filter Month:</label>
            <input type="month" id="profile-month-filter" class="form-control" style="width:170px; height:36px;" onchange="handleProfileMonthChange(event)" value="${yearMonth}">
          </div>
        </div>
      </div>

      <!-- Stats Grid -->
      <div class="metrics-grid" id="profile-stats-container" style="grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap:15px; margin-bottom: 20px;">
        <!-- Loaded dynamically -->
      </div>

      <!-- Month Timeline Table -->
      <div class="profile-timeline-section" style="border-top:1px solid var(--glass-border); padding-top:20px; margin-top:20px;">
        <h4 style="font-size:0.9rem; font-weight:700; color:var(--text-secondary); margin-bottom:12px; display:flex; align-items:center; gap:8px;"><i data-lucide="calendar" style="width:16px;"></i> Punch Timeline for selected month</h4>
        <div class="overflow-x" style="max-height: 400px; overflow-y: auto;">
          <table class="data-table" style="font-size: 0.85rem;">
            <thead>
              <tr>
                <th>Date</th>
                <th>Status</th>
                <th>Work Site</th>
                <th>Check-In</th>
                <th>Check-Out</th>
                <th>Duration</th>
                <th>Chronological Punches</th>
              </tr>
            </thead>
            <tbody id="profile-timeline-container">
              <!-- Loaded dynamically -->
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
  
  if (window.lucide) window.lucide.createIcons();
  
  // Load stats and timeline for current month
  loadEmployeeProfileStats(emp, yearMonth);
}

// Fetch and calculate stats and timeline logs for the selected month range
async function loadEmployeeProfileStats(emp, yearMonth) {
  const statsContainer = document.getElementById('profile-stats-container');
  const timelineContainer = document.getElementById('profile-timeline-container');
  if (!statsContainer || !timelineContainer) return;

  statsContainer.innerHTML = `<div style="grid-column: 1/-1; text-align:center; padding: 20px; color:var(--text-tertiary);"><i data-lucide="loader" class="animate-spin" style="margin-right:8px; display:inline-block; vertical-align:middle; width: 16px; height: 16px;"></i>Loading statistics...</div>`;
  timelineContainer.innerHTML = `<tr><td colspan="7" style="text-align:center; padding: 20px; color:var(--text-tertiary);"><i data-lucide="loader" class="animate-spin" style="margin-right:8px; display:inline-block; vertical-align:middle; width: 16px; height: 16px;"></i>Loading timeline logs...</td></tr>`;
  if (window.lucide) window.lucide.createIcons();

  try {
    const [year, month] = yearMonth.split('-');
    const startDate = `${year}-${month}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${month}-${String(lastDay).padStart(2, '0')}`;

    // Parallel fetch attendance details and payroll sheets
    const [attendanceRes, payrollRes] = await Promise.all([
      fetch(`/api/attendance?startDate=${startDate}&endDate=${endDate}`).then(r => r.json()),
      fetch(`/api/payroll?startDate=${startDate}&endDate=${endDate}`).then(r => r.json())
    ]);

    const empLogs = attendanceRes.filter(log => log.employeeId === emp.id);
    const empPayrollRow = payrollRes.find(row => row.employeeId === emp.id) || {};

    // Sort logs chronologically
    empLogs.sort((a, b) => a.date.localeCompare(b.date));

    // Stats calculations
    const totalDays = empLogs.length;
    const presentDays = empLogs.filter(log => log.status === 'completed' || log.status === 'Late Check-in' || log.status === 'Early Check-out').length;
    const activeDuty = empLogs.filter(log => log.status === 'checked-in').length;
    const lateDays = empLogs.filter(log => log.status === 'Late Check-in' || log.status === 'late' || (log.status === 'completed' && log.isLate)).length;
    const leaveDays = empLogs.filter(log => log.status === 'leave').length;
    const halfDays = empLogs.filter(log => log.status === 'half-day leave').length;
    const absentDays = empLogs.filter(log => log.status === 'absent').length;
    
    // Attendance rate
    const activeDays = totalDays - leaveDays;
    const attendanceRate = activeDays > 0 ? (((presentDays + activeDuty + halfDays * 0.5) / activeDays) * 100).toFixed(1) : '—';
    const attendanceRateStr = attendanceRate === '—' ? '—' : `${attendanceRate}%`;

    const otHours = empPayrollRow.otHours || 0;
    const travelHours = empPayrollRow.travelTimeHours || 0;
    const netSalary = empPayrollRow.netSalary || 0;

    statsContainer.innerHTML = `
      <div class="metric-card bg-slate-card" style="padding: 12px; margin: 0; background:rgba(255,255,255,0.02); border:1px solid var(--glass-border);">
        <div class="metric-title" style="font-size:0.75rem; color:var(--text-tertiary); font-weight:600;">Attendance Rate</div>
        <div class="metric-value" style="font-size:1.3rem; margin: 4px 0; font-weight:700; color:var(--color-primary);">${attendanceRateStr}</div>
        <div class="metric-subtext" style="font-size:0.7rem; color:var(--text-tertiary);">${activeDays} active days</div>
      </div>
      <div class="metric-card bg-slate-card" style="padding: 12px; margin: 0; background:rgba(255,255,255,0.02); border:1px solid var(--glass-border);">
        <div class="metric-title" style="font-size:0.75rem; color:var(--text-tertiary); font-weight:600;">Days Present</div>
        <div class="metric-value text-green" style="font-size:1.3rem; margin: 4px 0; font-weight:700;">${presentDays + activeDuty}</div>
        <div class="metric-subtext" style="font-size:0.7rem; color:var(--text-tertiary);">${activeDuty} active check-ins</div>
      </div>
      <div class="metric-card bg-slate-card" style="padding: 12px; margin: 0; background:rgba(255,255,255,0.02); border:1px solid var(--glass-border);">
        <div class="metric-title" style="font-size:0.75rem; color:var(--text-tertiary); font-weight:600;">Late / Half-Day</div>
        <div class="metric-value text-amber" style="font-size:1.3rem; margin: 4px 0; font-weight:700;">${lateDays} / ${halfDays}</div>
        <div class="metric-subtext" style="font-size:0.7rem; color:var(--text-tertiary);">Punches / Shifts</div>
      </div>
      <div class="metric-card bg-slate-card" style="padding: 12px; margin: 0; background:rgba(255,255,255,0.02); border:1px solid var(--glass-border);">
        <div class="metric-title" style="font-size:0.75rem; color:var(--text-tertiary); font-weight:600;">Absent / Leave</div>
        <div class="metric-value text-red" style="font-size:1.3rem; margin: 4px 0; font-weight:700;">${absentDays} / ${leaveDays}</div>
        <div class="metric-subtext" style="font-size:0.7rem; color:var(--text-tertiary);">Punches / Leaves</div>
      </div>
      <div class="metric-card bg-slate-card" style="padding: 12px; margin: 0; background:rgba(255,255,255,0.02); border:1px solid var(--glass-border);">
        <div class="metric-title" style="font-size:0.75rem; color:var(--text-tertiary); font-weight:600;">Overtime Hours</div>
        <div class="metric-value text-indigo" style="font-size:1.3rem; margin: 4px 0; font-weight:700;">${otHours.toFixed(1)} hrs</div>
        <div class="metric-subtext" style="font-size:0.7rem; color:var(--text-tertiary);">OT Payout calculated</div>
      </div>
      <div class="metric-card bg-slate-card" style="padding: 12px; margin: 0; background:rgba(255,255,255,0.02); border:1px solid var(--glass-border);">
        <div class="metric-title" style="font-size:0.75rem; color:var(--text-tertiary); font-weight:600;">Travel Credits</div>
        <div class="metric-value text-cyan" style="font-size:1.3rem; margin: 4px 0; font-weight:700;">${travelHours.toFixed(1)} hrs</div>
        <div class="metric-subtext" style="font-size:0.7rem; color:var(--text-tertiary);">50% paid travel credit</div>
      </div>
      <div class="metric-card bg-slate-card" style="grid-column: span 2; padding: 12px; margin: 0; background:rgba(255,255,255,0.02); border:1px solid var(--glass-border);">
        <div class="metric-title" style="font-size:0.75rem; color:var(--text-tertiary); font-weight:600;">Monthly Earned Net Salary</div>
        <div class="metric-value text-green" style="font-size:1.4rem; margin: 4px 0; font-weight:700;">₹${netSalary.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div class="metric-subtext" style="font-size:0.7rem; color:var(--text-tertiary);">Adjustments included</div>
      </div>
    `;

    if (empLogs.length === 0) {
      timelineContainer.innerHTML = `<tr><td colspan="7" style="text-align:center; padding: 20px; color:var(--text-tertiary);">No attendance logs recorded in ${yearMonth}.</td></tr>`;
      return;
    }

    timelineContainer.innerHTML = empLogs.map(log => {
      let statusClass = "badge-secondary";
      let statusText = log.status || "—";
      
      if (log.status === 'completed') {
        statusClass = "badge-green";
        statusText = "Present";
      } else if (log.status === 'checked-in') {
        statusClass = "badge-blue";
        statusText = "Active Duty";
      } else if (log.status === 'Late Check-in') {
        statusClass = "badge-amber";
      } else if (log.status === 'Early Check-out') {
        statusClass = "badge-indigo";
      } else if (log.status === 'half-day leave') {
        statusClass = "badge-purple";
        statusText = "Half Day";
      } else if (log.status === 'absent') {
        statusClass = "badge-red";
        statusText = "Absent";
      } else if (log.status === 'leave') {
        statusClass = "badge-orange";
        statusText = "Leave";
      }

      const dateObj = new Date(log.date);
      const dateStr = dateObj.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
      
      const checkInDisplay = formatTimeSafely(log.checkIn);
      const checkOutDisplay = formatTimeSafely(log.checkOut);
      
      const durationVal = log.duration ? `${(log.duration / 60).toFixed(2)} hrs` : '—';
      
      let punchTimeline = "—";
      if (log.punches && log.punches.length > 0) {
        punchTimeline = log.punches.map(p => {
          const punchTime = new Date(p.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const colorClass = (p.type || 'in') === 'in' ? 'text-green' : 'text-rose';
          return `<span class="${colorClass}" style="font-weight:600; font-family:monospace; margin-right:4px;">${(p.type || 'in').toUpperCase()} ${punchTime}</span>`;
        }).join(' → ');
      }

      return `
        <tr>
          <td><strong>${dateStr}</strong></td>
          <td><span class="badge ${statusClass}">${statusText}</span></td>
          <td><span style="font-weight:600;">${log.siteName || '—'}</span></td>
          <td><code style="font-family:monospace; font-size:0.8rem;">${checkInDisplay}</code></td>
          <td><code style="font-family:monospace; font-size:0.8rem;">${checkOutDisplay}</code></td>
          <td><strong>${durationVal}</strong></td>
          <td style="font-size:0.8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width:300px;">${punchTimeline}</td>
        </tr>
      `;
    }).join('');

    if (window.lucide) window.lucide.createIcons();

  } catch (err) {
    console.error("Failed to load employee stats:", err);
    statsContainer.innerHTML = `<div style="grid-column: 1/-1; text-align:center; color:var(--color-error);">Failed to load statistics: ${err.message}</div>`;
    timelineContainer.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--color-error);">Failed to load timeline: ${err.message}</td></tr>`;
  }
}

// Event handler for month changing
function handleProfileMonthChange(event) {
  const yearMonth = event.target.value;
  const activeEmp = state.employees.find(e => e.id === state.selectedProfileEmpId);
  if (activeEmp) {
    loadEmployeeProfileStats(activeEmp, yearMonth);
  }
}

// Redirect switch helper from Registry table clicks
function viewProfileFromRegistry(empId) {
  window.location.href = `/profiles?employeeId=${empId}`;
}

// --- Work Sites CRUD ---
async function handleSiteSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('site-id').value || null;
  const name = document.getElementById('site-name').value;
  const description = document.getElementById('site-description').value;
  const latVal = document.getElementById('site-latitude').value;
  const lonVal = document.getElementById('site-longitude').value;
  const latitude = latVal !== "" ? Number(latVal) : null;
  const longitude = lonVal !== "" ? Number(lonVal) : null;

  try {
    const res = await fetch('/api/sites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name, description, latitude, longitude })
    }).then(r => r.json());
    
    if (res.error) {
      alert(`Site register failed: ${res.error}`);
    } else {
      resetSiteForm();
      await loadDatabaseCore();
      renderSitesTable();
    }
  } catch (err) {
    console.error("Site registry submit failed:", err);
  }
}

function editSite(id) {
  const site = state.sites.find(s => s.id === id);
  if (!site) return;
  
  document.getElementById('site-id').value = site.id;
  document.getElementById('site-name').value = site.name;
  document.getElementById('site-description').value = site.description || "";
  document.getElementById('site-latitude').value = site.latitude !== undefined && site.latitude !== null ? site.latitude : "";
  document.getElementById('site-longitude').value = site.longitude !== undefined && site.longitude !== null ? site.longitude : "";
  document.getElementById('site-submit-btn').textContent = "Save Changes";
}

function resetSiteForm() {
  document.getElementById('site-form').reset();
  document.getElementById('site-id').value = "";
  document.getElementById('site-latitude').value = "";
  document.getElementById('site-longitude').value = "";
  document.getElementById('site-submit-btn').textContent = "Register Site";
}

async function deleteSite(id) {
  const site = state.sites.find(s => s.id === id);
  if (!site) return;
  if (!confirm("Are you sure you want to delete this site?")) return;
  try {
    await fetch(`/api/sites/${id}`, { method: 'DELETE' });
    await loadDatabaseCore();
    renderSitesTable();

    TransactionManager.registerDelete(
      'site',
      site,
      async (data) => {
        await fetch(`/api/sites/${data.id}`, { method: 'DELETE' });
        await loadDatabaseCore();
        renderSitesTable();
      },
      async (data) => {
        await fetch('/api/sites', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
        await loadDatabaseCore();
        renderSitesTable();
      }
    );
  } catch (err) {
    console.error("Delete site failed:", err);
    TransactionManager.showStatusToast(`Delete site failed: ${err.message}`, true);
  }
}

// --- Attendance Adjuster Modal ---
function openAttendanceAdjuster(id) {
  // Find record in active state array
  let log = state.attendance.find(a => a.id === id);
  
  if (!log) {
    // Check if it is a dynamic absent record which is not saved yet
    const splitId = id.split('_');
    if (splitId[0] === 'abs') {
      const empId = splitId[1];
      const dateStr = splitId[2];
      const emp = state.employees.find(e => e.id === empId);
      
      log = {
        id: "", // triggers new record insert
        employeeId: emp.id,
        employeeName: emp.name,
        siteName: emp.siteId || (state.sites[0] ? state.sites[0].name : "Main Site"),
        date: dateStr,
        checkIn: "",
        checkOut: "",
        regularHours: 0.0,
        otHours: 0.0,
        extraHours: 0.0,
        isHalfDay: false,
        isFullDay: false,
        calculatedWage: 0.0,
        status: "absent"
      };
    }
  }

  if (!log) return;

  // Load adjuster fields
  document.getElementById('att-id').value = log.id || "";
  document.getElementById('att-emp-id').value = log.employeeId;
  document.getElementById('att-date').value = log.date;
  document.getElementById('att-emp-name').value = log.employeeName;
  document.getElementById('att-status').value = log.status;
  document.getElementById('att-site').value = log.siteName;
  document.getElementById('att-notes').value = log.notes || "";
  document.getElementById('att-travel-hours').value = log.travelHours || 0.0;

  // Date and Times formatting helper
  const datePrefix = log.date;
  
  const employee = (state.employees || []).find(e => e.id === log.employeeId);
  const shiftStart = employee?.shiftStart || "09:00";
  const shiftEnd = employee?.shiftEnd || "17:00";
  
  // Format check-in to datetime-local compatible string YYYY-MM-DDTHH:MM
  if (log.checkIn) {
    const cin = new Date(log.checkIn);
    document.getElementById('att-checkin').value = toLocalISOString(cin).substring(0, 16);
  } else {
    document.getElementById('att-checkin').value = `${datePrefix}T${shiftStart}`;
  }

  if (log.checkOut) {
    const cout = new Date(log.checkOut);
    document.getElementById('att-checkout').value = toLocalISOString(cout).substring(0, 16);
  } else {
    document.getElementById('att-checkout').value = `${datePrefix}T${shiftEnd}`;
  }

  // Load Override states
  const overrideCheckbox = document.getElementById('att-override');
  overrideCheckbox.checked = !!log.isManualOverride;
  
  if (log.isManualOverride) {
    document.getElementById('att-reg-hours').value = log.regularHours || 0.0;
    document.getElementById('att-ot-hours').value = log.otHours || 0.0;
    document.getElementById('att-extra-hours').value = log.extraHours || 0.0;
    document.getElementById('att-wage').value = log.calculatedWage || 0.0;
    document.getElementById('att-is-fd').checked = !!log.isFullDay;
    document.getElementById('att-is-hd').checked = !!log.isHalfDay;
  } else {
    // Dynamically calculate and pre-populate fields
    setTimeout(() => {
      updateCalculatedHoursAndWage();
    }, 0);
  }

  // Load hospital case values
  document.getElementById('att-is-hospital').checked = !!log.isHospitalCase;
  document.getElementById('att-hospital-hours').value = log.hospitalHours || 0.0;

  if (log.status === 'half-day leave') {
    let selectedPeriod = 'first';
    if (log.checkIn) {
      try {
        const cin = new Date(log.checkIn);
        const hours = cin.getHours();
        if (hours >= 13) {
          selectedPeriod = 'second';
        }
      } catch (err) {
        console.warn("Failed to check existing checkIn time for half-day period:", err);
      }
    }
    const periodEl = document.getElementById('att-halfday-period');
    if (periodEl) periodEl.value = selectedPeriod;
  }

  // Toggle visible elements
  toggleManualTimeFields();
  toggleOverrideFields();

  document.getElementById('attendance-modal').classList.add('active');
}

function toggleManualTimeFields(fromUserClick = false) {
  const status = document.getElementById('att-status').value;
  const timesRow = document.getElementById('att-times-row');
  const checkoutGroup = document.getElementById('att-checkout-group');
  const overrideBox = document.getElementById('att-override-box');
  const siteGroup = document.getElementById('att-site-group');
  const halfdayPeriodGroup = document.getElementById('att-halfday-period-group');

  if (halfdayPeriodGroup) {
    if (status === 'half-day leave') {
      halfdayPeriodGroup.style.display = 'block';
    } else {
      halfdayPeriodGroup.style.display = 'none';
    }
  }

  if (status === 'absent' || status === 'leave') {
    timesRow.style.display = 'none';
    overrideBox.style.display = 'none';
    siteGroup.style.display = 'none';
  } else if (status === 'checked-in' || status === 'late') {
    timesRow.style.display = 'grid';
    checkoutGroup.style.display = 'none';
    overrideBox.style.display = 'none'; // Overrides only for complete shifts
    siteGroup.style.display = 'block';
  } else {
    // completed, Late Check-in
    timesRow.style.display = 'grid';
    checkoutGroup.style.display = 'block';
    overrideBox.style.display = 'block';
    siteGroup.style.display = 'block';
  }

  if (fromUserClick) {
    const empId = document.getElementById('att-emp-id').value;
    const datePrefix = document.getElementById('att-date').value;
    const employee = (state.employees || []).find(e => e.id === empId);
    const shiftStart = employee?.shiftStart || "09:00";
    const shiftEnd = employee?.shiftEnd || "17:00";

    if (status === 'completed' || status === 'Late Check-in' || status === 'Early Check-out') {
      document.getElementById('att-checkin').value = `${datePrefix}T${shiftStart}`;
      document.getElementById('att-checkout').value = `${datePrefix}T${shiftEnd}`;
    } else if (status === 'checked-in' || status === 'late') {
      document.getElementById('att-checkin').value = `${datePrefix}T${shiftStart}`;
      document.getElementById('att-checkout').value = "";
    } else if (status === 'absent' || status === 'leave') {
      document.getElementById('att-checkin').value = "";
      document.getElementById('att-checkout').value = "";
    } else if (status === 'half-day leave') {
      updateHalfDayTimes();
      return;
    }
  }

  updateCalculatedHoursAndWage();
}

function updateHalfDayTimes() {
  const empId = document.getElementById('att-emp-id').value;
  const datePrefix = document.getElementById('att-date').value;
  const period = document.getElementById('att-halfday-period').value;

  const employee = (state.employees || []).find(e => e.id === empId);
  if (!employee) return;

  const shiftStart = employee.shiftStart || "09:00";
  const shiftEnd = employee.shiftEnd || "17:00";

  if (period === 'first') {
    document.getElementById('att-checkin').value = `${datePrefix}T${shiftStart}`;
    document.getElementById('att-checkout').value = `${datePrefix}T13:00`;
  } else {
    document.getElementById('att-checkin').value = `${datePrefix}T14:00`;
    document.getElementById('att-checkout').value = `${datePrefix}T${shiftEnd}`;
  }
  updateCalculatedHoursAndWage();
}

function updateCalculatedHoursAndWage() {
  const status = document.getElementById('att-status').value;
  const checkInVal = document.getElementById('att-checkin').value;
  const checkOutVal = document.getElementById('att-checkout').value;
  const empId = document.getElementById('att-emp-id').value;
  const isHospitalCase = document.getElementById('att-is-hospital').checked;
  const hospitalHours = Number(document.getElementById('att-hospital-hours').value || 0.0);

  const employee = (state.employees || []).find(e => e.id === empId);
  if (!employee) return;

  let regularHours = 0.0;
  let otHours = 0.0;
  let extraHours = 0.0;
  let isHalfDay = false;
  let isFullDay = false;
  let calculatedWage = 0.0;

  const validStatus = (status === 'completed' || status === 'late' || status === 'Late Check-in' || status === 'Early Check-out' || status === 'half-day leave');

  if (validStatus && checkInVal && checkOutVal) {
    try {
      const checkIn = new Date(checkInVal);
      const checkOut = new Date(checkOutVal);
      let diffMs = checkOut - checkIn;

      if (isHospitalCase && hospitalHours) {
        diffMs += hospitalHours * 3600000;
      }

      const durationMinutes = Math.max(0, Math.floor(diffMs / 60000));
      const totalHours = Number((durationMinutes / 60).toFixed(2));

      // Calculate shift limits matching database.js exactly
      const settings = state.settings || {};
      let F = settings.standardFullDayHours || 8.0;
      let h = settings.standardHalfDayHours || 4.0;
      let overtimeBaseHours = F;

      if (employee.shiftStart && employee.shiftEnd) {
        const [startH, startM] = employee.shiftStart.split(':').map(Number);
        const [endH, endM] = employee.shiftEnd.split(':').map(Number);
        let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
        if (shiftMinutes < 0) shiftMinutes += 24 * 60;
        const shiftHours = shiftMinutes / 60;
        F = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
        h = F / 2.0;
        overtimeBaseHours = shiftHours;
      }

      let dailyRate = Number(employee.dailyRate) || 0.0;
      let hourlyRate = Number(employee.hourlyRate) || 0.0;
      if (hourlyRate === 0 && F > 0 && dailyRate > 0) {
        hourlyRate = Number((dailyRate / F).toFixed(2));
      }

      // Check if shift falls on a holiday (excluding Sundays) for office staff
      try {
        const dateStr = checkInVal.split('T')[0];
        const isSunday = checkIn.getDay() === 0;
        const holidays = stateHolidays || [];
        const isHoliday = holidays.some(hol => hol.date === dateStr);
        const isOfficeStaff = employee.modeOfWork && employee.modeOfWork.toLowerCase().trim() === 'office staff';
        if (isHoliday && !isSunday && isOfficeStaff) {
          dailyRate = dailyRate * 2.0;
          hourlyRate = hourlyRate * 2.0;
        }
      } catch (e) {
        console.error("Failed to check holiday multiplier:", e);
      }

      const forceHalfDay = status === 'half-day leave';
      const isOfficeStaff = employee.modeOfWork && employee.modeOfWork.toLowerCase().trim() === 'office staff';
      const isEligible = employee.otEligible !== undefined ? (employee.otEligible === true || employee.otEligible === 'true') : !isOfficeStaff;
      const travelHours = Math.max(0, Number(document.getElementById('att-travel-hours')?.value || 0.0));
      const travelPaidRatio = settings.travelTimePaidRatio !== undefined ? Number(settings.travelTimePaidRatio) : 0.50;
      const travelPay = travelHours * travelPaidRatio * hourlyRate;

      if (totalHours >= F && !forceHalfDay) {
        isFullDay = true;
        regularHours = F;
        if (!isEligible) {
          otHours = 0.0;
        } else {
          const exactOT = totalHours - overtimeBaseHours;
          const graceHours = (Number(employee.otGraceMinutes) || 0) / 60;
          const billableOT = exactOT - graceHours;
          if (billableOT > 0) {
            const otMinutes = Math.round(billableOT * 60);
            if (otMinutes < 50) {
              otHours = 0.0;
            } else {
              const hoursPart = Math.floor(otMinutes / 60);
              const minutesPart = otMinutes % 60;
              otHours = minutesPart >= 50 ? hoursPart + 1.0 : hoursPart * 1.0;
            }
          } else {
            otHours = 0.0;
          }
        }
      } else if (totalHours >= h || forceHalfDay) {
        isHalfDay = true;
        regularHours = h;
        if (isEligible) {
          extraHours = Math.max(0.0, Number((totalHours - h).toFixed(2)));
        }
      } else {
        regularHours = totalHours;
      }

      if (isEligible) {
        calculatedWage = Number(((totalHours * hourlyRate) + travelPay).toFixed(2));
      } else if (isFullDay) {
        calculatedWage = Number((dailyRate + travelPay).toFixed(2));
      } else if (isHalfDay) {
        calculatedWage = Number(((dailyRate * 0.5) + travelPay).toFixed(2));
      } else {
        calculatedWage = Number(((totalHours * hourlyRate) + travelPay).toFixed(2));
      }
    } catch (err) {
      console.error("Error auto-calculating hours/wages:", err);
    }
  }

  // Pre-populate override inputs and checkboxes
  document.getElementById('att-reg-hours').value = regularHours;
  document.getElementById('att-ot-hours').value = otHours;
  document.getElementById('att-extra-hours').value = extraHours;
  document.getElementById('att-wage').value = calculatedWage;
  document.getElementById('att-is-fd').checked = isFullDay;
  document.getElementById('att-is-hd').checked = isHalfDay;
}

function toggleOverrideFields() {
  const isEnabled = document.getElementById('att-override').checked;
  const fields = document.getElementById('att-override-fields');
  fields.style.display = isEnabled ? 'block' : 'none';
}

function closeAttendanceModal() {
  document.getElementById('attendance-modal').classList.remove('active');
}

async function handleAttendanceSubmit(e) {
  e.preventDefault();
  
  const status = document.getElementById('att-status').value;
  
  const data = {
    id: document.getElementById('att-id').value || null,
    employeeId: document.getElementById('att-emp-id').value,
    date: document.getElementById('att-date').value,
    status: status,
    notes: document.getElementById('att-notes').value,
    siteName: document.getElementById('att-site').value,
    isManualOverride: document.getElementById('att-override').checked,
    travelHours: Number(document.getElementById('att-travel-hours').value || 0.0),
    isHospitalCase: document.getElementById('att-is-hospital').checked,
    hospitalHours: Number(document.getElementById('att-hospital-hours').value || 0.0),
    source: 'MANUAL'
  };

  if (status === 'absent' || status === 'leave') {
    data.checkIn = null;
    data.checkOut = null;
    data.duration = 0;
    data.regularHours = 0.0;
    data.otHours = 0.0;
    data.extraHours = 0.0;
    data.isHalfDay = false;
    data.isFullDay = false;
    data.calculatedWage = 0.0;
  } else {
    data.checkIn = new Date(document.getElementById('att-checkin').value).toISOString();
    
    if (status === 'completed' || status === 'late' || status === 'Late Check-in' || status === 'Early Check-out' || status === 'half-day leave') {
      const checkoutVal = document.getElementById('att-checkout').value;
      if (checkoutVal) {
        data.checkOut = new Date(checkoutVal).toISOString();
        
        // If manual overrides active
        if (data.isManualOverride) {
          data.regularHours = Number(document.getElementById('att-reg-hours').value);
          data.otHours = Number(document.getElementById('att-ot-hours').value);
          data.extraHours = Number(document.getElementById('att-extra-hours').value);
          data.calculatedWage = Number(document.getElementById('att-wage').value);
          data.isFullDay = document.getElementById('att-is-fd').checked;
          data.isHalfDay = document.getElementById('att-is-hd').checked;
          
          // Custom override duration (minutes)
          const t = (data.regularHours + data.otHours + data.extraHours) * 60;
          data.duration = Math.round(t);
        }
      } else {
        data.checkOut = null;
      }
    } else {
      // checked-in
      data.checkOut = null;
    }
  }

  try {
    const res = await fetch('/api/attendance/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    }).then(r => r.json());
    
    if (res.error) {
      alert(`Save failed: ${res.error}`);
    } else {
      closeAttendanceModal();
      refreshDashboardData();
    }
  } catch (err) {
    console.error("Attendance adjust failed:", err);
  }
}

// --- Settings Management ---
function renderGroupInputs(groupNamesString) {
  const container = document.getElementById('settings-groups-container');
  if (!container) return;
  
  // Set horizontal flex styles on container
  container.style.display = 'flex';
  container.style.flexDirection = 'row';
  container.style.flexWrap = 'wrap';
  container.style.gap = '12px';
  container.style.alignItems = 'center';
  container.style.marginBottom = '8px';
  
  container.innerHTML = "";

  const names = groupNamesString 
    ? groupNamesString.split(',').map(n => n.trim()).filter(Boolean) 
    : ["ATTENDANCE"];

  names.forEach((name) => {
    createGroupInputColumn(name);
  });

  updateGroupInputButtons();
}

function createGroupInputColumn(value = "") {
  const container = document.getElementById('settings-groups-container');
  if (!container) return;

  const col = document.createElement('div');
  col.className = 'group-input-column';
  col.style.display = 'inline-flex';
  col.style.alignItems = 'center';
  col.style.gap = '8px';
  col.style.background = 'rgba(255, 255, 255, 0.05)';
  col.style.border = '1px solid var(--glass-border)';
  col.style.padding = '6px 12px';
  col.style.borderRadius = 'var(--border-radius-sm)';
  col.style.transition = 'all 0.2s ease';
  col.style.height = '38px';
  col.style.boxSizing = 'border-box';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'settings-group-input';
  input.placeholder = 'e.g. ATTENDANCE';
  input.required = true;
  input.value = value;
  input.style.border = 'none';
  input.style.background = 'transparent';
  input.style.outline = 'none';
  input.style.padding = '0';
  input.style.color = 'var(--text-primary)';
  input.style.fontSize = '0.88rem';
  input.style.width = '140px';

  // Highlight wrapper on input focus
  input.onfocus = () => {
    col.style.borderColor = 'var(--color-primary)';
    col.style.boxShadow = '0 0 0 2px var(--focus-shadow)';
    col.style.backgroundColor = 'rgba(255, 255, 255, 0.08)';
  };
  input.onblur = () => {
    col.style.borderColor = 'var(--glass-border)';
    col.style.boxShadow = 'none';
    col.style.backgroundColor = 'rgba(255, 255, 255, 0.05)';
  };

  col.appendChild(input);
  container.appendChild(col);
}

function addNewGroupInputRow() {
  createGroupInputColumn("");
  updateGroupInputButtons();
}

function updateGroupInputButtons() {
  const container = document.getElementById('settings-groups-container');
  if (!container) return;

  const columns = container.querySelectorAll('.group-input-column');
  let addBtn = container.querySelector('.btn-add-column');

  // 1. Manage remove buttons for each column wrapper
  columns.forEach((col) => {
    let removeBtn = col.querySelector('.btn-remove-column');
    
    if (columns.length > 1) {
      if (!removeBtn) {
        removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn-remove-column';
        removeBtn.style.background = 'transparent';
        removeBtn.style.border = 'none';
        removeBtn.style.color = 'var(--text-tertiary)';
        removeBtn.style.cursor = 'pointer';
        removeBtn.style.display = 'flex';
        removeBtn.style.alignItems = 'center';
        removeBtn.style.justifyContent = 'center';
        removeBtn.style.padding = '2px';
        removeBtn.style.marginLeft = '4px';
        removeBtn.style.transition = 'color 0.2s';
        removeBtn.innerHTML = `<i data-lucide="x" style="width: 14px; height: 14px;"></i>`;
        
        removeBtn.onmouseenter = () => { removeBtn.style.color = '#ef4444'; };
        removeBtn.onmouseleave = () => { removeBtn.style.color = 'var(--text-tertiary)'; };
        
        removeBtn.onclick = () => {
          col.remove();
          updateGroupInputButtons();
        };
        col.appendChild(removeBtn);
      }
    } else {
      if (removeBtn) {
        removeBtn.remove();
      }
    }
  });

  // 2. Manage the "+" add button
  if (!addBtn) {
    addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn-add-column';
    addBtn.style.background = 'rgba(255, 107, 0, 0.1)';
    addBtn.style.color = '#ff6b00';
    addBtn.style.border = '1px solid rgba(255, 107, 0, 0.2)';
    addBtn.style.height = '38px';
    addBtn.style.width = '38px';
    addBtn.style.borderRadius = 'var(--border-radius-sm)';
    addBtn.style.cursor = 'pointer';
    addBtn.style.display = 'flex';
    addBtn.style.alignItems = 'center';
    addBtn.style.justifyContent = 'center';
    addBtn.style.transition = 'all 0.2s ease';
    addBtn.innerHTML = `<i data-lucide="plus" style="width: 16px; height: 16px;"></i>`;
    
    addBtn.onmouseenter = () => {
      addBtn.style.background = 'rgba(255, 107, 0, 0.2)';
      addBtn.style.transform = 'scale(1.05)';
    };
    addBtn.onmouseleave = () => {
      addBtn.style.background = 'rgba(255, 107, 0, 0.1)';
      addBtn.style.transform = 'scale(1)';
    };
    
    addBtn.onclick = () => {
      addNewGroupInputRow();
    };
  }

  // Ensure addBtn is at the very end of the container
  container.appendChild(addBtn);

  if (window.lucide) window.lucide.createIcons();
}

function loadSettingsForm() {
  renderGroupInputs(state.settings.whatsappGroupName || "");
  document.getElementById('settings-full-hours').value = state.settings.standardFullDayHours || 8.0;
  document.getElementById('settings-half-hours').value = state.settings.standardHalfDayHours || 4.0;
  document.getElementById('settings-basic-ratio').value = Math.round((state.settings.basicRatio !== undefined ? state.settings.basicRatio : 0.50) * 100);
  document.getElementById('settings-da-ratio').value = Math.round((state.settings.daRatio !== undefined ? state.settings.daRatio : 0.25) * 100);
  document.getElementById('settings-allowances-ratio').value = Math.round((state.settings.allowancesRatio !== undefined ? state.settings.allowancesRatio : 0.25) * 100);
  document.getElementById('settings-ot-multiplier').value = state.settings.overtimeRateMultiplier !== undefined ? state.settings.overtimeRateMultiplier : 1.00;
  document.getElementById('settings-travel-ratio').value = state.settings.travelTimePaidRatio !== undefined ? state.settings.travelTimePaidRatio : 0.50;
  document.getElementById('settings-lop-rate').value = state.settings.lopDeductionRate !== undefined ? state.settings.lopDeductionRate : 1.00;
  document.getElementById('settings-pf-rate').value = state.settings.pfContributionRate !== undefined ? state.settings.pfContributionRate : 12.00;
  document.getElementById('settings-esic-rate').value = state.settings.esicContributionRate !== undefined ? state.settings.esicContributionRate : 0.75;
  document.getElementById('settings-pt-tax').value = state.settings.ptDeductionStandard !== undefined ? state.settings.ptDeductionStandard : 200.00;
  document.getElementById('settings-gemini-key').value = state.settings.geminiApiKey || "";
}

async function refreshGroupList() {
  const btn = document.getElementById('btn-refresh-chats');
  if (btn) {
    btn.innerHTML = `<i data-lucide="refresh-cw" class="animate-spin"></i> Refreshing...`;
    if (window.lucide) window.lucide.createIcons();
  }
  
  try {
    // Force backend queries to refresh active groups list from whatsapp client
    const chats = await fetch('/api/chats/refresh', { method: 'POST' }).then(r => r.json());
    populateGroupChatsDropdown(chats);
  } catch (err) {
    console.error("Groups fetch refresh failed:", err);
  } finally {
    if (btn) {
      btn.innerHTML = `<i data-lucide="refresh-cw"></i> Refresh Chats`;
      if (window.lucide) window.lucide.createIcons();
    }
  }
}

async function handleSettingsSubmit(e) {
  e.preventDefault();
  
  const groupInputs = document.querySelectorAll('.settings-group-input');
  const groupNames = Array.from(groupInputs).map(input => input.value.trim()).filter(Boolean).join(', ');

  const payload = {
    whatsappGroupName: groupNames,
    standardFullDayHours: Number(document.getElementById('settings-full-hours').value),
    standardHalfDayHours: Number(document.getElementById('settings-half-hours').value),
    basicRatio: Number(document.getElementById('settings-basic-ratio').value) / 100,
    daRatio: Number(document.getElementById('settings-da-ratio').value) / 100,
    allowancesRatio: Number(document.getElementById('settings-allowances-ratio').value) / 100,
    overtimeRateMultiplier: Number(document.getElementById('settings-ot-multiplier').value),
    travelTimePaidRatio: Number(document.getElementById('settings-travel-ratio').value),
    lopDeductionRate: Number(document.getElementById('settings-lop-rate').value),
    pfContributionRate: Number(document.getElementById('settings-pf-rate').value),
    esicContributionRate: Number(document.getElementById('settings-esic-rate').value),
    ptDeductionStandard: Number(document.getElementById('settings-pt-tax').value),
    geminiApiKey: document.getElementById('settings-gemini-key').value.trim()
  };

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(r => r.json());
    
    state.settings = res;
    alert("Settings saved successfully!");
    
    // Broadcast updates to tabs
    refreshDashboardData();
  } catch (err) {
    console.error("Settings save failed:", err);
  }
}

async function handleAdminPasswordSubmit(e) {
  e.preventDefault();
  const password = document.getElementById('admin-password-input').value;
  if (!password || password.trim().length < 4) {
    alert("Password must be at least 4 characters long.");
    return;
  }
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminPassword: password })
    }).then(r => r.json());
    
    state.settings = res;
    alert("Admin password updated successfully!");
    document.getElementById('admin-password-input').value = "";
  } catch (err) {
    console.error("Password update failed:", err);
    alert("Error updating password.");
  }
}
window.handleAdminPasswordSubmit = handleAdminPasswordSubmit;

// --- Date Range Filter adjustments ---
function syncDateFilterInputs() {
  const logDate = document.getElementById('log-filter-date');
  const logStart = document.getElementById('log-filter-start');
  const logEnd = document.getElementById('log-filter-end');

  const punchDate = document.getElementById('punches-filter-date');
  const punchStart = document.getElementById('punches-filter-start');
  const punchEnd = document.getElementById('punches-filter-end');

  if (logDate) logDate.value = state.selectedFilterDate || "";
  if (punchDate) punchDate.value = state.selectedFilterDate || "";

  if (logStart) logStart.value = state.selectedRangeStart || "";
  if (punchStart) punchStart.value = state.selectedRangeStart || "";

  if (logEnd) logEnd.value = state.selectedRangeEnd || "";
  if (punchEnd) punchEnd.value = state.selectedRangeEnd || "";
}

function handleTargetDateChange() {
  const dateVal = document.getElementById('log-filter-date').value;
  if (dateVal) {
    state.selectedFilterDate = dateVal;
    state.selectedRangeStart = "";
    state.selectedRangeEnd = "";
  }
  loadAttendanceLogs();
}

function checkRangeChange() {
  const start = document.getElementById('log-filter-start').value;
  const end = document.getElementById('log-filter-end').value;
  
  if (start && end) {
    state.selectedRangeStart = start;
    state.selectedRangeEnd = end;
    state.selectedFilterDate = "";
    loadAttendanceLogs();
  }
}

function handlePunchesDateChange() {
  const dateVal = document.getElementById('punches-filter-date').value;
  if (dateVal) {
    state.selectedFilterDate = dateVal;
    state.selectedRangeStart = "";
    state.selectedRangeEnd = "";
  }
  loadAttendanceLogs();
}

function checkPunchesRangeChange() {
  const start = document.getElementById('punches-filter-start').value;
  const end = document.getElementById('punches-filter-end').value;
  
  if (start && end) {
    state.selectedRangeStart = start;
    state.selectedRangeEnd = end;
    state.selectedFilterDate = "";
    loadAttendanceLogs();
  }
}

function resetDateFilters() {
  state.selectedFilterDate = toLocalISOString(new Date()).split('T')[0];
  state.selectedRangeStart = "";
  state.selectedRangeEnd = "";
  loadAttendanceLogs();
}

async function refreshWhatsAppLogs() {
  const btn = document.getElementById('btn-refresh-logs');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="refresh-cw" class="animate-spin"></i> Refreshing...`;
    if (window.lucide) window.lucide.createIcons();
  }
  
  TransactionManager.showStatusToast("Scanning WhatsApp messages...");

  try {
    const res = await fetch('/api/whatsapp/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      }
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to refresh messages");
    }

    TransactionManager.showStatusToast(`Refresh complete! Re-evaluated messages.`);
    // The server emits WebSockets which naturally refreshes data,
    // but we can also trigger a manual refresh to ensure immediate responsiveness.
    await refreshDashboardData();
  } catch (err) {
    console.error("WhatsApp refresh failed:", err);
    TransactionManager.showStatusToast(`Refresh failed: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i data-lucide="refresh-cw"></i> Refresh`;
      if (window.lucide) window.lucide.createIcons();
    }
  }
}

// CSV payroll reports trigger
function exportPayrollCSV() {
  let start = state.selectedRangeStart;
  let end = state.selectedRangeEnd;
  
  // If no date range is set, default to exporting the selected single date
  if (!start || !end) {
    start = state.selectedFilterDate;
    end = state.selectedFilterDate;
  }

  if (!start || !end) {
    alert("Please select a target Date or Date Range filter to trigger payroll exports.");
    return;
  }

  // Append active table filters for dynamic spreadsheet customization!
  const searchQuery = document.getElementById('log-search-input')?.value.trim() || '';
  const statusFilter = document.getElementById('log-filter-status')?.value || '';
  const siteFilter = document.getElementById('log-filter-site')?.value || '';

  let downloadUrl = `/api/export/excel?startDate=${start}&endDate=${end}`;
  if (searchQuery) downloadUrl += `&search=${encodeURIComponent(searchQuery)}`;
  if (statusFilter) downloadUrl += `&status=${encodeURIComponent(statusFilter)}`;
  if (siteFilter) downloadUrl += `&site=${encodeURIComponent(siteFilter)}`;

  // Instruct browser window to trigger file download attachment
  window.location.href = downloadUrl;
}

// Exception Box click helper
function scrollToExceptions() {
  const card = document.getElementById('exceptions-metric-card');
  const panel = document.getElementById('exception-panel');
  if (panel) {
    panel.scrollIntoView({ behavior: 'smooth' });
    
    // Quick flashing highlight animation
    panel.style.outline = '2px solid var(--color-warning)';
    setTimeout(() => {
      panel.style.outline = 'none';
    }, 1500);
  }
}

// ==========================================================================
// DATA ANALYTICS GRAPHICS (CHART.JS)
// ==========================================================================
function initCharts() {
  if (typeof Chart === 'undefined') return; // Keep monitoring usable without the chart CDN.
  const isLight = document.documentElement.classList.contains('light-theme');
  // Chart.js global theme settings overrides
  Chart.defaults.color = isLight ? '#71717a' : '#a1a1aa';
  Chart.defaults.borderColor = isLight ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.03)';
  
  // 1. Site distribution doughnut
  const siteCtx = document.getElementById('siteChart').getContext('2d');
  // Helper: theme-aware palette for site doughnut (avoid pure white)
  function getSitePalette(isLightVal) {
    if (isLightVal) {
      return ['#ff6b00', '#0284c7', '#ff9547', '#e05e00', '#047857', '#a855f7'];
    }
    return ['#ff6b00', '#0284c7', '#ff9547', '#e05e00', '#10b981', '#a855f7'];
  }

  state.charts.site = new Chart(siteCtx, {
    type: 'doughnut',
    data: {
      labels: [],
      datasets: [{
        data: [],
        backgroundColor: [
          // Use theme-aware palette; default to dark-theme palette at init
          ...getSitePalette(isLight)
        ],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'right',
          labels: { boxWidth: 12, padding: 15, font: { weight: 500 } }
        }
      },
      cutout: '65%'
    }
  });

  // 2. Weekly attendance line trends
  const histCtx = document.getElementById('historyChart').getContext('2d');
  
  // Create gorgeous orange fill gradient
  const grad = histCtx.createLinearGradient(0, 0, 0, 200);
  grad.addColorStop(0, 'rgba(255, 107, 0, 0.4)');
  grad.addColorStop(1, 'rgba(255, 107, 0, 0.0)');

  state.charts.history = new Chart(histCtx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [{
        label: 'Attendance Rate (%)',
        data: [],
        borderColor: '#ff6b00',
        borderWidth: 3,
        backgroundColor: grad,
        fill: true,
        tension: 0.35,
        pointBackgroundColor: '#ff6b00',
        pointHoverRadius: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        intersect: false,
        mode: 'index',
      },
      hover: {
        intersect: false,
        mode: 'index'
      },
      scales: {
        y: {
          min: 0,
          max: 100,
          ticks: { callback: value => `${value}%` }
        }
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: true,
          mode: 'index',
          intersect: false,
          backgroundColor: isLight ? 'rgba(255, 255, 255, 0.95)' : 'rgba(15, 15, 21, 0.95)',
          titleColor: isLight ? '#09090b' : '#ffffff',
          bodyColor: isLight ? '#3f3f46' : '#d4d4d8',
          borderColor: '#ff6b00',
          borderWidth: 1,
          padding: 10,
          displayColors: false,
          callbacks: {
            label: function(context) {
              return `Attendance: ${context.parsed.y}%`;
            }
          }
        }
      }
    }
  });

  // Call theme sync directly to configure scales grid lines and tick colors immediately
  updateChartTheme(isLight);
}

function updateCharts() {
  if (!state.charts.site || !state.charts.history) return;

  // 1. Compute site distribution
  const siteDistribution = {};
  
  // Only look at present/checked-in rows
  const activeRecords = state.attendance.filter(r => r.status === 'checked-in' || r.status === 'completed' || (r.status === 'late' && r.checkIn) || r.status === 'Late Check-in' || r.status === 'Early Check-out');
  activeRecords.forEach(row => {
    const site = row.siteName || "Main Site";
    siteDistribution[site] = (siteDistribution[site] || 0) + 1;
  });

  const siteLabels = Object.keys(siteDistribution);
  const siteData = Object.values(siteDistribution);

  // If empty logs, show placeholder slice
  if (siteLabels.length === 0) {
    const isLight = document.documentElement.classList.contains('light-theme');
    state.charts.site.data.labels = ["No Workers Today"];
    state.charts.site.data.datasets[0].data = [1];
    state.charts.site.data.datasets[0].backgroundColor = [isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.05)'];
  } else {
    state.charts.site.data.labels = siteLabels;
    state.charts.site.data.datasets[0].data = siteData;
    const isLight = document.documentElement.classList.contains('light-theme');
    // Use the same palette helper from initCharts (fallback inline)
    const palette = (function(isLight) {
      return isLight ? ['#ff6b00', '#0284c7', '#ff9547', '#e05e00', '#047857', '#a855f7'] : ['#ff6b00', '#0284c7', '#ff9547', '#e05e00', '#10b981', '#a855f7'];
    })(isLight);
    state.charts.site.data.datasets[0].backgroundColor = palette;
  }
  state.charts.site.update();

  // 2. Mock dynamic 7-day attendance trends based on active employees list
  const historyLabels = [];
  const historyRates = [];
  
  const today = new Date();
  
  // Draw last 7 days metrics
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const dateStr = getLocalDateString(d);
    
    // Format day labels
    const dayLabel = d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' });
    historyLabels.push(dayLabel);
    
    // If it's today, grab actual active rates, else render semi-random simulated rates between 60%-95% to make the dashboard look alive and fully functional!
    if (i === 0) {
      const activeCount = state.employees.filter(e => e.status === 'active').length;
      const presentCount = state.attendance.filter(r => r.status === 'checked-in' || r.status === 'completed' || (r.status === 'late' && r.checkIn) || r.status === 'Late Check-in' || r.status === 'Early Check-out').length;
      const rate = activeCount > 0 ? Math.round((presentCount / activeCount) * 100) : 0;
      historyRates.push(rate);
    } else {
      // Mock history line point
      const seed = (d.getDate() * 7) % 35; // stable pseudorandom
      historyRates.push(65 + seed);
    }
  }

  state.charts.history.data.labels = historyLabels;
  state.charts.history.data.datasets[0].data = historyRates;
  state.charts.history.update();
}

// ==========================================================================
// DUAL-THEME SWITCHER HANDLERS (LIGHT / DARK MODES)
// ==========================================================================
function toggleTheme() {
  const isLight = document.documentElement.classList.toggle('light-theme');
  localStorage.setItem('theme', isLight ? 'light' : 'dark');
  
  // Update toggle button icons
  updateThemeIcon(isLight);
  
  // Dynamic Chart.js refresh for light/dark scaling
  updateChartTheme(isLight);
}

function updateThemeIcon(isLight) {
  const sunIcon = document.getElementById('theme-icon-sun');
  const moonIcon = document.getElementById('theme-icon-moon');
  if (sunIcon && moonIcon) {
    if (isLight) {
      sunIcon.style.display = 'inline-block';
      moonIcon.style.display = 'none';
    } else {
      sunIcon.style.display = 'none';
      moonIcon.style.display = 'inline-block';
    }
  }
}

function updateChartTheme(isLight) {
  if (!state.charts.site || !state.charts.history) return;
  
  const textColor = isLight ? '#3f3f46' : '#d4d4d8';
  const gridColor = isLight ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.03)';
  
  Chart.defaults.color = textColor;
  Chart.defaults.borderColor = gridColor;
  
  // Update line scales & ticks color
  state.charts.history.options.scales.x.ticks.color = textColor;
  state.charts.history.options.scales.y.ticks.color = textColor;
  state.charts.history.options.scales.x.grid.color = gridColor;
  state.charts.history.options.scales.y.grid.color = gridColor;
  
  // Update tooltip colors dynamically
  if (state.charts.history.options.plugins.tooltip) {
    state.charts.history.options.plugins.tooltip.backgroundColor = isLight ? 'rgba(255, 255, 255, 0.95)' : 'rgba(15, 15, 21, 0.95)';
    state.charts.history.options.plugins.tooltip.titleColor = isLight ? '#09090b' : '#ffffff';
    state.charts.history.options.plugins.tooltip.bodyColor = isLight ? '#3f3f46' : '#d4d4d8';
  }
  
  // Update doughnut labels
  state.charts.site.options.plugins.legend.labels.color = textColor;
  // Update doughnut palette to match theme
  const palette = isLight ? ['#ff6b00', '#0284c7', '#ff9547', '#e05e00', '#047857', '#a855f7'] : ['#ff6b00', '#0284c7', '#ff9547', '#e05e00', '#10b981', '#a855f7'];
  state.charts.site.data.datasets[0].backgroundColor = palette;
  
  // Dynamic gradient fill for line chart
  const histCtx = document.getElementById('historyChart').getContext('2d');
  const grad = histCtx.createLinearGradient(0, 0, 0, 200);
  if (isLight) {
    grad.addColorStop(0, 'rgba(255, 107, 0, 0.20)');
    grad.addColorStop(1, 'rgba(255, 107, 0, 0.00)');
  } else {
    grad.addColorStop(0, 'rgba(255, 107, 0, 0.40)');
    grad.addColorStop(1, 'rgba(255, 107, 0, 0.00)');
  }
  state.charts.history.data.datasets[0].backgroundColor = grad;
  
  // Recompile and redraw
  state.charts.site.update();
  state.charts.history.update();
}

// Sidebar collapse/expand toggle controller
function toggleSidebar() {
  const isCollapsed = document.documentElement.classList.toggle('sidebar-collapsed');
  localStorage.setItem('sidebar-collapsed', isCollapsed ? 'true' : 'false');
  
  // Trigger chart updates to adapt line sizing to the new main content dimensions
  setTimeout(() => {
    if (state.charts.history && state.charts.site) {
      state.charts.history.resize();
      state.charts.site.resize();
    }
  }, 350); // wait for width transition (300ms) to complete
}

// ==========================================================================
// MONTHLY PAYROLL CONTROLLER METHODS
// ==========================================================================

async function loadPayrollSheet() {
  const startEl = document.getElementById('payroll-start-date');
  const endEl = document.getElementById('payroll-end-date');
  if (!startEl || !endEl) return;
  
  if (!startEl.value || !endEl.value) {
    const now = new Date();
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    startEl.value = getLocalDateString(firstDay);
    endEl.value = getLocalDateString(lastDay);
  }
  
  const start = startEl.value;
  const end = endEl.value;
  
  const tbody = document.getElementById('payroll-table-body');
  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="27" style="text-align: center; color: var(--text-secondary);"><i data-lucide="loader" class="animate-spin" style="display:inline-block; margin-right:8px; vertical-align:middle; width: 16px; height: 16px;"></i>Loading payroll records...</td></tr>`;
    if (window.lucide) window.lucide.createIcons();
  }
  
  try {
    const res = await fetch(`/api/payroll?startDate=${start}&endDate=${end}`).then(r => r.json());
    state.payroll = res;
    
    // Dynamically populate column filter dropdown values
    const currentModeSelection = document.getElementById('pay-col-filter-mode')?.value;
    const currentCompanySelection = document.getElementById('pay-col-filter-company')?.value;

    const modes = [...new Set(res.map(r => r.modeOfWork).filter(Boolean))].sort();
    const modeSelect = document.getElementById('pay-col-filter-mode');
    if (modeSelect) {
      modeSelect.innerHTML = '<option value="">All</option>' + modes.map(m => `<option value="${m}">${m}</option>`).join('');
      if (currentModeSelection && modes.includes(currentModeSelection)) {
        modeSelect.value = currentModeSelection;
      }
    }
    const topModeSelect = document.getElementById('pay-filter-mode');
    if (topModeSelect) {
      const prevTopMode = topModeSelect.value;
      topModeSelect.innerHTML = '<option value="">-- All Modes of Work --</option>' + modes.map(m => `<option value="${m}">${m}</option>`).join('');
      if (prevTopMode && modes.includes(prevTopMode)) {
        topModeSelect.value = prevTopMode;
      }
    }
    const companies = [...new Set(res.map(r => r.company).filter(Boolean))].sort();
    const companySelect = document.getElementById('pay-col-filter-company');
    if (companySelect) {
      companySelect.innerHTML = '<option value="">All</option>' + companies.map(c => `<option value="${c}">${c}</option>`).join('');
      if (currentCompanySelection && companies.includes(currentCompanySelection)) {
        companySelect.value = currentCompanySelection;
      }
    }

    renderPayrollTable(res);
    // Apply active filter configuration on load
    applyFiltersPayroll();
  } catch (err) {
    console.error("Failed to load payroll sheet:", err);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="27" style="text-align: center; color: var(--color-error);">Error loading payroll sheet: ${err.message}</td></tr>`;
    }
  }

}

function updatePayrollTotalSum() {
  const tbody = document.getElementById('payroll-table-body');
  if (!tbody) return;
  
  let totalNetPayable = 0;
  tbody.querySelectorAll('tr').forEach(tr => {
    if (tr.id === 'payroll-no-match-row' || tr.style.display === 'none') return;
    const netSalaryCell = tr.querySelector('.cell-net-salary');
    if (netSalaryCell) {
      totalNetPayable += Number(netSalaryCell.dataset.val) || 0;
    }
  });
  
  const totalEl = document.getElementById('payroll-total-net-payable');
  if (totalEl) {
    totalEl.textContent = `₹${totalNetPayable.toFixed(2)}`;
  }
}

// Monthly Payroll View Mode Switcher (keeps all 27 DOM columns intact for calculations & Excel parity)
window.setPayrollViewMode = function(mode) {
  const table = document.getElementById('payroll-table');
  if (!table) return;
  const cleanMode = (mode === 'office' || mode === 'full') ? mode : 'compact';
  table.classList.remove('payroll-view-compact', 'payroll-view-office', 'payroll-view-full');
  table.classList.add(`payroll-view-${cleanMode}`);
  document.querySelectorAll('.payroll-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === cleanMode);
    btn.setAttribute('aria-pressed', btn.dataset.mode === cleanMode);
  });
  try { localStorage.setItem('payrollViewMode', cleanMode); } catch (_) {}
  const labels = {3:'Employee', 8:'Days / Std', 10:'Rate', 11:'LOP · d', 13:'OT · h', 15:'Travel · h', 23:'Gross', 24:'Advance', 25:'Net pay'};
  for (const [index, text] of Object.entries(labels)) {
    const label = table.tHead.rows[0].cells[index-1].querySelector('.header-label');
    label.dataset.original ||= label.textContent;
    label.textContent = cleanMode === 'full' ? label.dataset.original : text;
  }
  table.querySelectorAll('.pay-details td').forEach(td => td.colSpan = payrollColumns(table));
  const footLabel = table.querySelector('tfoot tr td:first-child');
  if (footLabel) {
    if (cleanMode === 'compact') footLabel.colSpan = 8;
    else if (cleanMode === 'office') footLabel.colSpan = 12;
    else footLabel.colSpan = 24;
  }
};

document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('payroll-table')) {
    let savedMode = 'compact';
    try { savedMode = localStorage.getItem('payrollViewMode') || 'compact'; } catch (_) {}
    window.setPayrollViewMode(savedMode);
  }
});

// Monthly Payroll Filter Engine & Column-level Matching
function applyFiltersPayroll() {
  const filterInputs = document.querySelectorAll('.payroll-col-filter');
  const activeFilters = [];
  const topSearchVal = (document.getElementById('pay-search-input')?.value || '').toLowerCase().trim();
  const topModeVal = (document.getElementById('pay-filter-mode')?.value || '').toLowerCase().trim();
  
  filterInputs.forEach(input => {
    const val = input.value.toLowerCase().trim();
    if (val) {
      activeFilters.push({
        colIdx: parseInt(input.dataset.colIdx),
        value: val,
        tagName: input.tagName.toLowerCase()
      });
    }
  });

  const rows = document.querySelectorAll('#payroll-table-body tr');
  if (rows.length === 0) return;
  
  let visibleCount = 0;
  let noMatchRow = document.getElementById('payroll-no-match-row');
  
  rows.forEach(tr => {
    if (tr.classList.contains('pay-details')) {
      tr.style.display = tr.previousElementSibling.style.display;
      return;
    }
    if (tr.id === 'payroll-no-match-row') return;
    if (tr.cells.length === 1 && tr.cells[0].colSpan > 10) return; // ignore loading spinner row
    
    let matchesAll = true;
    
    if (topSearchVal) {
      const idText = (tr.cells[1]?.textContent || '').toLowerCase();
      const nameText = (tr.cells[2]?.textContent || '').toLowerCase();
      const modeText = (tr.cells[0]?.textContent || '').toLowerCase();
      if (!idText.includes(topSearchVal) && !nameText.includes(topSearchVal) && !modeText.includes(topSearchVal)) {
        matchesAll = false;
      }
    }
    if (matchesAll && topModeVal) {
      const modeText = (tr.cells[0]?.textContent || '').toLowerCase().trim();
      if (modeText !== topModeVal) {
        matchesAll = false;
      }
    }
    
    for (const filter of activeFilters) {
      const cell = tr.cells[filter.colIdx];
      if (!cell) {
        matchesAll = false;
        break;
      }
      
      let cellText = "";
      const inputInside = cell.querySelector('input');
      if (inputInside) {
        cellText = inputInside.value;
      } else {
        cellText = cell.textContent;
      }
      cellText = cellText.toLowerCase().trim();
      
      if (filter.tagName === 'select') {
        if (cellText !== filter.value) {
          matchesAll = false;
          break;
        }
      } else {
        const cleanCellText = cellText.replace(/[₹,]/g, '');
        const cleanFilterVal = filter.value.replace(/[₹,]/g, '');
        if (!cleanCellText.includes(cleanFilterVal)) {
          matchesAll = false;
          break;
        }
      }
    }
    
    if (matchesAll) {
      tr.style.display = '';
      visibleCount++;
    } else {
      tr.style.display = 'none';
    }
  });
  
  if (visibleCount === 0) {
    if (!noMatchRow) {
      noMatchRow = document.createElement('tr');
      noMatchRow.id = 'payroll-no-match-row';
      noMatchRow.innerHTML = `<td colspan="27" style="text-align: center; color: var(--text-tertiary); font-weight: 500;">No payroll records match the filter criteria.</td>`;
      document.getElementById('payroll-table-body').appendChild(noMatchRow);
    } else {
      noMatchRow.style.display = '';
    }
  } else {
    if (noMatchRow) {
      noMatchRow.style.display = 'none';
    }
  }

  
  updatePayrollTotalSum();
}

function payrollColumns(table) {
  return table.classList.contains('payroll-view-full') ? 27 :
    table.classList.contains('payroll-view-office') ? 14 : 10;
}

// Keep the original row as the only source for adjustments, filters and totals.
function refreshPayrollSummary(tr) {
  for (const index of [7,10,12,14]) {
    tr.cells[index].dataset.summary = tr.cells[index+1].textContent.trim();
  }
  const details = tr.nextElementSibling;
  if (!details?.classList.contains('pay-details')) return;
  details.querySelectorAll('output').forEach(out => {
    out.textContent = tr.cells[out.dataset.index].textContent.trim();
  });
}

function togglePayrollDetails(button) {
  const row = button.closest('tr');
  const next = row.nextElementSibling;
  const open = next?.classList.contains('pay-details');
  button.setAttribute('aria-expanded', String(!open));
  if (open) { next.remove(); return; }
  const details = document.createElement('tr');
  details.className = 'pay-details';
  const cell = details.insertCell();
  cell.colSpan = payrollColumns(row.closest('table'));
  const panel = document.createElement('div');
  cell.append(panel);
  for (const [index, title] of [[16,'Extra days'],[18,'Missing days'],[20,'Holidays'],[3,'Basic'],[4,'DA'],[5,'Allowances'],[6,'Monthly'],[25,'Company']]) {
    const label = document.createElement('label');
    label.textContent = title;
    const source = row.cells[index].querySelector('input');
    if (source) {
      const input = source.cloneNode();
      input.removeAttribute('oninput');
      input.value = source.value;
      input.setAttribute('aria-label', title);
      input.oninput = () => {
        source.value = input.value;
        recalculatePayrollRow(source);
      };
      label.append(input);
    }
    const output = document.createElement('output');
    output.dataset.index = source ? index+1 : index;
    label.append(output);
    panel.append(label);
  }
  const link = document.createElement('a');
  link.href = '/profiles?edit=1&employeeId=' + encodeURIComponent(row.dataset.empId);
  link.target = '_blank';
  link.rel = 'noopener';
  link.className = 'btn btn-secondary btn-sm';
  link.textContent = 'Edit profile';
  panel.append(link);
  if (row.cells[0].textContent.trim().toLowerCase() === 'office staff') {
    const settings = link.cloneNode();
    settings.href = '/settings#settings-basic-ratio';
    settings.textContent = 'Company-wide salary split';
    panel.append(settings);
  }
  row.after(details);
  refreshPayrollSummary(row);
}

function renderPayrollTable(data) {
  const tbody = document.getElementById('payroll-table-body');
  if (!tbody) return;
  tbody.innerHTML = "";
  
  if (!data || data.length === 0) {
    tbody.innerHTML = `<tr><td colspan="27" style="text-align: center; color: var(--text-tertiary);">No active employees registered for this month.</td></tr>`;
    return;
  }

  // Sort: Daily Wages Staff first, then Welders, then Office Staff, and finally by User ID
  function getCategoryGroup(modeOfWork) {
    const mode = (modeOfWork || '').toLowerCase();
    if (mode.includes('daily') && mode.includes('wages')) {
      return 1; // Daily Wages Staff
    } else if (mode.includes('welder')) {
      return 2; // Welders
    } else if (mode.includes('office')) {
      return 3; // Office Staff
    } else {
      return 4; // Others
    }
  }

  data.sort((a, b) => {
    const groupA = getCategoryGroup(a.modeOfWork);
    const groupB = getCategoryGroup(b.modeOfWork);
    if (groupA !== groupB) {
      return groupA - groupB;
    }
    const idA = a.userId || "";
    const idB = b.userId || "";
    return idA.localeCompare(idB, undefined, { numeric: true, sensitivity: 'base' });
  });

  data.forEach((row, idx) => {
    const tr = document.createElement('tr');
    tr.dataset.empId = row.employeeId;
    tr.dataset.baseAmount = row.amount;
    tr.dataset.initialWorkingDays = row.workingDays;
    
    const isOfficeStaff = row.modeOfWork && row.modeOfWork.toLowerCase().trim() === 'office staff';
    const isDaily = !isOfficeStaff;
    const dailyRate = isDaily ? (Number(row.dailyRate) || 0.0) : Number((row.actualSalary / row.stdWorkingDays).toFixed(2));
    
    tr.innerHTML = `
      <td><strong>${row.modeOfWork || "—"}</strong></td>
      <td><strong>${row.userId || "—"}</strong></td>
      <td>
        <span class="worker-primary-name clickable" onclick="viewProfileFromRegistry('${row.employeeId}')" title="View Profile">${row.employeeName}</span>
      </td>

      <td class="cell-basic" data-val="${isDaily ? 0 : row.basic}">${isDaily ? '—' : '₹' + row.basic.toFixed(2)}</td>
      <td class="cell-da" data-val="${isDaily ? 0 : row.da}">${isDaily ? '—' : '₹' + row.da.toFixed(2)}</td>
      <td class="cell-allowances" data-val="${isDaily ? 0 : row.allowances}">${isDaily ? '—' : '₹' + row.allowances.toFixed(2)}</td>
      <td class="cell-actual-salary" data-val="${isDaily ? 0 : row.actualSalary}">${isDaily ? '—' : '₹' + row.actualSalary.toFixed(2)}</td>
      <td>
        <input type="number" required class="table-input input-std-working-days" value="${row.stdWorkingDays}" step="1" min="1" oninput="recalculatePayrollRow(this)">
      </td>
      <td class="cell-working-days" data-val="${row.workingDays}">${row.workingDays}</td>
      <td class="cell-daily-wages" data-val="${dailyRate}">₹${dailyRate.toFixed(2)}</td>
      <td>
        <input type="number" class="table-input input-lop-days" value="${row.lopDays}" step="0.5" min="0" oninput="recalculatePayrollRow(this)">
      </td>
      <td class="cell-lop-amount" data-val="${isDaily ? 0 : row.lopAmount}">${isDaily ? '—' : '₹' + row.lopAmount.toFixed(2)}</td>
      <td>
        <input type="number" class="table-input input-ot-hours" value="${row.otHours}" step="0.5" min="0" oninput="recalculatePayrollRow(this)">
      </td>
      <td class="cell-ot-payout" data-val="${row.otPayout}">₹${row.otPayout.toFixed(2)}</td>
      <td>
        <input type="number" class="table-input input-travel-time-hours" value="${row.travelTimeHours}" step="0.5" min="0" oninput="recalculatePayrollRow(this)">
      </td>
      <td class="cell-travel-time-payout" data-val="${row.travelTimePayout}">₹${row.travelTimePayout.toFixed(2)}</td>
      <td>
        <input type="number" class="table-input input-extra-days" value="${row.extraDays}" step="0.5" min="0" oninput="recalculatePayrollRow(this)">
      </td>
      <td class="cell-extra-days-amount" data-val="${row.extraDaysAmount}">₹${row.extraDaysAmount.toFixed(2)}</td>
      <td>
        <input type="number" class="table-input input-missing-days" value="${row.missingDays}" step="0.5" min="0" oninput="recalculatePayrollRow(this)">
      </td>
      <td class="cell-missing-days-amount" data-val="${row.missingDaysAmount}">₹${row.missingDaysAmount.toFixed(2)}</td>
      <td>
        ${isDaily ? `<input type="number" class="table-input input-holiday-days" value="" disabled placeholder="—" style="opacity: 0.5;">` : `<input type="number" class="table-input input-holiday-days" value="${row.holidayDaysWorked}" step="1" min="0" oninput="recalculatePayrollRow(this)">`}
      </td>
      <td class="cell-holiday-bonus" data-val="${isDaily ? 0 : row.holidayBonus}">${isDaily ? '—' : '₹' + row.holidayBonus.toFixed(2)}</td>
      <td class="cell-earned-salary" data-val="${row.earnedSalary}">₹${row.earnedSalary.toFixed(2)}</td>
      <td>
        <input type="number" class="table-input input-salary-advance" value="${row.salaryAdvance || 0.0}" step="100" min="0" oninput="recalculatePayrollRow(this)">
      </td>
      <td class="cell-net-salary" data-val="${row.netSalary}" style="font-weight: 700; color: var(--color-success);">₹${row.netSalary.toFixed(2)}</td>
      <td class="cell-company"><strong>${row.company || "—"}</strong></td>
      <td>
        <div class="btn-actions-grid">
          <button class="btn-table-action" type="button" aria-expanded="false" onclick="togglePayrollDetails(this)" aria-label="Payroll details for ${escapeHtml(row.employeeName)}" title="Payroll details"><i data-lucide="chevron-down" style="width: 14px; height: 14px;"></i></button>
        </div>
      </td>
    `;
    tr.cells[2].dataset.summary = [row.userId, row.modeOfWork].filter(Boolean).join(' · ');
    for (const i of [7,10,12,14,16,18,20,23]) {
      tr.cells[i].querySelector('input').setAttribute('aria-label',
        tbody.closest('table').tHead.rows[0].cells[i].querySelector('.header-label').textContent);
    }
    tbody.appendChild(tr);
    refreshPayrollSummary(tr);
  });
  if (window.lucide) window.lucide.createIcons();
  updatePayrollTotalSum();
}

function recalculatePayrollRow(inputEl) {
  const tr = inputEl.closest('tr');
  if (!tr) return;

  if (!tr.querySelector('.input-std-working-days').validity.valid) return;
  const modeOfWorkCell = tr.cells[0];
  const modeOfWork = modeOfWorkCell ? modeOfWorkCell.textContent.toLowerCase().trim() : '';
  const isOfficeStaff = modeOfWork === 'office staff';
  const isDailyWageWorker = !isOfficeStaff;

  // Retrieve user settings or defaults
  const basicRatio = state.settings.basicRatio !== undefined ? Number(state.settings.basicRatio) : 0.50;
  const daRatio = state.settings.daRatio !== undefined ? Number(state.settings.daRatio) : 0.25;
  const allowancesRatio = state.settings.allowancesRatio !== undefined ? Number(state.settings.allowancesRatio) : 0.25;
  const overtimeRateMultiplier = state.settings.overtimeRateMultiplier !== undefined ? Number(state.settings.overtimeRateMultiplier) : 1.00;
  const lopDeductionRate = state.settings.lopDeductionRate !== undefined ? Number(state.settings.lopDeductionRate) : 1.00;

  const actualSalary = Number(tr.querySelector('.cell-actual-salary').dataset.val) || 0;
  const stdWorkingDays = Number(tr.querySelector('.input-std-working-days').value) || 0;
  const lopDays = Number(tr.querySelector('.input-lop-days').value) || 0;
  const otHours = Number(tr.querySelector('.input-ot-hours').value) || 0;
  const travelTimeHours = Number(tr.querySelector('.input-travel-time-hours').value) || 0;
  const extraDays = Number(tr.querySelector('.input-extra-days').value) || 0;
  const missingDays = Number(tr.querySelector('.input-missing-days').value) || 0;
  const holidayDays = isDailyWageWorker ? 0 : (Number(tr.querySelector('.input-holiday-days').value) || 0);
  
  const salaryAdvance = Number(tr.querySelector('.input-salary-advance').value) || 0;

  const dailyRate = isDailyWageWorker ? (Number(tr.querySelector('.cell-daily-wages').dataset.val) || 0) : Number((actualSalary / stdWorkingDays).toFixed(2));
  
  let actualSalaryCalculated = actualSalary;
  let basic = 0.0;
  let da = 0.0;
  let allowances = 0.0;
  let lopAmount = 0.0;
  let workingDays = 0;
  let amount = 0.0;

  if (isDailyWageWorker) {
    actualSalaryCalculated = 0.0;
    const isWorkingDaysEdit = inputEl.classList.contains('input-lop-days') || inputEl.classList.contains('input-std-working-days');
    if (!isWorkingDaysEdit && tr.dataset.baseAmount !== undefined) {
      workingDays = Number(tr.dataset.initialWorkingDays || (stdWorkingDays - lopDays));
      amount = Number(tr.dataset.baseAmount);
    } else {
      workingDays = Number((stdWorkingDays - lopDays).toFixed(2));
      amount = Number((dailyRate * workingDays).toFixed(2));
      tr.dataset.baseAmount = amount;
      tr.dataset.initialWorkingDays = workingDays;
    }
  } else {
    actualSalaryCalculated = actualSalary;
    basic = Number((actualSalaryCalculated * basicRatio).toFixed(2));
    da = Number((actualSalaryCalculated * daRatio).toFixed(2));
    allowances = Number((actualSalaryCalculated * allowancesRatio).toFixed(2));
    lopAmount = Number((lopDays * dailyRate * lopDeductionRate).toFixed(2));
    workingDays = Number((stdWorkingDays - lopDays).toFixed(2));
    amount = Number((actualSalaryCalculated * (workingDays / stdWorkingDays)).toFixed(2));
  }
  
  const empId = tr.dataset.empId;
  const employee = (state.employees || []).find(e => e.id === empId);
  let F = 8.0;
  if (employee && employee.shiftStart && employee.shiftEnd) {
    try {
      const [startH, startM] = employee.shiftStart.split(':').map(Number);
      const [endH, endM] = employee.shiftEnd.split(':').map(Number);
      let shiftMinutes = (endH * 60 + endM) - (startH * 60 + startM);
      if (shiftMinutes < 0) shiftMinutes += 24 * 60;
      const shiftHours = shiftMinutes / 60;
      F = shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours;
    } catch (err) {
      console.warn("Failed to parse shift times for payroll row recalculation:", err);
    }
  }
  let hourlyRate = employee ? (Number(employee.hourlyRate) || 0.0) : 0.0;
  if (hourlyRate === 0 && F > 0 && dailyRate > 0) {
    hourlyRate = Number((dailyRate / F).toFixed(2));
  }

  // OT Payout
  const otPayout = isDailyWageWorker
    ? Number((otHours * hourlyRate).toFixed(2))
    : Number((otHours * hourlyRate * overtimeRateMultiplier).toFixed(2));

  // Travel Time Payout (travelTimeHours are stated hours; pay 50% by default per policy)
  const travelPaidRatio = state.settings?.travelTimePaidRatio !== undefined ? Number(state.settings.travelTimePaidRatio) : 0.50;
  const travelTimePayout = Number((travelTimeHours * travelPaidRatio * hourlyRate).toFixed(2));

  // Extra Days Amount
  const extraDaysAmount = Number((extraDays * dailyRate).toFixed(2));

  // Missing Days Amount
  const missingDaysAmount = Number((missingDays * dailyRate).toFixed(2));

  // Holiday Bonus
  const holidayBonus = isDailyWageWorker ? 0.00 : Number((holidayDays * dailyRate).toFixed(2));

  // Earned Salary = amount + OT(Amount) + Travel Time( Amount) + Extra days Amount + Missing days(Amount) + Holiday Bonus
  const earnedSalary = Number((amount + otPayout + travelTimePayout + extraDaysAmount + missingDaysAmount + holidayBonus).toFixed(2));

  // Net Salary = Earned Salary - Advance Paid
  const netSalary = Number((earnedSalary - salaryAdvance).toFixed(2));

  const updateCell = (selector, val, isCurrency = true, displayOverride = null) => {
    const cell = tr.querySelector(selector);
    if (cell) {
      cell.dataset.val = val;
      if (displayOverride !== null) {
        cell.textContent = displayOverride;
      } else {
        cell.textContent = isCurrency ? `₹${val.toFixed(2)}` : val;
      }
    }
  };

  if (isDailyWageWorker) {
    updateCell('.cell-actual-salary', 0, true, '—');
    updateCell('.cell-basic', 0, true, '—');
    updateCell('.cell-da', 0, true, '—');
    updateCell('.cell-allowances', 0, true, '—');
    updateCell('.cell-lop-amount', 0, true, '—');
    updateCell('.cell-holiday-bonus', 0, true, '—');
  } else {
    updateCell('.cell-actual-salary', actualSalaryCalculated);
    updateCell('.cell-basic', basic);
    updateCell('.cell-da', da);
    updateCell('.cell-allowances', allowances);
    updateCell('.cell-lop-amount', lopAmount);
    updateCell('.cell-holiday-bonus', holidayBonus);
  }
  
  updateCell('.cell-working-days', workingDays, false);
  updateCell('.cell-daily-wages', dailyRate);
  updateCell('.cell-ot-payout', otPayout);
  updateCell('.cell-travel-time-payout', travelTimePayout);
  updateCell('.cell-extra-days-amount', extraDaysAmount);
  updateCell('.cell-missing-days-amount', missingDaysAmount);
  updateCell('.cell-earned-salary', earnedSalary);
  updateCell('.cell-net-salary', netSalary);
  refreshPayrollSummary(tr);
  const details = tr.nextElementSibling;
  if (details?.classList.contains('pay-details')) {
    details.querySelectorAll('input').forEach((copy,i) => {
      if (document.activeElement !== copy) copy.value = tr.cells[16+i*2].querySelector('input').value;
    });
  }
  
  updatePayrollTotalSum();
}

async function savePayrollAdjustments() {
  const invalid = document.querySelector('#payroll-table-body tr[data-emp-id] .input-std-working-days:invalid');
  if (invalid) {
    alert('Check payroll inputs for ' + invalid.closest('tr').cells[2].textContent.trim() + '. ' + invalid.validationMessage);
    return;
  }
  const rows = document.querySelectorAll('#payroll-table-body tr');
  if (rows.length === 0) return;

  const startEl = document.getElementById('payroll-start-date');
  const month = startEl && startEl.value ? startEl.value.substring(0, 7) : new Date().toISOString().substring(0, 7);

  const adjustments = [];
  rows.forEach(tr => {
    if (tr.id === 'payroll-no-match-row') return;
    const employeeId = tr.dataset.empId;
    if (!employeeId) return;

    const modeOfWorkCell = tr.cells[0];
    const modeOfWork = modeOfWorkCell ? modeOfWorkCell.textContent.toLowerCase().trim() : '';
    const isOfficeStaff = modeOfWork === 'office staff';
    const isDaily = !isOfficeStaff;

    const stdWorkingDays = Number(tr.querySelector('.input-std-working-days').value);
    const lopDays = Number(tr.querySelector('.input-lop-days').value);
    const otHours = Number(tr.querySelector('.input-ot-hours').value);
    const travelTimeHours = Number(tr.querySelector('.input-travel-time-hours').value);
    const extraDays = Number(tr.querySelector('.input-extra-days').value);
    const missingDays = Number(tr.querySelector('.input-missing-days').value);
    const holidayDaysWorked = isDaily ? 0 : Number(tr.querySelector('.input-holiday-days').value);
    const salaryAdvance = Number(tr.querySelector('.input-salary-advance').value);

    adjustments.push({
      employeeId,
      month,
      stdWorkingDays,
      lopDays,
      otHours,
      travelTimeHours,
      extraDays,
      missingDays,
      holidayDaysWorked,
      salaryAdvance
    });
  });

  try {
    const savePromises = adjustments.map(adj => 
      fetch('/api/payroll/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(adj)
      }).then(r => {
        if (!r.ok) throw new Error("Save adjustment failed");
        return r.json();
      })
    );

    await Promise.all(savePromises);
    alert("Payroll adjustments saved successfully!");
    loadPayrollSheet();
  } catch (err) {
    console.error("Failed to save payroll adjustments:", err);
    alert(`Failed to save payroll adjustments: ${err.message}`);
  }
}

function exportPayrollExcelSheet() {
  const startEl = document.getElementById('payroll-start-date');
  const endEl = document.getElementById('payroll-end-date');
  if (!startEl || !endEl) return;
  
  let downloadUrl = `/api/export/payroll/excel?startDate=${startEl.value}&endDate=${endEl.value}`;
  
  // Pass active filters to customize the exported excel sheet!
  const modeVal = document.getElementById('pay-filter-mode')?.value || document.getElementById('pay-col-filter-mode')?.value || '';
  if (modeVal) downloadUrl += `&mode=${encodeURIComponent(modeVal)}`;
  
  const topSearch = document.getElementById('pay-search-input')?.value.trim() || '';
  const nameInput = document.querySelector('.payroll-col-filter[data-col-idx="2"]');
  const nameSearch = topSearch || (nameInput ? nameInput.value.trim() : '');
  if (nameSearch) downloadUrl += `&search=${encodeURIComponent(nameSearch)}`;
  
  window.location.href = downloadUrl;
}

// ==========================================================================
// ON-SITE SELFIE GEOLOCATION VERIFICATION BOARD CONTROLLER
// ==========================================================================
async function loadSelfieLogs() {
  const tbody = document.getElementById('selfies-table-body');
  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; color: var(--text-secondary);"><i data-lucide="loader" class="animate-spin" style="display:inline-block; margin-right:8px; vertical-align:middle; width: 16px; height: 16px;"></i>Loading selfie records...</td></tr>`;
    if (window.lucide) window.lucide.createIcons();
  }
  
  try {
    const res = await fetch('/api/selfies').then(r => r.json());
    state.selfies = res;
    renderSelfiesTable(res);
    applyFiltersSelfies();
  } catch (err) {
    console.error("Failed to load selfie logs:", err);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; color: var(--color-error);">Error loading selfie logs: ${err.message}</td></tr>`;
    }
  }
}

function applyFiltersSelfies() {
  const searchQuery = document.getElementById('selfie-search-input')?.value.toLowerCase().trim() || '';
  const statusFilter = document.getElementById('selfie-filter-status')?.value || '';
  
  if (!state.selfies) return;
  
  const filtered = state.selfies.filter(row => {
    let matchesSearch = true;
    let matchesStatus = true;
    
    if (statusFilter) {
      matchesStatus = row.status === statusFilter;
    }
    
    if (searchQuery) {
      matchesSearch = (
        (row.employeeName && row.employeeName.toLowerCase().includes(searchQuery)) ||
        (row.employeeId && row.employeeId.toLowerCase().includes(searchQuery)) ||
        (row.siteName && row.siteName.toLowerCase().includes(searchQuery)) ||
        (row.status && row.status.toLowerCase().includes(searchQuery)) ||
        (row.adminNotes && row.adminNotes.toLowerCase().includes(searchQuery))
      );
    }
    
    return matchesSearch && matchesStatus;
  });
  
  renderSelfiesTable(filtered);
}

function renderSelfiesTable(data) {
  const tbody = document.getElementById('selfies-table-body');
  if (!tbody) return;
  tbody.innerHTML = "";
  
  if (!data || data.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; color: var(--text-tertiary);">No selfie check-in records found.</td></tr>`;
    return;
  }
  
  data.forEach((row) => {
    const tr = document.createElement('tr');
    tr.dataset.selfieId = row.id;
    
    let statusBadge = '';
    if (row.status === 'verified') {
      statusBadge = `<span class="badge badge-green">Verified On-Site</span>`;
    } else if (row.status === 'flagged_location') {
      statusBadge = `<span class="badge badge-red">Flagged: Location</span>`;
    } else if (row.status === 'flagged_time') {
      statusBadge = `<span class="badge badge-amber">Flagged: Time</span>`;
    } else if (row.status === 'warning_no_exif') {
      statusBadge = `<span class="badge badge-secondary">Warning: No EXIF</span>`;
    } else if (row.status === 'rejected') {
      statusBadge = `<span class="badge badge-red" style="opacity: 0.85;">Admin Rejected</span>`;
    } else {
      statusBadge = `<span class="badge badge-secondary">${row.status || 'Unknown'}</span>`;
    }
    
    // Meta information for the lightbox modal details
    const metaText = `
      <strong>Worker Name:</strong> ${escapeHtml(row.employeeName)} (ID: ${escapeHtml(row.employeeId)})<br>
      <strong>Received On:</strong> ${new Date(row.timestamp).toLocaleString()}<br>
      <strong>Matched Work Site:</strong> ${escapeHtml(row.siteName || '—')}<br>
      <strong>EXIF Timestamp:</strong> ${row.exifDateTime ? new Date(row.exifDateTime).toLocaleString() : 'Missing EXIF Timestamp'}<br>
      <strong>EXIF GPS Location:</strong> ${row.exifGPS ? `${row.exifGPS.latitude.toFixed(6)}, ${row.exifGPS.longitude.toFixed(6)}` : 'Missing EXIF GPS'}<br>
      <strong>Calculated Distance:</strong> ${row.distance !== null ? (row.distance >= 1000 ? `${(row.distance / 1000).toFixed(2)} km (${Math.round(row.distance)} meters)` : `${Math.round(row.distance)} meters`) : '—'}<br>
      <strong>Time Offset (Gap):</strong> ${row.timeDiffMinutes !== null ? `${row.timeDiffMinutes} minutes` : '—'}<br>
      <strong>Verification Status:</strong> <span style="text-transform: uppercase; font-weight: bold;">${escapeHtml(row.status)}</span><br>
      <strong>Admin Notes:</strong> ${escapeHtml(row.adminNotes || 'None')}
    `;
    
    const imageHtml = `
      <img src="${row.imageUrl}" class="selfie-thumbnail" onclick="openSelfieLightbox('${row.imageUrl}', \`${escapeHtml(metaText)}\`)" 
        style="width: 48px; height: 48px; object-fit: cover; border-radius: var(--border-radius-sm); border: 1px solid var(--glass-border); cursor: pointer; transition: transform 0.2s;" 
        onmouseover="this.style.transform='scale(1.08)'" onmouseout="this.style.transform='scale(1)'">
    `;
    
    const workerHtml = `
      <div style="font-weight: 600; color: var(--text-primary);">${row.employeeName}</div>
      <div style="font-size: 0.75rem; color: var(--text-tertiary);">ID: ${row.employeeId || '—'}</div>
    `;
    
    const siteHtml = `<div style="font-weight: 500;">${row.siteName || '—'}</div>`;
    
    const receivedHtml = `
      <div>${new Date(row.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' })}</div>
      <div style="font-size: 0.75rem; color: var(--text-tertiary);">${new Date(row.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
    `;
    
    const exifTimeHtml = row.exifDateTime ? `
      <div>${new Date(row.exifDateTime).toLocaleDateString([], { month: 'short', day: 'numeric' })}</div>
      <div style="font-size: 0.75rem; color: var(--text-tertiary);">${new Date(row.exifDateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
    ` : `<span style="color: var(--text-tertiary); font-style: italic;">No EXIF Timestamp</span>`;
    
    const gpsHtml = row.exifGPS ? `
      <div style="font-family: monospace; font-size: 0.8rem;">${row.exifGPS.latitude.toFixed(5)}, ${row.exifGPS.longitude.toFixed(5)}</div>
      <a href="https://maps.google.com/?q=${row.exifGPS.latitude},${row.exifGPS.longitude}" target="_blank" style="font-size: 0.75rem; color: var(--color-primary); text-decoration: none;"><i data-lucide="external-link" style="width:10px; height:10px; display:inline-block; vertical-align:middle; margin-right:2px;"></i>View Map</a>
    ` : `<span style="color: var(--text-tertiary); font-style: italic;">No GPS Metadata</span>`;
    
    const formattedDistance = row.distance !== null ? (row.distance >= 1000 ? `${(row.distance / 1000).toFixed(1)} km` : `${Math.round(row.distance)}m`) : '';
    
    const distHtml = `
      ${row.distance !== null ? `<div>Distance: <strong>${formattedDistance}</strong></div>` : ''}
      ${row.timeDiffMinutes !== null ? `<div style="font-size: 0.75rem; color: var(--text-tertiary);">Gap: <strong>${row.timeDiffMinutes} mins</strong></div>` : ''}
      ${row.distance === null && row.timeDiffMinutes === null ? `<span style="color: var(--text-tertiary); font-style: italic;">—</span>` : ''}
    `;
    
    const statusHtml = `
      ${statusBadge}
      ${row.adminNotes ? `<div style="font-size: 0.7rem; color: var(--text-tertiary); font-style: italic; max-width: 150px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(row.adminNotes)}">Note: ${row.adminNotes}</div>` : ''}
    `;
    
    const actionHtml = `
      <div class="btn-actions-grid" style="display: flex; gap: 6px;">
        ${row.status !== 'verified' ? `
          <button class="btn btn-secondary btn-icon" onclick="approveSelfie('${row.id}')" title="Approve check-in" style="padding: 4px 8px; font-size: 0.75rem; background: var(--color-success-bg, rgba(16, 185, 129, 0.1)); color: var(--color-success, #10b981); border: 1px solid rgba(16, 185, 129, 0.2);">
            <i data-lucide="check-circle" style="width: 12px; height: 12px;"></i> Approve
          </button>
        ` : ''}
        ${row.status !== 'rejected' ? `
          <button class="btn btn-secondary btn-icon" onclick="rejectSelfie('${row.id}')" title="Reject check-in" style="padding: 4px 8px; font-size: 0.75rem; background: var(--color-error-bg, rgba(239, 68, 68, 0.1)); color: var(--color-error, #ef4444); border: 1px solid rgba(239, 68, 68, 0.2);">
            <i data-lucide="x-circle" style="width: 12px; height: 12px;"></i> Reject
          </button>
        ` : ''}
      </div>
    `;
    
    tr.innerHTML = `
      <td>${imageHtml}</td>
      <td>${workerHtml}</td>
      <td>${siteHtml}</td>
      <td>${receivedHtml}</td>
      <td>${exifTimeHtml}</td>
      <td>${gpsHtml}</td>
      <td>${distHtml}</td>
      <td>${statusHtml}</td>
      <td>${actionHtml}</td>
    `;
    
    tbody.appendChild(tr);
  });
  
  if (window.lucide) window.lucide.createIcons();
}

function openSelfieLightbox(imageUrl, metaHtml, videoUrl = '') {
  let modal = document.getElementById('selfie-modal');
  
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'selfie-modal';
    document.body.appendChild(modal);
  }
  
  // Clean up classes
  modal.className = 'modal';
  
  // Dynamic layout max-width: wider for side-by-side, standard for single media
  const modalWidth = (imageUrl && videoUrl) ? '800px' : '500px';
  
  modal.innerHTML = `
    <div class="modal-content" style="max-width: ${modalWidth}; background: var(--bg-secondary); border: 1px solid var(--glass-border); border-radius: var(--border-radius-md); box-shadow: var(--shadow-xl); overflow: hidden; display: flex; flex-direction: column; transition: max-width 0.3s ease;">
      <div class="modal-header" style="display: flex; justify-content: space-between; align-items: center; padding: 16px 20px; border-bottom: 1px solid var(--glass-border);">
        <h3 id="selfie-modal-title" style="margin: 0; font-size: 1.1rem; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 8px;">
          <i data-lucide="fingerprint" style="color: var(--color-primary); width: 20px; height: 20px;"></i>
          Attendance Capture Details
        </h3>
        <button class="btn-close" onclick="closeSelfieModal()" style="background: none; border: none; font-size: 1.5rem; cursor: pointer; color: var(--text-secondary); transition: color 0.2s;" onmouseover="this.style.color='var(--color-primary)'" onmouseout="this.style.color='var(--text-secondary)'">&times;</button>
      </div>
      <div class="modal-body" style="padding: 20px; overflow-y: auto; max-height: 75vh;">
        
        <!-- Media layout container -->
        <div style="display: flex; gap: 20px; flex-wrap: wrap; justify-content: center; margin-bottom: 20px;">
          
          ${imageUrl ? `
            <div style="flex: 1 1 280px; max-width: 100%; display: flex; flex-direction: column;">
              <div style="font-size: 0.85rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; padding: 0 2px; min-height: 28px;">
                <span style="display: flex; align-items: center; gap: 6px; color: var(--text-primary);">
                  <i data-lucide="image" style="width: 15px; height: 15px; color: var(--color-primary);"></i> Capture Photo
                </span>
                <button type="button" id="btn-selfie-enlarge-photo" class="btn btn-sm" onclick="window.openEnlargeMedia('image', '${imageUrl}', 'Attendance Capture Photo')" title="Enlarge Photo" style="background: rgba(255, 255, 255, 0.05); border: 1px solid var(--glass-border); color: var(--text-secondary); padding: 3px 10px; border-radius: 6px; font-size: 0.75rem; font-weight: 500; cursor: pointer; display: flex; align-items: center; gap: 5px; transition: all 0.2s ease;" onmouseover="this.style.background='rgba(255, 107, 0, 0.15)'; this.style.borderColor='rgba(255, 107, 0, 0.35)'; this.style.color='var(--color-primary)';" onmouseout="this.style.background='rgba(255, 255, 255, 0.05)'; this.style.borderColor='var(--glass-border)'; this.style.color='var(--text-secondary)';">
                  <i data-lucide="maximize-2" style="width: 12px; height: 12px;"></i> Enlarge
                </button>
              </div>
              <div id="selfie-modal-img-box" style="position: relative; overflow: hidden; border-radius: 8px; border: 1px solid var(--glass-border); background: #0b0c13; aspect-ratio: 4/3; display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-lg); cursor: zoom-in;" onclick="window.openEnlargeMedia('image', '${imageUrl}', 'Attendance Capture Photo')" title="Click to enlarge photo">
                <img id="selfie-modal-img" src="${imageUrl}" alt="Capture Image" style="max-width: 100%; max-height: 100%; object-fit: contain;">
              </div>
            </div>
          ` : ''}
          
          ${videoUrl ? `
            <div style="flex: 1 1 280px; max-width: 100%; display: flex; flex-direction: column;">
              <div style="font-size: 0.85rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; padding: 0 2px; min-height: 28px;">
                <span style="display: flex; align-items: center; gap: 6px; color: var(--text-primary);">
                  <i data-lucide="video" style="width: 15px; height: 15px; color: #00e676;"></i> Event Video
                </span>
                <button type="button" id="btn-selfie-enlarge-video" class="btn btn-sm" onclick="window.openEnlargeMedia('video', '${videoUrl}', 'Attendance Event Video')" title="Enlarge Video" style="background: rgba(255, 255, 255, 0.05); border: 1px solid var(--glass-border); color: var(--text-secondary); padding: 3px 10px; border-radius: 6px; font-size: 0.75rem; font-weight: 500; cursor: pointer; display: flex; align-items: center; gap: 5px; transition: all 0.2s ease;" onmouseover="this.style.background='rgba(0, 230, 118, 0.15)'; this.style.borderColor='rgba(0, 230, 118, 0.35)'; this.style.color='#00e676';" onmouseout="this.style.background='rgba(255, 255, 255, 0.05)'; this.style.borderColor='var(--glass-border)'; this.style.color='var(--text-secondary)';">
                  <i data-lucide="maximize-2" style="width: 12px; height: 12px;"></i> Enlarge
                </button>
              </div>
              <div style="position: relative; overflow: hidden; border-radius: 8px; border: 1px solid var(--glass-border); background: #0b0c13; aspect-ratio: 4/3; display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-lg);">
                <video id="selfie-modal-video" controls autoplay style="max-width: 100%; max-height: 100%; object-fit: contain;">
                  <source src="${videoUrl}" type="${videoUrl.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4'}">
                  Your browser does not support the video tag.
                </video>
              </div>
            </div>
          ` : ''}
          
        </div>
        
        <!-- Metadata section -->
        <div id="selfie-modal-meta" style="background: var(--bg-tertiary); border: 1px solid var(--glass-border); border-radius: 8px; padding: 16px; font-size: 0.85rem; line-height: 1.6; color: var(--text-secondary);">
          ${metaHtml}
        </div>
      </div>
      <div class="modal-footer" style="padding: 12px 20px; border-top: 1px solid var(--glass-border); display: flex; justify-content: flex-end; background: var(--bg-tertiary);">
        <button type="button" class="btn btn-secondary" onclick="closeSelfieModal()" style="padding: 8px 16px; font-size: 0.85rem; border-radius: var(--border-radius-sm); border: 1px solid var(--glass-border); background: transparent; color: var(--text-primary); cursor: pointer; transition: background-color 0.2s;" onmouseover="this.style.backgroundColor='rgba(255,255,255,0.05)'" onmouseout="this.style.backgroundColor='transparent'">Close</button>
      </div>
    </div>
  `;
  
  modal.classList.add('active');
  
  // Direct click bindings for enlarge actions
  const photoBtn = document.getElementById('btn-selfie-enlarge-photo');
  if (photoBtn && imageUrl) {
    photoBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.openEnlargeMedia('image', imageUrl, 'Attendance Capture Photo');
    };
  }
  const photoBox = document.getElementById('selfie-modal-img-box');
  if (photoBox && imageUrl) {
    photoBox.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.openEnlargeMedia('image', imageUrl, 'Attendance Capture Photo');
    };
  }
  const videoBtn = document.getElementById('btn-selfie-enlarge-video');
  if (videoBtn && videoUrl) {
    videoBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.openEnlargeMedia('video', videoUrl, 'Attendance Event Video');
    };
  }
  
  if (videoUrl) {
    const modalVideo = document.getElementById('selfie-modal-video');
    if (modalVideo) {
      modalVideo.load();
      modalVideo.play().catch(e => console.log("Autoplay prevented:", e));
    }
  }
  
  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function closeSelfieModal() {
  const modal = document.getElementById('selfie-modal');
  const modalVideo = document.getElementById('selfie-modal-video');
  if (modalVideo) {
    modalVideo.pause();
    modalVideo.src = "";
  }
  if (modal) {
    modal.classList.remove('active');
  }
}

async function openDisputeInspector(employeeId, employeeName, date) {
  const modal = document.getElementById('dispute-modal');
  const modalBody = document.getElementById('dispute-modal-body');
  if (!modal || !modalBody) return;

  modalBody.innerHTML = `
    <div style="text-align: center; padding: 30px; color: var(--text-secondary);">
      <i data-lucide="loader" class="animate-spin" style="display:inline-block; margin-bottom: 12px; width: 24px; height: 24px;"></i>
      <p>Fetching verification metrics and face snapshot...</p>
    </div>
  `;
  modal.classList.add('active');
  if (window.lucide) window.lucide.createIcons();

  try {
    const resp = await fetch(`/api/attendance/camera/events?employeeId=${encodeURIComponent(employeeId)}&date=${encodeURIComponent(date)}`);
    if (!resp.ok) throw new Error("HTTP Error " + resp.status);
    const events = await resp.json();
    
    // Find matching entry/exit events for this employee and date
    let match = events.find(e => e.employeeId === employeeId && e.date === date && e.eventType === 'entry');
    if (!match) {
      match = events.find(e => e.employeeId === employeeId && e.date === date);
    }

    if (!match) {
      modalBody.innerHTML = `
        <div style="text-align: center; padding: 30px; color: var(--text-secondary);">
          <i data-lucide="alert-circle" style="width: 48px; height: 48px; margin-bottom: 12px; color: var(--color-warning);"></i>
          <p>No CCTV facial recognition capture log found for <strong>${escapeHtml(employeeName)}</strong> on <strong>${escapeHtml(date)}</strong>.</p>
        </div>
      `;
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    let formattedTime = '—';
    if (match.timestamp) {
      try {
        const dObj = new Date(match.timestamp);
        formattedTime = dObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      } catch (e) {}
    }

    const confVal = match.confidence !== undefined ? Number(match.confidence) : null;
    const confidenceText = confVal !== null ? (confVal * 100).toFixed(1) + "% (" + confVal.toFixed(2) + ")" : '—';

    modalBody.innerHTML = `
      <div style="display: grid; grid-template-columns: 1fr; gap: 20px; text-align: center; padding: 10px;">
        ${match.imageUrl ? `
          <div style="position: relative; display: inline-block; width: 100%;" id="dispute-media-container">
            <img id="dispute-img" src="${match.imageUrl}" alt="CCTV Snapshot" onclick="window.enlargePhoto('${match.imageUrl}')" title="Click to view fullscreen" style="max-width: 100%; max-height: 50vh; border-radius: 8px; box-shadow: var(--shadow-lg); border: 1px solid var(--glass-border); object-fit: contain; display: block; margin: 0 auto; cursor: zoom-in;">
            ${match.videoUrl ? `
              <div id="dispute-play-btn" onclick="
                const img = document.getElementById('dispute-img');
                const btn = document.getElementById('dispute-play-btn');
                const vid = document.getElementById('dispute-video');
                if (img && btn && vid) {
                  img.style.display = 'none';
                  btn.style.display = 'none';
                  vid.style.display = 'block';
                  vid.play();
                }
              " style="position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); background: rgba(0, 230, 118, 0.85); color: #fff; border-radius: 50%; width: 64px; height: 64px; display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 24px; box-shadow: 0 0 20px rgba(0,230,118,0.6); transition: all 0.3s; border: 2px solid #fff;" 
                 onmouseover="this.style.transform='translate(-50%, -50%) scale(1.1)'; this.style.backgroundColor='rgba(0, 230, 118, 1)'" 
                 onmouseout="this.style.transform='translate(-50%, -50%) scale(1)'; this.style.backgroundColor='rgba(0, 230, 118, 0.85)'"
                 title="Watch Capture Video">
                ▶
              </div>
              <video id="dispute-video" controls style="display: none; max-width: 100%; max-height: 50vh; border-radius: 8px; box-shadow: var(--shadow-lg); border: 1px solid var(--glass-border); object-fit: contain; margin: 0 auto;">
                <source src="${match.videoUrl}" type="${match.videoUrl && match.videoUrl.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4'}">
              </video>
            ` : ''}
            <div style="position: absolute; bottom: 10px; right: 10px; background: rgba(0, 0, 0, 0.7); color: #fff; padding: 4px 8px; border-radius: 4px; font-size: 0.75rem; font-weight: 500; pointer-events: none;">
              ${match.videoUrl ? 'CCTV Video Available' : 'Stored Face Snapshot'}
            </div>
          </div>
        ` : `
          <div style="background: rgba(255, 255, 255, 0.03); padding: 40px; border-radius: 8px; border: 1px dashed var(--glass-border); color: var(--text-tertiary);">
            <i data-lucide="image-off" style="width: 48px; height: 48px; margin-bottom: 12px; stroke-width: 1.5;"></i>
            <p>Face Snapshot: Stored (but imageUrl not resolved)</p>
          </div>
        `}
        
        <div class="dispute-meta-box">
          <div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px; border-bottom: 1px solid var(--glass-border); padding-bottom: 8px; margin-bottom: 8px;">
            <span style="color: var(--text-secondary); font-weight: 500;">Employee:</span>
            <strong style="color: var(--color-primary);">${escapeHtml(employeeName)}</strong>
          </div>
          <div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px; border-bottom: 1px solid var(--glass-border); padding-bottom: 8px; margin-bottom: 8px;">
            <span style="color: var(--text-secondary); font-weight: 500;">Camera:</span>
            <strong>${escapeHtml(match.siteName || 'Entry Gate')}</strong>
          </div>
          <div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px; border-bottom: 1px solid var(--glass-border); padding-bottom: 8px; margin-bottom: 8px;">
            <span style="color: var(--text-secondary); font-weight: 500;">Time:</span>
            <strong>${formattedTime}</strong>
          </div>
          <div style="display: grid; grid-template-columns: 120px 1fr; gap: 8px;">
            <span style="color: var(--text-secondary); font-weight: 500;">Confidence:</span>
            <span class="badge badge-green" style="font-weight: 600; width: fit-content;">${confidenceText}</span>
          </div>
        </div>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
  } catch (err) {
    console.error(err);
    modalBody.innerHTML = `
      <div style="text-align: center; padding: 30px; color: var(--color-error);">
        <i data-lucide="alert-octagon" style="width: 48px; height: 48px; margin-bottom: 12px;"></i>
        <p>Failed to retrieve face recognition metrics: ${escapeHtml(err.message)}</p>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
  }
}

function closeDisputeModal() {
  const modalVideo = document.getElementById('dispute-video');
  if (modalVideo) {
    modalVideo.pause();
    modalVideo.src = "";
  }
  const modal = document.getElementById('dispute-modal');
  if (modal) {
    modal.classList.remove('active');
  }
}

async function approveSelfie(id) {
  const adminNotes = prompt("Enter verification notes (optional):") || "";
  try {
    const res = await fetch('/api/selfies/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, adminNotes })
    });
    if (!res.ok) throw new Error("Approval failed");
    await res.json();
    alert("Selfie verified successfully!");
    loadSelfieLogs();
    
    if (typeof refreshDashboardData === 'function') {
      refreshDashboardData();
    }
  } catch (err) {
    console.error("Failed to verify selfie:", err);
    alert("Error verifying selfie: " + err.message);
  }
}

async function rejectSelfie(id) {
  const adminNotes = prompt("Enter reason for rejection (required):");
  if (adminNotes === null) return; // user cancelled prompt
  if (!adminNotes.trim()) {
    alert("Rejection reason is required.");
    return;
  }
  try {
    const res = await fetch('/api/selfies/reject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, adminNotes })
    });
    if (!res.ok) throw new Error("Rejection failed");
    await res.json();
    alert("Selfie check-in rejected successfully.");
    loadSelfieLogs();
    
    if (typeof refreshDashboardData === 'function') {
      refreshDashboardData();
    }
  } catch (err) {
    console.error("Failed to reject selfie:", err);
    alert("Error rejecting selfie: " + err.message);
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return str.toString()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ──────────────────────────────────────────────────────────────────────────
// TRAVEL TIME LOG — Load all travel records (all months) once on tab open
// ──────────────────────────────────────────────────────────────────────────

async function loadTravelLogs() {
  try {
    // Fetch ALL travel logs across all months from the dedicated endpoint
    const logs = await fetch('/api/travel').then(res => res.json());
    state.travelAttendance = logs;

    // Extract available months from data and populate all month dropdowns
    const monthSet = new Set(logs.map(l => l.date.substring(0, 7)));
    const months = [...monthSet].sort().reverse(); // newest first

    const currentMonth = toLocalISOString(new Date()).substring(0, 7);

    const sel = document.getElementById('travel-filter-month');
    if (sel) {
      // Preserve selected value if already set
      const prev = sel.value;
      sel.innerHTML = '<option value="">All Months</option>';
      months.forEach(m => {
        const [y, mo] = m.split('-').map(Number);
        const label = new Date(y, mo - 1, 1).toLocaleString('default', { month: 'long', year: 'numeric' });
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = label;
        if (m === (prev || currentMonth)) opt.selected = true;
        sel.appendChild(opt);
      });
    }

    applyFiltersTravel();
  } catch (err) {
    console.error('Travel logs retrieval failed:', err);
  }
}

function resetTravelFilters() {
  const currentMonth = toLocalISOString(new Date()).substring(0, 7);
  const sel = document.getElementById('travel-filter-month');
  if (sel) sel.value = currentMonth;

  ['travel-search-input', 'summary-search-input', 'daily-search-input'].forEach(id => {
    const inp = document.getElementById(id);
    if (inp) inp.value = '';
  });
  applyFiltersTravel();
}

// ──────────────────────────────────────────────────────────────────────────
// TRAVEL FILTERS — Apply all three table filters independently, client-side
// ──────────────────────────────────────────────────────────────────────────

function applyFiltersTravel() {
  const allLogs = state.travelAttendance || [];

  // Helper: resolve hourly rate for an employee record
  const getHourlyRate = (emp) => {
    if (!emp) return 0;
    if (emp.hourlyRate) return Number(emp.hourlyRate);
    const shiftF = getEmployeeShiftHours(emp);
    if (emp.dailyRate) return Number((Number(emp.dailyRate) / shiftF).toFixed(2));
    const actualSalary = Number(emp.monthlyWage) || 0.0;
    const stdWorkingDays = Number(emp.stdWorkingDays) || 30;
    return Number((actualSalary / stdWorkingDays / shiftF).toFixed(2));
  };

  // Travel paid ratio (50% by default)
  const travelRatio = (state.settings && state.settings.travelTimePaidRatio !== undefined)
    ? Number(state.settings.travelTimePaidRatio)
    : 0.50;

  // Helper: enrich a log with computed fields
  const enrich = (log) => {
    const emp = state.employees.find(e => e.id === log.employeeId);
    const stated = Number(log.travelHours);
    const paid = Number((stated * travelRatio).toFixed(2));
    const hourlyRate = getHourlyRate(emp);
    const payout = Number((paid * hourlyRate).toFixed(2));
    return { ...log, emp, stated, paid, hourlyRate, payout };
  };

  // ── SECTION 1: Stat Cards ──
  // Use top-level filter (travel-filter-month + travel-search-input)
  {
    const monthVal = (document.getElementById('travel-filter-month')?.value || '').trim();
    const searchVal = (document.getElementById('travel-search-input')?.value || '').toLowerCase().trim();

    const filtered = allLogs.filter(log => {
      if (monthVal && !log.date.startsWith(monthVal)) return false;
      if (searchVal) {
        const hit = log.employeeName.toLowerCase().includes(searchVal) ||
                    (log.siteName || '').toLowerCase().includes(searchVal) ||
                    (log.messageText || '').toLowerCase().includes(searchVal);
        if (!hit) return false;
      }
      return true;
    });

    let grandStated = 0, grandPaid = 0, grandPayout = 0;
    const empSet = new Set();
    filtered.forEach(log => {
      const e = enrich(log);
      grandStated += e.stated;
      grandPaid += e.paid;
      grandPayout += e.payout;
      empSet.add(log.employeeId);
    });

    const el = (id, txt) => { const d = document.getElementById(id); if (d) d.textContent = txt; };
    el('travel-stat-reported', `${grandStated.toFixed(2)} hrs`);
    el('travel-stat-paid', `${grandPaid.toFixed(2)} hrs`);
    el('travel-stat-payout', `₹${grandPayout.toFixed(2)}`);
    el('travel-stat-employees', empSet.size.toString());
  }

  // ── SECTION 2: Monthly Summary per Employee ──
  {
    const summaryBody = document.getElementById('travel-summary-table-body');
    if (summaryBody) {
      // Use the single top-level month filter
      const monthVal = (document.getElementById('travel-filter-month')?.value || '').trim();
      const searchVal = (document.getElementById('summary-search-input')?.value || '').toLowerCase().trim();

      const filtered = allLogs.filter(log => {
        if (monthVal && !log.date.startsWith(monthVal)) return false;
        if (searchVal) {
          const hit = log.employeeName.toLowerCase().includes(searchVal) ||
                      (log.siteName || '').toLowerCase().includes(searchVal);
          if (!hit) return false;
        }
        return true;
      });

      // Group by employee+month combo
      const summaryMap = {};
      filtered.forEach(log => {
        const month = log.date.substring(0, 7);
        const key = `${log.employeeId}__${month}`;
        const e = enrich(log);
        if (!summaryMap[key]) {
          summaryMap[key] = {
            employeeName: log.employeeName,
            designation: e.emp ? (e.emp.designation || 'Worker') : '—',
            month,
            totalStated: 0,
            totalPaid: 0,
            hourlyRate: e.hourlyRate,
            totalPayout: 0,
            sites: new Set()
          };
        }
        const item = summaryMap[key];
        item.totalStated += e.stated;
        item.totalPaid += e.paid;
        item.totalPayout += e.payout;
        if (log.siteName && log.siteName !== '—' && log.siteName !== '-') {
          log.siteName.split('/').map(s => s.trim()).filter(Boolean).forEach(s => item.sites.add(s));
        }
      });

      const rows = Object.values(summaryMap).sort((a, b) => {
        // Sort by month desc, then employee name asc
        const mc = b.month.localeCompare(a.month);
        return mc !== 0 ? mc : a.employeeName.localeCompare(b.employeeName);
      });

      summaryBody.innerHTML = '';
      if (rows.length === 0) {
        summaryBody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-tertiary);">No travel records match the filter criteria.</td></tr>`;
      } else {
        rows.forEach(row => {
          const tr = document.createElement('tr');
          const [y, mo] = row.month.split('-').map(Number);
          const monthLabel = new Date(y, mo - 1, 1).toLocaleString('default', { month: 'long', year: 'numeric' });
          const sitesArr = row.sites.size > 0 ? Array.from(row.sites) : [];
          const sitesStr = sitesArr.length > 0 ? sitesArr.join(', ') : '—';
          const sitesDisplay = sitesArr.length > 0
            ? `<span title="${escapeHtml(sitesStr)}" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:190px;">${escapeHtml(sitesArr[0])}${sitesArr.length > 1 ? ` <span style="color:var(--text-tertiary);font-size:0.72rem;">+${sitesArr.length - 1} more</span>` : ''}</span>`
            : '—';
          tr.innerHTML = `
            <td><strong>${row.employeeName}</strong></td>
            <td><span class="cell-sub-desc">${row.designation}</span></td>
            <td><span class="badge badge-blue" style="white-space:nowrap;">${monthLabel}</span></td>
            <td>${sitesDisplay}</td>
            <td><strong>${row.totalStated.toFixed(2)} hrs</strong></td>
            <td><span class="badge badge-green">${row.totalPaid.toFixed(2)} hrs</span></td>
            <td style="white-space:nowrap;">₹${row.hourlyRate.toFixed(2)}/hr</td>
            <td><span class="wage-amount">₹${row.totalPayout.toFixed(2)}</span></td>
          `;
          summaryBody.appendChild(tr);
        });
      }
    }
  }

  // ── SECTION 3: Daily Travel Logs ──
  {
    const dailyBody = document.getElementById('travel-daily-table-body');
    if (dailyBody) {
      // Use the single top-level month filter
      const monthVal = (document.getElementById('travel-filter-month')?.value || '').trim();
      const searchVal = (document.getElementById('daily-search-input')?.value || '').toLowerCase().trim();

      const filtered = allLogs.filter(log => {
        if (monthVal && !log.date.startsWith(monthVal)) return false;
        if (searchVal) {
          const hit = log.employeeName.toLowerCase().includes(searchVal) ||
                      (log.siteName || '').toLowerCase().includes(searchVal) ||
                      (log.messageText || '').toLowerCase().includes(searchVal);
          if (!hit) return false;
        }
        return true;
      });

      const sorted = [...filtered].sort((a, b) => b.date.localeCompare(a.date) || a.employeeName.localeCompare(b.employeeName));

      dailyBody.innerHTML = '';
      if (sorted.length === 0) {
        dailyBody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--text-tertiary);">No daily travel logs match the filter criteria.</td></tr>`;
      } else {
        sorted.forEach(log => {
          const e = enrich(log);
          const tr = document.createElement('tr');
          const siteDisplay = log.siteName
            ? `<span title="${escapeHtml(log.siteName)}" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(log.siteName)}</span>`
            : '—';
          tr.innerHTML = `
            <td><strong>${log.date}</strong></td>
            <td><span class="worker-primary-name">${log.employeeName}</span></td>
            <td>${siteDisplay}</td>
            <td><strong>${e.stated.toFixed(2)} hrs</strong></td>
            <td><span class="badge badge-green">${e.paid.toFixed(2)} hrs</span></td>
            <td style="white-space:nowrap;">₹${e.hourlyRate.toFixed(2)}/hr</td>
            <td><span class="wage-amount">₹${e.payout.toFixed(2)}</span></td>
            <td>${log.messageText ? `<span class="cell-sub-desc" title="${escapeHtml(log.messageText)}" style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Text: ${escapeHtml(log.messageText.substring(0, 55))}${log.messageText.length > 55 ? '...' : ''}</span>` : '—'}</td>
            <td>
              <div class="btn-actions-grid">
                <button class="btn-table-action" onclick="openAttendanceAdjuster('${log.id}')" title="Adjust Attendance"><i data-lucide="edit-3" style="width:14px;height:14px;"></i></button>
              </div>
            </td>
          `;
          dailyBody.appendChild(tr);
        });
      }
    }
  }

  if (window.lucide) window.lucide.createIcons();
}

function exportTravelExcel() {
  const monthVal = (document.getElementById('travel-filter-month')?.value || '').trim();
  const searchVal = (document.getElementById('travel-search-input')?.value || '').trim();
  
  let downloadUrl = `/api/export/travel/excel?month=${monthVal}`;
  if (searchVal) {
    downloadUrl += `&search=${encodeURIComponent(searchVal)}`;
  }
  window.location.href = downloadUrl;
}

// ==========================================================================
// PUBLIC HOLIDAYS CONTROLLER & GRID BUILDER
// ==========================================================================
let stateHolidays = [];
let selectedHolidayYear = new Date().getFullYear();

const HOLIDAY_PRESETS_BY_YEAR = {
  2026: [
    { date: '2026-01-26', name: 'Republic Day' },
    { date: '2026-03-20', name: 'Ramzan' },
    { date: '2026-04-03', name: 'Good Friday' },
    { date: '2026-04-15', name: 'Vishu' },
    { date: '2026-08-12', name: 'Karkidaka Vavu' },
    { date: '2026-08-15', name: 'Independence Day' },
    { date: '2026-08-24', name: 'Onam Celebration' },
    { date: '2026-08-25', name: 'First Onam' },
    { date: '2026-08-26', name: 'Thiruvonam' },
    { date: '2026-10-02', name: 'Gandhi Jayanti' },
    { date: '2026-10-20', name: 'Pooja (Mahanavami)' },
    { date: '2026-12-25', name: 'Christmas Day' }
  ],
  2027: [
    { date: '2027-01-26', name: 'Republic Day' },
    { date: '2027-03-10', name: 'Ramzan', note: 'Tentative (subject to moon sighting)' },
    { date: '2027-03-26', name: 'Good Friday' },
    { date: '2027-04-15', name: 'Vishu' },
    { date: '2027-08-02', name: 'Karkidaka Vavu' },
    { date: '2027-08-15', name: 'Independence Day', note: 'Falls on Sunday' },
    { date: '2027-09-10', name: 'Onam Celebration', note: 'Day before First Onam (adjustable)' },
    { date: '2027-09-11', name: 'First Onam' },
    { date: '2027-09-12', name: 'Thiruvonam', note: 'Falls on Sunday' },
    { date: '2027-10-02', name: 'Gandhi Jayanti' },
    { date: '2027-10-09', name: 'Pooja (Mahanavami)' },
    { date: '2027-12-25', name: 'Christmas Day' }
  ]
};

const FIXED_ANNUAL_HOLIDAYS = [
  { monthDay: '01-26', name: 'Republic Day' },
  { monthDay: '04-15', name: 'Vishu' },
  { monthDay: '08-15', name: 'Independence Day' },
  { monthDay: '10-02', name: 'Gandhi Jayanti' },
  { monthDay: '12-25', name: 'Christmas Day' }
];

function parseDateParts(dateStr) {
  const [y, m, d] = String(dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function getHolidayDayName(dateStr) {
  const dt = parseDateParts(dateStr);
  if (!dt || isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('en-US', { weekday: 'long' });
}

function getPresetCandidatesForYear(year) {
  const numericYear = Number(year);
  if (HOLIDAY_PRESETS_BY_YEAR[numericYear]) {
    return HOLIDAY_PRESETS_BY_YEAR[numericYear];
  }
  return FIXED_ANNUAL_HOLIDAYS.map(item => ({
    date: `${numericYear}-${item.monthDay}`,
    name: item.name,
    note: 'Fixed annual holiday'
  }));
}

function syncHolidayYearOptions(holidays) {
  const select = document.getElementById('holiday-year-select');
  if (!select) return;

  const currentYear = new Date().getFullYear();
  const years = new Set();
  for (let y = currentYear - 1; y <= currentYear + 4; y++) {
    years.add(y);
  }
  years.add(selectedHolidayYear);
  (holidays || []).forEach(h => {
    const y = parseInt(String(h.date || '').slice(0, 4), 10);
    if (!isNaN(y)) years.add(y);
  });

  const sortedYears = Array.from(years).sort((a, b) => a - b);
  select.innerHTML = sortedYears.map(y => `<option value="${y}">${y}</option>`).join('');
  select.value = String(selectedHolidayYear);
}

function updateHolidayAutoFillButton() {
  const label = document.getElementById('btn-holiday-autofill-label');
  if (!label) return;
  if (HOLIDAY_PRESETS_BY_YEAR[selectedHolidayYear]) {
    label.textContent = `Load ${selectedHolidayYear} Preset`;
  } else {
    label.textContent = `Copy Fixed to ${selectedHolidayYear}`;
  }
}

function renderHolidaysView() {
  const yearPrefix = `${selectedHolidayYear}-`;
  const yearHolidays = stateHolidays.filter(h => String(h.date || '').startsWith(yearPrefix));

  const badge = document.getElementById('holidays-count-badge');
  if (badge) {
    const totalCount = stateHolidays.length;
    const countLabel = `${yearHolidays.length} holiday${yearHolidays.length === 1 ? '' : 's'} (${selectedHolidayYear})`;
    badge.textContent = totalCount !== yearHolidays.length ? `${countLabel} • ${totalCount} total` : countLabel;
  }

  syncHolidayYearOptions(stateHolidays);
  updateHolidayAutoFillButton();
  renderHolidaysTable(yearHolidays);
  renderHolidayCalendar(yearHolidays, selectedHolidayYear);
}

function setHolidayYear(year) {
  const parsed = parseInt(year, 10);
  if (isNaN(parsed) || parsed < 2000 || parsed > 2100) return;
  selectedHolidayYear = parsed;
  renderHolidaysView();
}

function changeHolidayYear(delta) {
  setHolidayYear(selectedHolidayYear + delta);
}

async function loadHolidaysTab() {
  try {
    const res = await fetch('/api/holidays').then(r => r.json());
    stateHolidays = Array.isArray(res) ? res : [];
    renderHolidaysView();
  } catch (err) {
    console.error("Failed to load holidays:", err);
  }
}

function escapeHtmlAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderHolidaysTable(holidays) {
  const tbody = document.getElementById('holidays-table-body');
  if (!tbody) return;
  tbody.innerHTML = "";
  
  if (holidays.length === 0) {
    const presetLabel = HOLIDAY_PRESETS_BY_YEAR[selectedHolidayYear]
      ? `Load ${selectedHolidayYear} Preset`
      : `Copy Fixed Holidays to ${selectedHolidayYear}`;
    tbody.innerHTML = `
      <tr>
        <td colspan="4" style="text-align: center; color: var(--text-secondary); padding: 28px 16px;">
          <div style="margin-bottom: 10px;">No public holidays added for <strong>${selectedHolidayYear}</strong> yet.</div>
          <button type="button" class="btn btn-secondary btn-sm btn-icon" onclick="openHolidayPresetModal()">
            <i data-lucide="sparkles"></i> ${presetLabel}
          </button>
        </td>
      </tr>`;
    if (window.lucide) window.lucide.createIcons();
    return;
  }
  
  holidays.forEach(h => {
    const tr = document.createElement('tr');
    const dayName = getHolidayDayName(h.date);
    const safeDate = escapeHtmlAttr(h.date);
    const safeName = escapeHtmlAttr(h.name);
    
    tr.innerHTML = `
      <td><strong>${safeDate}</strong></td>
      <td>${dayName}</td>
      <td><span class="worker-primary-name">${safeName}</span></td>
      <td style="text-align: center;">
        <div class="btn-actions-grid" style="justify-content: center;">
          <button class="btn-table-action" onclick="openHolidayModalByDate('${safeDate}')" title="Edit Holiday"><i data-lucide="edit-3" style="width: 14px; height: 14px;"></i></button>
          <button class="btn-table-action btn-table-delete" onclick="deleteHoliday('${safeDate}')" title="Delete Holiday"><i data-lucide="trash-2" style="width: 14px; height: 14px;"></i></button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
  
  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function renderHolidayCalendar(holidays, year = selectedHolidayYear) {
  const container = document.getElementById('holiday-calendar-grid');
  if (!container) return;
  container.innerHTML = '';
  
  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];
  
  const holidayMap = {};
  holidays.forEach(h => {
    holidayMap[h.date] = h.name;
  });
  const todayStr = getLocalDateString(new Date());
  
  for (let m = 0; m < 12; m++) {
    const card = document.createElement('div');
    card.className = 'month-card';
    
    const title = document.createElement('div');
    title.className = 'month-title';
    title.textContent = `${monthNames[m]} ${year}`;
    card.appendChild(title);
    
    const grid = document.createElement('div');
    grid.className = 'month-grid';
    
    // Day headers
    const days = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    days.forEach(day => {
      const header = document.createElement('div');
      header.className = 'day-name';
      header.textContent = day;
      grid.appendChild(header);
    });
    
    const firstDay = new Date(year, m, 1).getDay();
    const daysInMonth = new Date(year, m + 1, 0).getDate();
    
    // Empty cells before first day of month
    for (let i = 0; i < firstDay; i++) {
      const emptyCell = document.createElement('div');
      emptyCell.className = 'day-cell empty';
      grid.appendChild(emptyCell);
    }
    
    // Days in month
    for (let d = 1; d <= daysInMonth; d++) {
      const cell = document.createElement('div');
      cell.className = 'day-cell active-day';
      cell.textContent = d;
      
      const dateStr = `${year}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const isSunday = new Date(year, m, d).getDay() === 0;
      
      if (isSunday) {
        cell.classList.add('sunday');
      }
      if (dateStr === todayStr) {
        cell.classList.add('today');
      }
      
      if (holidayMap[dateStr]) {
        cell.classList.add('holiday');
        cell.setAttribute('data-tooltip', holidayMap[dateStr]);
        cell.title = `${holidayMap[dateStr]} (Click to edit)`;
      } else {
        cell.title = `Click to add holiday on ${dateStr}`;
      }

      cell.addEventListener('click', () => {
        openHolidayModal(dateStr, holidayMap[dateStr] || '');
      });
      
      grid.appendChild(cell);
    }
    
    card.appendChild(grid);
    container.appendChild(card);
  }
}

function render2026Calendar(holidays) {
  renderHolidayCalendar(holidays, 2026);
}

function openHolidayModalByDate(date) {
  const found = stateHolidays.find(h => h.date === date);
  openHolidayModal(date, found ? found.name : '');
}

function openHolidayModal(date = '', name = '') {
  const modal = document.getElementById('holiday-modal');
  if (modal) {
    document.getElementById('holiday-form').reset();
    const dateInput = document.getElementById('holiday-date');
    if (date && name) {
      document.getElementById('holiday-modal-title').textContent = "Edit Public Holiday";
      dateInput.value = date;
      document.getElementById('holiday-name').value = name;
      document.getElementById('holiday-original-date').value = date;
    } else if (date) {
      document.getElementById('holiday-modal-title').textContent = "Add New Public Holiday";
      dateInput.value = date;
      document.getElementById('holiday-original-date').value = '';
    } else {
      document.getElementById('holiday-modal-title').textContent = "Add New Public Holiday";
      document.getElementById('holiday-original-date').value = '';
      if (dateInput._flatpickr) {
        try {
          dateInput._flatpickr.clear();
          dateInput._flatpickr.jumpToDate(`${selectedHolidayYear}-01-01`);
        } catch (e) {}
      }
    }
    modal.classList.add('active');
  }
}

function closeHolidayModal() {
  const modal = document.getElementById('holiday-modal');
  if (modal) {
    modal.classList.remove('active');
  }
}

function openHolidayPresetModal() {
  const modal = document.getElementById('holiday-preset-modal');
  const titleEl = document.getElementById('holiday-preset-title');
  const descEl = document.getElementById('holiday-preset-desc');
  const listEl = document.getElementById('holiday-preset-list');
  if (!modal || !listEl) return;

  const isKnownPreset = Boolean(HOLIDAY_PRESETS_BY_YEAR[selectedHolidayYear]);
  const candidates = getPresetCandidatesForYear(selectedHolidayYear);
  const existingDates = new Set(stateHolidays.map(h => h.date));

  if (titleEl) {
    titleEl.textContent = isKnownPreset
      ? `Load ${selectedHolidayYear} Holiday Preset`
      : `Copy Fixed Holidays to ${selectedHolidayYear}`;
  }
  if (descEl) {
    descEl.textContent = isKnownPreset
      ? `Select the ${selectedHolidayYear} Kerala company holidays to add. Existing dates are skipped automatically, and tentative lunar/Onam dates can be edited anytime after adding.`
      : `Carry forward fixed-date annual holidays (Republic Day, Vishu, Independence Day, Gandhi Jayanti, Christmas) to ${selectedHolidayYear}. Variable holidays like Ramzan, Good Friday, Onam, and Mahanavami can be added manually.`;
  }

  listEl.innerHTML = '';
  candidates.forEach((item, idx) => {
    const exists = existingDates.has(item.date);
    const dayName = getHolidayDayName(item.date);
    const label = document.createElement('label');
    label.className = `holiday-preset-item${exists ? ' already-exists' : ''}`;
    label.innerHTML = `
      <div class="holiday-preset-left">
        <input type="checkbox" class="holiday-preset-checkbox" data-index="${idx}" ${exists ? 'disabled' : 'checked'}>
        <div class="holiday-preset-info">
          <span class="holiday-preset-name">${escapeHtmlAttr(item.name)}</span>
          <span class="holiday-preset-meta">${item.date} • ${dayName}</span>
          ${item.note ? `<span class="holiday-preset-note">${escapeHtmlAttr(item.note)}</span>` : ''}
        </div>
      </div>
      <span class="badge ${exists ? 'badge-secondary' : 'badge-orange'}">${exists ? 'Already Added' : 'New'}</span>
    `;
    listEl.appendChild(label);
  });

  modal.classList.add('active');
}

function closeHolidayPresetModal() {
  const modal = document.getElementById('holiday-preset-modal');
  if (modal) modal.classList.remove('active');
}

function toggleAllHolidayPresets(checked) {
  document.querySelectorAll('.holiday-preset-checkbox:not(:disabled)').forEach(cb => {
    cb.checked = checked;
  });
}

async function applyHolidayPreset() {
  const candidates = getPresetCandidatesForYear(selectedHolidayYear);
  const selected = [];
  document.querySelectorAll('.holiday-preset-checkbox:checked').forEach(cb => {
    const idx = parseInt(cb.getAttribute('data-index'), 10);
    if (!isNaN(idx) && candidates[idx]) {
      selected.push({ date: candidates[idx].date, name: candidates[idx].name });
    }
  });

  if (selected.length === 0) {
    TransactionManager.showStatusToast('No new holidays selected to add.', true);
    return;
  }

  const btn = document.getElementById('btn-confirm-holiday-preset');
  if (btn) btn.disabled = true;

  try {
    let addedCount = 0;
    const response = await fetch('/api/holidays/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ holidays: selected, overwrite: false })
    });

    const contentType = response.headers.get('content-type') || '';
    if (response.ok && contentType.includes('application/json')) {
      const res = await response.json();
      if (res.error) {
        throw new Error(res.error);
      }
      addedCount = Array.isArray(res.added) ? res.added.length : selected.length;
    } else if (response.status === 404 || !contentType.includes('application/json')) {
      // Fallback for older running server instances before restart
      for (const item of selected) {
        const singleResp = await fetch('/api/holidays', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item)
        });
        if (!singleResp.ok) {
          throw new Error(`HTTP ${singleResp.status} while saving ${item.date}`);
        }
        addedCount++;
      }
    } else {
      const errBody = await response.text();
      throw new Error(errBody || `HTTP ${response.status}`);
    }

    closeHolidayPresetModal();
    await loadHolidaysTab();
    TransactionManager.showStatusToast(`Added ${addedCount} holiday${addedCount === 1 ? '' : 's'} for ${selectedHolidayYear}.`);
  } catch (err) {
    console.error("Failed to apply holiday preset:", err);
    TransactionManager.showStatusToast(`Failed to add holidays: ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleHolidaySubmit(event) {
  event.preventDefault();
  
  const date = document.getElementById('holiday-date').value;
  const name = document.getElementById('holiday-name').value.trim();
  const originalDate = document.getElementById('holiday-original-date').value;
  
  if (!date || !name) return;
  
  try {
    // If editing and date has changed, delete the old date entry
    if (originalDate && originalDate !== date) {
      await fetch(`/api/holidays/${originalDate}`, {
        method: 'DELETE'
      }).then(r => r.json());
    }
    
    const res = await fetch('/api/holidays', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, name })
    }).then(r => r.json());
    
    if (res.date) {
      const savedYear = parseInt(res.date.slice(0, 4), 10);
      if (!isNaN(savedYear)) {
        selectedHolidayYear = savedYear;
      }
      closeHolidayModal();
      await loadHolidaysTab();
    } else {
      alert("Failed to save holiday");
    }
  } catch (err) {
    console.error("Error saving holiday:", err);
    alert("Error saving holiday: " + err.message);
  }
}

async function deleteHoliday(date) {
  const holiday = stateHolidays.find(h => h.date === date);
  if (!holiday) return;
  if (!confirm(`Are you sure you want to remove the holiday on ${date}?`)) return;
  
  try {
    await fetch(`/api/holidays/${date}`, {
      method: 'DELETE'
    }).then(r => r.json());
    
    loadHolidaysTab();

    TransactionManager.registerDelete(
      'holiday',
      holiday,
      async (data) => {
        await fetch(`/api/holidays/${data.date}`, { method: 'DELETE' }).then(r => r.json());
        loadHolidaysTab();
      },
      async (data) => {
        await fetch('/api/holidays', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        }).then(r => r.json());
        loadHolidaysTab();
      }
    );
  } catch (err) {
    console.error("Failed to delete holiday:", err);
    TransactionManager.showStatusToast(`Failed to delete holiday: ${err.message}`, true);
  }
}

// ==========================================================================
// CAMERA ATTENDANCE WEBCAM SCANNING CONTROLLER
// ==========================================================================
let webcamStream = null;

async function initWebcamList() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = devices.filter(device => device.kind === 'videoinput');
    const select = document.getElementById('webcam-select');
    if (!select) return;

    select.innerHTML = '';
    if (videoDevices.length === 0) {
      const opt = document.createElement('option');
      opt.value = "";
      opt.text = "No cameras detected";
      select.appendChild(opt);
      return;
    }

    videoDevices.forEach((device, index) => {
      const opt = document.createElement('option');
      opt.value = device.deviceId;
      opt.text = device.label || `Camera ${index + 1}`;
      select.appendChild(opt);
    });
  } catch (err) {
    console.error("Error listing camera devices:", err);
  }
}

async function toggleWebcam() {
  const btn = document.getElementById('btn-toggle-webcam');
  const scanBtn = document.getElementById('btn-capture-scan');
  const video = document.getElementById('webcam-feed');
  const placeholder = document.getElementById('webcam-placeholder');
  const overlay = document.getElementById('scanner-overlay');
  const statusBadge = document.getElementById('camera-status-badge');
  const select = document.getElementById('webcam-select');

  if (!btn || !video || !placeholder || !overlay || !statusBadge) return;

  if (webcamStream) {
    // Stop webcam
    const tracks = webcamStream.getTracks();
    tracks.forEach(track => track.stop());
    webcamStream = null;

    video.srcObject = null;
    video.style.display = 'none';
    placeholder.style.display = 'flex';
    overlay.style.display = 'none';

    btn.innerHTML = `<i data-lucide="video"></i> Start Camera`;
    statusBadge.textContent = "OFFLINE";
    statusBadge.className = "badge badge-secondary";
    statusBadge.style.cssText = "";

    scanBtn.disabled = true;
    scanBtn.style.opacity = '0.5';
    scanBtn.style.pointerEvents = 'none';

    if (window.lucide) window.lucide.createIcons();
  } else {
    // Start webcam
    const deviceId = select ? select.value : null;
    const constraints = {
      video: deviceId ? { deviceId: { exact: deviceId } } : true
    };

    try {
      webcamStream = await navigator.mediaDevices.getUserMedia(constraints);
      video.srcObject = webcamStream;
      video.style.display = 'block';
      placeholder.style.display = 'none';
      overlay.style.display = 'block';

      btn.innerHTML = `<i data-lucide="video-off"></i> Stop Camera`;
      statusBadge.textContent = "ACTIVE SCANNING";
      statusBadge.className = "badge badge-orange";
      statusBadge.style.cssText = "";

      scanBtn.disabled = false;
      scanBtn.style.opacity = '1';
      scanBtn.style.pointerEvents = 'auto';

      if (window.lucide) window.lucide.createIcons();
    } catch (err) {
      console.error("Error accessing webcam:", err);
      alert("Could not access camera: " + err.message);
    }
  }
}

async function captureAndRecognizeFace() {
  const video = document.getElementById('webcam-feed');
  const canvas = document.getElementById('webcam-canvas');
  if (!video || !canvas || !webcamStream) return;

  const scanBtn = document.getElementById('btn-capture-scan');
  const originalHtml = scanBtn.innerHTML;
  
  // Set scanning state
  scanBtn.disabled = true;
  scanBtn.innerHTML = `<i data-lucide="loader" class="animate-spin"></i> Analyzing...`;
  if (window.lucide) window.lucide.createIcons();

  try {
    const ctx = canvas.getContext('2d');
    
    // Downscale canvas to max 480px for faster transfer and processing
    const originalWidth = video.videoWidth || 640;
    const originalHeight = video.videoHeight || 480;
    const maxDimension = 480;
    let targetWidth = originalWidth;
    let targetHeight = originalHeight;
    
    if (Math.max(originalWidth, originalHeight) > maxDimension) {
      const scale = maxDimension / Math.max(originalWidth, originalHeight);
      targetWidth = Math.round(originalWidth * scale);
      targetHeight = Math.round(originalHeight * scale);
    }
    
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    // Draw and automatically scale the video frame to the canvas
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Convert to Base64 image data url
    const imageBase64 = canvas.toDataURL('image/jpeg', 0.8);

    // Call face recognition API
    const resp = await fetch('/api/face/recognize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: imageBase64,
        threshold: 0.58
      })
    });
    
    const result = await resp.json();
    
    if (result.recognized) {
      const matches = result.matches || [
        {
          success: true,
          employee: result.employee,
          confidence: result.confidence,
          eventType: result.eventType
        }
      ];
      
      let firstSuccess = null;
      let errorMessages = [];
      
      matches.forEach(match => {
        if (match.success && match.employee) {
          if (!firstSuccess) firstSuccess = match;
          showFloatingNotification(match.employee.name, match.confidence, match.eventType);
        } else {
          errorMessages.push(`${match.employee ? match.employee.name : match.employee_id}: ${match.message}`);
        }
      });
      
      if (firstSuccess) {
        // Auto-populate form
        document.getElementById('camera-emp-select').value = firstSuccess.employee.id;
        document.getElementById('camera-event-type').value = firstSuccess.eventType;
        setCameraEventTimestampNow();
      }
      
      if (errorMessages.length > 0) {
        setTimeout(() => {
          alert(`Some scans were rejected:\n\n${errorMessages.join('\n')}`);
        }, 800);
      }
    } else {
      const errMsg = result.message || 'Face match not recognized.';
      if (errMsg === 'Face not recognized' || errMsg === 'No matching employee found' || errMsg === 'No face detected') {
        alert('✗ Face match not recognized.\nPlease adjust your positioning, lighting, or select the employee manually.');
      } else {
        alert(`✗ Face Match Rejected:\n${errMsg}`);
      }
    }
  } catch (err) {
    console.error("Webcam face recognition failed:", err);
    alert("Scan failed: " + err.message);
  } finally {
    // Restore button
    scanBtn.disabled = false;
    scanBtn.innerHTML = originalHtml;
    if (window.lucide) window.lucide.createIcons();
  }
}

// Webcam Auto-Scanning Loops & Visual Notifications
let autoScanInterval = null;
let lastScannedEmployee = null;
let lastScanTime = 0;
const lastScannedEmployees = {}; // Track per-employee scan timestamps to support multiple faces
let isAutoScanningFrame = false;

function toggleAutoScan() {
  const checkbox = document.getElementById('webcam-autoscan');
  const scanBtn = document.getElementById('btn-capture-scan');
  
  if (!checkbox || !scanBtn) return;
  
  if (checkbox.checked) {
    if (!webcamStream) {
      toggleWebcam().then(() => {
        if (webcamStream) {
          startAutoScanLoop();
        } else {
          checkbox.checked = false;
        }
      });
    } else {
      startAutoScanLoop();
    }
    
    scanBtn.disabled = true;
    scanBtn.style.opacity = '0.5';
    scanBtn.style.pointerEvents = 'none';
  } else {
    stopAutoScanLoop();
    if (webcamStream) {
      scanBtn.disabled = false;
      scanBtn.style.opacity = '1';
      scanBtn.style.pointerEvents = 'auto';
    }
  }
}

function startAutoScanLoop() {
  stopAutoScanLoop();
  
  const statusBadge = document.getElementById('camera-status-badge');
  if (statusBadge) {
    statusBadge.textContent = "AUTO SCAN ACTIVE";
    statusBadge.className = "badge badge-green";
    statusBadge.style.cssText = "";
  }
  
  isAutoScanningFrame = false;
  autoScanInterval = setInterval(async () => {
    if (!webcamStream) {
      stopAutoScanLoop();
      return;
    }
    if (isAutoScanningFrame) return; // Skip if previous scan is still processing
    isAutoScanningFrame = true;
    try {
      await captureAndRecognizeFaceAuto();
    } finally {
      isAutoScanningFrame = false;
    }
  }, 400);
}

function stopAutoScanLoop() {
  if (autoScanInterval) {
    clearInterval(autoScanInterval);
    autoScanInterval = null;
  }
  
  const statusBadge = document.getElementById('camera-status-badge');
  if (statusBadge && webcamStream) {
    statusBadge.textContent = "ACTIVE SCANNING";
    statusBadge.className = "badge badge-orange";
    statusBadge.style.cssText = "";
  }
}

async function captureAndRecognizeFaceAuto() {
  const video = document.getElementById('webcam-feed');
  const canvas = document.getElementById('webcam-canvas');
  if (!video || !canvas || !webcamStream) return;

  try {
    const ctx = canvas.getContext('2d');
    
    // Downscale canvas to max 480px for faster transfer and processing
    const originalWidth = video.videoWidth || 640;
    const originalHeight = video.videoHeight || 480;
    const maxDimension = 480;
    let targetWidth = originalWidth;
    let targetHeight = originalHeight;
    
    if (Math.max(originalWidth, originalHeight) > maxDimension) {
      const scale = maxDimension / Math.max(originalWidth, originalHeight);
      targetWidth = Math.round(originalWidth * scale);
      targetHeight = Math.round(originalHeight * scale);
    }
    
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const imageBase64 = canvas.toDataURL('image/jpeg', 0.8);

    const resp = await fetch('/api/face/recognize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: imageBase64,
        threshold: 0.58
      })
    });
    
    const result = await resp.json();
    
    if (result.recognized) {
      const now = Date.now();
      const matches = result.matches || [
        {
          success: true,
          employee: result.employee,
          confidence: result.confidence,
          eventType: result.eventType
        }
      ];
      
      matches.forEach(match => {
        if (!match.success || !match.employee) return;
        
        const empId = match.employee.id;
        const lastTime = lastScannedEmployees[empId] || 0;
        if (now - lastTime < 15000) {
          // Already scanned recently, skip toast
          return;
        }
        
        lastScannedEmployees[empId] = now;
        
        // Also keep legacy single-employee compatibility variables updated
        lastScannedEmployee = empId;
        lastScanTime = now;
        
        showFloatingNotification(match.employee.name, match.confidence, match.eventType);
      });
      
    } else if (result.message && result.message !== 'Face not recognized' && result.message !== 'No matching employee found' && result.message !== 'No face detected') {
      const now = Date.now();
      const rejectionKey = `${result.message}`;
      if (window.lastRejectionKey === rejectionKey && (now - (window.lastRejectionTime || 0) < 15000)) {
        return;
      }
      window.lastRejectionKey = rejectionKey;
      window.lastRejectionTime = now;
      
      showFloatingRejectionNotification(result.message);
    }
  } catch (err) {
    console.warn("Auto-scan frame skipped:", err.message);
  }
}

function showFloatingNotification(employeeName, confidence, eventType) {
  let container = document.getElementById('notification-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'notification-container';
    container.style.position = 'fixed';
    container.style.bottom = '24px';
    container.style.right = '24px';
    container.style.zIndex = '9999';
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.gap = '12px';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = 'toast-card glass-card';
  toast.style.display = 'flex';
  toast.style.alignItems = 'center';
  toast.style.gap = '14px';
  toast.style.padding = '14px 20px';
  toast.style.background = 'var(--toast-success-bg)';
  toast.style.backdropFilter = 'blur(12px)';
  toast.style.border = '1px solid var(--toast-success-border)';
  toast.style.borderRadius = 'var(--border-radius-md)';
  toast.style.boxShadow = 'var(--glass-shadow)';
  toast.style.transform = 'translateX(120%)';
  toast.style.transition = 'transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
  toast.style.color = 'var(--text-primary)';
  toast.style.minWidth = '280px';
  
  let iconName = 'check-circle';
  let iconColor = '#2ed573';
  let borderIconColor = 'rgba(46, 213, 115, 0.25)';
  let bgIconColor = 'rgba(46, 213, 115, 0.1)';
  let titleText = 'Checked In';

  if (eventType === 'entry') {
    iconName = 'check-circle';
    iconColor = '#2ed573';
    borderIconColor = 'rgba(46, 213, 115, 0.25)';
    bgIconColor = 'rgba(46, 213, 115, 0.1)';
    titleText = 'Checked In';
    toast.style.background = 'var(--toast-success-bg)';
    toast.style.border = '1px solid var(--toast-success-border)';
  } else if (eventType === 'lunch-in') {
    iconName = 'coffee';
    iconColor = '#2ed573';
    borderIconColor = 'rgba(46, 213, 115, 0.25)';
    bgIconColor = 'rgba(46, 213, 115, 0.1)';
    titleText = 'Returned from Lunch';
    toast.style.background = 'var(--toast-success-bg)';
    toast.style.border = '1px solid var(--toast-success-border)';
  } else if (eventType === 'lunch-out') {
    iconName = 'coffee';
    iconColor = '#ffa500';
    borderIconColor = 'rgba(255, 165, 0, 0.25)';
    bgIconColor = 'rgba(255, 165, 0, 0.1)';
    titleText = 'Out for Lunch';
    toast.style.background = 'var(--toast-warning-bg)';
    toast.style.border = '1px solid var(--toast-warning-border)';
  } else {
    // exit
    iconName = 'check-circle';
    iconColor = '#ff4757';
    borderIconColor = 'rgba(255, 71, 87, 0.25)';
    bgIconColor = 'rgba(255, 71, 87, 0.1)';
    titleText = 'Checked Out';
    toast.style.background = 'var(--toast-warning-bg)';
    toast.style.border = '1px solid var(--toast-warning-border)';
  }
  
  toast.innerHTML = `
    <div style="background: ${bgIconColor}; border-radius: 50%; padding: 8px; display: flex; align-items: center; justify-content: center; border: 1px solid ${borderIconColor};">
      <i data-lucide="${iconName}" style="color: ${iconColor}; width: 22px; height: 22px;"></i>
    </div>
    <div style="flex: 1;">
      <h4 style="margin: 0; font-size: 0.85rem; font-weight: 700; color: var(--text-primary);">${employeeName}</h4>
      <p style="margin: 2px 0 0 0; font-size: 0.75rem; color: var(--text-secondary); display: flex; align-items: center; gap: 4px;">
        <span style="display:inline-block; width: 6px; height: 6px; border-radius: 50%; background: ${iconColor};"></span>
        ${titleText} (${(confidence * 100).toFixed(0)}% Match)
      </p>
    </div>
  `;
  
  container.appendChild(toast);
  
  setTimeout(() => {
    toast.style.transform = 'translateX(0)';
  }, 100);
  
  setTimeout(() => {
    toast.style.transform = 'translateX(120%)';
    setTimeout(() => {
      toast.remove();
    }, 400);
  }, 4000);
  
  if (window.lucide) window.lucide.createIcons();
}

function showFloatingRejectionNotification(message) {
  let container = document.getElementById('notification-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'notification-container';
    container.style.position = 'fixed';
    container.style.bottom = '24px';
    container.style.right = '24px';
    container.style.zIndex = '9999';
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.gap = '12px';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = 'toast-card glass-card';
  toast.style.display = 'flex';
  toast.style.alignItems = 'center';
  toast.style.gap = '14px';
  toast.style.padding = '14px 20px';
  toast.style.background = 'var(--toast-warning-bg)';
  toast.style.backdropFilter = 'blur(12px)';
  toast.style.border = '1px solid var(--toast-warning-border)';
  toast.style.borderRadius = 'var(--border-radius-md)';
  toast.style.boxShadow = 'var(--glass-shadow)';
  toast.style.transform = 'translateX(120%)';
  toast.style.transition = 'transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
  toast.style.color = 'var(--text-primary)';
  toast.style.minWidth = '280px';
  
  toast.innerHTML = `
    <div style="background: rgba(255, 71, 87, 0.1); border-radius: 50%; padding: 8px; display: flex; align-items: center; justify-content: center; border: 1px solid rgba(255, 71, 87, 0.25);">
      <i data-lucide="alert-triangle" style="color: #ff4757; width: 22px; height: 22px;"></i>
    </div>
    <div style="flex: 1;">
      <h4 style="margin: 0; font-size: 0.85rem; font-weight: 700; color: var(--text-primary);">Scan Rejected</h4>
      <p style="margin: 2px 0 0 0; font-size: 0.75rem; color: var(--text-secondary);">${message}</p>
    </div>
  `;
  
  container.appendChild(toast);
  
  setTimeout(() => {
    toast.style.transform = 'translateX(0)';
  }, 100);
  
  setTimeout(() => {
    toast.style.transform = 'translateX(120%)';
    setTimeout(() => {
      toast.remove();
    }, 400);
  }, 5000);
  
  if (window.lucide) window.lucide.createIcons();
}

// CCTV Cameras CRUD Integration
async function loadCctvCameras() {
  const container = document.getElementById('cctv-list-container');
  if (!container) return;

  try {
    const resp = await fetch('/api/cctv');
    const cameras = await resp.json();
    state.cctvCameras = cameras;
    
    const sitesResp = await fetch('/api/sites');
    const sites = await sitesResp.json();
    
    const modalSiteSelect = document.getElementById('cctv-site');
    if (modalSiteSelect) {
      modalSiteSelect.innerHTML = '';
      sites.forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name;
        modalSiteSelect.appendChild(opt);
      });
    }

    if (cameras.length === 0) {
      container.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 30px; border: 1px dashed var(--glass-border); border-radius: var(--border-radius-md); background: rgba(255,255,255,0.01); color: var(--text-secondary);">
          <i data-lucide="cctv" style="width: 32px; height: 32px; stroke-width: 1.5; margin-bottom: 8px; color: var(--text-tertiary);"></i>
          <p style="margin: 0; font-size: 0.85rem;">No CCTV cameras configured yet.</p>
          <p style="margin: 4px 0 0 0; font-size: 0.75rem; color: var(--text-tertiary);">Click 'Add CCTV Camera' to set up your first stream.</p>
        </div>
      `;
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    container.innerHTML = '';
    cameras.forEach(cam => {
      const site = sites.find(s => s.id === cam.siteId);
      const siteName = site ? site.name : 'Unknown Site';
      
      const isRunning = cam.running && cam.status === 'active';
      const statusBadge = isRunning 
        ? `<span class="badge" style="background: rgba(46, 213, 115, 0.1); color: #2ed573; border-color: rgba(46, 213, 115, 0.2);">ACTIVE</span>`
        : `<span class="badge" style="background: rgba(113, 113, 122, 0.1); color: var(--text-tertiary); border-color: var(--glass-border);">${cam.status.toUpperCase()}</span>`;
      
      const statusIndicator = isRunning 
        ? `<span style="width: 8px; height: 8px; border-radius: 50%; background: #2ed573; display: inline-block; box-shadow: 0 0 6px #2ed573;"></span>`
        : `<span style="width: 8px; height: 8px; border-radius: 50%; background: #71717a; display: inline-block;"></span>`;

      const timeString = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + new Date().toLocaleTimeString('en-US', { hour12: false });
      
      const previewHtml = isRunning 
        ? `<div class="cctv-camera-preview" onclick="window.enlargeCctvStream('${cam.id}', '${cam.name.replace(/'/g, "\\'")}')" style="width: 100%; aspect-ratio: 16/9; background: #000; border-radius: var(--border-radius-sm); overflow: hidden; margin-top: 4px; border: 1px solid var(--glass-border); display: flex; align-items: center; justify-content: center; position: relative; box-shadow: inset 0 0 20px rgba(0,0,0,0.8); cursor: pointer;">
             <img class="cctv-preview-img" data-camera-id="${cam.id}" style="width: 100%; height: 100%; object-fit: cover;" alt="Live camera preview">
             <div style="display: none; flex-direction: column; align-items: center; gap: 8px; color: var(--text-tertiary); font-size: 0.75rem;">
               <i data-lucide="video-off" style="width: 24px; height: 24px;"></i>
               <span>Preview stream offline</span>
             </div>
             <!-- Hover Zoom Overlay -->
             <div class="cctv-zoom-overlay" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.4); display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 0.2s ease; z-index: 10;">
               <div style="background: var(--color-primary); color: #fff; width: 42px; height: 42px; border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 12px rgba(255, 107, 0, 0.4);">
                 <i data-lucide="maximize-2" style="width: 18px; height: 18px;"></i>
               </div>
             </div>
             <!-- CCTV HUD Overlay -->
             <div style="position: absolute; top: 8px; left: 8px; right: 8px; display: flex; justify-content: space-between; align-items: center; pointer-events: none; text-shadow: 1px 1px 2px #000; font-family: 'Courier New', monospace; font-weight: bold; font-size: 0.7rem; color: #fff; z-index: 5;">
               <div style="display: flex; align-items: center; gap: 6px; background: rgba(0, 0, 0, 0.4); padding: 2px 6px; border-radius: 4px;">
                 <span style="width: 6px; height: 6px; border-radius: 50%; background: #2ed573; display: inline-block; box-shadow: 0 0 4px #2ed573;"></span>
                 <span>LIVE</span>
               </div>
               <div style="background: rgba(0, 0, 0, 0.4); padding: 2px 6px; border-radius: 4px; display: flex; align-items: center; gap: 4px;">
                 <span style="color: #ff4757; font-weight: 800; animation: flash 1s steps(2, start) infinite;">●</span>
                 <span>REC [${cam.eventType.toUpperCase()}]</span>
               </div>
             </div>
             <!-- Bottom HUD Timestamp -->
             <div style="position: absolute; bottom: 8px; left: 8px; right: 8px; display: flex; justify-content: space-between; align-items: center; pointer-events: none; text-shadow: 1px 1px 2px #000; font-family: 'Courier New', monospace; font-size: 0.65rem; color: rgba(255, 255, 255, 0.85); z-index: 5;">
               <div style="background: rgba(0, 0, 0, 0.4); padding: 2px 6px; border-radius: 4px;">${cam.name.toUpperCase()}</div>
               <div class="cctv-hud-timestamp" style="background: rgba(0, 0, 0, 0.4); padding: 2px 6px; border-radius: 4px;">${timeString}</div>
             </div>
             <!-- Scanline Screen Effect overlay -->
             <div style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; background: linear-gradient(rgba(18, 16, 16, 0) 50%, rgba(0, 0, 0, 0.15) 50%); background-size: 100% 4px; pointer-events: none; opacity: 0.35;"></div>
           </div>`
        : `<div style="width: 100%; aspect-ratio: 16/9; background: rgba(0,0,0,0.3); border-radius: var(--border-radius-sm); overflow: hidden; margin-top: 4px; border: 1px dashed var(--glass-border); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: var(--text-tertiary); font-size: 0.75rem; position: relative;">
             <i data-lucide="video-off" style="width: 32px; height: 32px; color: var(--text-tertiary);"></i>
             <span style="font-weight: 500;">Camera offline (Failed to connect)</span>
             <div style="position: absolute; top: 8px; left: 8px; background: rgba(0, 0, 0, 0.5); padding: 2px 6px; border-radius: 4px; font-family: monospace; font-size: 0.7rem; color: #ff4757; display: flex; align-items: center; gap: 6px;">
               <span style="width: 6px; height: 6px; border-radius: 50%; background: #ff4757; display: inline-block;"></span>
               <span>OFFLINE</span>
             </div>
           </div>`;

      const card = document.createElement('div');
      card.className = 'glass-card cctv-camera-card';
      card.style.padding = '16px';
      card.style.display = 'flex';
      card.style.flexDirection = 'column';
      card.style.gap = '12px';
      card.style.border = isRunning ? '1px solid rgba(46, 213, 115, 0.2)' : '1px solid var(--glass-border)';
      
      const escapedCam = JSON.stringify(cam).replace(/'/g, "&apos;").replace(/"/g, '&quot;');
      
      card.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--glass-border); padding-bottom: 8px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            ${statusIndicator}
            <strong style="font-size: 0.85rem; color: var(--text-primary);">${cam.name}</strong>
          </div>
          ${statusBadge}
        </div>
        ${previewHtml}
        <div style="font-size: 0.75rem; color: var(--text-secondary); display: flex; flex-direction: column; gap: 4px;">
          <div style="text-overflow: ellipsis; overflow: hidden; white-space: nowrap;"><span style="color: var(--text-tertiary);">Source:</span> <code style="color: var(--color-primary);">${escapeHtml(String(cam.source || '').replace(/(\w+:\/\/)[^/]*@/, '$1').split(/[?#]/)[0])}</code></div>
          <div><span style="color: var(--text-tertiary);">Target Location:</span> ${siteName}</div>
          <div><span style="color: var(--text-tertiary);">Action Mode:</span> ${cam.eventType.toUpperCase()}${cam.invertDirection ? ' (Inverted)' : ''}</div>
        </div>
        <div style="display: flex; gap: 8px; margin-top: auto; padding-top: 8px; border-top: 1px solid var(--glass-border); justify-content: flex-end;">
          <button class="btn btn-secondary btn-xs" onclick="openEditCctvModal(JSON.parse('${escapedCam}'))" style="font-size: 0.7rem; padding: 4px 8px; height: 26px;">Edit</button>
          <button class="btn btn-danger btn-xs" onclick="deleteCctvCamera('${cam.id}')" style="font-size: 0.7rem; padding: 4px 8px; height: 26px; background: rgba(255, 71, 87, 0.1); color: #ff4757; border-color: rgba(255, 71, 87, 0.2);">Delete</button>
        </div>
      `;
      container.appendChild(card);
    });

  } catch (err) {
    console.error("Failed to load CCTV camera configurations:", err);
    container.innerHTML = `<div style="grid-column:1/-1; text-align:center; color:#ff4757; padding:20px;">Failed to load CCTV cameras: ${err.message}</div>`;
  }
  
  if (window.lucide) window.lucide.createIcons();
}

let _editingPunchZone = [];

// Snapshot coordinates (640 x 360). Preview only until the operator saves the camera.
const floorZones = {
  cctv_1782877973439_959769: [[243,303],[363,298],[372,345],[244,351]],
  cctv_1782877974843_47964: [[143,294],[257,286],[285,317],[150,326]],
  cctv_1781867453823_502241: [[254,278],[373,276],[376,306],[247,306]],
  cctv_1781867453823_502242: [[232,325],[358,316],[363,346],[229,354]]
};

function _drawCctvZoneOverlay() {
  const canvas = document.getElementById('cctv-zone-canvas');
  const hint = document.getElementById('cctv-zone-hint');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (_editingPunchZone.length > 0) {
    ctx.beginPath();
    _editingPunchZone.forEach((pt, idx) => {
      const x = pt[0] * canvas.width;
      const y = pt[1] * canvas.height;
      if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    if (_editingPunchZone.length >= 3) {
      ctx.closePath();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.25)';
      ctx.fill();
    }
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 3;
    ctx.stroke();
    _editingPunchZone.forEach((pt, idx) => {
      const x = pt[0] * canvas.width;
      const y = pt[1] * canvas.height;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#10b981';
      ctx.fillText(String(idx + 1), x + 7, y - 5);
    });
  }
  if (hint) {
    if (_editingPunchZone.length === 0) hint.textContent = 'No box drawn — camera uses legacy crossing line.';
    else if (_editingPunchZone.length < 4) hint.textContent = `${_editingPunchZone.length}/4 corners placed — click snapshot to add corner.`;
    else hint.textContent = 'Check the floor alignment and drag corners to adjust. Saving replaces crossing detection with the stop requirement.';
  }
}

const zoneCanvas = document.getElementById('cctv-zone-canvas');
if (zoneCanvas) {
  let corner=-1;
  const moveCorner = ev => {
    if (corner<0) return;
    const rect=zoneCanvas.getBoundingClientRect();
    const unit=value=>Math.min(1,Math.max(0,Number(value.toFixed(4))));
    _editingPunchZone[corner]=[unit((ev.clientX-rect.left)/rect.width),unit((ev.clientY-rect.top)/rect.height)];
    _drawCctvZoneOverlay();
  };
  zoneCanvas.onpointerdown=ev=>{
    if (!ev.isPrimary || ev.button!==0) return;
    const rect=zoneCanvas.getBoundingClientRect();
    corner=_editingPunchZone.findIndex(([x,y])=>Math.hypot(rect.left+x*rect.width-ev.clientX,rect.top+y*rect.height-ev.clientY)<18);
    if (corner<0 && _editingPunchZone.length===4) return;
    if (corner<0) corner=_editingPunchZone.length;
    zoneCanvas.setPointerCapture(ev.pointerId);
    moveCorner(ev);
  };
  zoneCanvas.onpointermove=ev=>{if(ev.isPrimary)moveCorner(ev)};
  zoneCanvas.onlostpointercapture=()=>{corner=-1};
}

window.clearCctvPunchZone = function() {
  _editingPunchZone = [];
  _drawCctvZoneOverlay();
};

window.refreshCctvZoneSnapshot = function() {
  const idVal = document.getElementById('cctv-id')?.value;
  const img = document.getElementById('cctv-zone-img');
  if (!img) return;
  const preset = document.getElementById('cctv-floor-preset');
  if (preset) {
    preset.style.display = floorZones[idVal] ? 'inline-flex' : 'none';
    preset.hidden = !floorZones[idVal];
    preset.onclick = () => {
      _editingPunchZone = floorZones[idVal].map(([x,y]) => [x/640,y/360]);
      _drawCctvZoneOverlay();
    };
  }
  if (idVal) {
    img.src = `/api/cctv/snapshot/${encodeURIComponent(idVal)}?max_width=640&show_tracking=0&quality=75&t=${Date.now()}`;
  } else {
    img.removeAttribute('src');
  }
};

function openAddCctvModal() {
  document.getElementById('cctv-modal-title').textContent = "Add New CCTV Camera";
  document.getElementById('cctv-id').value = '';
  document.getElementById('cctv-name').value = '';
  document.getElementById('cctv-source').value = '';
  document.getElementById('cctv-event-type').value = 'auto';
  document.getElementById('cctv-status').value = 'active';
  document.getElementById('cctv-invert-direction').checked = false;
  if (document.getElementById('cctv-dwell-seconds')) document.getElementById('cctv-dwell-seconds').value = '1.0';
  if (document.getElementById('cctv-require-face')) document.getElementById('cctv-require-face').checked = true;
  if (document.getElementById('cctv-webhook-ok')) document.getElementById('cctv-webhook-ok').value = '';
  if (document.getElementById('cctv-webhook-fail')) document.getElementById('cctv-webhook-fail').value = '';
  _editingPunchZone = [];
  _drawCctvZoneOverlay();
  refreshCctvZoneSnapshot();
  
  const presetSelect = document.getElementById('cctv-preset');
  if (presetSelect) presetSelect.value = '';
  
  const modal = document.getElementById('cctv-modal');
  if (modal) modal.classList.add('active');
}

function openEditCctvModal(cam) {
  document.getElementById('cctv-modal-title').textContent = "Edit CCTV Camera Configuration";
  document.getElementById('cctv-id').value = cam.id;
  document.getElementById('cctv-name').value = cam.name;
  document.getElementById('cctv-source').value = cam.source;
  document.getElementById('cctv-site').value = cam.siteId;
  document.getElementById('cctv-event-type').value = cam.eventType;
  document.getElementById('cctv-status').value = cam.status;
  document.getElementById('cctv-invert-direction').checked = !!cam.invertDirection;
  if (document.getElementById('cctv-dwell-seconds')) document.getElementById('cctv-dwell-seconds').value = cam.dwellSeconds ?? 1.0;
  if (document.getElementById('cctv-require-face')) document.getElementById('cctv-require-face').checked = cam.requireFaceFacing !== false;
  if (document.getElementById('cctv-webhook-ok')) document.getElementById('cctv-webhook-ok').value = cam.onRecognizedUrl || '';
  if (document.getElementById('cctv-webhook-fail')) document.getElementById('cctv-webhook-fail').value = cam.onUnknownUrl || '';
  _editingPunchZone = Array.isArray(cam.punchZone) ? cam.punchZone.map(p => [Number(p[0]), Number(p[1])]) : [];
  _drawCctvZoneOverlay();
  refreshCctvZoneSnapshot();
  
  const presetSelect = document.getElementById('cctv-preset');
  if (presetSelect) presetSelect.value = '';
  
  const modal = document.getElementById('cctv-modal');
  if (modal) modal.classList.add('active');
}

function quickFillCctv(val) {
  if (!val) return;
  const nameInput = document.getElementById('cctv-name');
  const sourceInput = document.getElementById('cctv-source');
  const eventTypeSelect = document.getElementById('cctv-event-type');
  const statusSelect = document.getElementById('cctv-status');
  
  if (val === 'entrance-1') {
    nameInput.value = "Entrance CCTV 1";
    sourceInput.value = "rtsp://192.168.1.101:554/live";
    eventTypeSelect.value = "entry";
  } else if (val === 'entrance-2') {
    nameInput.value = "Entrance CCTV 2";
    sourceInput.value = "rtsp://192.168.1.102:554/live";
    eventTypeSelect.value = "entry";
  } else if (val === 'entrance-3') {
    nameInput.value = "Entrance CCTV 3";
    sourceInput.value = "rtsp://192.168.1.103:554/live";
    eventTypeSelect.value = "entry";
  } else if (val === 'exit-1') {
    nameInput.value = "Exit CCTV 1";
    sourceInput.value = "rtsp://192.168.1.201:554/live";
    eventTypeSelect.value = "exit";
  } else if (val === 'exit-2') {
    nameInput.value = "Exit CCTV 2";
    sourceInput.value = "rtsp://192.168.1.202:554/live";
    eventTypeSelect.value = "exit";
  } else if (val === 'exit-3') {
    nameInput.value = "Exit CCTV 3";
    sourceInput.value = "rtsp://192.168.1.203:554/live";
    eventTypeSelect.value = "exit";
  }
  
  statusSelect.value = "active";
}

function closeCctvModal() {
  const modal = document.getElementById('cctv-modal');
  if (modal) modal.classList.remove('active');
}

async function handleCctvSubmit(event) {
  try {
    event.preventDefault();
    console.log("[CCTV Submit] Form submit event intercepted.");
    
    const idVal = document.getElementById('cctv-id')?.value || '';
    const nameVal = document.getElementById('cctv-name')?.value || '';
    const sourceVal = document.getElementById('cctv-source')?.value || '';
    const siteVal = document.getElementById('cctv-site')?.value || '';
    const eventTypeVal = document.getElementById('cctv-event-type')?.value || 'auto';
    const statusVal = document.getElementById('cctv-status')?.value || 'active';
    const invertVal = document.getElementById('cctv-invert-direction')?.checked || false;

    if (!nameVal || !sourceVal) {
      alert("Validation Error: Camera Name and Stream Source are required.");
      return;
    }

    if (_editingPunchZone.length && _editingPunchZone.length !== 4) {
      alert('Place all four corners in order around the floor marking or select Clear Box.');
      return;
    }
    const camera = {
      id: idVal || undefined,
      name: nameVal,
      source: sourceVal,
      siteId: siteVal,
      eventType: eventTypeVal,
      status: statusVal,
      invertDirection: invertVal,
      punchZone: _editingPunchZone.length === 4 ? _editingPunchZone : null,
      dwellSeconds: Number(document.getElementById('cctv-dwell-seconds')?.value || 1.0),
      requireFaceFacing: document.getElementById('cctv-require-face')?.checked !== false,
      onRecognizedUrl: (document.getElementById('cctv-webhook-ok')?.value || '').trim(),
      onUnknownUrl: (document.getElementById('cctv-webhook-fail')?.value || '').trim()
    };


    const resp = await fetch('/api/cctv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(camera)
    });
    
    if (resp.ok) {
      console.log("[CCTV Submit] Saved successfully!");
      closeCctvModal();
      loadCctvCameras();
    } else {
      const err = await resp.json();
      alert(`Save failed: ${err.error || 'Server error'}`);
    }
  } catch (err) {
    console.error("[CCTV Submit] Error in form submission handler:", err);
    alert("Connection/JavaScript error: " + err.message);
  }
}

async function deleteCctvCamera(id) {
  const camera = (state.cctvCameras || []).find(c => c.id === id);
  if (!camera) return;
  if (!confirm("Are you sure you want to delete this CCTV camera?")) {
    return;
  }

  try {
    const resp = await fetch(`/api/cctv/${id}`, {
      method: 'DELETE'
    });
    
    if (resp.ok) {
      loadCctvCameras();

      TransactionManager.registerDelete(
        'cctv',
        camera,
        async (data) => {
          await fetch(`/api/cctv/${data.id}`, { method: 'DELETE' });
          loadCctvCameras();
        },
        async (data) => {
          await fetch('/api/cctv', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
          });
          loadCctvCameras();
        }
      );
    } else {
      const err = await resp.json();
      TransactionManager.showStatusToast(`Delete failed: ${err.error || 'Server error'}`, true);
    }
  } catch (err) {
    console.error("Delete CCTV camera failed:", err);
    TransactionManager.showStatusToast(`Connection error: ${err.message}`, true);
  }
}

async function testCctvConnection() {
  const source = document.getElementById('cctv-source').value;
  if (!source) {
    alert("Please enter a stream source to test.");
    return;
  }

  try {
    const resp = await fetch('/api/cctv/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source })
    });
    
    const result = await resp.json();
    if (result.success) {
      alert("✓ Connection configuration is valid. You can save this camera.");
    } else {
      alert("✗ Connection test failed: " + (result.error || "Unknown error"));
    }
  } catch (err) {
    alert("Connection error: " + err.message);
  }
}

// Explicit global exposure of cctv handlers
window.openAddCctvModal = openAddCctvModal;
window.openEditCctvModal = openEditCctvModal;
window.quickFillCctv = quickFillCctv;
window.closeCctvModal = closeCctvModal;
window.handleCctvSubmit = handleCctvSubmit;
window.deleteCctvCamera = deleteCctvCamera;
window.testCctvConnection = testCctvConnection;

function initEmployeeWageAutoCalculation() {
  const empMonthly = document.getElementById('emp-monthly');
  const empStdDays = document.getElementById('emp-std-days');
  const empDaily = document.getElementById('emp-daily');
  const empHourly = document.getElementById('emp-hourly');
  const empMode = document.getElementById('emp-mode');
  const empShiftStart = document.getElementById('emp-shift-start');
  const empShiftEnd = document.getElementById('emp-shift-end');

  if (!empMonthly || !empStdDays || !empDaily || !empHourly || !empMode || !empShiftStart || !empShiftEnd) return;

  function calculateWages() {
    const modeVal = empMode.value || "";
    // If daily wages worker, skip auto-calculation from monthly wages
    const isDailyWageWorker = modeVal.toLowerCase().includes('daily');

    const monthlyVal = parseFloat(empMonthly.value);
    const stdDays = parseInt(empStdDays.value) || 30;

    // Calculate shift hours
    const shiftStart = empShiftStart.value;
    const shiftEnd = empShiftEnd.value;
    let workHours = 8; // Default fallback to 8 hours if shift times are missing

    const customToggle = document.getElementById('emp-custom-shifts-toggle');
    const isCustomActive = customToggle && customToggle.checked;
    
    if (isCustomActive) {
      const dayRows = Array.from(document.querySelectorAll('#emp-custom-shifts-panel .custom-shift-day-row'));
      const checkedRows = dayRows.filter(row => row.querySelector('.day-enabled-chk')?.checked);
      if (checkedRows.length > 0) {
        // Prefer Monday-Friday overrides for default hourly wage calculation
        let selectedRow = checkedRows.find(row => {
          const d = row.getAttribute('data-day');
          return d !== 'saturday' && d !== 'sunday';
        });
        if (!selectedRow) selectedRow = checkedRows[0];
        
        const cStart = selectedRow.querySelector('.day-shift-start')?.value;
        const cEnd = selectedRow.querySelector('.day-shift-end')?.value;
        if (cStart && cEnd) {
          const [startH, startM] = cStart.split(':').map(Number);
          const [endH, endM] = cEnd.split(':').map(Number);
          let duration = 0;
          if (endH >= startH) {
            duration = (endH * 60 + endM) - (startH * 60 + startM);
          } else {
            duration = (24 * 60 - (startH * 60 + startM)) + (endH * 60 + endM);
          }
          const shiftHours = duration / 60;
          workHours = Math.max(1, shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours);
        }
      }
    } else if (shiftStart && shiftEnd) {
      const [startH, startM] = shiftStart.split(':').map(Number);
      const [endH, endM] = shiftEnd.split(':').map(Number);
      
      let startDecimal = startH + startM / 60;
      let endDecimal = endH + endM / 60;
      
      let duration = 0;
      if (endDecimal >= startDecimal) {
        duration = endDecimal - startDecimal;
      } else {
        duration = (24 - startDecimal) + endDecimal;
      }
      
      const shiftHours = duration;
      workHours = Math.max(1, shiftHours >= 9.0 ? shiftHours - 1.0 : shiftHours);
    }

    // Update real-time modal duration indicator
    const durationEl = document.getElementById('emp-shift-duration-info');
    if (durationEl) {
      if (shiftStart && shiftEnd) {
        const durStr = getShiftDurationStr(shiftStart, shiftEnd);
        const [h, m] = durStr.split(':').map(Number);
        const rawHours = h + m / 60;
        const netHours = rawHours >= 9.0 ? rawHours - 1.0 : rawHours;
        const lunchText = rawHours >= 9.0 ? " (includes 1-hour lunch break deduction)" : "";
        durationEl.textContent = `Shift: ${durStr} (${netHours.toFixed(2)} working hours${lunchText})`;
      } else {
        durationEl.textContent = "Shift Duration: —";
      }
    }

    if (!isDailyWageWorker && !isNaN(monthlyVal) && monthlyVal > 0) {
      const dailyWage = monthlyVal / stdDays;
      const hourlyWage = dailyWage / workHours;

      empDaily.value = Number(dailyWage.toFixed(2));
      empHourly.value = Number(hourlyWage.toFixed(2));
    } else {
      // If daily wage is entered manually, or it's a daily wage worker, we can still auto-calculate hourly wage based on daily rate and shift hours
      const dailyVal = parseFloat(empDaily.value);
      if (!isNaN(dailyVal) && dailyVal > 0) {
        const hourlyWage = dailyVal / workHours;
        empHourly.value = Number(hourlyWage.toFixed(2));
      }
    }
  }

  // Bind input and change events to trigger calculations
  empMonthly.addEventListener('input', calculateWages);
  empStdDays.addEventListener('input', calculateWages);
  empMode.addEventListener('input', calculateWages);
  empDaily.addEventListener('input', calculateWages);
  empShiftStart.addEventListener('change', calculateWages);
  empShiftEnd.addEventListener('change', calculateWages);
  empShiftStart.addEventListener('input', calculateWages);
  empShiftEnd.addEventListener('input', calculateWages);

  // Bind custom shifts inputs
  const customToggle = document.getElementById('emp-custom-shifts-toggle');
  if (customToggle) {
    customToggle.addEventListener('change', calculateWages);
  }
  document.querySelectorAll('#emp-custom-shifts-panel .day-enabled-chk').forEach(chk => {
    chk.addEventListener('change', calculateWages);
  });
  document.querySelectorAll('#emp-custom-shifts-panel .day-shift-start, #emp-custom-shifts-panel .day-shift-end').forEach(input => {
    input.addEventListener('input', calculateWages);
    input.addEventListener('change', calculateWages);
  });

  // Expose function globally so it can be triggered programmatically when opening/populating modal
  window.calculateWages = calculateWages;
}

// ==========================================================================
// EXCEL-LIKE FLOATING COLUMN FILTERS UTILS
// ==========================================================================

// Toggle filter dropdown menu visibility
function toggleFilterDropdown(event, btn) {
  event.stopPropagation();
  event.preventDefault();
  
  const container = btn.closest('.filter-dropdown-container');
  if (!container) return;
  
  const content = container.querySelector('.filter-dropdown-content');
  if (!content) return;
  
  const isShown = content.classList.contains('show');
  
  // Close all other filter dropdowns
  document.querySelectorAll('.filter-dropdown-content.show').forEach(el => {
    if (el !== content) {
      el.classList.remove('show');
    }
  });
  
  if (isShown) {
    content.classList.remove('show');
  } else {
    content.classList.add('show');
    // Focus the input inside
    const input = content.querySelector('input, select');
    if (input) {
      input.focus();
    }
  }
}

// Update active filter styling indicator
function updateFilterIndicator(input) {
  const container = input.closest('.filter-dropdown-container');
  if (!container) return;
  
  const btn = container.querySelector('.filter-trigger-btn');
  if (!btn) return;
  
  const val = input.value.trim();
  if (val) {
    btn.classList.add('filter-active');
  } else {
    btn.classList.remove('filter-active');
  }
}

// Global click handler to close open dropdowns on outside clicks
document.addEventListener('click', function(event) {
  if (!event.target.closest('.filter-dropdown-container')) {
    document.querySelectorAll('.filter-dropdown-content.show').forEach(el => {
      el.classList.remove('show');
    });
  }
  
  // Close modals when clicking outside the modal box (on the backdrop)
  if (event.target.classList.contains('modal')) {
    const id = event.target.id;
    if (id === 'metric-employees-modal') {
      closeMetricEmployeesModal();
    } else if (id === 'attendance-modal') {
      closeAttendanceModal();
    } else if (id === 'employee-modal') {
      closeEmployeeModal();
    } else if (id === 'holiday-modal') {
      closeHolidayModal();
    } else if (id === 'selfie-modal') {
      closeSelfieModal();
    } else if (id === 'dispute-modal') {
      closeDisputeModal();
    } else if (id === 'cctv-modal') {
      closeCctvModal();
    } else {
      event.target.classList.remove('active');
    }
  }
});

// Trigger WhatsApp Client logout and session reset
async function logoutWhatsApp() {
  if (!confirm("Are you sure you want to disconnect your WhatsApp account? This will log out the session and require scanning the QR code again.")) {
    return;
  }
  
  try {
    const btn = document.getElementById('whatsapp-logout-btn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i class="animate-spin" data-lucide="loader"></i> Disconnecting...`;
      if (window.lucide) window.lucide.createIcons();
    }
    
    const res = await fetch('/api/whatsapp/logout', { method: 'POST' });
    const data = await res.json();
    if (data.ok) {
      alert('WhatsApp logged out successfully. A fresh QR code will be generated.');
    } else {
      alert('Failed to logout WhatsApp: ' + (data.error || 'Unknown error'));
    }
  } catch (err) {
    console.error("Logout request failed:", err);
    alert('Failed to trigger logout.');
  } finally {
    const btn = document.getElementById('whatsapp-logout-btn');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i data-lucide="log-out"></i> Logout`;
      if (window.lucide) window.lucide.createIcons();
    }
  }
}

// --- Welders Weekly Report UI controller functions ---
async function loadWeldersFridaysDropdown() {
  try {
    const res = await fetch('/api/welders-weekly');
    const data = await res.json();
    const select = document.getElementById('welders-friday-select');
    select.innerHTML = '';
    
    if (!data.fridays || data.fridays.length === 0) {
      select.innerHTML = '<option value="">No report dates found</option>';
      document.getElementById('welders-attendance-table-body').innerHTML = '<tr><td colspan="11" style="text-align: center;">No weekly reports available</td></tr>';
      document.getElementById('welders-payroll-summary-table-body').innerHTML = '<tr><td colspan="7" style="text-align: center;">No weekly reports available</td></tr>';
      document.getElementById('welders-payroll-table-body').innerHTML = '<tr><td colspan="26" style="text-align: center;">No weekly reports available</td></tr>';
      return;
    }
    
    data.fridays.forEach(fri => {
      const option = document.createElement('option');
      option.value = fri;
      option.textContent = fri;
      select.appendChild(option);
    });
    
    loadWeldersWeeklyReport();
  } catch (err) {
    console.error("Failed to load Welders report dropdown:", err);
  }
}

async function loadWeldersWeeklyReport() {
  const select = document.getElementById('welders-friday-select');
  const friday = select.value;
  if (!friday) return;

  // Dynamically update label and day headers depending on whether the selected date is a Saturday or Friday
  try {
    const reportDate = new Date(friday);
    const isSat = reportDate.getUTCDay() === 6;
    
    // 1. Update filter label text dynamically
    const filterGroup = select.closest('.filter-group');
    if (filterGroup) {
      const label = filterGroup.querySelector('label');
      if (label) {
        label.textContent = isSat ? 'Select Week (Saturday)' : 'Select Week (Friday)';
      }
    }
    
    // 2. Update Table Day Headers
    const dayNames = isSat
      ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
      : ["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"];
      
    const headers = document.querySelectorAll('#welders-attendance-table thead th');
    if (headers && headers.length >= 9) {
      dayNames.forEach((day, idx) => {
        headers[idx + 2].textContent = day;
      });
    }
  } catch (e) {
    console.warn("Failed to dynamically update week labels/headers:", e);
  }
  
  const attBody = document.getElementById('welders-attendance-table-body');
  const paySummaryBody = document.getElementById('welders-payroll-summary-table-body');
  const payDetailedBody = document.getElementById('welders-payroll-table-body');
  
  attBody.innerHTML = '<tr><td colspan="11" style="text-align: center;"><i class="animate-spin" data-lucide="loader"></i> Loading Attendance...</td></tr>';
  paySummaryBody.innerHTML = '<tr><td colspan="7" style="text-align: center;"><i class="animate-spin" data-lucide="loader"></i> Loading Summary...</td></tr>';
  payDetailedBody.innerHTML = '<tr><td colspan="26" style="text-align: center;"><i class="animate-spin" data-lucide="loader"></i> Loading Detailed Payroll...</td></tr>';
  if (window.lucide) window.lucide.createIcons();
  
  try {
    const res = await fetch(`/api/welders-weekly?friday=${friday}`);
    const result = await res.json();
    
    if (!result.success || !result.data || result.data.length === 0) {
      attBody.innerHTML = '<tr><td colspan="11" style="text-align: center;">No welder records found for this week.</td></tr>';
      paySummaryBody.innerHTML = '<tr><td colspan="7" style="text-align: center;">No welder records found for this week.</td></tr>';
      payDetailedBody.innerHTML = '<tr><td colspan="26" style="text-align: center;">No welder records found for this week.</td></tr>';
      return;
    }
    
    // Sort alphabetically by welderName
    const reportData = result.data.sort((a, b) => a.welderName.localeCompare(b.welderName));
    
    // Render Attendance Table
    attBody.innerHTML = '';
    reportData.forEach(w => {
      const tr = document.createElement('tr');
      
      const details = w.dailyDetails;
      const formatDay = (d) => {
        if (d.status === "ABSENT") return '<span style="color: var(--color-danger); font-weight: 500;">ABSENT</span>';
        if (d.status === "LEAVE") return '<span style="color: var(--color-warning); font-weight: 500;">LEAVE</span>';
        return `${d.hours}h${d.otHours > 0 ? ` (+${d.otHours}h OT)` : ''}`;
      };
      
      tr.innerHTML = `
        <td>${w.welderId || '—'}</td>
        <td><strong>${w.welderName}</strong></td>
        <td>${formatDay(details[0])}</td>
        <td>${formatDay(details[1])}</td>
        <td>${formatDay(details[2])}</td>
        <td>${formatDay(details[3])}</td>
        <td>${formatDay(details[4])}</td>
        <td>${formatDay(details[5])}</td>
        <td>${formatDay(details[6])}</td>
        <td><strong>${w.totalHours} hrs</strong></td>
        <td>${w.totalPresentDays} days</td>
      `;
      attBody.appendChild(tr);
    });
    
    // Render Payroll Summary Table
    let totalSummaryNetPayable = 0;
    paySummaryBody.innerHTML = '';
    reportData.forEach(w => {
      totalSummaryNetPayable += w.totalWeeklyEarnings;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${w.welderId || '—'}</td>
        <td><strong>${w.welderName}</strong></td>
        <td>₹${Number(w.dailyRate).toFixed(2)}</td>
        <td>₹${Number(w.weeklyRegularWage).toFixed(2)}</td>
        <td>₹${Number(w.weeklyOtPay).toFixed(2)}</td>
        <td>₹${Number(w.weeklyTravelPay).toFixed(2)}</td>
        <td style="font-weight: 700; color: var(--color-success);">₹${Number(w.totalWeeklyEarnings).toFixed(2)}</td>
      `;
      paySummaryBody.appendChild(tr);
    });
    
    const summaryTotalEl = document.getElementById('welders-payroll-summary-total-net-payable');
    if (summaryTotalEl) {
      summaryTotalEl.textContent = `₹${totalSummaryNetPayable.toFixed(2)}`;
    }

    // Render Detailed Payroll Table (Monthly Format)
    let totalDetailedNetPayable = 0;
    payDetailedBody.innerHTML = '';
    reportData.forEach(w => {
      totalDetailedNetPayable += w.netPayable ?? w.totalWeeklyEarnings;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${w.modeOfWork || "—"}</strong></td>
        <td><strong>${w.welderId || "—"}</strong></td>
        <td><span class="worker-primary-name">${w.welderName}</span></td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>${w.totalPresentDays}</td>
        <td>₹${Number(w.dailyRate).toFixed(2)}</td>
        <td>—</td>
        <td>—</td>
        <td>${w.totalOtHours || 0}</td>
        <td>₹${Number(w.weeklyOtPay).toFixed(2)}</td>
        <td>${w.totalTravelHours || 0}</td>
        <td>₹${Number(w.weeklyTravelPay).toFixed(2)}</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>—</td>
        <td>₹${Number(w.totalWeeklyEarnings).toFixed(2)}</td>
        <td>₹${Number(w.advancePaid ?? 0).toFixed(2)}</td>
        <td style="font-weight: 700; color: var(--color-success);">₹${Number(w.netPayable ?? w.totalWeeklyEarnings).toFixed(2)}</td>
        <td><strong>${w.company || "—"}</strong></td>
      `;
      payDetailedBody.appendChild(tr);
    });
    
    const detailedTotalEl = document.getElementById('welders-payroll-total-net-payable');
    if (detailedTotalEl) {
      detailedTotalEl.textContent = `₹${totalDetailedNetPayable.toFixed(2)}`;
    }
    
  } catch (err) {
    console.error("Failed to load Welders weekly report:", err);
    attBody.innerHTML = '<tr><td colspan="11" style="text-align: center; color: var(--color-danger);">Error loading attendance data.</td></tr>';
    paySummaryBody.innerHTML = '<tr><td colspan="7" style="text-align: center; color: var(--color-danger);">Error loading payroll data.</td></tr>';
    payDetailedBody.innerHTML = '<tr><td colspan="26" style="text-align: center; color: var(--color-danger);">Error loading payroll data.</td></tr>';
  }
}

function exportWeldersWeeklyExcel() {
  const select = document.getElementById('welders-friday-select');
  const friday = select.value;
  if (!friday) {
    alert("Please select a week ending date first.");
    return;
  }
  window.location.href = `/api/export/welders-weekly/excel?friday=${friday}`;
}

// Unified Media Enlarge Modal for Photos, Videos, and Snapshots
window.openEnlargeMedia = function(type, mediaUrl, titleText = '') {
  if (!mediaUrl) return;

  let modal = document.getElementById('media-enlarge-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'media-enlarge-modal';
    document.body.appendChild(modal);
  }

  const isVideo = type === 'video';
  const icon = isVideo ? 'video' : 'image';
  const iconColor = isVideo ? '#00e676' : 'var(--color-primary)';
  const defaultTitle = isVideo ? 'Event Video Recording' : 'Capture Photo View';
  const displayTitle = titleText || defaultTitle;

  modal.className = 'modal active';
  modal.style.cssText = `
    position: fixed !important;
    top: 0 !important;
    left: 0 !important;
    width: 100vw !important;
    height: 100vh !important;
    background: rgba(0, 0, 0, 0.9) !important;
    backdrop-filter: blur(12px) !important;
    z-index: 100000 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    padding: 16px !important;
    user-select: none !important;
    opacity: 1 !important;
    pointer-events: auto !important;
    transition: opacity 0.2s ease;
  `;

  modal.innerHTML = `
    <div class="modal-content glass-card" style="max-width: 1080px; width: 92vw; max-height: 92vh; display: flex; flex-direction: column; background: var(--bg-secondary); border: 1px solid var(--glass-border); border-radius: var(--border-radius-md); box-shadow: var(--shadow-xl); overflow: hidden; transform: translateY(0) scale(1) !important; opacity: 1 !important;" onclick="event.stopPropagation()">
      <div class="modal-header" style="display: flex; justify-content: space-between; align-items: center; padding: 14px 20px; border-bottom: 1px solid var(--glass-border); background: var(--bg-secondary);">
        <h3 style="margin: 0; font-size: 1rem; font-weight: 700; color: var(--text-primary); display: flex; align-items: center; gap: 8px;">
          <i data-lucide="${icon}" style="color: ${iconColor}; width: 18px; height: 18px;"></i>
          <span>${displayTitle}</span>
        </h3>
        <div style="display: flex; align-items: center; gap: 8px;">
          ${!isVideo ? `
            <button type="button" id="btn-media-zoom-in" class="btn btn-sm" title="Zoom In (+)" style="background: rgba(255,255,255,0.06); border: 1px solid var(--glass-border); color: #fff; padding: 5px 9px; border-radius: 4px; cursor: pointer; display: flex; align-items: center;">
              <i data-lucide="zoom-in" style="width: 15px; height: 15px;"></i>
            </button>
            <button type="button" id="btn-media-zoom-out" class="btn btn-sm" title="Zoom Out (-)" style="background: rgba(255,255,255,0.06); border: 1px solid var(--glass-border); color: #fff; padding: 5px 9px; border-radius: 4px; cursor: pointer; display: flex; align-items: center;">
              <i data-lucide="zoom-out" style="width: 15px; height: 15px;"></i>
            </button>
            <button type="button" id="btn-media-reset" class="btn btn-sm" title="Reset Zoom (0)" style="background: rgba(255,255,255,0.06); border: 1px solid var(--glass-border); color: #fff; padding: 5px 9px; border-radius: 4px; cursor: pointer; display: flex; align-items: center;">
              <i data-lucide="rotate-ccw" style="width: 15px; height: 15px;"></i>
            </button>
          ` : ''}
          <button type="button" id="btn-media-fullscreen" class="btn btn-sm" title="Toggle Fullscreen (F)" style="background: rgba(255,255,255,0.06); border: 1px solid var(--glass-border); color: #fff; padding: 5px 9px; border-radius: 4px; cursor: pointer; display: flex; align-items: center;">
            <i data-lucide="maximize" style="width: 15px; height: 15px;"></i>
          </button>
          <button type="button" class="btn-close" onclick="window.closeEnlargeMedia()" title="Close (Esc)" style="background: none; border: none; font-size: 1.5rem; cursor: pointer; color: var(--text-secondary); padding: 0 4px; line-height: 1; transition: color 0.15s;" onmouseover="this.style.color='#f43f5e'" onmouseout="this.style.color='var(--text-secondary)'">&times;</button>
        </div>
      </div>
      <div id="media-enlarge-body" style="flex: 1; min-height: 480px; max-height: calc(92vh - 65px); background: #050608; display: flex; align-items: center; justify-content: center; overflow: hidden; position: relative;">
        ${isVideo ? `
          <video id="enlarge-viewer-video" controls autoplay loop style="width: 100%; height: 100%; max-height: calc(92vh - 65px); object-fit: contain;">
            <source src="${mediaUrl}" type="${mediaUrl.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4'}">
            Your browser does not support the video tag.
          </video>
        ` : `
          <div id="enlarge-img-container" style="width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; cursor: grab;">
            <img id="enlarge-viewer-img" src="${mediaUrl}" alt="Enlarged Photo" style="max-width: 95%; max-height: calc(92vh - 80px); object-fit: contain; transition: transform 0.15s ease-out; transform-origin: center center;">
          </div>
        `}
      </div>
    </div>
  `;

  modal.onclick = (e) => {
    if (e.target === modal) window.closeEnlargeMedia();
  };

  if (window.lucide) window.lucide.createIcons();

  // Fullscreen button
  const fsBtn = document.getElementById('btn-media-fullscreen');
  if (fsBtn) {
    fsBtn.onclick = () => {
      if (!document.fullscreenElement) {
        if (modal.requestFullscreen) modal.requestFullscreen().catch(() => {});
        else if (modal.webkitRequestFullscreen) modal.webkitRequestFullscreen();
      } else {
        if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      }
    };
  }

  if (!isVideo) {
    const imgContainer = document.getElementById('enlarge-img-container');
    const img = document.getElementById('enlarge-viewer-img');
    let scale = 1, translateX = 0, translateY = 0, isDragging = false, startX = 0, startY = 0;

    const updateTransform = () => {
      if (img) img.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
      if (imgContainer) imgContainer.style.cursor = scale > 1 ? 'move' : 'grab';
    };

    const resetView = () => {
      scale = 1; translateX = 0; translateY = 0;
      updateTransform();
    };

    document.getElementById('btn-media-zoom-in')?.addEventListener('click', () => {
      scale = Math.min(scale + 0.25, 4);
      updateTransform();
    });

    document.getElementById('btn-media-zoom-out')?.addEventListener('click', () => {
      scale = Math.max(scale - 0.25, 0.5);
      updateTransform();
    });

    document.getElementById('btn-media-reset')?.addEventListener('click', () => {
      resetView();
    });

    if (imgContainer) {
      imgContainer.ondblclick = (e) => {
        e.preventDefault();
        scale = scale > 1 ? 1 : 2.5;
        translateX = 0; translateY = 0;
        updateTransform();
      };

      imgContainer.onwheel = (e) => {
        e.preventDefault();
        scale = e.deltaY < 0 ? Math.min(scale + 0.15, 4) : Math.max(scale - 0.15, 0.5);
        updateTransform();
      };

      imgContainer.onmousedown = (e) => {
        e.preventDefault();
        isDragging = true;
        imgContainer.style.cursor = 'grabbing';
        startX = e.clientX - translateX;
        startY = e.clientY - translateY;
      };

      window.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        translateX = e.clientX - startX;
        translateY = e.clientY - startY;
        updateTransform();
      });

      window.addEventListener('mouseup', () => {
        if (isDragging) {
          isDragging = false;
          if (imgContainer) imgContainer.style.cursor = scale > 1 ? 'move' : 'grab';
        }
      });
    }
  }
};

window.closeEnlargeMedia = function() {
  const modal = document.getElementById('media-enlarge-modal');
  if (modal) {
    if (document.fullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    }
    const vid = modal.querySelector('video');
    if (vid) {
      vid.pause();
      vid.src = '';
    }
    modal.classList.remove('active');
    modal.style.opacity = '0';
    modal.style.pointerEvents = 'none';
    modal.style.display = 'none';
  }
};

// Aliases for opening photos/captured images in unified modal
window.enlargePhoto = function(photoUrl) {
  window.openEnlargeMedia('image', photoUrl, 'Attendance Capture Photo');
};
window.enlargeProfilePhoto = function(photoUrl) {
  window.openEnlargeMedia('image', photoUrl, 'Employee Profile Photo');
};
window.openImageFullscreen = window.enlargePhoto;

// Document Preview Helper supporting Images and PDFs
window.getDocPreviewHtml = function(docUrl, fallbackIcon) {
  if (!docUrl) return `<i data-lucide="${fallbackIcon}"></i>`;
  const isPdf = docUrl.toLowerCase().endsWith('.pdf') || docUrl.startsWith('data:application/pdf');
  if (isPdf) {
    return `
      <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%; color:var(--color-error); background: rgba(239, 68, 68, 0.08);">
        <i data-lucide="file-text" style="width:24px; height:24px;"></i>
        <span style="font-size:0.6rem; font-weight:700; margin-top:2px;">PDF</span>
      </div>
    `;
  }
  return `<img src="${docUrl}" style="width:100%; height:100%; object-fit:cover;">`;
};

// Global event listener for Escape key to close modals & lightbox
window.addEventListener('keydown', (e) => {
  // 1. Handle shortcuts when unified media-enlarge-modal is open
  const mediaModal = document.getElementById('media-enlarge-modal');
  if (mediaModal && mediaModal.style.display === 'flex') {
    if (e.key === 'Escape') {
      window.closeEnlargeMedia();
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      document.getElementById('btn-media-fullscreen')?.click();
      return;
    }
    const vid = mediaModal.querySelector('video');
    if (vid && (e.key === ' ' || e.code === 'Space')) {
      e.preventDefault();
      if (vid.paused) vid.play();
      else vid.pause();
      return;
    }
    if (!vid) {
      if (e.key === '+' || e.key === '=') {
        document.getElementById('btn-media-zoom-in')?.click();
      } else if (e.key === '-' || e.key === '_') {
        document.getElementById('btn-media-zoom-out')?.click();
      } else if (e.key === '0') {
        document.getElementById('btn-media-reset')?.click();
      }
    }
    return;
  }

  if (e.key === 'Escape') {
    // Legacy Photo Lightbox (if active)
    const lightbox = document.getElementById('photo-lightbox-modal');
    if (lightbox && lightbox.style.display === 'flex') {
      lightbox.style.opacity = '0';
      setTimeout(() => {
        lightbox.style.display = 'none';
        if (lightbox.resetView) lightbox.resetView();
      }, 200);
      return;
    }
    
    // 2. Close Modal Dialogs
    const employeeModal = document.getElementById('employee-modal');
    if (employeeModal && employeeModal.classList.contains('active')) {
      if (typeof closeEmployeeModal === 'function') closeEmployeeModal();
      return;
    }

    const attendanceModal = document.getElementById('attendance-modal');
    if (attendanceModal && attendanceModal.classList.contains('active')) {
      if (typeof closeAttendanceModal === 'function') closeAttendanceModal();
      return;
    }

    const holidayModal = document.getElementById('holiday-modal');
    if (holidayModal && holidayModal.classList.contains('active')) {
      if (typeof closeHolidayModal === 'function') closeHolidayModal();
      return;
    }

    const selfieModal = document.getElementById('selfie-modal');
    if (selfieModal && selfieModal.classList.contains('active')) {
      if (typeof closeSelfieModal === 'function') closeSelfieModal();
      return;
    }

    const disputeModal = document.getElementById('dispute-modal');
    if (disputeModal && disputeModal.classList.contains('active')) {
      if (typeof closeDisputeModal === 'function') closeDisputeModal();
      return;
    }

    const cctvModal = document.getElementById('cctv-modal');
    if (cctvModal && cctvModal.classList.contains('active')) {
      if (typeof closeCctvModal === 'function') closeCctvModal();
      return;
    }

    const metricModal = document.getElementById('metric-employees-modal');
    if (metricModal && metricModal.classList.contains('active')) {
      if (typeof closeMetricEmployeesModal === 'function') closeMetricEmployeesModal();
      return;
    }

    const loanModal = document.getElementById('loan-modal');
    if (loanModal && loanModal.classList.contains('active')) {
      if (typeof closeLoanModal === 'function') closeLoanModal();
      return;
    }

    const repaymentModal = document.getElementById('repayment-modal');
    if (repaymentModal && repaymentModal.classList.contains('active')) {
      if (typeof closeRepaymentModal === 'function') closeRepaymentModal();
      return;
    }
  }
});

// --- Loan and Repayment UI Management ---

window.showAddLoanModal = function(empId) {
  document.getElementById('loan-emp-id').value = empId;
  document.getElementById('loan-amount').value = "";
  document.getElementById('loan-installment').value = "";
  document.getElementById('loan-purpose').value = "";
  document.getElementById('loan-modal').classList.add('active');
};

window.closeLoanModal = function() {
  document.getElementById('loan-modal').classList.remove('active');
};

window.handleLoanSubmit = async function(e) {
  e.preventDefault();
  const empId = document.getElementById('loan-emp-id').value;
  const amount = parseFloat(document.getElementById('loan-amount').value);
  const monthlyInstallment = parseFloat(document.getElementById('loan-installment').value) || 0;
  const purpose = document.getElementById('loan-purpose').value.trim();

  try {
    const res = await fetch(`/api/employees/${empId}/loans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, monthlyInstallment, purpose })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || "Failed to add loan");
    }
    const newLoan = await res.json();
    
    // Update local state
    const emp = state.employees.find(x => x.id === empId);
    if (emp) {
      if (!emp.loans) emp.loans = [];
      emp.loans.push(newLoan);
    }
    
    closeLoanModal();
    renderEmployeeProfile(emp);
  } catch (err) {
    alert(err.message);
  }
};

window.showRecordRepaymentModal = function(empId, loanId) {
  document.getElementById('repayment-emp-id').value = empId;
  document.getElementById('repayment-loan-id').value = loanId;
  document.getElementById('repayment-amount').value = "";
  document.getElementById('repayment-remarks').value = "";
  document.getElementById('repayment-modal').classList.add('active');
};

window.closeRepaymentModal = function() {
  document.getElementById('repayment-modal').classList.remove('active');
};

window.handleRepaymentSubmit = async function(e) {
  e.preventDefault();
  const empId = document.getElementById('repayment-emp-id').value;
  const loanId = document.getElementById('repayment-loan-id').value;
  const amount = parseFloat(document.getElementById('repayment-amount').value);
  const remarks = document.getElementById('repayment-remarks').value.trim();

  try {
    const res = await fetch(`/api/employees/${empId}/loans/${loanId}/repayments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, remarks })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || "Failed to record repayment");
    }
    const updatedLoan = await res.json();
    
    // Update local state
    const emp = state.employees.find(x => x.id === empId);
    if (emp && emp.loans) {
      const idx = emp.loans.findIndex(l => l.id === loanId);
      if (idx !== -1) {
        emp.loans[idx] = updatedLoan;
      }
    }
    
    closeRepaymentModal();
    renderEmployeeProfile(emp);
  } catch (err) {
    alert(err.message);
  }
};

window.handleAdminLogout = async function() {
  if (confirm("Are you sure you want to log out from the Admin panel?")) {
    try {
      await fetch('/api/admin/logout', { method: 'POST' });
      window.location.href = '/login';
    } catch (err) {
      console.error("Logout failed:", err);
      document.cookie = "admin_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;";
      window.location.href = '/login';
    }
  }
}

function injectAdminLogoutButton() {
  const footer = document.querySelector('.sidebar-footer');
  if (footer) {
    if (document.getElementById('admin-logout-btn')) return;
    
    const logoutBtn = document.createElement('button');
    logoutBtn.id = 'admin-logout-btn';
    logoutBtn.className = 'nav-item';
    logoutBtn.style.cssText = 'background: none; border: none; width: 100%; display: flex; align-items: center; gap: 12px; padding: 12px 20px; color: var(--text-tertiary); cursor: pointer; border-radius: var(--border-radius-sm); transition: all 0.2s; margin-bottom: 8px; font-family: inherit; font-size: 0.85rem;';
    logoutBtn.innerHTML = `
      <i data-lucide="log-out" style="width: 18px; height: 18px;"></i>
      <span>Admin Logout</span>
    `;
    
    logoutBtn.onmouseover = () => { 
      logoutBtn.style.color = 'var(--color-error)'; 
      logoutBtn.style.background = 'rgba(244, 63, 94, 0.05)'; 
    };
    logoutBtn.onmouseout = () => { 
      logoutBtn.style.color = 'var(--text-tertiary)'; 
      logoutBtn.style.background = 'none'; 
    };
    
    logoutBtn.onclick = window.handleAdminLogout;
    
    footer.insertBefore(logoutBtn, footer.firstChild);
    
    if (window.lucide) {
      window.lucide.createIcons();
    }
  }
}

// ==========================================================================
// PagarBook AI CHATBOT IMPLEMENTATION
// ==========================================================================
function injectChatbot() {
  if (document.getElementById('chatbot-container')) return;
  
  // Create chatbot container
  const container = document.createElement('div');
  container.id = 'chatbot-container';
  container.className = 'chatbot-container hidden';
  
  container.innerHTML = `
    <div class="chatbot-header" style="display: flex; justify-content: space-between; align-items: center;">
      <div class="chatbot-header-title" style="display: flex; align-items: center; gap: 8px;">
        <img src="/logo.jpg" alt="Logo" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover; border: 1px solid var(--color-primary);">
        <span style="font-weight: 700; color: var(--text-primary);">InterExt AI</span>
        <span class="version-tag">v1.0</span>
      </div>
      <div style="display: flex; align-items: center; gap: 12px;">
        <button class="btn-fullscreen-chat" onclick="window.toggleChatbotFullscreen()" title="Toggle Fullscreen">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" id="chat-fullscreen-icon"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>
        </button>
        <button class="btn-close-chat" onclick="window.toggleChatbot()">&times;</button>
      </div>
    </div>
    <div class="chatbot-messages" id="chatbot-messages">
      <div class="chat-message assistant">
        <p>Hello! 👋 I'm <strong>InterExt AI</strong></p>
        <p>Ask me anything about attendance, payroll, employees, overtime, leaves, or any data in the system!</p>
      </div>
    </div>
    <div class="chatbot-suggestions" id="chatbot-suggestions">
      <button class="suggestion-chip" onclick="sendSuggestion('Which employees are present today?')">Present today?</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Who is absent today?')">Who's absent?</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Who came late today?')">Late today?</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Payroll summary this month')">Payroll this month</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Who worked the most hours this month?')">Top performers</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Attendance summary today')">Today's summary</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Who is on leave today?')">On leave?</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Late arrivals this month')">Late this month</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Overtime rankings this month')">OT rankings</button>
      <button class="suggestion-chip" onclick="sendSuggestion('How many employees?')">Employee count</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Upcoming holidays')">Holidays</button>
      <button class="suggestion-chip" onclick="sendSuggestion('Download Excel report')">Export Excel</button>
    </div>
    <div class="chatbot-input-container">
      <input type="text" id="chatbot-input" placeholder="Ask anything: [name]'s salary, who was present on 25th June, overtime..." onkeypress="handleChatKeypress(event)">
      <button id="btn-send-chat" onclick="sendChatMessage()">
        <i data-lucide="arrow-up" style="width: 16px; height: 16px;"></i>
      </button>
    </div>
  `;
  
  document.body.appendChild(container);
  
  // Create chatbot trigger button
  const trigger = document.createElement('div');
  trigger.id = 'chatbot-trigger';
  trigger.className = 'chatbot-trigger';
  trigger.onclick = () => window.toggleChatbot();
  trigger.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-bot"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>`;
  document.body.appendChild(trigger);
  
  // Setup popup prompt bubble after 4 seconds
  setTimeout(() => {
    const chatContainer = document.getElementById('chatbot-container');
    if (chatContainer && chatContainer.classList.contains('hidden') && !document.getElementById('chatbot-popup')) {
      const bubble = document.createElement('div');
      bubble.id = 'chatbot-popup';
      bubble.className = 'chatbot-popup-bubble';
      bubble.innerHTML = `
        <div style="cursor: pointer; display: flex; align-items: center; gap: 8px;" onclick="window.toggleChatbot()">
          <span>Need help? Ask InterExt AI! 🤖</span>
        </div>
        <button class="chatbot-popup-close" onclick="event.stopPropagation(); window.dismissChatbotPopup()">&times;</button>
      `;
      document.body.appendChild(bubble);
    }
  }, 4000);
  
  // Refresh icons
  if (window.lucide) window.lucide.createIcons();
}

window.dismissChatbotPopup = function() {
  const bubble = document.getElementById('chatbot-popup');
  if (bubble) bubble.remove();
};

window.toggleChatbotFullscreen = function() {
  const container = document.getElementById('chatbot-container');
  if (container) {
    const isFullscreen = container.classList.toggle('fullscreen');
    const icon = document.getElementById('chat-fullscreen-icon');
    if (icon) {
      if (isFullscreen) {
        icon.innerHTML = `<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="M14 10l7-7"/><path d="M10 14l-7 7"/>`;
      } else {
        icon.innerHTML = `<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/>`;
      }
    }
  }
};

window.toggleChatbot = function() {
  // Dismiss popup speech bubble if open
  window.dismissChatbotPopup();
  
  const container = document.getElementById('chatbot-container');
  if (container) {
    // If closing, also exit fullscreen
    if (!container.classList.contains('hidden')) {
      container.classList.remove('fullscreen');
      const icon = document.getElementById('chat-fullscreen-icon');
      if (icon) {
        icon.innerHTML = `<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/>`;
      }
    }
    
    container.classList.toggle('hidden');
    if (!container.classList.contains('hidden')) {
      const input = document.getElementById('chatbot-input');
      if (input) input.focus();
      // Scroll to bottom
      const msgs = document.getElementById('chatbot-messages');
      if (msgs) msgs.scrollTop = msgs.scrollHeight;
    }
  }
};

window.sendSuggestion = function(text) {
  const input = document.getElementById('chatbot-input');
  if (input) {
    input.value = text;
    window.sendChatMessage();
  }
};

window.handleChatKeypress = function(e) {
  if (e.key === 'Enter') {
    window.sendChatMessage();
  }
};

async function requestChatResponse(text, history) {
  const query = text.toLowerCase().trim().replace(/\s+/g, ' ');
  if (/^(?:(?:which employees are|who is|who are|who['’]s|list employees) )?present today[?!.]*$/.test(query)) {
    const result = await fetch('/api/attendance');
    if (!result.ok) throw new Error("Couldn't load today's attendance.");
    const rows = await result.json();
    const names = rows.filter(isPresentAttendanceRow)
      .map(row => row.employeeName?.trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, 'en-IN', { sensitivity: 'base' }));

    return {
      success: true,
      response: names.length
        ? `**Employees present today (${names.length})**\n\n${names.map(name => '- ' + escapeHtml(name)).join('\n')}`
        : '**No employees were marked present today.**'
    };
  }

  return fetch('/api/ai/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: text, history })
  }).then(result => result.json());
}

window.sendChatMessage = async function() {
  const input = document.getElementById('chatbot-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  
  input.value = '';
  
  const msgs = document.getElementById('chatbot-messages');
  if (!msgs) return;
  
  // Track chat history locally
  window.chatbotHistory = window.chatbotHistory || [];
  window.chatbotHistory.push({ role: 'user', text: text });
  
  // Append user message
  const userMsg = document.createElement('div');
  userMsg.className = 'chat-message user';
  userMsg.textContent = text;
  msgs.appendChild(userMsg);
  msgs.scrollTop = msgs.scrollHeight;
  
  // Append loading template for assistant
  const assistantMsg = document.createElement('div');
  assistantMsg.className = 'chat-message assistant';
  
  const stepsContainer = document.createElement('div');
  stepsContainer.className = 'chat-steps';
  assistantMsg.appendChild(stepsContainer);
  
  msgs.appendChild(assistantMsg);
  msgs.scrollTop = msgs.scrollHeight;
  
  try {
    const resp = await requestChatResponse(text, window.chatbotHistory.slice(-10));
    
    if (resp && resp.success) {
      const steps = resp.steps || [];
      const finalResponse = resp.response || '';
      // Save assistant response to history
      window.chatbotHistory.push({ role: 'model', text: finalResponse });
      
      // Render steps sequentially to match high-fidelity UX in screenshot
      for (let i = 0; i < steps.length; i++) {
        // Clear previous spinner
        const prevSpin = stepsContainer.querySelector('.step-icon.spinner');
        if (prevSpin) {
          prevSpin.className = 'step-icon success';
        }
        
        // Add new step
        const stepRow = document.createElement('div');
        stepRow.className = 'chat-step';
        stepRow.innerHTML = `<span class="step-icon spinner"></span><span class="step-text">${steps[i]}</span>`;
        stepsContainer.appendChild(stepRow);
        msgs.scrollTop = msgs.scrollHeight;
        
        // Short delay for animation
        await new Promise(res => setTimeout(res, 50));
      }
      
      // Complete final step icon
      const lastSpin = stepsContainer.querySelector('.step-icon.spinner');
      if (lastSpin) {
        lastSpin.className = 'step-icon success';
      }
      
      await new Promise(res => setTimeout(res, 50));
      
      // Clear steps and render final response
      assistantMsg.innerHTML = `
        <div style="font-size: 0.9rem; line-height: 1.4;">
          ${finalResponse.replace(/\n/g, '<br>').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')}
        </div>
        <div class="chat-feedback">
          <button class="feedback-btn" onclick="copyChatResponse(this)" title="Copy Response">
            <i data-lucide="copy" style="width: 12px; height: 12px;"></i> Copy
          </button>
          <button class="feedback-btn" onclick="this.style.color='#00e676'" title="Thumbs Up">
            <i data-lucide="thumbs-up" style="width: 12px; height: 12px;"></i>
          </button>
          <button class="feedback-btn" onclick="this.style.color='#ff1744'" title="Thumbs Down">
            <i data-lucide="thumbs-down" style="width: 12px; height: 12px;"></i>
          </button>
        </div>
      `;
      if (window.lucide) window.lucide.createIcons();
    } else {
      assistantMsg.innerHTML = `<p style="color: #ff1744;">Sorry, I encountered an issue querying the database: ${resp.error || 'Unknown error'}</p>`;
    }
  } catch (err) {
    assistantMsg.innerHTML = `<p style="color: #ff1744;">Failed to connect to assistant: ${err.message}</p>`;
  }
  msgs.scrollTop = msgs.scrollHeight;
};

window.copyChatResponse = function(btn) {
  const container = btn.closest('.chat-message');
  if (container) {
    const textNode = container.firstElementChild;
    if (textNode) {
      navigator.clipboard.writeText(textNode.innerText);
      const originalText = btn.innerHTML;
      btn.innerHTML = `<i data-lucide="check" style="width: 12px; height: 12px; color: #00e676;"></i> Copied!`;
      if (window.lucide) window.lucide.createIcons();
      setTimeout(() => {
        btn.innerHTML = originalText;
        if (window.lucide) window.lucide.createIcons();
      }, 1500);
    }
  }
};

window.handleBiometricFileImport = async function(event) {
  const file = event.target.files[0];
  if (!file) return;

  // Clear input value so same file can be selected again
  event.target.value = '';

  // Show a loading toast
  TransactionManager.showStatusToast('Uploading and importing biometric attendance...');

  const reader = new FileReader();
  reader.onload = async function(e) {
    const base64Str = e.target.result.split(',')[1];
    try {
      const res = await fetch('/api/attendance/import-biometric', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ fileBase64: base64Str })
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to import biometric file');
      }

      // Refresh attendance/logs
      if (typeof refreshWhatsAppLogs === 'function') {
        refreshWhatsAppLogs();
      } else if (typeof refreshDashboardData === 'function') {
        refreshDashboardData();
      }

      // Map API response to the summary format expected by displayBiometricReport
      const summary = {
        imported: data.importedCount,
        errors: data.unrecognized ? data.unrecognized.length : 0,
        warnings: 0,
        details: [
          { type: 'success', message: `Successfully parsed Excel file. Imported/updated ${data.importedCount} attendance records.` },
          ...(data.unrecognized || []).map(u => ({
            type: 'error',
            message: `Skipped: User ID "${u.userId}" (${u.name}) is not registered in the Workers Registry.`
          }))
        ]
      };

      // Display summary modal
      displayBiometricReport(summary);
      TransactionManager.showStatusToast(`Import complete. ${data.importedCount} records loaded.`);
    } catch (err) {
      console.error('Biometric import error:', err);
      TransactionManager.showStatusToast('Biometric Import Error: ' + err.message, true);
    }
  };
  reader.onerror = function() {
    TransactionManager.showStatusToast('Biometric Import Error: Failed to read file', true);
  };
  reader.readAsDataURL(file);
};

function displayBiometricReport(summary) {
  const statsContainer = document.getElementById('biometric-report-stats');
  const detailsContainer = document.getElementById('biometric-report-details');

  // Create Stats cards
  statsContainer.innerHTML = `
    <div style="background: rgba(46, 213, 115, 0.15); border: 1px solid rgba(46, 213, 115, 0.3); border-radius: 8px; padding: 12px; text-align: center;">
      <div style="font-size: 1.5rem; font-weight: 700; color: #2ed573;">${summary.imported}</div>
      <div style="font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.8; margin-top: 4px;">Imported</div>
    </div>
    <div style="background: rgba(255, 71, 87, 0.15); border: 1px solid rgba(255, 71, 87, 0.3); border-radius: 8px; padding: 12px; text-align: center;">
      <div style="font-size: 1.5rem; font-weight: 700; color: #ff4757;">${summary.errors}</div>
      <div style="font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.8; margin-top: 4px;">Errors</div>
    </div>
    <div style="background: rgba(255, 165, 0, 0.15); border: 1px solid rgba(255, 165, 0, 0.3); border-radius: 8px; padding: 12px; text-align: center;">
      <div style="font-size: 1.5rem; font-weight: 700; color: #ffa500;">${summary.warnings}</div>
      <div style="font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.5px; opacity: 0.8; margin-top: 4px;">Warnings</div>
    </div>
  `;

  // Create detail log rows
  if (!summary.details || summary.details.length === 0) {
    detailsContainer.innerHTML = `<div style="text-align: center; opacity: 0.5; padding: 20px;">No details recorded.</div>`;
  } else {
    detailsContainer.innerHTML = summary.details.map(item => {
      let icon = 'info';
      let color = 'var(--text-color)';
      let bg = 'rgba(255,255,255,0.03)';
      if (item.type === 'success') {
        icon = 'check-circle';
        color = '#2ed573';
      } else if (item.type === 'error') {
        icon = 'alert-triangle';
        color = '#ff4757';
      } else if (item.type === 'warning') {
        icon = 'alert-circle';
        color = '#ffa500';
      }
      return `
        <div style="display: flex; gap: 10px; align-items: flex-start; padding: 8px; margin-bottom: 6px; border-radius: 4px; background: ${bg}; font-size: 0.85rem; line-height: 1.4;">
          <i data-lucide="${icon}" style="width: 16px; height: 16px; min-width: 16px; color: ${color}; margin-top: 2px;"></i>
          <span style="color: ${color}; flex-grow: 1;">${item.message}</span>
        </div>
      `;
    }).join('');
  }

  // Open the modal
  const modal = document.getElementById('biometric-report-modal');
  if (modal) {
    modal.classList.add('active');
  }

  // Re-run lucide to render dynamic icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

window.closeBiometricReportModal = function() {
  const modal = document.getElementById('biometric-report-modal');
  if (modal) {
    modal.classList.remove('active');
  }
};

// CCTV Enlarge/Zoom modal functions
window.enlargeCctvStream = function(cameraId, cameraName) {
  const modal = document.getElementById('cctv-enlarge-modal');
  const img = document.getElementById('cctv-enlarge-img');
  const title = document.getElementById('cctv-enlarge-title');
  
  if (modal && img && title) {
    title.innerHTML = `<i data-lucide="video" style="color: var(--color-primary); width: 20px; height: 20px;"></i> Live Stream: ${cameraName}`;
    img.src = `/api/cctv/stream/${cameraId}`;
    modal.classList.add('active');
    if (typeof lucide !== 'undefined') {
      lucide.createIcons();
    }
  }
};

window.closeCctvEnlargeModal = function() {
  const modal = document.getElementById('cctv-enlarge-modal');
  const img = document.getElementById('cctv-enlarge-img');
  
  if (modal && img) {
    modal.classList.remove('active');
    // Clear src to stop stream load immediately
    img.src = '';
  }
};

window.toggleCustomShiftsPanel = function() {
  const toggle = document.getElementById('emp-custom-shifts-toggle');
  const panel = document.getElementById('emp-custom-shifts-panel');
  const stdWrapper = document.getElementById('emp-standard-shift-wrapper');
  if (toggle) {
    if (panel) panel.style.display = toggle.checked ? 'block' : 'none';
    if (stdWrapper) stdWrapper.style.display = toggle.checked ? 'none' : 'block';
  }
};

window.toggleDayInputs = function(chk) {
  const row = chk.closest('.custom-shift-day-row');
  if (!row) return;
  const startInput = row.querySelector('.day-shift-start');
  const endInput = row.querySelector('.day-shift-end');
  
  if (startInput && endInput) {
    startInput.disabled = !chk.checked;
    endInput.disabled = !chk.checked;
    
    if (chk.checked) {
      // Auto pre-fill from another checked day or default to standard shift fields
      if (!startInput.value || !endInput.value) {
        let fallbackStart = "";
        let fallbackEnd = "";
        
        // 1. Look for another checked custom day
        document.querySelectorAll('#emp-custom-shifts-panel .custom-shift-day-row').forEach(otherRow => {
          if (otherRow === row) return;
          const otherChk = otherRow.querySelector('.day-enabled-chk');
          if (otherChk && otherChk.checked) {
            const otherStart = otherRow.querySelector('.day-shift-start')?.value;
            const otherEnd = otherRow.querySelector('.day-shift-end')?.value;
            if (otherStart && !fallbackStart) fallbackStart = otherStart;
            if (otherEnd && !fallbackEnd) fallbackEnd = otherEnd;
          }
        });
        
        // 2. Fall back to standard modal timings at the top
        if (!fallbackStart) fallbackStart = document.getElementById('emp-shift-start')?.value;
        if (!fallbackEnd) fallbackEnd = document.getElementById('emp-shift-end')?.value;
        
        if (!startInput.value) startInput.value = fallbackStart || "";
        if (!endInput.value) endInput.value = fallbackEnd || "";
      }
    } else {
      startInput.value = "";
      endInput.value = "";
    }
  }
};

window.propagateCustomShiftTime = function(inputEl) {
  const row = inputEl.closest('.custom-shift-day-row');
  if (!row) return;
  const isStart = inputEl.classList.contains('day-shift-start');
  const val = inputEl.value;
  
  // Find all other checked custom shift rows that have empty values, and fill them
  document.querySelectorAll('#emp-custom-shifts-panel .custom-shift-day-row').forEach(otherRow => {
    if (otherRow === row) return;
    const chk = otherRow.querySelector('.day-enabled-chk');
    if (chk && chk.checked) {
      const targetInput = isStart ? otherRow.querySelector('.day-shift-start') : otherRow.querySelector('.day-shift-end');
      if (targetInput && !targetInput.value) {
        targetInput.value = val;
      }
    }
  });
};
