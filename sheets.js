(() => {
  'use strict';

  const S = window.SCMSReportShared;
  if (!S) return;

  const TOAST_ID = 'scms-sheets-copy-toast';
  const OUTLINE_PILL_ID = 'scms-outline-pill';
  const SHEET_CACHE_TTL_MS = 20000;
  const csvCache = new Map(); // `${spreadsheetId}:${gid}` -> { ts, rows, headers }
  let sheetsCopyEnabled = true;
  let sheetsUseDebugger = false;
  let sheetsAutoFillDate = false;
  let sheetsOutlineEnabled = true;
  let sheetsFilterByDate = true;
  let sheetsPreferredTab = '';
  let sheetsCallerName = '';
  let sheetsOutlineTab = '';
  let sheetsOutlineWebAppUrl = '';
  let cachedTabsList = [];
  let toastTimer = null;
  let outlinePillTimer = null;
  let outlinePillContext = null;
  let outlineSendBusy = false;
  let lastOutlineDupEmail = '';
  let lastOutlineDupTime = 0;
  let lastCopiedSignature = '';
  let lastCopiedTime = 0;
  let liveRefreshTimer = null;
  let liveFollowupTimer = null;
  let liveRefreshInFlight = false;
  let lastActiveStatusCell = null;
  let observedStatusSession = null;
  let activeColumnsSnapshot = null;
  let autoDateBusy = false;
  let lastAutoDatedSig = '';
  let lastAutoDatedTime = 0;
  let showedAutoDateHintOnce = false;
  let statusWatchTimer = null;
  let backgroundSyncTimer = null;
  let lastObservedNameBoxVal = '';
  let lastObservedFormulaVal = '';
  const optimisticRowOverrides = new Map(); // `${spreadsheetId}:${gid}:${row}` -> { dateKey, counted, answered, ts }
  let lastOptimisticSig = '';
  let lastOptimisticTime = 0;

  // ---- Spreadsheet & Tab Helpers ----

  function getSpreadsheetId() {
    const match = window.location.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    return match ? match[1] : null;
  }

  function getActiveGidFromUrl() {
    const hashMatch = window.location.hash.match(/gid=(\d+)/);
    if (hashMatch) return hashMatch[1];
    const searchMatch = window.location.search.match(/gid=(\d+)/);
    if (searchMatch) return searchMatch[1];
    return null;
  }

  function getSpreadsheetTitleFromDom() {
    const input = document.querySelector('.docs-title-input');
    const raw = (input?.value || document.title || '').trim();
    return raw.replace(/\s*-\s*Google\s+(Sheets|Drive)\s*$/i, '').trim();
  }

  function getActiveTabNameFromDom() {
    const activeTab = document.querySelector(
      '.docs-sheet-tab.docs-sheet-active-tab .docs-sheet-tab-name, .docs-sheet-tab[aria-selected="true"] .docs-sheet-tab-name'
    );
    return (activeTab?.textContent || '').trim();
  }

  function getTabsFromDomFallback() {
    const tabEls = document.querySelectorAll('.docs-sheet-tab');
    const tabs = [];
    const activeGid = getActiveGidFromUrl() || '0';
    tabEls.forEach((el, idx) => {
      const nameEl = el.querySelector('.docs-sheet-tab-name');
      const name = (nameEl?.textContent || '').trim();
      if (!name) return;
      const isActive =
        el.classList.contains('docs-sheet-active-tab') ||
        el.getAttribute('aria-selected') === 'true';
      const idAttr = el.id || '';
      const idMatch = idAttr.match(/(\d+)$/);
      const gid = idMatch ? idMatch[1] : isActive ? activeGid : null;
      if (gid) {
        tabs.push({ id: gid, gid, name, isActive, order: idx });
      }
    });
    return tabs;
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve, reject) => {
      if (!chrome?.runtime?.sendMessage) {
        reject(new Error('Extension runtime unavailable. Reload the tab.'));
        return;
      }
      chrome.runtime.sendMessage(payload, (res) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(res);
      });
    });
  }

  async function fetchTabsList(spreadsheetId) {
    const res = await sendRuntimeMessage({
      type: 'FETCH_SHEETS_TABS',
      spreadsheetId
    });
    if (res && res.ok && Array.isArray(res.tabs) && res.tabs.length > 0) {
      cachedTabsList = res.tabs;
      return {
        title: res.title || getSpreadsheetTitleFromDom(),
        tabs: res.tabs
      };
    }

    const domTabs = getTabsFromDomFallback();
    if (domTabs.length > 0) {
      cachedTabsList = domTabs;
      return {
        title: (res && res.title) || getSpreadsheetTitleFromDom(),
        tabs: domTabs
      };
    }

    throw new Error((res && res.error) || 'Could not detect tabs in this Google Sheet.');
  }

  // ---- RFC-4180 CSV Parser ----

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const len = text.length;

    for (let i = 0; i < len; i += 1) {
      const ch = text[i];

      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < len && text[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
        continue;
      }

      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (i + 1 < len && text[i + 1] === '\n') i += 1;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }

    return rows;
  }

  function colIndexToLetter(index) {
    let n = index;
    let letters = '';
    while (n >= 0) {
      letters = String.fromCharCode((n % 26) + 65) + letters;
      n = Math.floor(n / 26) - 1;
    }
    return letters;
  }

  function detectColumns(rows) {
    const headerRowIndex = rows.findIndex((r) =>
      r.some((cell) => /email|mobile|phone|name|status|outcome/i.test(String(cell || '')))
    );
    const headerRow = headerRowIndex >= 0 ? rows[headerRowIndex] : rows[0] || [];
    const dataStartIndex = headerRowIndex >= 0 ? headerRowIndex + 1 : 1;

    const colMap = {
      dataStartIndex,
      emailLetters: new Set(),
      emailIndex: -1,
      nameIndex: -1,
      mobileLetters: new Set(),
      mobileIndex: -1,
      statusIndex: -1,
      outcomeIndex: -1,
      callingDateIndex: -1,
      callerIndex: -1
    };

    headerRow.forEach((rawCell, idx) => {
      const h = String(rawCell || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
      if (!h) return;

      if (/^(email|e-mail|email address|student email|mail|e-mail address)$/.test(h)) {
        colMap.emailLetters.add(colIndexToLetter(idx));
        if (colMap.emailIndex === -1) colMap.emailIndex = idx;
      } else if (/^(full name|name|student name|learner name)$/.test(h)) {
        if (colMap.nameIndex === -1) colMap.nameIndex = idx;
      } else if (/^(mobile|phone|phone number|mobile number|contact|contact number)$/.test(h)) {
        colMap.mobileLetters.add(colIndexToLetter(idx));
        if (colMap.mobileIndex === -1) colMap.mobileIndex = idx;
      } else if (/^(status|call status)$/.test(h)) {
        colMap.statusIndex = idx;
      } else if (/^(outcome\/reason|outcome|reason|call outcome)$/.test(h)) {
        colMap.outcomeIndex = idx;
      } else if (/^(calling date|call date|date)$/.test(h)) {
        colMap.callingDateIndex = idx;
      } else if (/^(agent name|caller|caller name|agent)$/.test(h)) {
        colMap.callerIndex = idx;
      }
    });

    return colMap;
  }

  async function fetchSheetData(spreadsheetId, gid, forceRefresh = false) {
    const cacheKey = `${spreadsheetId}:${gid}`;
    const existing = csvCache.get(cacheKey);
    if (!forceRefresh && existing && Date.now() - existing.ts < 30000) {
      return existing;
    }

    const res = await sendRuntimeMessage({
      type: 'FETCH_SHEET_CSV',
      spreadsheetId,
      gid
    });

    if (!res || !res.ok) {
      throw new Error((res && res.error) || 'Failed to load sheet data.');
    }

    const rows = parseCsv(res.csv || '');
    const columns = detectColumns(rows);
    const entry = { ts: Date.now(), rows, columns };
    csvCache.set(cacheKey, entry);
    return entry;
  }

  // ---- Status & Outcome Mapping ----

  function mapSheetStatus(rawStatus) {
    const val = String(rawStatus || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (!val) return null;

    if (
      val === 'done' ||
      val === 'answered' ||
      val === 'received' ||
      val === 'connected' ||
      val === 'send'
    ) {
      return 'ANSWERED';
    }
    if (
      val === 'no received' ||
      val === 'not received' ||
      val === 'no answer' ||
      val === 'not answered' ||
      val === 'unanswered' ||
      val === 'ringing' ||
      val === 'no_answer'
    ) {
      return 'NO_ANSWER';
    }
    if (val === 'busy' || val === 'user busy' || val === 'line busy') {
      return 'BUSY';
    }
    if (
      val === 'number off' ||
      val === 'switched off' ||
      val === 'switch off' ||
      val === 'off' ||
      val === 'switched_off' ||
      val === 'unreachable'
    ) {
      return 'SWITCHED_OFF';
    }
    if (
      val.includes('wrong') ||
      val.includes('foreign') ||
      val === 'failed' ||
      val === 'invalid' ||
      val === 'invalid number'
    ) {
      return 'FAILED';
    }

    return 'NOT_ANSWERED_OTHER';
  }

  function mapSheetOutcome(rawOutcome) {
    const label = String(rawOutcome || '').trim();
    if (!label) {
      return {
        outcomeKey: 'NO_RESPONSE',
        shortcutKey: 'NO_RESPONSE',
        outcomeLabel: 'No Response on Enrollment',
        outcomeEmoji: '⚪'
      };
    }

    const lower = label.toLowerCase().replace(/\s+/g, ' ');
    const outcomeKey = lower.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

    let shortcutKey = outcomeKey;
    let outcomeEmoji = '⚪';

    if (lower === 'enroll done' || lower === 'enrolled') {
      shortcutKey = 'ENROLLED';
      outcomeEmoji = '✅';
    } else if (lower === 'interested') {
      shortcutKey = 'INTERESTED';
      outcomeEmoji = '🟢';
    } else if (lower.includes('interested')) {
      shortcutKey = 'INTERESTED';
      outcomeEmoji = '🟢';
    } else if (lower === 'not interested') {
      shortcutKey = 'NOT_INTERESTED';
      outcomeEmoji = '🔴';
    } else if (lower.includes('not in this batch') || lower.includes('next batch')) {
      shortcutKey = 'NEXT_BATCH';
      outcomeEmoji = '⏭️';
    } else if (
      lower.includes('will let you know') ||
      lower.includes('will think') ||
      lower.includes('outline')
    ) {
      shortcutKey = 'WILL_THINK';
      outcomeEmoji = '🟡';
    } else if (lower.includes('wrong')) {
      outcomeEmoji = '❌';
    } else if (
      lower.includes('busy') ||
      lower.includes('cut the call') ||
      lower.includes('rcv by other') ||
      lower.includes('session')
    ) {
      outcomeEmoji = '📞';
    } else if (
      lower.includes('financial') ||
      lower.includes('exploring') ||
      lower.includes('student') ||
      lower.includes('already called')
    ) {
      outcomeEmoji = '📌';
    }

    return {
      outcomeKey,
      shortcutKey,
      outcomeLabel: label,
      outcomeEmoji
    };
  }

  function inferStatusFromOutcome(rawOutcome) {
    const lower = String(rawOutcome || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (!lower) return null;
    if (lower === 'busy' || lower.includes('busy')) return 'BUSY';
    if (lower.includes('wrong')) return 'FAILED';
    if (lower.includes('cut the call') || lower.includes('not received')) return 'NO_ANSWER';
    return 'ANSWERED';
  }

  function extractSheetCallRecords(sheetData, { dateKey, filterEnabled }) {
    const { rows, columns } = sheetData;
    const records = [];
    let totalWithStatus = 0;

    if (columns.statusIndex < 0 && columns.outcomeIndex < 0) {
      return { records, totalWithStatus };
    }

    for (let i = columns.dataStartIndex; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row || row.length === 0) continue;

      const rawStatus = columns.statusIndex >= 0 ? row[columns.statusIndex] : '';
      const rawOutcome = columns.outcomeIndex >= 0 ? row[columns.outcomeIndex] : '';
      const callStatus = mapSheetStatus(rawStatus) || inferStatusFromOutcome(rawOutcome);
      if (!callStatus) continue;

      totalWithStatus += 1;

      if (filterEnabled && dateKey) {
        const rawDate =
          columns.callingDateIndex >= 0 ? row[columns.callingDateIndex] : '';
        const rowDateKey = S.parseFlexibleDateKey(rawDate);
        if (!rowDateKey || rowDateKey !== dateKey) continue;
      }

      const outcomeMeta = mapSheetOutcome(rawOutcome);

      records.push({
        callStatus,
        ...outcomeMeta
      });
    }

    return { records, totalWithStatus };
  }

  // ---- Click-to-Copy Mobile Column ----

  function showToast(message, isError = false) {
    const dock = S.DOCK_ID ? document.getElementById(S.DOCK_ID) : null;
    const host = dock || document.body;
    if (!host) return;

    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement('div');
      toast.id = TOAST_ID;
      toast.className = 'scms-sheets-toast';
      host.appendChild(toast);
    } else if (toast.parentElement !== host) {
      host.appendChild(toast);
    }

    if (dock && typeof dock.getBoundingClientRect === 'function') {
      const rect = dock.getBoundingClientRect();
      toast.classList.toggle('is-below', rect.top < 56);
      toast.classList.toggle('is-left', rect.left < 140);
    } else {
      toast.classList.remove('is-below', 'is-left');
    }

    toast.textContent = message;
    toast.classList.toggle('is-error', isError);
    toast.classList.add('is-visible');

    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
    }, 1800);
  }

  function parseCellRef(ref) {
    const match = String(ref || '')
      .trim()
      .toUpperCase()
      .match(/^([A-Z]+)(\d+)$/);
    if (!match) return null;
    return { col: match[1], row: Number(match[2]) };
  }

  function readActiveCellRef() {
    const nameBox = document.querySelector('#t-name-box');
    const val = (nameBox?.value || nameBox?.textContent || '').trim();
    return parseCellRef(val);
  }

  function readFormulaBarValue() {
    const input =
      document.querySelector('#t-formula-bar-input .cell-input') ||
      document.querySelector('#t-formula-bar-input') ||
      document.querySelector('.cell-input');
    if (!input) return '';
    return String(input.value || input.textContent || '').trim();
  }

  function formatCellPhoneNumber(rawValue) {
    if (!rawValue) return null;
    // Handle formula values like "=+8801741193682"
    const cleaned = rawValue.replace(/^=/, '').trim();
    const bdPhone = S.normalizeBdPhone(cleaned, true);
    if (bdPhone) return bdPhone;

    // Fallback for non-BD international numbers inside Mobile/Phone column
    const compact = cleaned.replace(/[\s*()]/g, '');
    if (/^\+?\d{7,15}$/.test(compact)) {
      return compact;
    }
    return null;
  }

  async function resolveMobileColumnsForActiveTab() {
    const spreadsheetId = getSpreadsheetId();
    const gid = getActiveGidFromUrl() || '0';
    if (!spreadsheetId) return new Set(['C']);

    try {
      const sheetData = await fetchSheetData(spreadsheetId, gid, false);
      if (sheetData.columns.mobileLetters.size > 0) {
        return sheetData.columns.mobileLetters;
      }
    } catch (_) {
      // Fallback to default Mobile column C
    }
    return new Set(['C']);
  }

  function getElementCenterPoint(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    };
  }

  function getNameBoxElement() {
    return document.querySelector('#t-name-box');
  }

  function getFormulaBarInputElement() {
    return (
      document.querySelector('#t-formula-bar-input .cell-input') ||
      document.querySelector('#t-formula-bar-input') ||
      document.querySelector('.waffle-formula-bar-input .cell-input')
    );
  }

  function normalizeTabLabel(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  function resolveCurrentActiveTabName() {
    const domName = getActiveTabNameFromDom();
    if (domName) return domName;

    const activeGid = getActiveGidFromUrl();
    const tabs = cachedTabsList.length > 0 ? cachedTabsList : getTabsFromDomFallback();
    if (activeGid && tabs.length > 0) {
      const byGid = tabs.find((t) => String(t.gid) === String(activeGid));
      if (byGid?.name) return byGid.name;
    }
    const activeTab = tabs.find((t) => t.isActive);
    return activeTab?.name || '';
  }

  function isPreferredTabActive() {
    const tabs = cachedTabsList.length > 0 ? cachedTabsList : getTabsFromDomFallback();
    let rawFilter = String(sheetsPreferredTab || '').trim();

    // If preferred tab wasn't explicitly set, fall back to saved Caller Name only if it matches an actual tab
    if (!rawFilter && sheetsCallerName && tabs.length > 0) {
      const callerNorm = normalizeTabLabel(sheetsCallerName);
      if (callerNorm && tabs.some((t) => normalizeTabLabel(t.name) === callerNorm)) {
        rawFilter = sheetsCallerName;
      }
    }

    if (!rawFilter) return true;

    const activeName = resolveCurrentActiveTabName();
    if (!activeName) return false;

    const activeNorm = normalizeTabLabel(activeName);
    const tokens = rawFilter
      .split(',')
      .map(normalizeTabLabel)
      .filter(Boolean);
    if (tokens.length === 0) return true;

    return tokens.some((token) => {
      if (activeNorm === token) return true;
      const hasExactTabForToken = tabs.some((t) => normalizeTabLabel(t.name) === token);
      if (hasExactTabForToken) return false;
      return token.length >= 3 && activeNorm.includes(token);
    });
  }

  function isValidEmailValue(val) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val || '').trim());
  }

  function findOutlineTab(tabs, preferredOutlineName, currentGid = '') {
    if (!Array.isArray(tabs) || tabs.length === 0) return null;
    const prefNorm = normalizeTabLabel(preferredOutlineName);
    // Strict requirement: Outline Tab Name must be explicitly provided
    if (!prefNorm) return null;

    const candidates = tabs.filter((t) => String(t.gid || t.id) !== String(currentGid || ''));
    const exact = candidates.find((t) => normalizeTabLabel(t.name) === prefNorm);
    if (exact) return exact;
    return candidates.find((t) => normalizeTabLabel(t.name).includes(prefNorm)) || null;
  }

  function isActiveTabAnOutlineTab(tabs) {
    const activeName = normalizeTabLabel(resolveCurrentActiveTabName());
    if (!activeName) return false;
    const prefOutline = normalizeTabLabel(sheetsOutlineTab);
    if (prefOutline && (activeName === prefOutline || activeName.includes(prefOutline))) {
      return true;
    }
    return activeName === 'need outline' || activeName.includes('outline');
  }

  function findOutlineInsertPlan(sheetData, contact) {
    const rows = sheetData?.rows || [];
    const cols = sheetData?.columns || {};
    const startIdx = Number.isInteger(cols.dataStartIndex) ? cols.dataStartIndex : 1;
    const emailLower = String(contact?.email || '').trim().toLowerCase();

    let maxUsedIdx = startIdx - 1;
    let duplicateRow = null;

    for (let i = startIdx; i < rows.length; i += 1) {
      const row = rows[i] || [];
      const hasAnyValue = row.some((cell) => String(cell || '').trim() !== '');
      if (hasAnyValue) {
        maxUsedIdx = i;
      }
      if (!duplicateRow && emailLower) {
        const matched = row.some((cell) => String(cell || '').trim().toLowerCase() === emailLower);
        if (matched) duplicateRow = i + 1;
      }
    }

    const startRow = Math.max(startIdx + 1, maxUsedIdx + 2);
    const cellEntries = [];

    const emailIdx = typeof cols.emailIndex === 'number' && cols.emailIndex >= 0 ? cols.emailIndex : 0;
    if (contact?.email) {
      cellEntries.push({
        colIndex: emailIdx,
        colLetter: colIndexToLetter(emailIdx),
        value: String(contact.email).trim()
      });
    }
    if (typeof cols.nameIndex === 'number' && cols.nameIndex >= 0 && cols.nameIndex !== emailIdx && contact?.name) {
      cellEntries.push({
        colIndex: cols.nameIndex,
        colLetter: colIndexToLetter(cols.nameIndex),
        value: String(contact.name).trim()
      });
    }
    if (
      typeof cols.mobileIndex === 'number' &&
      cols.mobileIndex >= 0 &&
      cols.mobileIndex !== emailIdx &&
      cols.mobileIndex !== cols.nameIndex &&
      contact?.phone
    ) {
      cellEntries.push({
        colIndex: cols.mobileIndex,
        colLetter: colIndexToLetter(cols.mobileIndex),
        value: String(contact.phone).trim()
      });
    }

    cellEntries.sort((a, b) => a.colIndex - b.colIndex);

    return {
      startRow,
      duplicateRow,
      cells: cellEntries.map(({ colLetter, value }) => ({ colLetter, value }))
    };
  }

  function extractRowContactInfo(sheetData, row1Based, clickedEmail) {
    const email = String(clickedEmail || '').trim();
    const row = sheetData?.rows?.[row1Based - 1];
    const cols = sheetData?.columns;
    let name = '';
    let phone = '';

    if (row && cols) {
      if (typeof cols.nameIndex === 'number' && cols.nameIndex >= 0) {
        name = String(row[cols.nameIndex] || '').trim();
      }
      if (typeof cols.mobileIndex === 'number' && cols.mobileIndex >= 0) {
        const rawPhone = String(row[cols.mobileIndex] || '').trim();
        if (rawPhone) {
          phone = formatCellPhoneNumber(rawPhone) || rawPhone;
        }
      }
    }

    return { email, name, phone };
  }

  function hideOutlineActionPill() {
    clearTimeout(outlinePillTimer);
    const pill = document.getElementById(OUTLINE_PILL_ID);
    if (pill) {
      pill.classList.remove('is-visible');
      pill.disabled = false;
      pill.hidden = true;
      pill.style.display = 'none';
      pill.textContent = '📩 Send Outline';
    }
    if (!outlineSendBusy) {
      outlinePillContext = null;
    }
  }

  function scheduleOutlinePillAutoHide(ms = 3200) {
    clearTimeout(outlinePillTimer);
    outlinePillTimer = setTimeout(() => {
      hideOutlineActionPill();
    }, ms);
  }

  function getOrCreateOutlinePill() {
    let pill = document.getElementById(OUTLINE_PILL_ID);
    if (pill) return pill;

    pill = document.createElement('button');
    pill.id = OUTLINE_PILL_ID;
    pill.type = 'button';
    pill.className = 'scms-outline-pill';
    pill.textContent = '📩 Send Outline';

    pill.addEventListener('mouseenter', () => {
      clearTimeout(outlinePillTimer);
    });
    pill.addEventListener('mouseleave', () => {
      if (!outlineSendBusy && pill.classList.contains('is-visible')) {
        scheduleOutlinePillAutoHide(1400);
      }
    });
    pill.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!outlinePillContext || outlineSendBusy) return;
      const ctxSnap = { ...outlinePillContext };
      sendContactToOutlineTab(ctxSnap, pill).catch(() => {});
    });

    document.body?.appendChild(pill);
    return pill;
  }

  function showOutlineActionPill(clientX, clientY, context) {
    if (!document.body) return;
    outlinePillContext = context;
    const pill = getOrCreateOutlinePill();
    pill.hidden = false;
    pill.style.display = '';
    pill.disabled = false;
    pill.textContent = '📩 Send Outline';

    const vw = window.innerWidth || 1280;
    const x = Math.max(82, Math.min(vw - 82, Number(clientX) || vw / 2));
    const y = (Number(clientY) || 100) < 58 ? (Number(clientY) || 58) + 36 : (Number(clientY) || 100) - 10;

    pill.style.left = `${Math.round(x)}px`;
    pill.style.top = `${Math.round(y)}px`;
    pill.classList.add('is-visible');
    scheduleOutlinePillAutoHide(3200);
  }

  function findSheetTabDomElement(targetTab) {
    if (!targetTab) return null;
    const byId = targetTab.gid ? document.getElementById(`sheet-button-${targetTab.gid}`) : null;
    if (byId) return byId;

    const targetNorm = normalizeTabLabel(targetTab.name);
    if (!targetNorm) return null;
    const tabEls = document.querySelectorAll('.docs-sheet-tab');
    for (const el of tabEls) {
      const nameEl = el.querySelector('.docs-sheet-tab-name');
      if (normalizeTabLabel(nameEl?.textContent || '') === targetNorm) {
        return el;
      }
    }
    return null;
  }

  function isTargetTabCurrentlyActive(targetTab) {
    if (!targetTab) return false;
    const domName = normalizeTabLabel(getActiveTabNameFromDom());
    const targetNorm = normalizeTabLabel(targetTab.name);
    if (domName && targetNorm) {
      return domName === targetNorm;
    }
    return getActiveGidFromUrl() === String(targetTab.gid || '');
  }

  async function switchToSheetTab(targetTab, timeoutMs = 1500) {
    if (!targetTab) return false;
    if (isTargetTabCurrentlyActive(targetTab)) return true;

    const deadline = Date.now() + timeoutMs;
    window.location.hash = `#gid=${targetTab.gid}`;

    const hashDeadline = Math.min(deadline, Date.now() + 450);
    while (Date.now() < hashDeadline) {
      if (isTargetTabCurrentlyActive(targetTab)) return true;
      await new Promise((r) => setTimeout(r, 60));
    }

    const tabEl = findSheetTabDomElement(targetTab);
    if (tabEl) {
      try {
        tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch (_) {
        // Ignore
      }
      for (const type of ['mousedown', 'mouseup', 'click']) {
        tabEl.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
      }
      while (Date.now() < deadline) {
        if (isTargetTabCurrentlyActive(targetTab)) return true;
        await new Promise((r) => setTimeout(r, 60));
      }
    }

    return isTargetTabCurrentlyActive(targetTab);
  }

  async function sendContactToOutlineTab(context, pillEl) {
    const { spreadsheetId, gid: sourceGid, row, email } = context || {};
    if (!spreadsheetId || !sourceGid || !row || !isValidEmailValue(email)) return;

    outlineSendBusy = true;
    clearTimeout(outlinePillTimer);
    if (pillEl) {
      pillEl.disabled = true;
      pillEl.textContent = '⏳ Sending...';
    }

    const sourceTabObj = {
      gid: sourceGid,
      name: resolveCurrentActiveTabName()
    };
    try {
      const outlineTabName = String(sheetsOutlineTab || '').trim();
      if (!outlineTabName) {
        showToast('⚠️ Enter Outline Tab Name in popup first!', true);
        return;
      }

      // Extract full row details (email, name, phone) from caller sheet tab
      let sourceData = null;
      try {
        sourceData = await fetchSheetData(spreadsheetId, sourceGid, false);
        const existingName = extractRowContactInfo(sourceData, row, email).name;
        if (!existingName) {
          sourceData = await fetchSheetData(spreadsheetId, sourceGid, true);
        }
      } catch (_) {
        // Proceed with email only if CSV read fails
      }
      const contact = extractRowContactInfo(sourceData, row, email);
      const emailLower = contact.email.toLowerCase();
      const forceBypassDup =
        lastOutlineDupEmail === emailLower && Date.now() - lastOutlineDupTime < 8000;

      // Preferred Zero-Banner Path: Trigger deployed Apps Script doPost(e) directly
      const webAppUrl = String(sheetsOutlineWebAppUrl || '').trim();
      if (webAppUrl) {
        const scriptRes = await sendRuntimeMessage({
          type: 'SEND_OUTLINE_VIA_APPS_SCRIPT',
          webAppUrl,
          outlineTabName,
          email: contact.email,
          name: contact.name,
          phone: contact.phone,
          force: forceBypassDup
        });

        if (scriptRes && scriptRes.ok) {
          lastOutlineDupEmail = '';
          showToast(`📩 Added to ${scriptRes.tabName || outlineTabName} (row ${scriptRes.row}): ${contact.email}`);
          return;
        }
        if (scriptRes && scriptRes.reason === 'duplicate') {
          lastOutlineDupEmail = emailLower;
          lastOutlineDupTime = Date.now();
          showToast(
            `ℹ️ ${contact.email} already in ${scriptRes.tabName || outlineTabName} (row ${scriptRes.duplicateRow}) — click Send Outline again to add anyway`,
            true
          );
          return;
        }
        showToast(`⚠️ Apps Script error: ${scriptRes?.error || 'Check Web App URL & Access = Anyone'}`, true);
        return;
      }

      // If Chrome Debugger is OFF and Web App URL isn't set, never attach debugger (no banner!)
      if (!sheetsUseDebugger) {
        const tsvRow = [contact.email, contact.name, contact.phone].filter(Boolean).join('\t');
        await S.copyText(tsvRow || contact.email, true);
        showToast(
          `📋 Copied row — paste in "${outlineTabName}" or add Apps Script Web App URL in popup`,
          true
        );
        return;
      }

      const { tabs } = await fetchTabsList(spreadsheetId);
      const outlineTab = findOutlineTab(tabs, outlineTabName, sourceGid);
      if (!outlineTab) {
        showToast(`⚠️ Tab "${outlineTabName}" not found in this sheet`, true);
        return;
      }

      // Read Need Outline fresh to find exact last empty row + check duplicates
      const outlineData = await fetchSheetData(spreadsheetId, outlineTab.gid, true);
      const plan = findOutlineInsertPlan(outlineData, contact);

      if (plan.duplicateRow && !forceBypassDup) {
        lastOutlineDupEmail = emailLower;
        lastOutlineDupTime = Date.now();
        showToast(
          `ℹ️ ${contact.email} already in ${outlineTab.name} (row ${plan.duplicateRow}) — click Send Outline again to add anyway`,
          true
        );
        return;
      }

      const nameBoxPoint = getElementCenterPoint(getNameBoxElement());
      const formulaBarPoint = getElementCenterPoint(getFormulaBarInputElement());
      if (!nameBoxPoint) {
        await S.copyText(contact.email, true);
        showToast('⚠️ Name Box unavailable; copied email instead', true);
        return;
      }

      // Switch to Need Outline tab and strictly verify active tab before writing
      const switched = await switchToSheetTab(outlineTab, 1600);
      if (!switched) {
        const tsvRow = [contact.email, contact.name, contact.phone].filter(Boolean).join('\t');
        await S.copyText(tsvRow || contact.email, true);
        showToast(
          `⚠️ Could not switch to ${outlineTab.name} — copied row to clipboard (paste at A${plan.startRow})`,
          true
        );
        return;
      }
      await new Promise((r) => setTimeout(r, 240));

      let writeRes = null;
      try {
        writeRes = await sendRuntimeMessage({
          type: 'AUTO_FILL_SHEET_ROW_CELLS',
          startRow: plan.startRow,
          maxProbe: 4,
          cells: plan.cells,
          nameBoxPoint,
          formulaBarPoint
        });
      } catch (_) {
        writeRes = null;
      }

      await new Promise((r) => setTimeout(r, 120));
      csvCache.delete(`${spreadsheetId}:${outlineTab.gid}`);

      if (writeRes && writeRes.ok) {
        await switchToSheetTab(sourceTabObj, 1200);
        showToast(`📩 Added to ${outlineTab.name} (row ${writeRes.row}): ${contact.email}`);
      } else {
        const tsvRow = [contact.email, contact.name, contact.phone].filter(Boolean).join('\t');
        await S.copyText(tsvRow || contact.email, true);
        showToast(
          `⚠️ Auto-write blocked — copied row to clipboard. Press Ctrl+V on ${outlineTab.name} A${plan.startRow}`,
          true
        );
      }
    } finally {
      outlineSendBusy = false;
      hideOutlineActionPill();
    }
  }

  function handleGridMouseUp(event) {
    if (event.button !== 0) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;

    const target = event.target;
    if (!(target instanceof Element)) return;
    if (
      target.closest(
        `#${S.BACKDROP_ID}, #${S.FAB_ID}, #scms-target-hud, #${OUTLINE_PILL_ID}, .docs-sheet-tab, .goog-menu, [role="listbox"], [role="menu"]`
      )
    ) {
      return;
    }
    if (!target.closest('#waffle-grid-container, .grid-container, .grid-table-container')) {
      return;
    }

    const isSingleClick = event.detail < 2;
    const clickClientX = event.clientX;
    const clickClientY = event.clientY;

    // Wait briefly for Google Sheets to update #t-name-box and #t-formula-bar-input
    setTimeout(async () => {
      const ref = readActiveCellRef();
      if (!ref || ref.row <= 1) {
        hideOutlineActionPill();
        return;
      }

      const cols = await resolveSheetColumnsForActiveTab();
      syncActiveStatusTracking(ref, cols);

      if (!isSingleClick || !isPreferredTabActive() || isActiveTabAnOutlineTab()) {
        hideOutlineActionPill();
        return;
      }

      const rawValue = readFormulaBarValue();

      // 1. Email cell click -> show brief "Send Outline" pill above the cell (only when enabled & Outline Tab Name set)
      const isEmailCol =
        cols.emailLetters.size > 0 ? cols.emailLetters.has(ref.col) : ref.col === 'A';
      if (sheetsOutlineEnabled && sheetsOutlineTab.trim() && isEmailCol && isValidEmailValue(rawValue)) {
        const spreadsheetId = getSpreadsheetId();
        const gid = getActiveGidFromUrl() || '0';
        showOutlineActionPill(clickClientX, clickClientY, {
          spreadsheetId,
          gid,
          row: ref.row,
          cellRef: `${ref.col}${ref.row}`,
          email: rawValue.trim()
        });
        return;
      }

      hideOutlineActionPill();

      // 2. Mobile cell click -> copy 01... phone number
      if (!sheetsCopyEnabled) return;
      if (!cols.mobileLetters.has(ref.col)) return;

      const phone = formatCellPhoneNumber(rawValue);
      if (!phone) return;

      const sig = `${ref.col}${ref.row}:${phone}`;
      const now = Date.now();
      if (sig === lastCopiedSignature && now - lastCopiedTime < 400) return;

      const copied = await S.copyText(phone, true);
      if (copied) {
        lastCopiedSignature = sig;
        lastCopiedTime = now;
        showToast(`📋 Copied ${phone} (${ref.col}${ref.row})`);
      } else {
        showToast('⚠️ Could not copy number', true);
      }
    }, 85);
  }

  // ---- Google Sheets Report Modal ----

  function buildSheetsDefaultCampaignTitle(selectedTabs, spreadsheetTitle) {
    const cleanTitle = (spreadsheetTitle || '')
      .replace(/\s*-\s*Calling Campaign List\s*$/i, '')
      .trim();
    if (selectedTabs.length === 1) {
      return cleanTitle
        ? `${cleanTitle} (${selectedTabs[0].name})`
        : selectedTabs[0].name;
    }
    return cleanTitle || selectedTabs.map((t) => t.name).join(' & ');
  }

  function openSheetsReportModal() {
    const spreadsheetId = getSpreadsheetId();
    if (!spreadsheetId) return;

    let cachedSpreadsheetTitle = getSpreadsheetTitleFromDom();
    let totalWithStatusAcrossSelected = 0;
    let lastUsedFilterEnabled = sheetsFilterByDate;

    S.openReportModal({
      sourceKey: 'sheets',
      alwaysSyncProgress: true,
      itemNoun: 'sheet tab',
      subtitle:
        'Select one or more sheet tabs, then generate & copy your report from status & outcome/reason.',
      campaignPlaceholder: 'e.g. FDE B1 Calling Campaign',
      searchPlaceholder: 'Search sheet tabs...',
      checkboxLabel: 'Filter by calling date',
      checkboxTitle: 'When checked, only count rows whose calling date column matches Report Date',
      checkboxDefaultChecked: true,
      preferredTab: true,
      autoDetectTitle: 'Scan tabs for rows matching the selected date or status',
      loadingText: 'Loading sheet tabs...',
      loadErrorHint: 'Make sure you are signed in to Google and have access to this sheet.',
      getDefaultCampaignTitle: (chosen) =>
        buildSheetsDefaultCampaignTitle(chosen, cachedSpreadsheetTitle),
      async savePreferredTab(val) {
        sheetsPreferredTab = String(val || '').trim();
        try {
          if (chrome?.storage?.local) {
            chrome.storage.local.set({ sheetsPreferredTab: sheetsPreferredTab });
          }
        } catch (_) {
          // Ignore
        }
      },
      async loadInitialData() {
        const [{ title, tabs }, stored] = await Promise.all([
          fetchTabsList(spreadsheetId),
          new Promise((resolve) => {
            try {
              if (!chrome?.storage?.local) {
                resolve({});
                return;
              }
              chrome.storage.local.get(
                { sheetsPreferredTab: '', sheetsCallerName: '', campaignAliases: {} },
                (res) => resolve(res || {})
              );
            } catch (_) {
              resolve({});
            }
          })
        ]);

        cachedSpreadsheetTitle = title || cachedSpreadsheetTitle;

        const activeGid = getActiveGidFromUrl();
        const activeTabName = getActiveTabNameFromDom();
        const preferredTab = (stored.sheetsPreferredTab || '').trim();

        const preselectedIds = [];
        if (preferredTab) {
          const matched = tabs.find(
            (t) => t.name.toLowerCase() === preferredTab.toLowerCase()
          );
          if (matched) preselectedIds.push(matched.id);
        }
        if (preselectedIds.length === 0 && activeGid) {
          const activeTab = tabs.find((t) => String(t.gid) === String(activeGid));
          if (activeTab) preselectedIds.push(activeTab.id);
        }
        if (preselectedIds.length === 0 && activeTabName) {
          const byName = tabs.find(
            (t) => t.name.toLowerCase() === activeTabName.toLowerCase()
          );
          if (byName) preselectedIds.push(byName.id);
        }

        const defaultCaller =
          (stored.sheetsCallerName || '').trim() ||
          preferredTab ||
          activeTabName ||
          'Caller';

        return {
          items: tabs.map((t) => ({
            ...t,
            batchName: cachedSpreadsheetTitle || 'Google Sheet',
            statusLabel: String(t.gid) === String(activeGid) ? 'ACTIVE TAB' : '',
            isActive: String(t.gid) === String(activeGid)
          })),
          user: { id: null, name: defaultCaller },
          preselectedIds,
          preferredTab
        };
      },
      async loadRememberedCampaignTitle(chosenItems) {
        try {
          if (!chrome?.storage?.local || chosenItems.length === 0) return null;
          const comboKey = `sheet:${spreadsheetId}:${chosenItems
            .map((t) => t.id)
            .sort()
            .join('|')}`;
          return await new Promise((resolve) => {
            chrome.storage.local.get({ campaignAliases: {} }, (res) => {
              resolve(res.campaignAliases?.[comboKey] || null);
            });
          });
        } catch (_) {
          return null;
        }
      },
      async scanItemCount(item, filterOpts) {
        const sheetData = await fetchSheetData(spreadsheetId, item.gid, true);
        const { records } = extractSheetCallRecords(sheetData, filterOpts);
        return records.length;
      },
      async fetchItemStats(item, filterOpts) {
        lastUsedFilterEnabled = Boolean(filterOpts?.filterEnabled);
        const sheetData = await fetchSheetData(spreadsheetId, item.gid, true);
        const { records, totalWithStatus } = extractSheetCallRecords(sheetData, filterOpts);
        totalWithStatusAcrossSelected += totalWithStatus;
        return S.aggregateCategoryCalls(item.name, cachedSpreadsheetTitle, records);
      },
      getZeroCallsHint(_results, filterOpts) {
        const countWithStatus = totalWithStatusAcrossSelected;
        totalWithStatusAcrossSelected = 0;
        if (filterOpts.filterEnabled && countWithStatus > 0) {
          return `0 calls matched calling date ${S.formatDisplayDate(filterOpts.dateKey)} (${countWithStatus} called rows exist — uncheck "Filter by calling date" to include all).`;
        }
        return `Report generated (0 called rows found for ${S.formatDisplayDate(filterOpts.dateKey)}).`;
      },
      onAfterGenerate({ chosenItems, campaignTitle, callerName, preferredTab }) {
        totalWithStatusAcrossSelected = 0;
        sheetsFilterByDate = lastUsedFilterEnabled;
        try {
          if (!chrome?.storage?.local) return;
          const todayKey = S.getTodayDateKey();
          const updates = {
            sheetsFilterByDate: lastUsedFilterEnabled
          };
          if (callerName) updates.sheetsCallerName = callerName;
          if (preferredTab !== undefined) updates.sheetsPreferredTab = preferredTab;

          chrome.storage.local.get(
            { campaignAliases: {}, sheetsTrackedTabsByDate: {} },
            (res) => {
              const aliases = res.campaignAliases || {};
              if (campaignTitle && chosenItems.length > 0) {
                const comboKey = `sheet:${spreadsheetId}:${chosenItems
                  .map((t) => t.id)
                  .sort()
                  .join('|')}`;
                aliases[comboKey] = campaignTitle;
                updates.campaignAliases = aliases;
              }

              const trackedByDate = res.sheetsTrackedTabsByDate || {};
              const cleaned = {};
              cleaned[todayKey] = {
                ...(trackedByDate[todayKey] || {}),
                [spreadsheetId]: chosenItems.map((t) => String(t.id))
              };
              updates.sheetsTrackedTabsByDate = cleaned;
              chrome.storage.local.set(updates);
            }
          );
        } catch (_) {
          // Ignore storage error
        }
      }
    });
  }

  // ---- Daily Target Live HUD & Auto Calling Date ----

  function formatShortDotDate(dateInput = new Date()) {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = String(d.getFullYear()).slice(-2);
    return `${day}.${month}.${year}`;
  }

  async function resolveSheetColumnsForActiveTab() {
    const spreadsheetId = getSpreadsheetId();
    const fallbackMobile = await resolveMobileColumnsForActiveTab().catch(() => new Set(['C']));
    const result = {
      emailLetters: new Set(),
      mobileLetters: fallbackMobile,
      statusLetters: new Set(),
      callingDateLetters: new Set()
    };

    try {
      let gid = getActiveGidFromUrl();
      if (!gid) {
        const domTabs = getTabsFromDomFallback();
        const active = domTabs.find((t) => t.isActive) || domTabs[0];
        gid = active?.gid || '0';
      }
      if (!spreadsheetId || !gid) return result;

      const sheetData = await fetchSheetData(spreadsheetId, gid, false);
      const cols = sheetData?.columns;
      if (!cols) return result;

      if (cols.emailLetters && cols.emailLetters.size > 0) {
        result.emailLetters = cols.emailLetters;
      }
      if (cols.mobileLetters && cols.mobileLetters.size > 0) {
        result.mobileLetters = cols.mobileLetters;
      }
      if (cols.statusIndex >= 0) {
        result.statusLetters.add(colIndexToLetter(cols.statusIndex));
      }
      if (cols.callingDateIndex >= 0) {
        result.callingDateLetters.add(colIndexToLetter(cols.callingDateIndex));
      }
      activeColumnsSnapshot = {
        spreadsheetId,
        gid,
        cols: result,
        ts: Date.now()
      };
    } catch (_) {
      // Keep fallback mobile letters and empty status/date sets for safety
    }

    return result;
  }

  function syncActiveStatusTracking(ref, cols) {
    if (!ref || ref.row <= 1 || !cols) return;
    if (!isPreferredTabActive()) {
      observedStatusSession = null;
      lastActiveStatusCell = null;
      return;
    }
    if (!cols.statusLetters.has(ref.col)) {
      return;
    }

    const spreadsheetId = getSpreadsheetId();
    const gid = getActiveGidFromUrl() || '0';
    const refStr = `${ref.col}${ref.row}`;
    const currentFormulaVal = readFormulaBarValue();
    const dateCol = cols.callingDateLetters.size > 0 ? Array.from(cols.callingDateLetters)[0] : '';

    lastActiveStatusCell = {
      col: ref.col,
      row: ref.row,
      refStr,
      dateCol,
      spreadsheetId,
      gid,
      ts: Date.now()
    };

    if (!observedStatusSession || observedStatusSession.refStr !== refStr || observedStatusSession.gid !== gid) {
      observedStatusSession = {
        refStr,
        col: ref.col,
        row: ref.row,
        dateCol,
        spreadsheetId,
        gid,
        initialVal: currentFormulaVal,
        settledAt: Date.now()
      };
    }
  }

  function readStorageLocal(defaults) {
    return new Promise((resolve) => {
      if (!chrome?.storage?.local) {
        resolve({ ...defaults });
        return;
      }
      chrome.storage.local.get(defaults, (res) => resolve(res || { ...defaults }));
    });
  }

  function getCsvRowCountedState(sheetData, rowNumber1Based, todayKey) {
    if (!sheetData?.rows || !sheetData?.columns) return null;
    const row = sheetData.rows[rowNumber1Based - 1];
    if (!row) return { counted: false, answered: false };

    const cols = sheetData.columns;
    const rawStatus = cols.statusIndex >= 0 ? row[cols.statusIndex] : '';
    const rawOutcome = cols.outcomeIndex >= 0 ? row[cols.outcomeIndex] : '';
    const callStatus = mapSheetStatus(rawStatus) || inferStatusFromOutcome(rawOutcome);
    if (!callStatus) return { counted: false, answered: false };

    const rawDate = cols.callingDateIndex >= 0 ? row[cols.callingDateIndex] : '';
    const rowDateKey = S.parseFlexibleDateKey(rawDate);
    if (!rowDateKey || rowDateKey !== todayKey) {
      return { counted: false, answered: false };
    }
    return { counted: true, answered: callStatus === 'ANSWERED' };
  }

  async function applyOptimisticStatusChange(spreadsheetId, gid, row, prevRawStatus, newRawStatus) {
    if (!spreadsheetId || !gid || row <= 1) return;
    const todayKey = S.getTodayDateKey();
    const rowKey = `${spreadsheetId}:${gid}:${row}`;
    const newStatusKey = mapSheetStatus(newRawStatus);
    const prevStatusKey = mapSheetStatus(prevRawStatus);

    const optSig = `${rowKey}:${String(newRawStatus || '').trim().toLowerCase()}`;
    const now = Date.now();
    if (optSig === lastOptimisticSig && now - lastOptimisticTime < 700) return;
    lastOptimisticSig = optSig;
    lastOptimisticTime = now;

    let prevState = optimisticRowOverrides.get(rowKey);
    if (!prevState || prevState.dateKey !== todayKey) {
      const cached = csvCache.get(`${spreadsheetId}:${gid}`);
      prevState = cached
        ? getCsvRowCountedState(cached, row, todayKey)
        : { counted: Boolean(prevStatusKey), answered: prevStatusKey === 'ANSWERED' };
    }

    const nextCounted = Boolean(newStatusKey);
    const nextAnswered = newStatusKey === 'ANSWERED';
    optimisticRowOverrides.set(rowKey, {
      dateKey: todayKey,
      counted: nextCounted,
      answered: nextAnswered,
      ts: now
    });

    const deltaCalls = (nextCounted ? 1 : 0) - (prevState.counted ? 1 : 0);
    const deltaAnswered = (nextAnswered ? 1 : 0) - (prevState.answered ? 1 : 0);

    if (deltaCalls !== 0 || deltaAnswered !== 0) {
      try {
        const targetState = await S.loadTargetSettings();
        const cur = S.getProgressForSource(targetState, 'sheets');
        await S.saveDailyProgress('sheets', {
          dateKey: todayKey,
          totalCalls: Math.max(0, cur.totalCalls + deltaCalls),
          answered: Math.max(0, cur.answered + deltaAnswered)
        });
      } catch (_) {
        // Reconciled by CSV refresh below
      }
    }

    scheduleSheetsLiveRefresh(1800, true);
  }

  async function refreshSheetsLiveProgress() {
    const spreadsheetId = getSpreadsheetId();
    if (!spreadsheetId || liveRefreshInFlight) return;
    liveRefreshInFlight = true;

    try {
      const todayKey = S.getTodayDateKey();
      const stored = await readStorageLocal({
        sheetsPreferredTab: '',
        sheetsTrackedTabsByDate: {}
      });

      const { title, tabs } = await fetchTabsList(spreadsheetId);
      if (!Array.isArray(tabs) || tabs.length === 0) return;

      const trackedIds = stored.sheetsTrackedTabsByDate?.[todayKey]?.[spreadsheetId];
      let targetTabs = [];

      if (Array.isArray(trackedIds) && trackedIds.length > 0) {
        const idSet = new Set(trackedIds.map(String));
        targetTabs = tabs.filter((t) => idSet.has(String(t.id)) || idSet.has(String(t.gid)));
      }

      if (targetTabs.length === 0) {
        const pref = String(stored.sheetsPreferredTab || '').trim().toLowerCase();
        if (pref) {
          targetTabs = tabs.filter((t) => {
            const name = String(t.name || '').trim().toLowerCase();
            return name === pref || name.includes(pref);
          });
        }
      }

      if (targetTabs.length === 0) {
        const activeGid = getActiveGidFromUrl();
        const activeTab =
          tabs.find((t) => t.isActive) ||
          (activeGid ? tabs.find((t) => String(t.gid) === String(activeGid)) : null) ||
          tabs[0];
        if (activeTab) targetTabs = [activeTab];
      }

      let totalCalls = 0;
      let answered = 0;
      const now = Date.now();
      for (const tab of targetTabs) {
        try {
          const sheetData = await fetchSheetData(spreadsheetId, tab.gid, true);
          // Daily Target HUD strictly counts only today's calling date rows
          const { records } = extractSheetCallRecords(sheetData, {
            filterEnabled: true,
            dateKey: todayKey
          });
          const cat = S.aggregateCategoryCalls(tab.name, title, records);
          let tabCalls = cat.totalCalls;
          let tabAnswered = cat.answered;

          // Keep recent (<7s) optimistic edits steady while Google Sheets & Apps Script flush to CSV
          const prefix = `${spreadsheetId}:${tab.gid}:`;
          for (const [key, ov] of optimisticRowOverrides.entries()) {
            if (!key.startsWith(prefix)) continue;
            if (ov.dateKey !== todayKey || now - ov.ts > 7000) {
              optimisticRowOverrides.delete(key);
              continue;
            }
            const rowNum = Number(key.slice(prefix.length));
            const csvRowState = getCsvRowCountedState(sheetData, rowNum, todayKey);
            if (!csvRowState) continue;
            if (csvRowState.counted === ov.counted && csvRowState.answered === ov.answered) {
              optimisticRowOverrides.delete(key);
              continue;
            }
            tabCalls += (ov.counted ? 1 : 0) - (csvRowState.counted ? 1 : 0);
            tabAnswered += (ov.answered ? 1 : 0) - (csvRowState.answered ? 1 : 0);
          }

          totalCalls += Math.max(0, tabCalls);
          answered += Math.max(0, tabAnswered);
        } catch (_) {
          // Ignore per-tab error during background HUD sync
        }
      }

      await S.saveDailyProgress('sheets', {
        dateKey: todayKey,
        totalCalls,
        answered
      });
    } catch (_) {
      // Ignore background refresh errors
    } finally {
      liveRefreshInFlight = false;
    }
  }

  function scheduleSheetsLiveRefresh(delayMs = 1800, includeFollowup = false) {
    clearTimeout(liveRefreshTimer);
    liveRefreshTimer = setTimeout(() => {
      refreshSheetsLiveProgress().catch(() => {});
    }, delayMs);

    if (includeFollowup) {
      clearTimeout(liveFollowupTimer);
      liveFollowupTimer = setTimeout(() => {
        refreshSheetsLiveProgress().catch(() => {});
      }, Math.max(delayMs + 3400, 5200));
    }
  }

  async function attemptAutoFillCallingDate(statusCellInfo, triggerLabel) {
    if (!sheetsUseDebugger || !sheetsAutoFillDate || autoDateBusy || !statusCellInfo) return;
    if (!statusCellInfo.dateCol || statusCellInfo.row <= 1) return;

    const currentSid = getSpreadsheetId();
    if (!currentSid || currentSid !== statusCellInfo.spreadsheetId) return;

    const targetRef = `${statusCellInfo.dateCol}${statusCellInfo.row}`;
    const sig = `${statusCellInfo.spreadsheetId}:${statusCellInfo.gid}:${targetRef}`;
    if (sig === lastAutoDatedSig && Date.now() - lastAutoDatedTime < 3500) return;

    const nameBoxPoint = getElementCenterPoint(getNameBoxElement());
    if (!nameBoxPoint) return;
    const formulaBarPoint = getElementCenterPoint(getFormulaBarInputElement());

    autoDateBusy = true;
    try {
      const todayDot = formatShortDotDate(new Date());

      // Fast cached check: skip if CSV already recorded a calling date for this row very recently
      const cached = csvCache.get(`${statusCellInfo.spreadsheetId}:${statusCellInfo.gid}`);
      if (cached && Date.now() - cached.ts < 2000) {
        const dateIdx = cached.columns?.callingDateIndex;
        if (dateIdx >= 0) {
          const existingCsvDate = String(
            cached.rows?.[statusCellInfo.row - 1]?.[dateIdx] || ''
          ).trim();
          if (existingCsvDate) {
            scheduleSheetsLiveRefresh(1200);
            return;
          }
        }
      }

      // Preferred path: send trusted CDP mouse/keyboard events via background chrome.debugger
      let res = null;
      try {
        res = await sendRuntimeMessage({
          type: 'AUTO_FILL_SHEET_CELL',
          targetRef,
          value: todayDot,
          nameBoxPoint,
          formulaBarPoint
        });
      } catch (_) {
        res = null;
      }

      if (res && res.ok) {
        lastAutoDatedSig = sig;
        lastAutoDatedTime = Date.now();
        showToast(
          `📅 Calling date ${todayDot} filled (${targetRef}${triggerLabel ? ` • ${triggerLabel}` : ''})`
        );
        scheduleSheetsLiveRefresh(1400);
        return;
      }

      if (res && res.reason === 'already_filled') {
        lastAutoDatedSig = sig;
        lastAutoDatedTime = Date.now();
        scheduleSheetsLiveRefresh(1200);
        return;
      }

      // Fallback hint if debugger could not attach (e.g. DevTools open) or navigation mismatched
      if (!showedAutoDateHintOnce) {
        showedAutoDateHintOnce = true;
        const msg =
          res?.reason === 'debugger_error' && /another debugger/i.test(res.error || '')
            ? `📅 Close DevTools (F12) for auto calling date, or use Apps Script from popup`
            : `📅 Could not auto-fill ${targetRef} (${todayDot}) — copy Apps Script from popup`;
        showToast(msg, true);
      }
      scheduleSheetsLiveRefresh(1600);
    } finally {
      autoDateBusy = false;
    }
  }

  function extractDropdownOptionText(target) {
    if (!(target instanceof Element)) return '';
    // Ignore top menu bar items (File, Edit, View, Insert, Format, Data, Tools, Extensions, Help)
    if (target.closest('#docs-menubar, .docs-menubar, .goog-menubar, [role="menubar"], #docs-toolbar-wrapper')) {
      return '';
    }
    const item = target.closest(
      '[role="option"], [role="menuitem"], [role="menuitemradio"], .goog-menuitem, .waffle-dropdown-item'
    );
    if (!item) return '';
    const text = (item.textContent || '').trim();
    if (!text || /^edit(\s|$)/i.test(text) || /^new rule$/i.test(text)) return '';
    if (item.closest('[aria-label*="Edit" i]')) return '';
    return text;
  }

  function handleDropdownSelectionEvent(event) {
    if (!isPreferredTabActive()) return;
    const optionText = extractDropdownOptionText(event.target);
    if (!optionText) return;

    const cellSnap = lastActiveStatusCell;
    const curRef = readActiveCellRef();

    // Always reconcile HUD progress after any validation dropdown choice (e.g. calling date or status)
    if (
      cellSnap &&
      Date.now() - cellSnap.ts <= 45000 &&
      (!curRef || `${curRef.col}${curRef.row}` === `${cellSnap.col}${cellSnap.row}`)
    ) {
      const prevRaw =
        observedStatusSession &&
        observedStatusSession.refStr === `${cellSnap.col}${cellSnap.row}`
          ? observedStatusSession.initialVal
          : '';
      if (observedStatusSession && observedStatusSession.refStr === `${cellSnap.col}${cellSnap.row}`) {
        observedStatusSession.initialVal = optionText;
      }
      applyOptimisticStatusChange(
        cellSnap.spreadsheetId,
        cellSnap.gid,
        cellSnap.row,
        prevRaw,
        optionText
      ).catch(() => {});

      if (sheetsAutoFillDate && cellSnap.dateCol) {
        setTimeout(() => {
          attemptAutoFillCallingDate(cellSnap, optionText).catch(() => {});
        }, 170);
      }
    } else {
      scheduleSheetsLiveRefresh(1800, true);
    }
  }

  function pollStatusAndFormulaChanges() {
    const ref = readActiveCellRef();
    if (!ref || ref.row <= 1) return;

    const nameStr = `${ref.col}${ref.row}`;
    const formulaVal = readFormulaBarValue();

    if (nameStr !== lastObservedNameBoxVal) {
      lastObservedNameBoxVal = nameStr;
      lastObservedFormulaVal = formulaVal;
      if (activeColumnsSnapshot && activeColumnsSnapshot.cols) {
        syncActiveStatusTracking(ref, activeColumnsSnapshot.cols);
      } else {
        resolveSheetColumnsForActiveTab()
          .then((cols) => syncActiveStatusTracking(ref, cols))
          .catch(() => {});
      }
      return;
    }

    if (formulaVal !== lastObservedFormulaVal) {
      lastObservedFormulaVal = formulaVal;

      if (
        observedStatusSession &&
        observedStatusSession.refStr === nameStr &&
        Date.now() - observedStatusSession.settledAt >= 65
      ) {
        const cleanNew = formulaVal.trim();
        const cleanPrev = String(observedStatusSession.initialVal || '').trim();
        if (cleanNew !== cleanPrev) {
          observedStatusSession.initialVal = cleanNew;
          applyOptimisticStatusChange(
            observedStatusSession.spreadsheetId,
            observedStatusSession.gid,
            observedStatusSession.row,
            cleanPrev,
            cleanNew
          ).catch(() => {});

          if (sheetsAutoFillDate && cleanNew && observedStatusSession.dateCol) {
            attemptAutoFillCallingDate(
              {
                col: observedStatusSession.col,
                row: observedStatusSession.row,
                dateCol: observedStatusSession.dateCol,
                spreadsheetId: observedStatusSession.spreadsheetId,
                gid: observedStatusSession.gid
              },
              cleanNew
            ).catch(() => {});
          }
        }
      }
    }
  }

  function handleGridKeyDown(event) {
    if (event.key === 'Escape') {
      hideOutlineActionPill();
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const activeEl = document.activeElement;
      const isEditingCell =
        activeEl instanceof Element && Boolean(activeEl.closest('.cell-input, #waffle-rich-text-editor'));
      const currentRef = readActiveCellRef();
      const cellSnap = lastActiveStatusCell;

      if (
        isEditingCell &&
        currentRef &&
        cellSnap &&
        currentRef.col === cellSnap.col &&
        currentRef.row === cellSnap.row
      ) {
        const typedVal = readFormulaBarValue() || (activeEl.textContent || '').trim();
        const prevRaw =
          observedStatusSession &&
          observedStatusSession.refStr === `${cellSnap.col}${cellSnap.row}`
            ? observedStatusSession.initialVal
            : '';
        if (typedVal !== prevRaw) {
          applyOptimisticStatusChange(
            cellSnap.spreadsheetId,
            cellSnap.gid,
            cellSnap.row,
            prevRaw,
            typedVal
          ).catch(() => {});
        }
        if (sheetsAutoFillDate && typedVal && cellSnap.dateCol) {
          setTimeout(() => {
            attemptAutoFillCallingDate(cellSnap, typedVal).catch(() => {});
          }, 170);
        }
      } else {
        scheduleSheetsLiveRefresh(1800, true);
      }
      return;
    }

    if (
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight'
    ) {
      setTimeout(async () => {
        const ref = readActiveCellRef();
        if (!ref || ref.row <= 1) return;
        const cols = await resolveSheetColumnsForActiveTab();
        syncActiveStatusTracking(ref, cols);
      }, 95);
    }
  }

  function ensureSheetsWidgets() {
    if (!document.getElementById(S.FAB_ID)) {
      S.ensureFab(openSheetsReportModal, 'scms-fab-sheets');
    }
    if (!document.getElementById('scms-target-hud')) {
      S.ensureTargetHud({
        source: 'sheets',
        extraClass: 'scms-hud-sheets',
        onRefresh: () => refreshSheetsLiveProgress(),
        onOpenModal: openSheetsReportModal
      });
    }
  }

  // ---- Init & Listeners ----

  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'OPEN_REPORT_MODAL') {
        openSheetsReportModal();
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === 'VERIFY_SHEET_CELL_READY') {
        const active = readActiveCellRef();
        const activeRef = active ? `${active.col}${active.row}` : '';
        const target = String(msg.targetRef || '').toUpperCase();
        const formulaValue = readFormulaBarValue();
        sendResponse({
          activeRef,
          matchedRef: activeRef === target,
          formulaValue,
          isEmpty: formulaValue.trim() === ''
        });
      }
    });
  }

  function initStorageToggle() {
    if (!chrome?.storage?.local) return;
    chrome.storage.local.get(
      {
        sheetsCopyEnabled: true,
        sheetsUseDebugger: false,
        sheetsAutoFillDate: false,
        sheetsOutlineEnabled: true,
        sheetsPreferredTab: '',
        sheetsCallerName: '',
        sheetsOutlineTab: '',
        sheetsOutlineWebAppUrl: ''
      },
      (res) => {
        sheetsCopyEnabled = res.sheetsCopyEnabled !== false;
        sheetsUseDebugger = res.sheetsUseDebugger === true;
        sheetsAutoFillDate = res.sheetsAutoFillDate === true;
        sheetsOutlineEnabled = res.sheetsOutlineEnabled !== false;
        sheetsPreferredTab = String(res.sheetsPreferredTab || '').trim();
        sheetsCallerName = String(res.sheetsCallerName || '').trim();
        sheetsOutlineTab = String(res.sheetsOutlineTab || '').trim();
        sheetsOutlineWebAppUrl = String(res.sheetsOutlineWebAppUrl || '').trim();
        sheetsFilterByDate = true;
      }
    );
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.sheetsCopyEnabled) {
        sheetsCopyEnabled = changes.sheetsCopyEnabled.newValue !== false;
      }
      if (changes.sheetsUseDebugger) {
        sheetsUseDebugger = changes.sheetsUseDebugger.newValue === true;
        if (!sheetsUseDebugger) {
          sendRuntimeMessage({ type: 'DETACH_SHEET_DEBUGGER' }).catch(() => {});
        }
      }
      if (changes.sheetsAutoFillDate) {
        sheetsAutoFillDate = changes.sheetsAutoFillDate.newValue === true;
      }
      if (changes.sheetsOutlineEnabled) {
        sheetsOutlineEnabled = changes.sheetsOutlineEnabled.newValue !== false;
        if (!sheetsOutlineEnabled) hideOutlineActionPill();
      }
      if (changes.sheetsPreferredTab) {
        sheetsPreferredTab = String(changes.sheetsPreferredTab.newValue || '').trim();
        scheduleSheetsLiveRefresh(400);
      }
      if (changes.sheetsCallerName) {
        sheetsCallerName = String(changes.sheetsCallerName.newValue || '').trim();
      }
      if (changes.sheetsOutlineTab) {
        sheetsOutlineTab = String(changes.sheetsOutlineTab.newValue || '').trim();
        if (!sheetsOutlineTab) hideOutlineActionPill();
      }
      if (changes.sheetsOutlineWebAppUrl) {
        sheetsOutlineWebAppUrl = String(changes.sheetsOutlineWebAppUrl.newValue || '').trim();
      }
    });
  }

  function init() {
    initStorageToggle();
    document.addEventListener('mouseup', handleGridMouseUp, true);
    document.addEventListener('mousedown', handleDropdownSelectionEvent, true);
    document.addEventListener('click', handleDropdownSelectionEvent, true);
    document.addEventListener('keydown', handleGridKeyDown, true);
    window.addEventListener('hashchange', () => {
      activeColumnsSnapshot = null;
      observedStatusSession = null;
      resolveSheetColumnsForActiveTab().catch(() => {});
      scheduleSheetsLiveRefresh(700);
    });

    ensureSheetsWidgets();

    const observer = new MutationObserver(() => {
      ensureSheetsWidgets();
    });
    if (document.body) {
      observer.observe(document.body, { childList: true });
    }

    // Observe formula bar & active cell state lightly so dropdown chips / edits trigger even if DOM classes differ
    if (!statusWatchTimer) {
      statusWatchTimer = setInterval(pollStatusAndFormulaChanges, 140);
    }

    // Periodic & focus sync so overnight date rollovers (e.g. 18 -> 19) or remote edits update cleanly
    if (!backgroundSyncTimer) {
      backgroundSyncTimer = setInterval(() => {
        if (!document.hidden) {
          refreshSheetsLiveProgress().catch(() => {});
        }
      }, 20000);
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        scheduleSheetsLiveRefresh(400);
      }
    });

    // Warm up header detection right away and sync HUD progress
    setTimeout(() => {
      resolveSheetColumnsForActiveTab().catch(() => {});
      refreshSheetsLiveProgress().catch(() => {});
    }, 350);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
