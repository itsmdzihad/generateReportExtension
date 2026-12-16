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

  const KNOWN_TEMPLATE_BLOCKS = new Set([
    'categories',
    'outcomes',
    'if_merged',
    'if_single',
    'if_failed_wrong',
    'if_outcomes',
    'if_no_outcomes'
  ]);

  const DEFAULT_REPORT_TEMPLATE = [
    '📊 **CALLING CAMPAIGN REPORT**',
    '',
    '**Campaign:** {{campaign}}',
    '**Date:** {{date}}',
    '**Caller:** {{caller}}',
    '',
    '━━━━━━━━━━━━━━━━━━',
    '',
    '📞 **CALLING STATISTICS (BY CATEGORY)**',
    '',
    '{{#categories}}',
    '{{badge}} **{{name}}**',
    '- Total Calls: {{total_calls}} | Answered: {{answered}} ({{answered_pct}}) | Not Answered: {{not_answered}} ({{not_answered_pct}}) | Failed/Wrong: {{failed_wrong}} ({{failed_wrong_pct}})',
    '',
    '{{/categories}}',
    '📌 **OVERALL CALLING SUMMARY{{merged_tag}}**',
    '- {{total_label}}: {{total_calls}}',
    '- Call Answered: {{answered}} ({{answered_pct}})',
    '- Call Not Answered: {{not_answered}} ({{not_answered_pct}})',
    '- Failed / Wrong Number: {{failed_wrong}} ({{failed_wrong_pct}})',
    '',
    '📱 **CALL STATUS BREAKDOWN{{merged_tag}}**',
    '{{status_line_emoji}}',
    '',
    '🎯 **ENROLLMENT INTEREST STATISTICS{{merged_tag}}** *(Based on {{answered}} answered calls)*',
    '{{#if_outcomes}}',
    '{{#outcomes}}',
    '{{emoji}} {{label}}: {{count}} ({{pct}})',
    '{{/outcomes}}',
    '{{/if_outcomes}}',
    '{{#if_no_outcomes}}',
    '- No answered calls recorded.',
    '{{/if_no_outcomes}}'
  ].join('\n');

  const AI_FORMAT_PROMPT = [
    'I use the "SCMS Report Generator" Chrome extension to generate calling campaign reports.',
    'It supports custom report templates using {{placeholder}} variables and {{#block}}...{{/block}} sections, and automatically merges stats when 1 or multiple call lists/campaigns are selected.',
    '',
    'Please create a NEW custom report template for me based on my preferred style/instructions (I will describe my style below, or ask me what style I want).',
    '',
    'STRICT TEMPLATE RULES:',
    '1. Keep the exact {{placeholder}} and {{#block}}...{{/block}} names below — do not invent new placeholder names.',
    '2. Keep {{#categories}}...{{/categories}} so multi-campaign / multi-list reports still list every selected campaign.',
    '3. Return the final template inside a single plain-text/markdown code block so I can copy and paste it directly into the extension.',
    '',
    'AVAILABLE PLACEHOLDERS:',
    '- Header & Meta:',
    '  {{campaign}}        -> Campaign / batch header',
    '  {{date}}            -> Formatted date (e.g. 16 December 2026)',
    '  {{date_iso}}        -> ISO date (e.g. 2026-12-16)',
    '  {{caller}}          -> Caller name',
    '  {{merged_tag}}      -> " (MERGED)" when multiple lists are selected, otherwise empty',
    '  {{merged_label}}    -> "MERGED" when multiple lists are selected, otherwise empty',
    '  {{total_label}}     -> "Total Call Count Today" (if today) or "Total Call Count"',
    '  {{category_count}}  -> Number of selected call lists',
    '',
    '- Overall / Merged Totals (across all selected lists):',
    '  {{total_calls}}     -> Total dials',
    '  {{answered}}, {{answered_pct}}',
    '  {{not_answered}}, {{not_answered_pct}}',
    '  {{failed_wrong}}, {{failed_wrong_pct}}',
    '  {{no_answer}}, {{no_answer_pct}}',
    '  {{busy}}, {{busy_pct}}',
    '  {{switched_off}}, {{switched_off_pct}}',
    '  {{status_line}}       -> Plain status line (no emojis): Answered: X | No Answer: Y | Busy: Z | Switched Off: W (+ Failed/Wrong if > 0)',
    '  {{status_line_emoji}} -> Status line with emojis: ✅ Answered: X | 📵 No Answer: Y | 📵 Busy: Z | 📵 Switched Off: W (+ Failed/Wrong if > 0)',
    '',
    '- Direct Outcome Shortcuts (global totals, 0 / 0.00% if none):',
    '  {{interested}}, {{interested_pct}}',
    '  {{not_interested}}, {{not_interested_pct}}',
    '  {{enrolled}}, {{enrolled_pct}}',
    '  {{no_response}}, {{no_response_pct}}',
    '  {{next_batch}}, {{next_batch_pct}}',
    '  {{will_think}}, {{will_think_pct}}',
    '',
    '- Per-Campaign / Category Loop:',
    '  {{#categories}} ... {{/categories}}',
    '  Inside this loop you can use:',
    '  {{index}} (1, 2...), {{badge}} (1️⃣, 2️⃣...), {{name}} (list name), {{batch}} (batch name),',
    '  {{total_calls}}, {{answered}}, {{answered_pct}}, {{not_answered}}, {{not_answered_pct}},',
    '  {{failed_wrong}}, {{failed_wrong_pct}}, {{no_answer}}, {{busy}}, {{switched_off}},',
    '  plus nested {{#outcomes}}...{{/outcomes}} if you want outcomes per category.',
    '',
    '- Dynamic Outcomes Loop (sorted highest count first):',
    '  {{#outcomes}} ... {{/outcomes}}',
    '  Inside this loop you can use:',
    '  {{emoji}}, {{label}}, {{key}}, {{count}}, {{pct}}, {{index}}, {{badge}}',
    '',
    '- Conditional Blocks:',
    '  {{#if_merged}}...{{/if_merged}}             -> Only shown when 2+ lists are selected',
    '  {{#if_single}}...{{/if_single}}             -> Only shown when 1 list is selected',
    '  {{#if_failed_wrong}}...{{/if_failed_wrong}} -> Only shown when failed/wrong > 0',
    '  {{#if_outcomes}}...{{/if_outcomes}}         -> Only shown when at least 1 answered outcome exists',
    '  {{#if_no_outcomes}}...{{/if_no_outcomes}}   -> Only shown when 0 answered calls exist',
    '',
    'REFERENCE EXAMPLE (Current Default Template):',
    '```text',
    DEFAULT_REPORT_TEMPLATE,
    '```',
    '',
    'MY DESIRED STYLE / CHANGES:',
    '(Write your preferred format style here, e.g. concise Slack format, Bangla headers, table-like summary, etc.)'
  ].join('\n');

  function parseTemplateAst(template) {
    const tagRegex =
      /(?:^|(?<=\n))[ \t]*\{\{([#/])([a-zA-Z0-9_]+)\}\}[ \t]*(?:\r?\n|$)|\{\{([#/])([a-zA-Z0-9_]+)\}\}/g;
    const root = { type: 'root', children: [] };
    const stack = [root];
    const unknownBlocks = new Set();
    let lastIndex = 0;
    let match;

    while ((match = tagRegex.exec(template)) !== null) {
      if (match.index > lastIndex) {
        stack[stack.length - 1].children.push({
          type: 'text',
          value: template.slice(lastIndex, match.index)
        });
      }

      const kind = match[1] || match[3];
      const name = match[2] || match[4];

      if (kind === '#') {
        if (!KNOWN_TEMPLATE_BLOCKS.has(name)) {
          unknownBlocks.add(name);
        }
        const blockNode = { type: 'block', name, children: [] };
        stack[stack.length - 1].children.push(blockNode);
        stack.push(blockNode);
      } else {
        const top = stack[stack.length - 1];
        if (top.type !== 'block' || top.name !== name) {
          return {
            ast: null,
            unknownBlocks: Array.from(unknownBlocks),
            error:
              top.type === 'block'
                ? `Expected {{/${top.name}}} before {{/${name}}}.`
                : `Unexpected closing tag {{/${name}}} with no matching {{#${name}}}.`
          };
        }
        stack.pop();
      }

      lastIndex = tagRegex.lastIndex;
    }

    if (lastIndex < template.length) {
      stack[stack.length - 1].children.push({
        type: 'text',
        value: template.slice(lastIndex)
      });
    }

    if (stack.length > 1) {
      const unclosed = stack[stack.length - 1];
      return {
        ast: null,
        unknownBlocks: Array.from(unknownBlocks),
        error: `Unclosed section {{#${unclosed.name}}} (missing {{/${unclosed.name}}}).`
      };
    }

    return { ast: root, unknownBlocks: Array.from(unknownBlocks), error: null };
  }

  function validateCustomTemplate(template) {
    const raw = typeof template === 'string' ? template : '';
    if (!raw.trim()) {
      return { valid: false, error: 'Template cannot be empty.', warning: null };
    }

    const { error, unknownBlocks } = parseTemplateAst(raw);
    if (error) {
      return { valid: false, error, warning: null };
    }

    const warning =
      unknownBlocks.length > 0
        ? `Unknown section tag(s): ${unknownBlocks.map((b) => `{{#${b}}}`).join(', ')}. They will render empty.`
        : null;

    return { valid: true, error: null, warning };
  }

  function buildOutcomeShortcuts(outcomesMap, totalAnswered) {
    const keys = [
      ['INTERESTED', 'interested'],
      ['NOT_INTERESTED', 'not_interested'],
      ['ENROLLED', 'enrolled'],
      ['NO_RESPONSE', 'no_response'],
      ['NEXT_BATCH', 'next_batch'],
      ['WILL_THINK', 'will_think']
    ];
    const shortcuts = {};
    for (const [key, prop] of keys) {
      const count = outcomesMap?.get(key)?.count || 0;
      shortcuts[prop] = count;
      shortcuts[`${prop}_pct`] = pct(count, totalAnswered);
    }
    return shortcuts;
  }

  function sortOutcomesList(outcomesMap, totalAnswered) {
    return Array.from((outcomesMap || new Map()).values())
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return a.label.localeCompare(b.label);
      })
      .map((item, idx) => ({
        emoji: item.emoji,
        label: item.label,
        key: item.key,
        count: item.count,
        pct: pct(item.count, totalAnswered),
        index: idx + 1,
        badge: getNumberBadge(idx)
      }));
  }

  function buildReportTemplateContext({ campaignTitle, dateKey, callerName, categories }) {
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

    const statusParts = [
      `✅ Answered: ${merged.answered}`,
      `📵 No Answer: ${merged.noAnswer}`,
      `📵 Busy: ${merged.busy}`,
      `📵 Switched Off: ${merged.switchedOff}`
    ];
    if (merged.failedWrong > 0) {
      statusParts.push(`❌ Failed/Wrong: ${merged.failedWrong}`);
    }

    const plainStatusParts = [
      `Answered: ${merged.answered}`,
      `No Answer: ${merged.noAnswer}`,
      `Busy: ${merged.busy}`,
      `Switched Off: ${merged.switchedOff}`
    ];
    if (merged.failedWrong > 0) {
      plainStatusParts.push(`Failed/Wrong: ${merged.failedWrong}`);
    }

    const categoryContexts = categories.map((cat, idx) => ({
      index: idx + 1,
      badge: getNumberBadge(idx),
      name: cat.name,
      batch: cat.batchName || '',
      total_calls: cat.totalCalls,
      answered: cat.answered,
      answered_pct: pct(cat.answered, cat.totalCalls),
      not_answered: cat.notAnswered,
      not_answered_pct: pct(cat.notAnswered, cat.totalCalls),
      failed_wrong: cat.failedWrong,
      failed_wrong_pct: pct(cat.failedWrong, cat.totalCalls),
      no_answer: cat.noAnswer,
      no_answer_pct: pct(cat.noAnswer, cat.totalCalls),
      busy: cat.busy,
      busy_pct: pct(cat.busy, cat.totalCalls),
      switched_off: cat.switchedOff,
      switched_off_pct: pct(cat.switchedOff, cat.totalCalls),
      ...buildOutcomeShortcuts(cat.outcomes, cat.answered),
      _outcomes: sortOutcomesList(cat.outcomes, cat.answered),
      _failed_wrong_count: cat.failedWrong
    }));

    return {
      campaign: campaignTitle || 'Calling Campaign',
      date: formatDisplayDate(dateKey),
      date_iso: dateKey || '',
      caller: callerName || 'Caller',
      merged_tag: mergedSuffix,
      merged_label: isMerged ? 'MERGED' : '',
      total_label: isToday ? 'Total Call Count Today' : 'Total Call Count',
      category_count: categories.length,
      total_calls: merged.totalCalls,
      answered: merged.answered,
      answered_pct: pct(merged.answered, merged.totalCalls),
      not_answered: merged.notAnswered,
      not_answered_pct: pct(merged.notAnswered, merged.totalCalls),
      failed_wrong: merged.failedWrong,
      failed_wrong_pct: pct(merged.failedWrong, merged.totalCalls),
      no_answer: merged.noAnswer,
      no_answer_pct: pct(merged.noAnswer, merged.totalCalls),
      busy: merged.busy,
      busy_pct: pct(merged.busy, merged.totalCalls),
      switched_off: merged.switchedOff,
      switched_off_pct: pct(merged.switchedOff, merged.totalCalls),
      status_line: plainStatusParts.join(' | '),
      status_line_plain: plainStatusParts.join(' | '),
      status_line_emoji: statusParts.join(' | '),
      ...buildOutcomeShortcuts(merged.outcomes, merged.answered),
      _is_merged: isMerged,
      _failed_wrong_count: merged.failedWrong,
      _categories: categoryContexts,
      _outcomes: sortOutcomesList(merged.outcomes, merged.answered)
    };
  }

  function renderAstNodes(nodes, ctx) {
    let out = '';
    for (const node of nodes) {
      if (node.type === 'text') {
        out += node.value.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (full, key) => {
          if (key.startsWith('_')) return full;
          return Object.prototype.hasOwnProperty.call(ctx, key) ? String(ctx[key]) : full;
        });
        continue;
      }

      if (node.type === 'block') {
        if (node.name === 'categories') {
          for (const catCtx of ctx._categories || []) {
            out += renderAstNodes(node.children, { ...ctx, ...catCtx });
          }
        } else if (node.name === 'outcomes') {
          for (const outcomeCtx of ctx._outcomes || []) {
            out += renderAstNodes(node.children, { ...ctx, ...outcomeCtx });
          }
        } else if (node.name === 'if_merged') {
          if (ctx._is_merged) out += renderAstNodes(node.children, ctx);
        } else if (node.name === 'if_single') {
          if (!ctx._is_merged) out += renderAstNodes(node.children, ctx);
        } else if (node.name === 'if_failed_wrong') {
          if ((ctx._failed_wrong_count || 0) > 0) out += renderAstNodes(node.children, ctx);
        } else if (node.name === 'if_outcomes') {
          if ((ctx._outcomes || []).length > 0) out += renderAstNodes(node.children, ctx);
        } else if (node.name === 'if_no_outcomes') {
          if ((ctx._outcomes || []).length === 0) out += renderAstNodes(node.children, ctx);
        }
      }
    }
    return out;
  }

  function renderReportWithTemplate(template, payload) {
    const { ast, error } = parseTemplateAst(template);
    if (error || !ast) {
      throw new Error(error || 'Invalid custom template.');
    }
    const ctx = buildReportTemplateContext(payload);
    return renderAstNodes(ast.children, ctx).replace(/\n+$/, '');
  }

  function generateReportText({ campaignTitle, dateKey, callerName, categories, customTemplate }) {
    const templateToUse =
      typeof customTemplate === 'string' && customTemplate.trim()
        ? customTemplate
        : DEFAULT_REPORT_TEMPLATE;
    return renderReportWithTemplate(templateToUse, {
      campaignTitle,
      dateKey,
      callerName,
      categories
    });
  }

  function createSampleReportPayload() {
    const cat1Outcomes = new Map([
      ['INTERESTED', { key: 'INTERESTED', label: 'Interested', emoji: '🟢', count: 12 }],
      ['ENROLLED', { key: 'ENROLLED', label: 'Enrolled', emoji: '✅', count: 4 }],
      ['NO_RESPONSE', { key: 'NO_RESPONSE', label: 'No Response on Enrollment', emoji: '⚪', count: 3 }]
    ]);
    const cat2Outcomes = new Map([
      ['INTERESTED', { key: 'INTERESTED', label: 'Interested', emoji: '🟢', count: 24 }],
      ['NOT_INTERESTED', { key: 'NOT_INTERESTED', label: 'Not Interested', emoji: '🔴', count: 13 }],
      ['ENROLLED', { key: 'ENROLLED', label: 'Enrolled', emoji: '✅', count: 6 }],
      ['NO_RESPONSE', { key: 'NO_RESPONSE', label: 'No Response on Enrollment', emoji: '⚪', count: 7 }],
      ['NEXT_BATCH', { key: 'NEXT_BATCH', label: 'Next Batch', emoji: '⏭️', count: 6 }],
      ['WILL_THINK', { key: 'WILL_THINK', label: 'Will Think', emoji: '🟡', count: 2 }]
    ]);
    return {
      campaignTitle: '`fde-batch1` & L1: B15',
      dateKey: getTodayDateKey(),
      callerName: 'Sample Caller',
      categories: [
        {
          name: 'Registered But Non Enrolled Data 9-12',
          batchName: 'fde-batch1',
          totalCalls: 32,
          answered: 19,
          notAnswered: 13,
          failedWrong: 0,
          noAnswer: 7,
          busy: 4,
          switchedOff: 2,
          outcomes: cat1Outcomes
        },
        {
          name: 'Checkout Page Visited But Not Enrolled',
          batchName: 'L1: B15',
          totalCalls: 85,
          answered: 58,
          notAnswered: 27,
          failedWrong: 0,
          noAnswer: 13,
          busy: 8,
          switchedOff: 6,
          outcomes: cat2Outcomes
        }
      ]
    };
  }

  function loadFormatSettings() {
    return new Promise((resolve) => {
      try {
        if (!chrome?.storage?.local) {
          resolve({ customReportFormat: '', useCustomReportFormat: false });
          return;
        }
        chrome.storage.local.get(
          { customReportFormat: '', useCustomReportFormat: false },
          (res) => {
            if (chrome.runtime?.lastError) {
              resolve({ customReportFormat: '', useCustomReportFormat: false });
              return;
            }
            resolve({
              customReportFormat: typeof res.customReportFormat === 'string' ? res.customReportFormat : '',
              useCustomReportFormat: res.useCustomReportFormat === true
            });
          }
        );
      } catch (_) {
        resolve({ customReportFormat: '', useCustomReportFormat: false });
      }
    });
  }

  function saveFormatSettings(settings) {
    return new Promise((resolve) => {
      try {
        if (!chrome?.storage?.local) {
          resolve();
          return;
        }
        chrome.storage.local.set(settings, () => resolve());
      } catch (_) {
        resolve();
      }
    });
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
            <p class="scms-report-subtitle" id="scmsHeaderSubtitle">Select the call lists you worked on, then generate &amp; copy your formatted report.</p>
          </div>
          <div class="scms-header-actions">
            <button type="button" class="scms-btn-secondary scms-format-toggle-btn" id="scmsOpenFormatBtn" title="Customize or upload your own report format">
              ⚙️ Format: Default
            </button>
            <button type="button" class="scms-report-close" id="scmsReportClose" aria-label="Close">&times;</button>
          </div>
        </div>

        <div class="scms-report-body" id="scmsReportView">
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

        <div class="scms-report-body scms-format-view" id="scmsFormatView" hidden>
          <div class="scms-format-topbar">
            <span class="scms-format-mode-pill" id="scmsFormatModePill">Active: Default Format</span>
            <button type="button" class="scms-btn-secondary scms-btn-sm" id="scmsBackToReportBtn">
              &larr; Back to Report
            </button>
          </div>

          <div class="scms-step-card">
            <div class="scms-step-title">Step 1 &mdash; Copy Instructions for ChatGPT / Gemini</div>
            <p class="scms-step-desc">
              Copy this prompt and paste it into ChatGPT or Gemini along with how you want your report to look. It contains every required field and loop so single &amp; merged multi-campaign reports keep working.
            </p>
            <div class="scms-step-actions">
              <button type="button" class="scms-btn-primary scms-btn-sm" id="scmsCopyPromptBtn">
                📋 Copy AI Prompt
              </button>
              <span class="scms-copy-badge" id="scmsPromptCopyBadge"></span>
            </div>
          </div>

          <div class="scms-step-card">
            <div class="scms-step-header">
              <span class="scms-step-title">Step 2 &mdash; Paste or Upload Your Format Template</span>
              <div class="scms-format-toolbar">
                <input type="file" id="scmsFormatFileInput" accept=".txt,.md,.template,.tmpl,text/plain,text/markdown" hidden />
                <button type="button" class="scms-btn-secondary scms-btn-sm" id="scmsUploadFormatBtn">
                  Upload .txt / .md
                </button>
                <button type="button" class="scms-btn-secondary scms-btn-sm" id="scmsLoadDefaultBtn">
                  Load Default
                </button>
                <button type="button" class="scms-btn-secondary scms-btn-sm" id="scmsTestFormatBtn">
                  Test Preview
                </button>
              </div>
            </div>
            <textarea
              id="scmsCustomFormatInput"
              class="scms-template-textarea"
              rows="10"
              placeholder="Paste the template generated by ChatGPT / Gemini here (or upload a .txt / .md file)..."
            ></textarea>
            <div class="scms-validation-msg" id="scmsFormatValidation">
              Paste a template with {{placeholders}} or click "Load Default" to customize from the built-in format.
            </div>
          </div>

          <div class="scms-preview-wrap scms-sample-preview" id="scmsSamplePreviewWrap" hidden>
            <div class="scms-preview-header">
              <span>Sample Multi-Campaign Preview</span>
              <span class="scms-copy-badge is-ok">2 lists merged</span>
            </div>
            <textarea id="scmsSamplePreview" rows="9" readonly></textarea>
          </div>
        </div>

        <div class="scms-report-footer" id="scmsReportFooter">
          <div class="scms-status-text" id="scmsStatusText">Select 1 or more call lists.</div>
          <div class="scms-footer-actions">
            <button type="button" class="scms-btn-secondary" id="scmsCopyAgainBtn" hidden>Copy Again</button>
            <button type="button" class="scms-btn-primary" id="scmsGenerateBtn">Generate &amp; Copy Report</button>
          </div>
        </div>

        <div class="scms-report-footer scms-format-footer" id="scmsFormatFooter" hidden>
          <div class="scms-status-text" id="scmsFormatStatusText">Saved custom formats apply to all future reports.</div>
          <div class="scms-footer-actions">
            <button type="button" class="scms-btn-secondary" id="scmsUseDefaultBtn">Use Default Format</button>
            <button type="button" class="scms-btn-primary" id="scmsSaveFormatBtn">Save &amp; Use Custom Format</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const closeBtn = backdrop.querySelector('#scmsReportClose');
    const headerTitle = backdrop.querySelector('#scms-report-title');
    const headerSubtitle = backdrop.querySelector('#scmsHeaderSubtitle');
    const openFormatBtn = backdrop.querySelector('#scmsOpenFormatBtn');
    const reportView = backdrop.querySelector('#scmsReportView');
    const reportFooter = backdrop.querySelector('#scmsReportFooter');
    const formatView = backdrop.querySelector('#scmsFormatView');
    const formatFooter = backdrop.querySelector('#scmsFormatFooter');
    const formatModePill = backdrop.querySelector('#scmsFormatModePill');
    const backToReportBtn = backdrop.querySelector('#scmsBackToReportBtn');
    const copyPromptBtn = backdrop.querySelector('#scmsCopyPromptBtn');
    const promptCopyBadge = backdrop.querySelector('#scmsPromptCopyBadge');
    const uploadFormatBtn = backdrop.querySelector('#scmsUploadFormatBtn');
    const formatFileInput = backdrop.querySelector('#scmsFormatFileInput');
    const loadDefaultBtn = backdrop.querySelector('#scmsLoadDefaultBtn');
    const testFormatBtn = backdrop.querySelector('#scmsTestFormatBtn');
    const customFormatInput = backdrop.querySelector('#scmsCustomFormatInput');
    const formatValidation = backdrop.querySelector('#scmsFormatValidation');
    const samplePreviewWrap = backdrop.querySelector('#scmsSamplePreviewWrap');
    const samplePreviewTextarea = backdrop.querySelector('#scmsSamplePreview');
    const formatStatusText = backdrop.querySelector('#scmsFormatStatusText');
    const useDefaultBtn = backdrop.querySelector('#scmsUseDefaultBtn');
    const saveFormatBtn = backdrop.querySelector('#scmsSaveFormatBtn');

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
    let formatState = { customReportFormat: '', useCustomReportFormat: false };
    let isFormatViewOpen = false;
    let lastReportPayload = null;

    function stripOuterCodeFence(raw) {
      const trimmed = (raw || '').trim();
      const fenceMatch = trimmed.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
      return fenceMatch ? fenceMatch[1] : raw;
    }

    function refreshFormatIndicators() {
      const isCustom =
        formatState.useCustomReportFormat && Boolean(formatState.customReportFormat.trim());
      openFormatBtn.textContent = isCustom ? '⚙️ Format: Custom' : '⚙️ Format: Default';
      openFormatBtn.classList.toggle('is-custom-active', isCustom);
      formatModePill.textContent = isCustom ? 'Active: Custom Format' : 'Active: Default Format';
      formatModePill.classList.toggle('is-custom', isCustom);
    }

    function setFormatViewOpen(open) {
      isFormatViewOpen = open;
      reportView.hidden = open;
      reportFooter.hidden = open;
      formatView.hidden = !open;
      formatFooter.hidden = !open;
      openFormatBtn.hidden = open;

      if (open) {
        headerTitle.textContent = '⚙️ Custom Report Format';
        headerSubtitle.textContent =
          'Copy the AI prompt for ChatGPT/Gemini, then paste or upload your custom template.';
        if (!customFormatInput.value && formatState.customReportFormat) {
          customFormatInput.value = formatState.customReportFormat;
        }
        refreshTemplateValidation();
      } else {
        headerTitle.textContent = '📊 Calling Campaign Report';
        headerSubtitle.textContent =
          'Select the call lists you worked on, then generate & copy your formatted report.';
      }
    }

    function refreshTemplateValidation() {
      const cleaned = stripOuterCodeFence(customFormatInput.value);
      if (!cleaned.trim()) {
        formatValidation.textContent =
          'Paste a template with {{placeholders}} or click "Load Default" to customize from the built-in format.';
        formatValidation.className = 'scms-validation-msg';
        return { valid: false };
      }

      const check = validateCustomTemplate(cleaned);
      if (!check.valid) {
        formatValidation.textContent = `❌ ${check.error}`;
        formatValidation.className = 'scms-validation-msg is-err';
      } else if (check.warning) {
        formatValidation.textContent = `⚠️ ${check.warning}`;
        formatValidation.className = 'scms-validation-msg is-warn';
      } else {
        formatValidation.textContent = '✅ Template syntax looks good.';
        formatValidation.className = 'scms-validation-msg is-ok';
      }
      return check;
    }

    function rerenderLastReportIfPresent() {
      if (!lastReportPayload || previewWrap.hidden) return;
      try {
        const activeTemplate =
          formatState.useCustomReportFormat && formatState.customReportFormat.trim()
            ? formatState.customReportFormat
            : null;
        previewTextarea.value = generateReportText({
          ...lastReportPayload,
          customTemplate: activeTemplate
        });
      } catch (err) {
        statusText.textContent = `Format error: ${err.message}`;
      }
    }

    openFormatBtn.addEventListener('click', () => setFormatViewOpen(true));
    backToReportBtn.addEventListener('click', () => setFormatViewOpen(false));

    copyPromptBtn.addEventListener('click', async () => {
      const ok = await copyText(AI_FORMAT_PROMPT);
      promptCopyBadge.textContent = ok
        ? '✅ Prompt copied! Paste into ChatGPT / Gemini.'
        : '⚠️ Copy failed';
      promptCopyBadge.className = 'scms-copy-badge ' + (ok ? 'is-ok' : 'is-err');
    });

    uploadFormatBtn.addEventListener('click', () => {
      formatFileInput.value = '';
      formatFileInput.click();
    });

    formatFileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        customFormatInput.value = stripOuterCodeFence(text);
        const check = refreshTemplateValidation();
        formatStatusText.textContent = check.valid
          ? `Loaded "${file.name}". Click "Save & Use Custom Format" to apply.`
          : `Loaded "${file.name}", please fix the template error above.`;
      } catch (err) {
        formatStatusText.textContent = `Could not read file: ${err.message}`;
      }
    });

    loadDefaultBtn.addEventListener('click', () => {
      customFormatInput.value = DEFAULT_REPORT_TEMPLATE;
      refreshTemplateValidation();
      formatStatusText.textContent = 'Default template loaded for editing.';
    });

    customFormatInput.addEventListener('input', () => {
      refreshTemplateValidation();
    });

    testFormatBtn.addEventListener('click', () => {
      const cleaned = stripOuterCodeFence(customFormatInput.value);
      if (cleaned !== customFormatInput.value) {
        customFormatInput.value = cleaned;
      }
      const check = refreshTemplateValidation();
      if (!check.valid) {
        samplePreviewWrap.hidden = true;
        return;
      }
      try {
        const payload = lastReportPayload || createSampleReportPayload();
        samplePreviewTextarea.value = renderReportWithTemplate(cleaned, payload);
        samplePreviewWrap.hidden = false;
      } catch (err) {
        formatValidation.textContent = `❌ ${err.message}`;
        formatValidation.className = 'scms-validation-msg is-err';
      }
    });

    useDefaultBtn.addEventListener('click', async () => {
      formatState = { ...formatState, useCustomReportFormat: false };
      await saveFormatSettings({ useCustomReportFormat: false });
      refreshFormatIndicators();
      rerenderLastReportIfPresent();
      setFormatViewOpen(false);
      statusText.textContent = 'Switched back to Default report format.';
    });

    saveFormatBtn.addEventListener('click', async () => {
      const cleaned = stripOuterCodeFence(customFormatInput.value);
      customFormatInput.value = cleaned;
      const check = refreshTemplateValidation();
      if (!check.valid) {
        formatStatusText.textContent = 'Fix the template error before saving.';
        return;
      }

      formatState = {
        customReportFormat: cleaned,
        useCustomReportFormat: true
      };
      await saveFormatSettings(formatState);
      refreshFormatIndicators();
      rerenderLastReportIfPresent();
      setFormatViewOpen(false);
      statusText.textContent = 'Custom report format saved and activated!';
    });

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

        lastReportPayload = {
          campaignTitle: campaignInput.value.trim() || buildDefaultCampaignTitle(chosenLists),
          dateKey: dateInput.value,
          callerName: callerInput.value.trim() || currentUser.name,
          categories: detailResults
        };

        const activeTemplate =
          formatState.useCustomReportFormat && formatState.customReportFormat.trim()
            ? formatState.customReportFormat
            : null;

        const report = generateReportText({
          ...lastReportPayload,
          customTemplate: activeTemplate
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
    loadFormatSettings().then((loadedFormat) => {
      formatState = loadedFormat;
      if (loadedFormat.customReportFormat) {
        customFormatInput.value = loadedFormat.customReportFormat;
      }
      refreshFormatIndicators();
    });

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
