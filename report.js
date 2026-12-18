(() => {
  'use strict';

  const S = window.SCMSReportShared;
  if (!S) return;

  let cachedCallLists = null;
  let cachedCallers = [];
  let cachedUser = null;
  let discoveredBasePaths = [];
  const listDetailUrlMap = new Map(); // listId -> string
  const cachedListDetails = new Map();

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

  function extractRscObjectsFromCurrentDocument() {
    const chunks = [];
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const txt = s.textContent || '';
        if (!txt.includes('__next_f')) continue;
        const stream = extractFlightStreamFromHtml(txt);
        if (stream) chunks.push(stream);
      }
    } catch (_) {
      // Ignore DOM script access issues
    }
    return chunks.length > 0 ? parseRscLines(chunks.join('\n')) : [];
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

  function discoverScmsBasePaths() {
    const found = [];
    const addPath = (p) => {
      if (!p || typeof p !== 'string') return;
      let clean = p.split('?')[0].split('#')[0].replace(/\/+$/, '');
      if (!clean || clean === '/' || !clean.startsWith('/')) return;
      // Strip trailing UUID/ID or /details/<id> to get the collection base path
      clean = clean
        .replace(/\/details\/[a-z0-9_-]{8,}$/i, '')
        .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}$/i, '')
        .replace(/\/c[a-z0-9]{16,}$/i, '');
      if (clean && !found.includes(clean)) {
        found.push(clean);
      }
    };

    try {
      // 1. Discover directly from SCMS navigation / sidebar / breadcrumb links (e.g., "Campaign List")
      const navLinks = document.querySelectorAll('aside a[href], nav a[href], header a[href]');
      for (const a of navLinks) {
        const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
        const href = a.getAttribute('href') || '';
        if (/^(campaign\s*lists?|call\s*lists?|campaigns)$/i.test(text)) {
          addPath(href);
        }
      }
      // 2. Discover from table / card links to individual campaigns on the current page
      const rowLinks = document.querySelectorAll('main a[href]');
      for (const a of rowLinks) {
        const href = a.getAttribute('href') || '';
        if (/\/(call-lists|campaigns?|campaign-lists?)\//i.test(href)) {
          addPath(href);
        }
      }
    } catch (_) {
      // Ignore DOM query issues
    }

    // 3. Current page path if it looks like a campaign / call-list route
    if (/\/(call-lists|campaigns?|campaign-lists?)/i.test(window.location.pathname)) {
      addPath(window.location.pathname);
    }

    // 4. Known fallback routes
    for (const fallback of ['/campaigns', '/campaign-list', '/campaign-lists', '/call-lists']) {
      addPath(fallback);
    }

    discoveredBasePaths = found;
    return found;
  }

  function looksLikeCampaignItem(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
    const id = d.id ?? d._id;
    const name = d.name ?? d.title;
    if ((typeof id !== 'string' && typeof id !== 'number') || !String(id).trim()) return false;
    if (typeof name !== 'string' || !name.trim()) return false;
    // Exclude student/caller rows
    if ('phone' in d || 'mobile' in d || 'callStatus' in d || 'lastCalledAt' in d || 'email' in d) {
      return false;
    }
    return (
      'status' in d ||
      'isActive' in d ||
      'batchName' in d ||
      'batch' in d ||
      'callType' in d ||
      'createdBy' in d ||
      'responsibleCallers' in d ||
      'totalStudents' in d ||
      'studentsCount' in d ||
      '_count' in d
    );
  }

  function normalizeCampaignItem(item, basePath = '') {
    const id = String(item.id ?? item._id);
    const name = String(item.name ?? item.title).trim();
    const rawBatch =
      item.batchName ||
      (typeof item.batch === 'string' ? item.batch : item.batch?.name || item.batch?.title || '');
    const status = String(
      item.status ||
        (item.isActive === true ? 'ACTIVE' : item.isActive === false ? 'INACTIVE' : 'ACTIVE')
    ).toUpperCase();

    if (basePath && !listDetailUrlMap.has(id)) {
      listDetailUrlMap.set(id, `${basePath}/${encodeURIComponent(id)}`);
    }

    return {
      ...item,
      id,
      name,
      batchName: String(rawBatch || ''),
      status
    };
  }

  function collectCampaignsAndCallersFromObjects(objects, byId, callersMap, basePath = '') {
    let added = 0;
    for (const obj of objects || []) {
      const arrayHolders = findObjectsMatching(
        obj,
        (node) => Array.isArray(node) && node.length > 0 && node.some(looksLikeCampaignItem)
      );
      for (const arr of arrayHolders) {
        for (const raw of arr) {
          if (!looksLikeCampaignItem(raw)) continue;
          const norm = normalizeCampaignItem(raw, basePath);
          if (!byId.has(norm.id)) {
            byId.set(norm.id, norm);
            added += 1;
          }
        }
      }

      // Also capture single campaign detail when viewing a Details page directly
      const detailHolders = findObjectsMatching(
        obj,
        (node) =>
          node &&
          !Array.isArray(node) &&
          (looksLikeCampaignItem(node.detail) ||
            looksLikeCampaignItem(node.campaign) ||
            looksLikeCampaignItem(node.callList))
      );
      for (const h of detailHolders) {
        const rawDetail = h.detail || h.campaign || h.callList;
        const norm = normalizeCampaignItem(rawDetail, basePath);
        if (!byId.has(norm.id)) {
          byId.set(norm.id, norm);
          added += 1;
        }
      }

      const callerHolders = findObjectsMatching(
        obj,
        (node) =>
          node &&
          !Array.isArray(node) &&
          (Array.isArray(node.callers) || Array.isArray(node.responsibleCallers))
      );
      for (const h of callerHolders) {
        for (const c of [...(h.callers || []), ...(h.responsibleCallers || [])]) {
          if (c && c.id && c.name) callersMap.set(c.id, c);
        }
      }
    }
    return added;
  }

  async function fetchJsonSafe(url) {
    try {
      const res = await fetch(url, {
        credentials: 'include',
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) return null;
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) return null;
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  async function fetchCallLists(forceRefresh = false) {
    if (cachedCallLists && !forceRefresh) {
      return { lists: cachedCallLists, callers: cachedCallers };
    }

    const byId = new Map();
    const callersMap = new Map();
    const basePaths = discoverScmsBasePaths();
    let lastError = null;
    let anySuccess = false;

    // 1. Fast local check: already hydrated payload in current document <script> tags
    const docObjects = extractRscObjectsFromCurrentDocument();
    if (docObjects.length > 0) {
      collectCampaignsAndCallersFromObjects(
        docObjects,
        byId,
        callersMap,
        basePaths[0] || '/campaigns'
      );
    }

    // 2. Query discovered base path(s) (trying DOM-discovered route first, stopping once populated)
    for (const base of basePaths) {
      const candidateUrls = [
        `${base}?type=PROMOTIONAL`,
        `${base}?type=REGULAR`,
        base
      ];
      const settled = await Promise.allSettled(candidateUrls.map((u) => fetchRscObjects(u)));
      let foundInThisBase = 0;

      for (let i = 0; i < settled.length; i += 1) {
        const res = settled[i];
        if (res.status === 'fulfilled') {
          anySuccess = true;
          foundInThisBase += collectCampaignsAndCallersFromObjects(
            res.value,
            byId,
            callersMap,
            base
          );
        } else {
          lastError = res.reason;
        }
      }

      if (foundInThisBase > 0) {
        break;
      }
    }

    // 3. Optional REST API fallback if RSC routes yielded no lists
    if (byId.size === 0) {
      const apiCandidates = [
        '/api/campaigns?type=PROMOTIONAL',
        '/api/campaigns?type=REGULAR',
        '/api/campaigns',
        '/api/call-lists?type=PROMOTIONAL',
        '/api/call-lists?type=REGULAR',
        '/api/call-lists'
      ];
      const apiResults = await Promise.all(apiCandidates.map((u) => fetchJsonSafe(u)));
      for (const json of apiResults) {
        if (!json) continue;
        anySuccess = true;
        collectCampaignsAndCallersFromObjects([json], byId, callersMap, basePaths[0] || '/campaigns');
      }
    }

    if (byId.size === 0 && !anySuccess && lastError) {
      throw lastError;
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

  function looksLikeStudentRow(s) {
    return Boolean(
      s &&
        typeof s === 'object' &&
        !Array.isArray(s) &&
        ('callStatus' in s || 'lastCalledAt' in s) &&
        ('name' in s || 'phone' in s || 'mobile' in s || 'studentName' in s)
    );
  }

  function extractDetailAndStudentsFromObjects(objects, listId) {
    let detail = null;
    let students = [];

    for (const obj of objects || []) {
      if (!detail) {
        const detailHolders = findObjectsMatching(
          obj,
          (node) => {
            if (!node || Array.isArray(node)) return false;
            const candidate = node.detail || node.campaign || node.callList;
            return candidate && typeof candidate === 'object' && String(candidate.id ?? candidate._id) === String(listId);
          }
        );
        if (detailHolders.length > 0) {
          detail = detailHolders[0].detail || detailHolders[0].campaign || detailHolders[0].callList;
        }
      }

      const studentHolders = findObjectsMatching(
        obj,
        (node) =>
          (node && !Array.isArray(node) && (Array.isArray(node.students) || Array.isArray(node.leads))) ||
          (Array.isArray(node) && node.length > 0 && node.some(looksLikeStudentRow))
      );
      for (const holder of studentHolders) {
        const arr = Array.isArray(holder) ? holder : holder.students || holder.leads || [];
        if (arr.length >= students.length) {
          students = arr;
        }
      }
    }

    return { detail, students };
  }

  async function fetchCallListDetail(listId, forceRefresh = false) {
    if (!forceRefresh && cachedListDetails.has(listId)) {
      return cachedListDetails.get(listId);
    }

    const encodedId = encodeURIComponent(listId);
    const bases = discoveredBasePaths.length > 0 ? discoveredBasePaths : discoverScmsBasePaths();
    const candidateUrls = [];
    const addDetailUrl = (u) => {
      if (u && !candidateUrls.includes(u)) candidateUrls.push(u);
    };

    if (window.location.pathname.includes(String(listId))) {
      addDetailUrl(window.location.pathname);
    }
    if (listDetailUrlMap.has(String(listId))) {
      addDetailUrl(listDetailUrlMap.get(String(listId)));
    }
    for (const b of bases) {
      addDetailUrl(`${b}/${encodedId}`);
      addDetailUrl(`${b}/details/${encodedId}`);
    }

    let bestPayload = { detail: null, students: [] };

    // Check current document scripts if user is already viewing this detail page
    if (window.location.pathname.includes(String(listId))) {
      const docObjs = extractRscObjectsFromCurrentDocument();
      const parsed = extractDetailAndStudentsFromObjects(docObjs, listId);
      if (parsed.students.length > 0 || parsed.detail) {
        bestPayload = parsed;
      }
    }

    if (bestPayload.students.length === 0) {
      for (const url of candidateUrls) {
        try {
          const objects = await fetchRscObjects(url);
          const parsed = extractDetailAndStudentsFromObjects(objects, listId);
          if (parsed.students.length > bestPayload.students.length || (!bestPayload.detail && parsed.detail)) {
            bestPayload = {
              detail: parsed.detail || bestPayload.detail,
              students: parsed.students.length > 0 ? parsed.students : bestPayload.students
            };
          }
          if (bestPayload.students.length > 0) break;
        } catch (_) {
          // Try next candidate detail URL
        }
      }
    }

    if (bestPayload.students.length === 0) {
      for (const apiUrl of [`/api/campaigns/${encodedId}`, `/api/call-lists/${encodedId}`]) {
        const json = await fetchJsonSafe(apiUrl);
        if (!json) continue;
        const parsed = extractDetailAndStudentsFromObjects([json], listId);
        if (parsed.students.length > 0 || parsed.detail) {
          bestPayload = {
            detail: parsed.detail || bestPayload.detail,
            students: parsed.students.length > 0 ? parsed.students : bestPayload.students
          };
          break;
        }
      }
    }

    cachedListDetails.set(listId, bestPayload);
    return bestPayload;
  }

  // ---- SCMS Normalization ----

  function normalizeOutcomeKey(student) {
    const rawId =
      student?.promoOutcome ||
      student?.outcome?.id ||
      (student?.outcome?.name
        ? student.outcome.name.trim().toUpperCase().replace(/\s+/g, '_')
        : null);

    return rawId || 'NO_RESPONSE';
  }

  function resolveOutcomeMeta(key, student) {
    if (S.OUTCOME_META[key]) return S.OUTCOME_META[key];
    const fallbackName =
      student?.outcome?.name ||
      key
        .toLowerCase()
        .split('_')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    return { label: fallbackName, emoji: '⚪' };
  }

  function filterStudentsForReport(students, { dateKey, callerId, callerName, filterEnabled }) {
    return (students || []).filter((s) => {
      if (!s || !s.callStatus || s.callStatus === 'NOT_CALLED' || s.callStatus === 'NOT_YET_CALLED') {
        return false;
      }

      const calledKey = S.toLocalDateKey(s.lastCalledAt || s.calledAt);
      if (!calledKey || calledKey !== dateKey) return false;

      if (filterEnabled) {
        const sCallerId = s.callerId || s.caller?.id || s.agent?.id || null;
        const sCallerName = s.callerName || s.caller?.name || s.agent?.name || s.agentName || '';
        if (callerId && sCallerId) {
          return String(sCallerId) === String(callerId);
        }
        if (callerName && sCallerName) {
          return sCallerName.toLowerCase() === callerName.toLowerCase();
        }
      }

      return true;
    });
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

  function openScmsReportModal() {
    S.openReportModal({
      sourceKey: 'scms',
      itemNoun: 'call list',
      subtitle: 'Select the call lists you worked on, then generate & copy your formatted report.',
      campaignPlaceholder: 'e.g. FDE Batch One Calling Campaign (`fde-batch1`) & L1: B15',
      searchPlaceholder: 'Search call lists or batch...',
      checkboxLabel: 'Only my calls',
      checkboxTitle: 'Count only calls made by the caller above',
      checkboxDefaultChecked: true,
      autoDetectTitle: 'Scan active lists for calls made on the selected date',
      loadingText: 'Loading call lists...',
      loadErrorHint: 'Make sure you are signed in to SCMS.',
      getDefaultCampaignTitle: buildDefaultCampaignTitle,
      getAutoDetectCandidates: (items) => items.filter((l) => l.status === 'ACTIVE'),
      async loadInitialData() {
        const [{ lists, callers }, user] = await Promise.all([
          fetchCallLists(true),
          fetchCurrentUser(cachedCallers)
        ]);
        const resolvedUser = user.id ? user : await fetchCurrentUser(callers);
        const pathMatch = window.location.pathname.match(
          /\/([0-9a-f]{8}-[0-9a-f-]{27}|c[a-z0-9]{16,})(?:\/|$)/i
        );
        const preselectedIds =
          pathMatch && lists.some((l) => l.id === pathMatch[1]) ? [pathMatch[1]] : [];

        return {
          items: lists.map((l) => ({
            ...l,
            batchName: l.batchName || 'No Batch',
            statusLabel: l.status || 'UNKNOWN',
            isActive: l.status === 'ACTIVE'
          })),
          user: resolvedUser,
          preselectedIds
        };
      },
      async loadRememberedCampaignTitle(chosenItems) {
        try {
          if (!chrome?.storage?.local || chosenItems.length === 0) return null;
          const comboKey = chosenItems.map((l) => l.id).sort().join('|');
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
        const { students } = await fetchCallListDetail(item.id, true);
        return filterStudentsForReport(students, filterOpts).length;
      },
      async fetchItemStats(item, filterOpts) {
        const { detail, students } = await fetchCallListDetail(item.id, true);
        const matched = filterStudentsForReport(students, filterOpts);
        const records = matched.map((s) => {
          const outcomeKey = normalizeOutcomeKey(s);
          const meta = resolveOutcomeMeta(outcomeKey, s);
          return {
            callStatus: s.callStatus,
            outcomeKey,
            shortcutKey: outcomeKey,
            outcomeLabel: meta.label,
            outcomeEmoji: meta.emoji
          };
        });
        return S.aggregateCategoryCalls(
          detail?.name || item.name,
          detail?.batchName || item.batchName,
          records
        );
      },
      onAfterGenerate({ chosenItems, campaignTitle }) {
        try {
          const comboKey = chosenItems.map((l) => l.id).sort().join('|');
          if (chrome?.storage?.local && campaignTitle) {
            chrome.storage.local.get({ campaignAliases: {} }, (res) => {
              const aliases = res.campaignAliases || {};
              aliases[comboKey] = campaignTitle;
              chrome.storage.local.set({ campaignAliases: aliases });
            });
          }
        } catch (_) {
          // Ignore storage error
        }
      }
    });
  }

  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'OPEN_REPORT_MODAL') {
        openScmsReportModal();
        sendResponse({ ok: true });
      }
    });
  }

  let liveRefreshTimer = null;
  let isRefreshingLive = false;

  async function refreshScmsLiveProgress() {
    if (isRefreshingLive) return;
    isRefreshingLive = true;
    try {
      const [{ lists, callers }, user] = await Promise.all([
        fetchCallLists(false),
        fetchCurrentUser(cachedCallers)
      ]);
      const resolvedUser = user.id ? user : await fetchCurrentUser(callers);
      const activeLists = lists.filter((l) => l.status === 'ACTIVE');
      const todayKey = S.getTodayDateKey();

      let totalCalls = 0;
      let totalAnswered = 0;

      for (let i = 0; i < activeLists.length; i += 4) {
        const batch = activeLists.slice(i, i + 4);
        const results = await Promise.allSettled(
          batch.map((l) => fetchCallListDetail(l.id, true))
        );
        for (const res of results) {
          if (res.status !== 'fulfilled') continue;
          const matched = filterStudentsForReport(res.value.students, {
            dateKey: todayKey,
            callerId: resolvedUser.id,
            callerName: resolvedUser.name,
            filterEnabled: true
          });
          totalCalls += matched.length;
          for (const s of matched) {
            if (String(s.callStatus || '').toUpperCase() === 'ANSWERED') {
              totalAnswered += 1;
            }
          }
        }
      }

      await S.saveDailyProgress('scms', {
        dateKey: todayKey,
        totalCalls,
        answered: totalAnswered
      });
    } catch (_) {
      // Ignore background live refresh errors
    } finally {
      isRefreshingLive = false;
    }
  }

  function scheduleScmsLiveRefresh(delayMs = 2600) {
    if (liveRefreshTimer) clearTimeout(liveRefreshTimer);
    liveRefreshTimer = setTimeout(() => {
      refreshScmsLiveProgress();
    }, delayMs);
  }

  function ensureScmsWidgets() {
    S.ensureFab(openScmsReportModal);
    S.ensureTargetHud({
      source: 'scms',
      onRefresh: refreshScmsLiveProgress,
      onOpenModal: openScmsReportModal
    });
  }

  function init() {
    ensureScmsWidgets();
    const observer = new MutationObserver(() => {
      if (!document.getElementById(S.FAB_ID) || !document.getElementById('scms-target-hud')) {
        ensureScmsWidgets();
      }
    });
    if (document.body) {
      observer.observe(document.body, { childList: true });
    }

    document.addEventListener(
      'click',
      (e) => {
        if (
          e.target instanceof Element &&
          e.target.closest(`#${S.BACKDROP_ID}, #${S.FAB_ID}, #scms-target-hud`)
        ) {
          return;
        }
        scheduleScmsLiveRefresh(2600);
      },
      true
    );

    scheduleScmsLiveRefresh(1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
