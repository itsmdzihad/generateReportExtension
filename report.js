(() => {
  'use strict';

  const FAB_ID = 'scms-report-fab';
  const BACKDROP_ID = 'scms-report-backdrop';

  const MONTH_NAMES = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December'
  ];

  const KEYCAP_DIGITS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

  const OUTCOME_META = {
    INTERESTED: { label: 'Interested', emoji: '🟢' },
    NOT_INTERESTED: { label: 'Not Interested', emoji: '🔴' },
    ENROLLED: { label: 'Enrolled', emoji: '✅' },
    NO_RESPONSE: { label: 'No Response on Enrollment', emoji: '⚪' },
    NEXT_BATCH: { label: 'Next Batch', emoji: '⏭️' },
    WILL_THINK: { label: 'Will Think', emoji: '🟡' }
  };

  let cachedCallLists = null;
  let cachedCallers = [];
  let cachedUser = null;
  const cachedListDetails = new Map();

  // ---- Date & Formatting Helpers ----

  function toLocalDateKey(input) {
    if (!input) return null;
    let raw = input;
    if (typeof raw === 'string' && raw.startsWith('$D')) {
      raw = raw.slice(2);
    }
    const date = raw instanceof Date ? raw : new Date(raw);
    if (Number.isNaN(date.getTime())) return null;

    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getTodayDateKey() {
    return toLocalDateKey(new Date());
  }

  function formatDisplayDate(dateKey) {
    const parts = (dateKey || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return dateKey || '';
    const [year, month, day] = parts;
    const monthName = MONTH_NAMES[month - 1] || '';
    return `${day} ${monthName} ${year}`;
  }

  function pct(part, total) {
    if (!total) return '0.00%';
    return ((part / total) * 100).toFixed(2) + '%';
  }

  function getNumberBadge(index) {
    const num = index + 1;
    if (num >= 1 && num <= 10) return KEYCAP_DIGITS[num];
    return `${num}.`;
  }

  // ---- Next.js RSC & HTML Payload Parsers ----

  function extractFlightStreamFromHtml(html) {
    const chunks = [];
    const regex = /self\.__next_f\.push\(\s*\[1\s*,\s*("(?:[^"\\]|\\.)*")\s*\]\s*\)/g;
    let match;
    while ((match = regex.exec(html)) !== null) {
      try {
        chunks.push(JSON.parse(match[1]));
      } catch (_) {
        // Skip malformed chunk
      }
    }
    return chunks.join('');
  }

  function parseRscLines(streamText) {
    const objects = [];
    if (!streamText) return objects;

    const lines = streamText.split('\n');
    for (const line of lines) {
      if (!line) continue;
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;

      const rest = line.slice(colonIdx + 1).trim();
      if (!rest || (rest[0] !== '{' && rest[0] !== '[')) continue;

      try {
        objects.push(JSON.parse(rest));
      } catch (_) {
        // Non-JSON RSC marker line
      }
    }
    return objects;
  }

  function parseResponseToRscObjects(text, contentType) {
    const isHtml =
      (contentType && contentType.includes('text/html')) ||
      text.trimStart().startsWith('<!DOCTYPE') ||
      text.trimStart().startsWith('<html');

    const streamText = isHtml ? extractFlightStreamFromHtml(text) : text;
    return parseRscLines(streamText);
  }

  function findObjectsMatching(root, predicate, results = [], visited = new Set()) {
    if (!root || typeof root !== 'object') return results;
    if (visited.has(root)) return results;
    visited.add(root);

    if (predicate(root)) {
      results.push(root);
    }

    if (Array.isArray(root)) {
      for (const item of root) {
        findObjectsMatching(item, predicate, results, visited);
      }
    } else {
      for (const key of Object.keys(root)) {
        findObjectsMatching(root[key], predicate, results, visited);
      }
    }
    return results;
  }

  async function fetchRscObjects(url) {
    const res = await fetch(url, {
      credentials: 'include',
      headers: {
        RSC: '1',
        Accept: 'text/x-component, */*'
      }
    });

    if (!res.ok) {
      throw new Error(`Request failed (${res.status}) for ${url}`);
    }

    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    let objects = parseResponseToRscObjects(text, contentType);

    // If Next.js returned an empty RSC shell without data, fall back to plain HTML fetch
    if (objects.length === 0 && !contentType.includes('text/html')) {
      const htmlRes = await fetch(url, { credentials: 'include' });
      if (htmlRes.ok) {
        const htmlText = await htmlRes.text();
        objects = parseResponseToRscObjects(htmlText, 'text/html');
      }
    }

    return objects;
  }

  // ---- SCMS Data Fetching ----

  function getCallerNameFromDom() {
    const candidates = document.querySelectorAll('header button, nav button, aside button');
    for (const el of candidates) {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      // Header profile button typically shows initials + Full Name + "Agent"
      if (/\bAgent\b/i.test(text) || /\bAdmin\b/i.test(text)) {
        const cleaned = text
          .replace(/^[A-Z]{1,3}\s+/, '')
          .replace(/\b(Agent|Admin|Super Admin)\b.*$/i, '')
          .trim();
        if (cleaned.length >= 3 && !cleaned.endsWith('...')) {
          return cleaned;
        }
      }
    }
    return null;
  }

  async function fetchCurrentUser(callersList = []) {
    if (cachedUser) return cachedUser;

    const endpoints = ['/api/auth/me', '/api/me', '/api/users/me'];
    for (const ep of endpoints) {
      try {
        const res = await fetch(ep, { credentials: 'include' });
        if (!res.ok) continue;
        const json = await res.json();
        const user = json?.user || json?.data?.user || (json?.id && json?.name ? json : null);
        if (user && user.name) {
          cachedUser = { id: user.id || null, name: user.name };
          return cachedUser;
        }
      } catch (_) {
        // Try next endpoint
      }
    }

    const domName = getCallerNameFromDom();
    if (domName) {
      const matched = callersList.find(
        (c) => c.name && c.name.toLowerCase() === domName.toLowerCase()
      );
      cachedUser = { id: matched?.id || null, name: matched?.name || domName };
      return cachedUser;
    }

    return { id: null, name: 'Caller' };
  }

  async function fetchCallLists(forceRefresh = false) {
    if (cachedCallLists && !forceRefresh) {
      return { lists: cachedCallLists, callers: cachedCallers };
    }

    const urls = [
      '/call-lists?type=PROMOTIONAL',
      '/call-lists?type=REGULAR'
    ];

    const settled = await Promise.allSettled(urls.map((u) => fetchRscObjects(u)));
    const byId = new Map();
    const callersMap = new Map();

    for (const result of settled) {
      if (result.status !== 'fulfilled') continue;
      for (const obj of result.value) {
        const listHolders = findObjectsMatching(
          obj,
          (node) =>
            node &&
            !Array.isArray(node) &&
            Array.isArray(node.data) &&
            node.data.some((d) => d && typeof d === 'object' && d.id && d.name && 'status' in d)
        );

        for (const holder of listHolders) {
          for (const item of holder.data) {
            if (item && item.id && !byId.has(item.id)) {
              byId.set(item.id, item);
            }
          }
          if (Array.isArray(holder.callers)) {
            for (const c of holder.callers) {
              if (c && c.id && c.name) callersMap.set(c.id, c);
            }
          }
        }
      }
    }

    const lists = Array.from(byId.values()).sort((a, b) => {
      const activeA = a.status === 'ACTIVE' ? 0 : 1;
      const activeB = b.status === 'ACTIVE' ? 0 : 1;
      if (activeA !== activeB) return activeA - activeB;

      const timeA = new Date(String(a.createdAt || '').replace(/^\$D/, '')).getTime() || 0;
      const timeB = new Date(String(b.createdAt || '').replace(/^\$D/, '')).getTime() || 0;
      return timeB - timeA;
    });

    cachedCallLists = lists;
    cachedCallers = Array.from(callersMap.values());
    return { lists, callers: cachedCallers };
  }

  async function fetchCallListDetail(listId, forceRefresh = false) {
    if (!forceRefresh && cachedListDetails.has(listId)) {
      return cachedListDetails.get(listId);
    }

    const objects = await fetchRscObjects(`/call-lists/${encodeURIComponent(listId)}`);

    let detail = null;
    let students = [];

    for (const obj of objects) {
      if (!detail) {
        const detailHolders = findObjectsMatching(
          obj,
          (node) =>
            node &&
            !Array.isArray(node) &&
            node.detail &&
            typeof node.detail === 'object' &&
            node.detail.id === listId
        );
        if (detailHolders.length > 0) {
          detail = detailHolders[0].detail;
        }
      }

      const studentHolders = findObjectsMatching(
        obj,
        (node) => node && !Array.isArray(node) && Array.isArray(node.students)
      );
      if (studentHolders.length > 0) {
        for (const holder of studentHolders) {
          if (holder.students.length >= students.length) {
            students = holder.students;
          }
        }
      }
    }

    const payload = { detail, students };
    cachedListDetails.set(listId, payload);
    return payload;
  }

  // ---- Statistics & Report Generation ----

  function normalizeOutcomeKey(student) {
    const rawId =
      student?.promoOutcome ||
      student?.outcome?.id ||
      (student?.outcome?.name
        ? student.outcome.name.trim().toUpperCase().replace(/\s+/g, '_')
        : null);

    if (!rawId) return 'NO_RESPONSE';
    return rawId;
  }

  function resolveOutcomeMeta(key, student) {
    if (OUTCOME_META[key]) return OUTCOME_META[key];
    const fallbackName =
      student?.outcome?.name ||
      key
        .toLowerCase()
        .split('_')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    return { label: fallbackName, emoji: '⚪' };
  }

  function filterStudentsForReport(students, { dateKey, callerId, callerName, onlyMyCalls }) {
    return (students || []).filter((s) => {
      if (!s || !s.callStatus || s.callStatus === 'NOT_CALLED') return false;

      const calledKey = toLocalDateKey(s.lastCalledAt);
      if (!calledKey || calledKey !== dateKey) return false;

      if (onlyMyCalls) {
        if (callerId && s.callerId) {
          return s.callerId === callerId;
        }
        if (callerName && s.callerName) {
          return s.callerName.toLowerCase() === callerName.toLowerCase();
        }
      }

      return true;
    });
  }

  function computeCategoryStats(listName, batchName, students, filterOpts) {
    const matched = filterStudentsForReport(students, filterOpts);

    const stats = {
      name: listName,
      batchName: batchName || '',
      totalCalls: matched.length,
      answered: 0,
      notAnswered: 0,
      failedWrong: 0,
      noAnswer: 0,
      busy: 0,
      switchedOff: 0,
      outcomes: new Map() // key -> { label, emoji, count }
    };

    for (const s of matched) {
      const status = String(s.callStatus || '').toUpperCase();

      if (status === 'ANSWERED') {
        stats.answered += 1;
        const outcomeKey = normalizeOutcomeKey(s);
        const meta = resolveOutcomeMeta(outcomeKey, s);
        const existing = stats.outcomes.get(outcomeKey) || {
          key: outcomeKey,
          label: meta.label,
          emoji: meta.emoji,
          count: 0
        };
        existing.count += 1;
        stats.outcomes.set(outcomeKey, existing);
      } else if (status === 'NO_ANSWER') {
        stats.notAnswered += 1;
        stats.noAnswer += 1;
      } else if (status === 'BUSY') {
        stats.notAnswered += 1;
        stats.busy += 1;
      } else if (status === 'SWITCHED_OFF') {
        stats.notAnswered += 1;
        stats.switchedOff += 1;
      } else if (
        status === 'FAILED' ||
        status === 'WRONG_NUMBER' ||
        status === 'INVALID_NUMBER'
      ) {
        stats.failedWrong += 1;
      } else {
        // Any other non-answered dial attempt
        stats.notAnswered += 1;
      }
    }

    return stats;
  }

  function formatBatchToken(batchName) {
    if (!batchName) return '';
    const trimmed = batchName.trim();
    const cleaned = trimmed.replace(/^Promotional Call\s*-\s*/i, '');
    if (/^[a-z0-9-]+$/i.test(cleaned) && cleaned.includes('-')) {
      return `\`${cleaned}\``;
    }
    return cleaned;
  }

  function buildDefaultCampaignTitle(selectedLists) {
    const seen = [];
    for (const item of selectedLists) {
      const token = formatBatchToken(item.batchName);
      if (token && !seen.includes(token)) {
        seen.push(token);
      }
    }
    return seen.join(' & ');
  }

  function generateReportText({ campaignTitle, dateKey, callerName, categories }) {
    const isToday = dateKey === getTodayDateKey();
    const isMerged = categories.length > 1;
    const mergedSuffix = isMerged ? ' (MERGED)' : '';

    const merged = {
      totalCalls: 0,
      answered: 0,
      notAnswered: 0,
      failedWrong: 0,
      noAnswer: 0,
      busy: 0,
      switchedOff: 0,
      outcomes: new Map()
    };

    for (const cat of categories) {
      merged.totalCalls += cat.totalCalls;
      merged.answered += cat.answered;
      merged.notAnswered += cat.notAnswered;
      merged.failedWrong += cat.failedWrong;
      merged.noAnswer += cat.noAnswer;
      merged.busy += cat.busy;
      merged.switchedOff += cat.switchedOff;

      for (const [key, entry] of cat.outcomes.entries()) {
        const cur = merged.outcomes.get(key) || {
          key,
          label: entry.label,
          emoji: entry.emoji,
          count: 0
        };
        cur.count += entry.count;
        merged.outcomes.set(key, cur);
      }
    }

    const lines = [];
    lines.push('📊 **CALLING CAMPAIGN REPORT**');
    lines.push('');
    lines.push(`**Campaign:** ${campaignTitle || 'Calling Campaign'}`);
    lines.push(`**Date:** ${formatDisplayDate(dateKey)}`);
    lines.push(`**Caller:** ${callerName || 'Caller'}`);
    lines.push('');
    lines.push('━━━━━━━━━━━━━━━━━━');
    lines.push('');
    lines.push('📞 **CALLING STATISTICS (BY CATEGORY)**');
    lines.push('');

    categories.forEach((cat, idx) => {
      lines.push(`${getNumberBadge(idx)} **${cat.name}**`);
      lines.push(
        `- Total Calls: ${cat.totalCalls} | Answered: ${cat.answered} (${pct(cat.answered, cat.totalCalls)}) | Not Answered: ${cat.notAnswered} (${pct(cat.notAnswered, cat.totalCalls)}) | Failed/Wrong: ${cat.failedWrong} (${pct(cat.failedWrong, cat.totalCalls)})`
      );
      lines.push('');
    });

    lines.push(`📌 **OVERALL CALLING SUMMARY${mergedSuffix}**`);
    lines.push(`- ${isToday ? 'Total Call Count Today' : 'Total Call Count'}: ${merged.totalCalls}`);
    lines.push(`- Call Answered: ${merged.answered} (${pct(merged.answered, merged.totalCalls)})`);
    lines.push(
      `- Call Not Answered: ${merged.notAnswered} (${pct(merged.notAnswered, merged.totalCalls)})`
    );
    lines.push(
      `- Failed / Wrong Number: ${merged.failedWrong} (${pct(merged.failedWrong, merged.totalCalls)})`
    );
    lines.push('');

    lines.push(`📱 **CALL STATUS BREAKDOWN${mergedSuffix}**`);
    const statusParts = [
      `✅ Answered: ${merged.answered}`,
      `📵 No Answer: ${merged.noAnswer}`,
      `📵 Busy: ${merged.busy}`,
      `📵 Switched Off: ${merged.switchedOff}`
    ];
    if (merged.failedWrong > 0) {
      statusParts.push(`❌ Failed/Wrong: ${merged.failedWrong}`);
    }
    lines.push(statusParts.join(' | '));
    lines.push('');

    lines.push(
      `🎯 **ENROLLMENT INTEREST STATISTICS${mergedSuffix}** *(Based on ${merged.answered} answered calls)*`
    );

    const sortedOutcomes = Array.from(merged.outcomes.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.label.localeCompare(b.label);
    });

    if (sortedOutcomes.length === 0) {
      lines.push('- No answered calls recorded.');
    } else {
      for (const item of sortedOutcomes) {
        lines.push(`${item.emoji} ${item.label}: ${item.count} (${pct(item.count, merged.answered)})`);
      }
    }

    return lines.join('\n');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // Fallback below
    }

    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  // ---- Modal UI ----

  function createSvgIcon() {
    return (
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>' +
      '<polyline points="14 2 14 8 20 8"></polyline>' +
      '<line x1="16" y1="13" x2="8" y2="13"></line>' +
      '<line x1="16" y1="17" x2="8" y2="17"></line>' +
      '<polyline points="10 9 9 9 8 9"></polyline>' +
      '</svg>'
    );
  }

  function ensureFab() {
    if (!document.body || document.getElementById(FAB_ID)) return;

    const btn = document.createElement('button');
    btn.id = FAB_ID;
    btn.type = 'button';
    btn.className = 'scms-report-fab';
    btn.title = 'Generate Calling Campaign Report';
    btn.innerHTML = `${createSvgIcon()}<span>Generate Report</span>`;
    btn.addEventListener('click', openReportModal);
    document.body.appendChild(btn);
  }

  function closeReportModal() {
    const backdrop = document.getElementById(BACKDROP_ID);
    if (backdrop) backdrop.remove();
  }

  async function openReportModal() {
    if (document.getElementById(BACKDROP_ID)) return;

    const backdrop = document.createElement('div');
    backdrop.id = BACKDROP_ID;
    backdrop.className = 'scms-report-backdrop';

    const todayKey = getTodayDateKey();

    backdrop.innerHTML = `
      <div class="scms-report-modal" role="dialog" aria-modal="true" aria-labelledby="scms-report-title">
        <div class="scms-report-header">
          <div>
            <h2 id="scms-report-title">📊 Calling Campaign Report</h2>
            <p class="scms-report-subtitle">Select the call lists you worked on, then generate &amp; copy your formatted report.</p>
          </div>
          <button type="button" class="scms-report-close" id="scmsReportClose" aria-label="Close">&times;</button>
        </div>

        <div class="scms-report-body">
          <div class="scms-report-grid">
            <label class="scms-field">
              <span>Report Date</span>
              <input type="date" id="scmsReportDate" value="${todayKey}" />
            </label>
            <label class="scms-field">
              <span>Caller</span>
              <input type="text" id="scmsReportCaller" placeholder="Loading caller..." />
            </label>
          </div>

          <label class="scms-field">
            <span>Campaign Header (auto-filled from selected lists, editable)</span>
            <input type="text" id="scmsReportCampaign" placeholder="e.g. FDE Batch One Calling Campaign (\`fde-batch1\`) & L1: B15" />
          </label>

          <div class="scms-list-toolbar">
            <input type="text" id="scmsListSearch" class="scms-search-input" placeholder="Search call lists or batch..." />
            <label class="scms-checkbox-inline" title="Count only calls made by the caller above">
              <input type="checkbox" id="scmsOnlyMyCalls" checked />
              <span>Only my calls</span>
            </label>
            <button type="button" class="scms-btn-secondary" id="scmsAutoDetectBtn" title="Scan active lists for calls made on the selected date">
              Auto-detect called
            </button>
          </div>

          <div class="scms-list-container" id="scmsListContainer">
            <div class="scms-list-empty">Loading call lists...</div>
          </div>

          <div class="scms-preview-wrap" id="scmsPreviewWrap" hidden>
            <div class="scms-preview-header">
              <span>Generated Report Preview</span>
              <span class="scms-copy-badge" id="scmsCopyBadge"></span>
            </div>
            <textarea id="scmsReportPreview" rows="11"></textarea>
          </div>
        </div>

        <div class="scms-report-footer">
          <div class="scms-status-text" id="scmsStatusText">Select 1 or more call lists.</div>
          <div class="scms-footer-actions">
            <button type="button" class="scms-btn-secondary" id="scmsCopyAgainBtn" hidden>Copy Again</button>
            <button type="button" class="scms-btn-primary" id="scmsGenerateBtn">Generate &amp; Copy Report</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const closeBtn = backdrop.querySelector('#scmsReportClose');
    const dateInput = backdrop.querySelector('#scmsReportDate');
    const callerInput = backdrop.querySelector('#scmsReportCaller');
    const campaignInput = backdrop.querySelector('#scmsReportCampaign');
    const searchInput = backdrop.querySelector('#scmsListSearch');
    const onlyMyCallsInput = backdrop.querySelector('#scmsOnlyMyCalls');
    const autoDetectBtn = backdrop.querySelector('#scmsAutoDetectBtn');
    const listContainer = backdrop.querySelector('#scmsListContainer');
    const previewWrap = backdrop.querySelector('#scmsPreviewWrap');
    const previewTextarea = backdrop.querySelector('#scmsReportPreview');
    const copyBadge = backdrop.querySelector('#scmsCopyBadge');
    const statusText = backdrop.querySelector('#scmsStatusText');
    const copyAgainBtn = backdrop.querySelector('#scmsCopyAgainBtn');
    const generateBtn = backdrop.querySelector('#scmsGenerateBtn');

    let allLists = [];
    let currentUser = { id: null, name: '' };
    const selectedIds = new Set();
    const detectedCounts = new Map(); // listId -> count on selected date
    let campaignManuallyEdited = false;

    const onEsc = (e) => {
      if (e.key === 'Escape') {
        cleanup();
      }
    };

    function cleanup() {
      document.removeEventListener('keydown', onEsc);
      closeReportModal();
    }

    document.addEventListener('keydown', onEsc);
    closeBtn.addEventListener('click', cleanup);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) cleanup();
    });

    campaignInput.addEventListener('input', () => {
      campaignManuallyEdited = true;
    });

    function syncCampaignTitle() {
      if (campaignManuallyEdited && campaignInput.value.trim()) return;
      const chosen = allLists.filter((l) => selectedIds.has(l.id));
      const suggested = buildDefaultCampaignTitle(chosen);
      campaignInput.value = suggested;
    }

    function updateSelectionSummary() {
      const count = selectedIds.size;
      statusText.textContent =
        count === 0
          ? 'Select 1 or more call lists.'
          : `${count} call list${count > 1 ? 's' : ''} selected.`;
      generateBtn.disabled = count === 0;
    }

    function renderLists() {
      const query = searchInput.value.trim().toLowerCase();
      const filtered = allLists.filter((item) => {
        if (!query) return true;
        return (
          (item.name || '').toLowerCase().includes(query) ||
          (item.batchName || '').toLowerCase().includes(query)
        );
      });

      if (filtered.length === 0) {
        listContainer.innerHTML = '<div class="scms-list-empty">No matching call lists found.</div>';
        return;
      }

      listContainer.innerHTML = '';
      for (const item of filtered) {
        const row = document.createElement('label');
        row.className = 'scms-list-item' + (selectedIds.has(item.id) ? ' is-selected' : '');

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = selectedIds.has(item.id);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) {
            selectedIds.add(item.id);
          } else {
            selectedIds.delete(item.id);
          }
          row.classList.toggle('is-selected', checkbox.checked);
          syncCampaignTitle();
          updateSelectionSummary();
        });

        const info = document.createElement('div');
        info.className = 'scms-list-info';

        const titleRow = document.createElement('div');
        titleRow.className = 'scms-list-title';
        titleRow.textContent = item.name;

        const metaRow = document.createElement('div');
        metaRow.className = 'scms-list-meta';

        const batchSpan = document.createElement('span');
        batchSpan.className = 'scms-tag';
        batchSpan.textContent = item.batchName || 'No Batch';
        metaRow.appendChild(batchSpan);

        const statusSpan = document.createElement('span');
        statusSpan.className =
          'scms-tag ' + (item.status === 'ACTIVE' ? 'scms-tag-active' : 'scms-tag-muted');
        statusSpan.textContent = item.status || 'UNKNOWN';
        metaRow.appendChild(statusSpan);

        if (detectedCounts.has(item.id)) {
          const hitCount = detectedCounts.get(item.id);
          const countSpan = document.createElement('span');
          countSpan.className =
            'scms-tag ' + (hitCount > 0 ? 'scms-tag-hits' : 'scms-tag-muted');
          countSpan.textContent = `${hitCount} calls on date`;
          metaRow.appendChild(countSpan);
        }

        info.appendChild(titleRow);
        info.appendChild(metaRow);
        row.appendChild(checkbox);
        row.appendChild(info);
        listContainer.appendChild(row);
      }
    }

    searchInput.addEventListener('input', renderLists);

    dateInput.addEventListener('change', () => {
      detectedCounts.clear();
      renderLists();
    });

    autoDetectBtn.addEventListener('click', async () => {
      const activeLists = allLists.filter((l) => l.status === 'ACTIVE');
      if (activeLists.length === 0) return;

      autoDetectBtn.disabled = true;
      autoDetectBtn.textContent = 'Scanning...';
      statusText.textContent = `Scanning ${activeLists.length} active lists...`;

      const filterOpts = {
        dateKey: dateInput.value,
        callerId: currentUser.id,
        callerName: callerInput.value.trim(),
        onlyMyCalls: onlyMyCallsInput.checked
      };

      try {
        // Scan in small batches to avoid overloading the server
        for (let i = 0; i < activeLists.length; i += 4) {
          const batch = activeLists.slice(i, i + 4);
          const results = await Promise.allSettled(
            batch.map((l) => fetchCallListDetail(l.id, true))
          );

          batch.forEach((listItem, idx) => {
            const res = results[idx];
            if (res.status === 'fulfilled') {
              const matched = filterStudentsForReport(res.value.students, filterOpts);
              detectedCounts.set(listItem.id, matched.length);
              if (matched.length > 0) {
                selectedIds.add(listItem.id);
              }
            }
          });

          renderLists();
          syncCampaignTitle();
          updateSelectionSummary();
        }
      } catch (err) {
        statusText.textContent = `Scan error: ${err.message}`;
      } finally {
        autoDetectBtn.disabled = false;
        autoDetectBtn.textContent = 'Auto-detect called';
      }
    });

    copyAgainBtn.addEventListener('click', async () => {
      const ok = await copyText(previewTextarea.value);
      copyBadge.textContent = ok ? 'Copied to clipboard!' : 'Copy failed';
      copyBadge.className = 'scms-copy-badge ' + (ok ? 'is-ok' : 'is-err');
    });

    generateBtn.addEventListener('click', async () => {
      const chosenLists = allLists.filter((l) => selectedIds.has(l.id));
      if (chosenLists.length === 0) return;

      generateBtn.disabled = true;
      generateBtn.textContent = 'Generating...';
      statusText.textContent = 'Fetching call records...';
      copyBadge.textContent = '';

      const filterOpts = {
        dateKey: dateInput.value,
        callerId: currentUser.id,
        callerName: callerInput.value.trim(),
        onlyMyCalls: onlyMyCallsInput.checked
      };

      try {
        const detailResults = await Promise.all(
          chosenLists.map(async (listItem) => {
            const { detail, students } = await fetchCallListDetail(listItem.id, true);
            const stats = computeCategoryStats(
              detail?.name || listItem.name,
              detail?.batchName || listItem.batchName,
              students,
              filterOpts
            );
            detectedCounts.set(listItem.id, stats.totalCalls);
            return stats;
          })
        );

        renderLists();

        const report = generateReportText({
          campaignTitle: campaignInput.value.trim() || buildDefaultCampaignTitle(chosenLists),
          dateKey: dateInput.value,
          callerName: callerInput.value.trim() || currentUser.name,
          categories: detailResults
        });

        previewTextarea.value = report;
        previewWrap.hidden = false;

        // Save custom campaign title per selected list set for convenience
        try {
          const comboKey = chosenLists
            .map((l) => l.id)
            .sort()
            .join('|');
          if (chrome?.storage?.local && campaignInput.value.trim()) {
            chrome.storage.local.get({ campaignAliases: {} }, (res) => {
              const aliases = res.campaignAliases || {};
              aliases[comboKey] = campaignInput.value.trim();
              chrome.storage.local.set({ campaignAliases: aliases });
            });
          }
        } catch (_) {
          // Ignore storage error
        }

        const copied = await copyText(report);
        copyAgainBtn.hidden = false;
        copyBadge.textContent = copied ? '✅ Copied to clipboard!' : '⚠️ Click Copy Again';
        copyBadge.className = 'scms-copy-badge ' + (copied ? 'is-ok' : 'is-err');

        const totalCalls = detailResults.reduce((sum, c) => sum + c.totalCalls, 0);
        statusText.textContent =
          totalCalls > 0
            ? `Done! ${totalCalls} calls summarized and copied.`
            : `Report generated (0 calls found for ${formatDisplayDate(dateInput.value)}).`;
      } catch (err) {
        statusText.textContent = `Error: ${err.message}`;
      } finally {
        generateBtn.disabled = selectedIds.size === 0;
        generateBtn.textContent = 'Generate & Copy Report';
      }
    });

    // Load initial data
    try {
      const [{ lists, callers }, user] = await Promise.all([
        fetchCallLists(true),
        fetchCurrentUser(cachedCallers)
      ]);

      allLists = lists;
      currentUser = user.id
        ? user
        : await fetchCurrentUser(callers);

      callerInput.value = currentUser.name || '';

      // Pre-select current call list if the user is viewing /call-lists/<uuid>
      const pathMatch = window.location.pathname.match(/\/call-lists\/([0-9a-f-]{36})/i);
      if (pathMatch && allLists.some((l) => l.id === pathMatch[1])) {
        selectedIds.add(pathMatch[1]);
      }

      // Restore remembered campaign title if matching combo exists
      try {
        if (chrome?.storage?.local && selectedIds.size > 0) {
          const comboKey = Array.from(selectedIds).sort().join('|');
          chrome.storage.local.get({ campaignAliases: {} }, (res) => {
            const saved = res.campaignAliases?.[comboKey];
            if (saved && !campaignManuallyEdited) {
              campaignInput.value = saved;
            }
          });
        }
      } catch (_) {
        // Ignore
      }

      renderLists();
      syncCampaignTitle();
      updateSelectionSummary();
    } catch (err) {
      listContainer.innerHTML = `<div class="scms-list-empty">Failed to load call lists: ${err.message}</div>`;
      statusText.textContent = 'Make sure you are signed in to SCMS.';
      generateBtn.disabled = true;
    }
  }

  // Listen for open command from extension popup
  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'OPEN_REPORT_MODAL') {
        openReportModal();
        sendResponse({ ok: true });
      }
    });
  }

  function init() {
    ensureFab();
    // Keep FAB present across client-side navigations
    const observer = new MutationObserver(() => {
      if (!document.getElementById(FAB_ID)) {
        ensureFab();
      }
    });
    if (document.body) {
      observer.observe(document.body, { childList: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
