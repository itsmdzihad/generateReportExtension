(() => {
  'use strict';

  const FAB_ID = 'scms-report-fab';
  const BACKDROP_ID = 'scms-report-backdrop';
  const DOCK_ID = 'scms-floating-dock';
  const TARGET_HUD_ID = 'scms-target-hud';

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

  const SHORT_MONTHS = {
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    sept: 9,
    oct: 10,
    nov: 11,
    dec: 12
  };

  const KEYCAP_DIGITS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

  const OUTCOME_META = {
    INTERESTED: { label: 'Interested', emoji: '🟢' },
    NOT_INTERESTED: { label: 'Not Interested', emoji: '🔴' },
    ENROLLED: { label: 'Enrolled', emoji: '✅' },
    NO_RESPONSE: { label: 'No Response on Enrollment', emoji: '⚪' },
    NEXT_BATCH: { label: 'Next Batch', emoji: '⏭️' },
    WILL_THINK: { label: 'Will Think', emoji: '🟡' }
  };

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
    '- Daily Target Placeholders (optional):',
    '  {{call_target}}, {{call_remaining}}, {{receive_target}}, {{receive_remaining}}',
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

  // ---- Date, Phone & Formatting Helpers ----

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

  function parseFlexibleDateKey(input) {
    if (!input) return null;
    if (input instanceof Date) return toLocalDateKey(input);

    const raw = String(input).trim();
    if (!raw) return null;
    if (raw.startsWith('$D')) return toLocalDateKey(raw);

    // ISO YYYY-MM-DD (optionally with time)
    let m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
    }

    // DD.MM.YY, DD.MM.YYYY, DD/MM/YY, DD/MM/YYYY, DD-MM-YY
    m = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:\s.*)?$/);
    if (m) {
      const d = Number(m[1]);
      const mo = Number(m[2]);
      let y = Number(m[3]);
      if (y < 100) y += 2000;
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
    }

    // "16 Dec 2026" or "16 Dec 2026, 14:53"
    m = raw.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})(?:[,.\s].*)?$/);
    if (m) {
      const d = Number(m[1]);
      const mo = SHORT_MONTHS[m[2].toLowerCase().slice(0, 4)] || SHORT_MONTHS[m[2].toLowerCase().slice(0, 3)];
      const y = Number(m[3]);
      if (mo && d >= 1 && d <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
    }

    return toLocalDateKey(raw);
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

  function normalizeBdPhone(raw, allowTenDigitLocal = false) {
    if (!raw) return null;
    const text = String(raw).trim();
    const bdRegex =
      /(?<![\dA-Za-z])(?:(?:\+|00)?88[\s-]?(0?[\s-]?1[3-9](?:[\s-]?\d){8})|(0[\s-]?1[3-9](?:[\s-]?\d){8}))(?![\dA-Za-z])/;
    const match = bdRegex.exec(text);
    if (match) {
      const rawLocal = match[1] || match[2];
      let digits = (rawLocal || '').replace(/\D/g, '');
      if (digits.length === 10 && digits.startsWith('1')) {
        digits = '0' + digits;
      }
      if (/^01[3-9]\d{8}$/.test(digits)) {
        return digits;
      }
    }

    if (allowTenDigitLocal) {
      const digitsOnly = text.replace(/[\s\-()]/g, '');
      if (/^1[3-9]\d{8}$/.test(digitsOnly)) {
        return '0' + digitsOnly;
      }
    }

    return null;
  }

  async function copyText(text, restoreFocus = false) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // Fallback below
    }

    const prevActive = restoreFocus ? document.activeElement : null;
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
      if (prevActive && typeof prevActive.focus === 'function') {
        prevActive.focus();
      }
      return ok;
    } catch (_) {
      if (prevActive && typeof prevActive.focus === 'function') {
        prevActive.focus();
      }
      return false;
    }
  }

  // ---- Shared Call Aggregation ----

  function aggregateCategoryCalls(listName, batchName, callRecords) {
    const stats = {
      name: listName,
      batchName: batchName || '',
      totalCalls: callRecords.length,
      answered: 0,
      notAnswered: 0,
      failedWrong: 0,
      noAnswer: 0,
      busy: 0,
      switchedOff: 0,
      outcomes: new Map() // key -> { key, shortcutKey, label, emoji, count }
    };

    for (const rec of callRecords) {
      const status = String(rec.callStatus || '').toUpperCase();

      if (status === 'ANSWERED') {
        stats.answered += 1;
        const outcomeKey = rec.outcomeKey || 'NO_RESPONSE';
        const existing = stats.outcomes.get(outcomeKey) || {
          key: outcomeKey,
          shortcutKey: rec.shortcutKey || outcomeKey,
          label: rec.outcomeLabel || 'No Response on Enrollment',
          emoji: rec.outcomeEmoji || '⚪',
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
        stats.notAnswered += 1;
      }
    }

    return stats;
  }

  // ---- Custom Report Template Engine ----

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
    const countsByShortcut = {
      INTERESTED: 0,
      NOT_INTERESTED: 0,
      ENROLLED: 0,
      NO_RESPONSE: 0,
      NEXT_BATCH: 0,
      WILL_THINK: 0
    };

    for (const entry of (outcomesMap || new Map()).values()) {
      const sk = entry.shortcutKey || entry.key;
      if (Object.prototype.hasOwnProperty.call(countsByShortcut, sk)) {
        countsByShortcut[sk] += entry.count;
      }
    }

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
      const count = countsByShortcut[key] || 0;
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

  function buildReportTemplateContext({
    campaignTitle,
    dateKey,
    callerName,
    categories,
    callTarget = 0,
    receiveTarget = 0
  }) {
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
          shortcutKey: entry.shortcutKey || key,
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
      call_target: Number(callTarget) || 0,
      call_remaining: Math.max(0, (Number(callTarget) || 0) - merged.totalCalls),
      receive_target: Number(receiveTarget) || 0,
      receive_remaining: Math.max(0, (Number(receiveTarget) || 0) - merged.answered),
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

  function generateReportText({
    campaignTitle,
    dateKey,
    callerName,
    categories,
    customTemplate,
    callTarget = 0,
    receiveTarget = 0
  }) {
    const templateToUse =
      typeof customTemplate === 'string' && customTemplate.trim()
        ? customTemplate
        : DEFAULT_REPORT_TEMPLATE;
    return renderReportWithTemplate(templateToUse, {
      campaignTitle,
      dateKey,
      callerName,
      categories,
      callTarget,
      receiveTarget
    });
  }

  function createSampleReportPayload() {
    const cat1Outcomes = new Map([
      ['INTERESTED', { key: 'INTERESTED', shortcutKey: 'INTERESTED', label: 'Interested', emoji: '🟢', count: 12 }],
      ['ENROLLED', { key: 'ENROLLED', shortcutKey: 'ENROLLED', label: 'Enrolled', emoji: '✅', count: 4 }],
      ['NO_RESPONSE', { key: 'NO_RESPONSE', shortcutKey: 'NO_RESPONSE', label: 'No Response on Enrollment', emoji: '⚪', count: 3 }]
    ]);
    const cat2Outcomes = new Map([
      ['INTERESTED', { key: 'INTERESTED', shortcutKey: 'INTERESTED', label: 'Interested', emoji: '🟢', count: 24 }],
      ['NOT_INTERESTED', { key: 'NOT_INTERESTED', shortcutKey: 'NOT_INTERESTED', label: 'Not Interested', emoji: '🔴', count: 13 }],
      ['ENROLLED', { key: 'ENROLLED', shortcutKey: 'ENROLLED', label: 'Enrolled', emoji: '✅', count: 6 }],
      ['NO_RESPONSE', { key: 'NO_RESPONSE', shortcutKey: 'NO_RESPONSE', label: 'No Response on Enrollment', emoji: '⚪', count: 7 }],
      ['NEXT_BATCH', { key: 'NEXT_BATCH', shortcutKey: 'NEXT_BATCH', label: 'Next Batch', emoji: '⏭️', count: 6 }],
      ['WILL_THINK', { key: 'WILL_THINK', shortcutKey: 'WILL_THINK', label: 'Will Think', emoji: '🟡', count: 2 }]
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

  // ---- Daily Targets & Countdown Helpers ----

  function computeTargetCountdown(made, target) {
    const safeMade = Math.max(0, Number(made) || 0);
    const safeTarget = Math.max(0, Number(target) || 0);
    const remaining = safeTarget > 0 ? Math.max(0, safeTarget - safeMade) : 0;
    const extra = safeTarget > 0 ? Math.max(0, safeMade - safeTarget) : 0;
    const progressPct =
      safeTarget > 0 ? Math.min(100, Math.round((safeMade / safeTarget) * 100)) : 0;
    const reached = safeTarget > 0 && safeMade >= safeTarget;
    return { made: safeMade, target: safeTarget, remaining, extra, progressPct, reached };
  }

  function loadTargetSettings() {
    return new Promise((resolve) => {
      const defaults = {
        dailyCallTarget: 0,
        dailyReceiveTarget: 0,
        targetHudCollapsed: false,
        dailyProgressBySource: {},
        widgetDockPosBySource: {},
        lastProgressSource: ''
      };
      try {
        if (!chrome?.storage?.local) {
          resolve(defaults);
          return;
        }
        chrome.storage.local.get(defaults, (res) => {
          if (chrome.runtime?.lastError || !res) {
            resolve(defaults);
            return;
          }
          resolve({
            dailyCallTarget: Math.max(0, Number(res.dailyCallTarget) || 0),
            dailyReceiveTarget: Math.max(0, Number(res.dailyReceiveTarget) || 0),
            targetHudCollapsed: res.targetHudCollapsed === true,
            dailyProgressBySource:
              res.dailyProgressBySource && typeof res.dailyProgressBySource === 'object'
                ? res.dailyProgressBySource
                : {},
            widgetDockPosBySource:
              res.widgetDockPosBySource && typeof res.widgetDockPosBySource === 'object'
                ? res.widgetDockPosBySource
                : {},
            lastProgressSource: res.lastProgressSource || ''
          });
        });
      } catch (_) {
        resolve(defaults);
      }
    });
  }

  function saveTargetSettings(partial) {
    return saveFormatSettings(partial);
  }

  async function saveDailyProgress(source, { dateKey, totalCalls, answered }) {
    const todayKey = dateKey || getTodayDateKey();
    const state = await loadTargetSettings();
    const nextMap = {
      ...(state.dailyProgressBySource || {}),
      [source]: {
        dateKey: todayKey,
        totalCalls: Math.max(0, Number(totalCalls) || 0),
        answered: Math.max(0, Number(answered) || 0),
        updatedAt: Date.now()
      }
    };
    await saveTargetSettings({
      dailyProgressBySource: nextMap,
      lastProgressSource: source
    });
    return nextMap[source];
  }

  function getProgressForSource(state, source) {
    const todayKey = getTodayDateKey();
    const entry = state?.dailyProgressBySource?.[source];
    if (entry && entry.dateKey === todayKey) {
      return {
        totalCalls: Math.max(0, Number(entry.totalCalls) || 0),
        answered: Math.max(0, Number(entry.answered) || 0)
      };
    }
    return { totalCalls: 0, answered: 0 };
  }

  function formatCountdownShort(stat) {
    if (stat.target <= 0) return 'No target';
    if (stat.reached) {
      return stat.extra > 0 ? `Done (+${stat.extra})` : 'Done!';
    }
    return `${stat.remaining} left`;
  }

  // ---- Shared Modal, Target HUD & FAB Helpers ----

  function formatReceiveRateSuffix(answered, totalCalls) {
    if (!totalCalls || totalCalls <= 0) return '';
    return ` (${pct(answered, totalCalls)})`;
  }

  let activeHudConfig = null;
  let activeDockSource = '';
  let hudStorageBound = false;
  let dockResizeBound = false;
  let suppressNextFabClick = false;

  function applyDockPosition(dock, rightPx, bottomPx) {
    if (!dock) return;
    const rect = typeof dock.getBoundingClientRect === 'function' ? dock.getBoundingClientRect() : null;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const width = rect && rect.width ? rect.width : 244;
    const height = rect && rect.height ? rect.height : 120;
    const maxRight = Math.max(8, vw - width - 8);
    const maxBottom = Math.max(8, vh - height - 8);
    const clampedRight = Math.round(Math.max(8, Math.min(maxRight, rightPx)));
    const clampedBottom = Math.round(Math.max(8, Math.min(maxBottom, bottomPx)));
    if (dock.style?.setProperty) {
      dock.style.setProperty('right', `${clampedRight}px`, 'important');
      dock.style.setProperty('bottom', `${clampedBottom}px`, 'important');
    } else {
      dock.style.right = `${clampedRight}px`;
      dock.style.bottom = `${clampedBottom}px`;
    }
  }

  function clearDockCustomPosition(dock) {
    if (!dock || !dock.style) return;
    if (dock.style.removeProperty) {
      dock.style.removeProperty('right');
      dock.style.removeProperty('bottom');
    } else {
      dock.style.right = '';
      dock.style.bottom = '';
    }
  }

  async function saveDockPosition(source, pos) {
    if (!source) return;
    const state = await loadTargetSettings();
    const nextMap = { ...(state.widgetDockPosBySource || {}) };
    if (pos && Number.isFinite(pos.right) && Number.isFinite(pos.bottom)) {
      nextMap[source] = { right: Math.round(pos.right), bottom: Math.round(pos.bottom) };
    } else {
      delete nextMap[source];
    }
    await saveTargetSettings({ widgetDockPosBySource: nextMap });
  }

  async function hydrateDockPosition(dock) {
    if (!dock) return;
    const src = activeDockSource || activeHudConfig?.source;
    if (!src) return;
    const state = await loadTargetSettings();
    const saved = state.widgetDockPosBySource?.[src];
    if (saved && Number.isFinite(saved.right) && Number.isFinite(saved.bottom)) {
      applyDockPosition(dock, saved.right, saved.bottom);
    } else {
      clearDockCustomPosition(dock);
    }
  }

  function ensureFloatingDock(dockClass = '', source = '') {
    if (source) activeDockSource = source;
    if (!document.body) return null;

    let dock = document.getElementById(DOCK_ID);
    if (!dock) {
      dock = document.createElement('div');
      dock.id = DOCK_ID;
      dock.className = 'scms-floating-dock' + (dockClass ? ` ${dockClass}` : '');
      document.body.appendChild(dock);
      hydrateDockPosition(dock);
    } else if (dockClass && !dock.classList.contains(dockClass)) {
      dock.classList.add(dockClass);
    }

    if (!dockResizeBound && window?.addEventListener) {
      dockResizeBound = true;
      window.addEventListener('resize', () => {
        const d = document.getElementById(DOCK_ID);
        if (d && d.style?.right) {
          applyDockPosition(d, parseFloat(d.style.right) || 20, parseFloat(d.style.bottom) || 20);
        }
      });
    }

    return dock;
  }

  function attachDockDragHandle(handleEl, dock, isFabHandle = false) {
    if (!handleEl || !dock || handleEl.dataset?.dragBound === '1') return;
    if (handleEl.dataset) handleEl.dataset.dragBound = '1';

    handleEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (
        !isFabHandle &&
        e.target instanceof Element &&
        e.target.closest('.scms-hud-icon-btn')
      ) {
        return;
      }

      const rect = typeof dock.getBoundingClientRect === 'function' ? dock.getBoundingClientRect() : null;
      if (!rect || !rect.width) return;

      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const startX = e.clientX;
      const startY = e.clientY;
      const startRight = Math.max(8, vw - rect.right);
      const startBottom = Math.max(8, vh - rect.bottom);
      let moved = false;

      const onMove = (mv) => {
        const dx = mv.clientX - startX;
        const dy = mv.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 6) return;
        if (!moved) {
          moved = true;
          dock.classList.add('is-dragging');
        }
        if (mv.preventDefault) mv.preventDefault();
        applyDockPosition(dock, startRight - dx, startBottom - dy);
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onUp, true);
        dock.classList.remove('is-dragging');
        if (!moved) return;

        if (isFabHandle) {
          suppressNextFabClick = true;
          setTimeout(() => {
            suppressNextFabClick = false;
          }, 80);
        }

        const finalRect = typeof dock.getBoundingClientRect === 'function' ? dock.getBoundingClientRect() : null;
        if (finalRect) {
          const curVw = window.innerWidth || 1280;
          const curVh = window.innerHeight || 800;
          const src = activeDockSource || activeHudConfig?.source;
          if (src) {
            saveDockPosition(src, {
              right: Math.max(8, curVw - finalRect.right),
              bottom: Math.max(8, curVh - finalRect.bottom)
            });
          }
        }
      };

      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    });
  }

  function renderTargetHudState(hud, state, source) {
    if (!hud) return;
    const progress = getProgressForSource(state, source);
    const callStat = computeTargetCountdown(progress.totalCalls, state.dailyCallTarget);
    const recvStat = computeTargetCountdown(progress.answered, state.dailyReceiveTarget);
    const rateSuffix = formatReceiveRateSuffix(recvStat.made, callStat.made);

    hud.classList.toggle('is-collapsed', state.targetHudCollapsed === true);

    const titleEl = hud.querySelector('.scms-hud-title');
    const collapseBtn = hud.querySelector('[data-action="collapse"]');
    if (state.targetHudCollapsed) {
      const cPart = callStat.target > 0 ? `${callStat.made}/${callStat.target}` : `${callStat.made}`;
      const rPart = recvStat.target > 0 ? `${recvStat.made}/${recvStat.target}` : `${recvStat.made}`;
      titleEl.textContent = `🎯 ${cPart} · ✅ ${rPart}${rateSuffix}`;
      collapseBtn.textContent = '+';
      collapseBtn.title = 'Expand target countdown';
    } else {
      titleEl.textContent = '🎯 Daily Target';
      collapseBtn.textContent = '−';
      collapseBtn.title = 'Minimize';
    }

    const callLabel = hud.querySelector('[data-role="call-label"]');
    const callRem = hud.querySelector('[data-role="call-rem"]');
    const callFill = hud.querySelector('[data-role="call-fill"]');
    callLabel.textContent =
      callStat.target > 0 ? `📞 Calls: ${callStat.made}/${callStat.target}` : `📞 Calls: ${callStat.made}`;
    callRem.textContent = callStat.target > 0 ? formatCountdownShort(callStat) : 'Set target';
    callRem.classList.toggle('is-done', callStat.reached);
    callFill.style.width = `${callStat.progressPct}%`;
    callFill.classList.toggle('is-done', callStat.reached);

    const recvLabel = hud.querySelector('[data-role="recv-label"]');
    const recvRem = hud.querySelector('[data-role="recv-rem"]');
    const recvFill = hud.querySelector('[data-role="recv-fill"]');
    recvLabel.textContent =
      recvStat.target > 0
        ? `✅ Recv: ${recvStat.made}/${recvStat.target}${rateSuffix}`
        : `✅ Recv: ${recvStat.made}${rateSuffix}`;
    recvRem.textContent = recvStat.target > 0 ? formatCountdownShort(recvStat) : 'Set target';
    recvRem.classList.toggle('is-done', recvStat.reached);
    recvFill.style.width = `${recvStat.progressPct}%`;
    recvFill.classList.toggle('is-done', recvStat.reached);
  }

  async function refreshTargetHudUi() {
    const hud = document.getElementById(TARGET_HUD_ID);
    if (!hud || !activeHudConfig) return;
    const state = await loadTargetSettings();
    renderTargetHudState(hud, state, activeHudConfig.source);
  }

  function ensureTargetHud(config) {
    activeHudConfig = config;
    if (!document.body) return;

    const isSheets = config.source === 'sheets' || String(config.extraClass || '').includes('sheets');
    const dock = ensureFloatingDock(isSheets ? 'scms-dock-sheets' : '', config.source || '');
    if (!dock) return;

    let hud = document.getElementById(TARGET_HUD_ID);
    if (!hud) {
      hud = document.createElement('div');
      hud.id = TARGET_HUD_ID;
      hud.className = 'scms-target-hud' + (config.extraClass ? ` ${config.extraClass}` : '');
      hud.innerHTML = `
        <div class="scms-hud-header" title="Drag to move • Double-click to reset position">
          <span class="scms-hud-title">🎯 Daily Target</span>
          <div class="scms-hud-actions">
            <button type="button" class="scms-hud-icon-btn" data-action="refresh" title="Refresh live count">↻</button>
            <button type="button" class="scms-hud-icon-btn" data-action="edit" title="Edit targets &amp; generate report">✎</button>
            <button type="button" class="scms-hud-icon-btn" data-action="collapse" title="Minimize">−</button>
          </div>
        </div>
        <div class="scms-hud-rows">
          <div class="scms-hud-metric">
            <div class="scms-hud-metric-top">
              <span class="scms-hud-metric-label" data-role="call-label">📞 Calls: 0</span>
              <span class="scms-hud-metric-rem" data-role="call-rem">Set target</span>
            </div>
            <div class="scms-progress-track"><div class="scms-progress-fill" data-role="call-fill"></div></div>
          </div>
          <div class="scms-hud-metric">
            <div class="scms-hud-metric-top">
              <span class="scms-hud-metric-label" data-role="recv-label">✅ Recv: 0</span>
              <span class="scms-hud-metric-rem" data-role="recv-rem">Set target</span>
            </div>
            <div class="scms-progress-track"><div class="scms-progress-fill is-receive" data-role="recv-fill"></div></div>
          </div>
        </div>
      `;

      const headerEl = hud.querySelector('.scms-hud-header');
      const refreshBtn = hud.querySelector('[data-action="refresh"]');
      const editBtn = hud.querySelector('[data-action="edit"]');
      const collapseBtn = hud.querySelector('[data-action="collapse"]');

      attachDockDragHandle(headerEl, dock, false);
      headerEl.addEventListener('dblclick', (e) => {
        if (e.target instanceof Element && e.target.closest('.scms-hud-icon-btn')) return;
        clearDockCustomPosition(dock);
        const src = activeDockSource || activeHudConfig?.source;
        if (src) saveDockPosition(src, null);
      });

      refreshBtn.addEventListener('click', async () => {
        if (!activeHudConfig?.onRefresh) return;
        refreshBtn.classList.add('is-spinning');
        refreshBtn.disabled = true;
        try {
          await activeHudConfig.onRefresh();
        } finally {
          refreshBtn.classList.remove('is-spinning');
          refreshBtn.disabled = false;
        }
      });

      editBtn.addEventListener('click', () => {
        if (activeHudConfig?.onOpenModal) {
          activeHudConfig.onOpenModal();
        }
      });

      collapseBtn.addEventListener('click', async () => {
        const state = await loadTargetSettings();
        const nextCollapsed = !state.targetHudCollapsed;
        await saveTargetSettings({ targetHudCollapsed: nextCollapsed });
        renderTargetHudState(hud, { ...state, targetHudCollapsed: nextCollapsed }, activeHudConfig.source);
      });

      if (dock.firstChild) {
        dock.insertBefore(hud, dock.firstChild);
      } else {
        dock.appendChild(hud);
      }
      refreshTargetHudUi();
    }

    if (!hudStorageBound && chrome?.storage?.onChanged) {
      hudStorageBound = true;
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        if (
          changes.dailyCallTarget ||
          changes.dailyReceiveTarget ||
          changes.dailyProgressBySource ||
          changes.targetHudCollapsed
        ) {
          refreshTargetHudUi();
        }
        if (changes.widgetDockPosBySource) {
          hydrateDockPosition(document.getElementById(DOCK_ID));
        }
      });
    }
  }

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

  function ensureFab(onClick, extraClass = '') {
    if (!document.body || document.getElementById(FAB_ID)) return;

    const isSheets = String(extraClass || '').includes('sheets');
    const dock = ensureFloatingDock(isSheets ? 'scms-dock-sheets' : '', isSheets ? 'sheets' : 'scms');
    if (!dock) return;

    const btn = document.createElement('button');
    btn.id = FAB_ID;
    btn.type = 'button';
    btn.className = 'scms-report-fab' + (extraClass ? ` ${extraClass}` : '');
    btn.title = 'Click to generate report • Drag to move button & target HUD';
    btn.innerHTML = `${createSvgIcon()}<span>Generate Report</span>`;
    attachDockDragHandle(btn, dock, true);
    btn.addEventListener('click', (e) => {
      if (suppressNextFabClick) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (typeof onClick === 'function') onClick(e);
    });
    dock.appendChild(btn);
  }

  function closeReportModal() {
    const backdrop = document.getElementById(BACKDROP_ID);
    if (backdrop) backdrop.remove();
  }

  async function openReportModal(adapter) {
    if (document.getElementById(BACKDROP_ID)) return;

    const backdrop = document.createElement('div');
    backdrop.id = BACKDROP_ID;
    backdrop.className = 'scms-report-backdrop';

    const todayKey = getTodayDateKey();
    const defaultSubtitle =
      adapter.subtitle || 'Select the call lists you worked on, then generate & copy your formatted report.';
    const hasPreferredTab = Boolean(adapter.preferredTab);

    backdrop.innerHTML = `
      <div class="scms-report-modal" role="dialog" aria-modal="true" aria-labelledby="scms-report-title">
        <div class="scms-report-header">
          <div>
            <h2 id="scms-report-title">📊 Calling Campaign Report</h2>
            <p class="scms-report-subtitle" id="scmsHeaderSubtitle">${defaultSubtitle}</p>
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

          <div class="${hasPreferredTab ? 'scms-report-grid' : ''}">
            <label class="scms-field">
              <span>Campaign Header (editable)</span>
              <input type="text" id="scmsReportCampaign" placeholder="${adapter.campaignPlaceholder || 'e.g. FDE Batch One Calling Campaign'}" />
            </label>
            ${
              hasPreferredTab
                ? `<label class="scms-field">
                    <span>My Sheet / Tab Name (optional auto-select)</span>
                    <div class="scms-inline-input-row">
                      <input type="text" id="scmsPreferredTab" placeholder="e.g. Zihad Vai" />
                      <button type="button" class="scms-btn-secondary scms-btn-sm" id="scmsSelectMyTabBtn" title="Select tabs matching this name">Find</button>
                    </div>
                  </label>`
                : ''
            }
          </div>

          <div class="scms-target-card">
            <div class="scms-target-card-top">
              <span class="scms-target-card-title">🎯 Daily Target &amp; Countdown</span>
            </div>
            <div class="scms-report-grid">
              <label class="scms-field">
                <span>Daily Call Target</span>
                <input type="number" min="0" id="scmsCallTargetInput" placeholder="e.g. 120" />
              </label>
              <label class="scms-field">
                <span>Daily Receive Target</span>
                <input type="number" min="0" id="scmsReceiveTargetInput" placeholder="e.g. 70" />
              </label>
            </div>
            <div class="scms-target-meters">
              <div class="scms-target-meter-box">
                <div class="scms-hud-metric-top">
                  <span class="scms-hud-metric-label" id="scmsModalCallLabel">📞 Calls: 0</span>
                  <span class="scms-hud-metric-rem" id="scmsModalCallRem">No target</span>
                </div>
                <div class="scms-progress-track"><div class="scms-progress-fill" id="scmsModalCallFill"></div></div>
              </div>
              <div class="scms-target-meter-box">
                <div class="scms-hud-metric-top">
                  <span class="scms-hud-metric-label" id="scmsModalRecvLabel">✅ Recv: 0</span>
                  <span class="scms-hud-metric-rem" id="scmsModalRecvRem">No target</span>
                </div>
                <div class="scms-progress-track"><div class="scms-progress-fill is-receive" id="scmsModalRecvFill"></div></div>
              </div>
            </div>
          </div>

          <div class="scms-list-toolbar">
            <input type="text" id="scmsListSearch" class="scms-search-input" placeholder="${adapter.searchPlaceholder || 'Search call lists...'}" />
            <label class="scms-checkbox-inline" title="${adapter.checkboxTitle || ''}">
              <input type="checkbox" id="scmsFilterOption" ${adapter.checkboxDefaultChecked !== false ? 'checked' : ''} />
              <span>${adapter.checkboxLabel || 'Filter'}</span>
            </label>
            <button type="button" class="scms-btn-secondary" id="scmsAutoDetectBtn" title="${adapter.autoDetectTitle || 'Scan lists for calls made on the selected date'}">
              Auto-detect called
            </button>
          </div>

          <div class="scms-list-container" id="scmsListContainer">
            <div class="scms-list-empty">${adapter.loadingText || 'Loading...'}</div>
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
          <div class="scms-status-text" id="scmsStatusText">Select 1 or more items.</div>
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
    const preferredTabInput = backdrop.querySelector('#scmsPreferredTab');
    const selectMyTabBtn = backdrop.querySelector('#scmsSelectMyTabBtn');
    const searchInput = backdrop.querySelector('#scmsListSearch');
    const callTargetInput = backdrop.querySelector('#scmsCallTargetInput');
    const receiveTargetInput = backdrop.querySelector('#scmsReceiveTargetInput');
    const modalCallLabel = backdrop.querySelector('#scmsModalCallLabel');
    const modalCallRem = backdrop.querySelector('#scmsModalCallRem');
    const modalCallFill = backdrop.querySelector('#scmsModalCallFill');
    const modalRecvLabel = backdrop.querySelector('#scmsModalRecvLabel');
    const modalRecvRem = backdrop.querySelector('#scmsModalRecvRem');
    const modalRecvFill = backdrop.querySelector('#scmsModalRecvFill');
    const filterOptionInput = backdrop.querySelector('#scmsFilterOption');
    const autoDetectBtn = backdrop.querySelector('#scmsAutoDetectBtn');
    const listContainer = backdrop.querySelector('#scmsListContainer');
    const previewWrap = backdrop.querySelector('#scmsPreviewWrap');
    const previewTextarea = backdrop.querySelector('#scmsReportPreview');
    const copyBadge = backdrop.querySelector('#scmsCopyBadge');
    const statusText = backdrop.querySelector('#scmsStatusText');
    const copyAgainBtn = backdrop.querySelector('#scmsCopyAgainBtn');
    const generateBtn = backdrop.querySelector('#scmsGenerateBtn');

    let allItems = [];
    let currentUser = { id: null, name: '' };
    const selectedIds = new Set();
    const detectedCounts = new Map();
    let campaignManuallyEdited = false;
    let formatState = { customReportFormat: '', useCustomReportFormat: false };
    let targetState = { dailyCallTarget: 0, dailyReceiveTarget: 0, dailyProgressBySource: {} };
    let modalProgress = { totalCalls: 0, answered: 0 };
    let lastReportPayload = null;

    function refreshModalTargetMeters() {
      const callTarget = Math.max(0, Number(callTargetInput.value) || 0);
      const recvTarget = Math.max(0, Number(receiveTargetInput.value) || 0);
      const callStat = computeTargetCountdown(modalProgress.totalCalls, callTarget);
      const recvStat = computeTargetCountdown(modalProgress.answered, recvTarget);
      const rateSuffix = formatReceiveRateSuffix(recvStat.made, callStat.made);

      modalCallLabel.textContent =
        callTarget > 0 ? `📞 Calls: ${callStat.made}/${callTarget}` : `📞 Calls: ${callStat.made}`;
      modalCallRem.textContent = formatCountdownShort(callStat);
      modalCallRem.classList.toggle('is-done', callStat.reached);
      modalCallFill.style.width = `${callStat.progressPct}%`;
      modalCallFill.classList.toggle('is-done', callStat.reached);

      modalRecvLabel.textContent =
        recvTarget > 0
          ? `✅ Recv: ${recvStat.made}/${recvTarget}${rateSuffix}`
          : `✅ Recv: ${recvStat.made}${rateSuffix}`;
      modalRecvRem.textContent = formatCountdownShort(recvStat);
      modalRecvRem.classList.toggle('is-done', recvStat.reached);
      modalRecvFill.style.width = `${recvStat.progressPct}%`;
      modalRecvFill.classList.toggle('is-done', recvStat.reached);
    }

    const onTargetInputChange = () => {
      const dailyCallTarget = Math.max(0, Number(callTargetInput.value) || 0);
      const dailyReceiveTarget = Math.max(0, Number(receiveTargetInput.value) || 0);
      targetState.dailyCallTarget = dailyCallTarget;
      targetState.dailyReceiveTarget = dailyReceiveTarget;
      refreshModalTargetMeters();
      saveTargetSettings({ dailyCallTarget, dailyReceiveTarget });
    };

    callTargetInput.addEventListener('input', onTargetInputChange);
    receiveTargetInput.addEventListener('input', onTargetInputChange);

    const onEsc = (e) => {
      if (e.key === 'Escape') cleanup();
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
        headerSubtitle.textContent = defaultSubtitle;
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

    customFormatInput.addEventListener('input', refreshTemplateValidation);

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

    function syncCampaignTitle() {
      if (campaignManuallyEdited && campaignInput.value.trim()) return;
      const chosen = allItems.filter((l) => selectedIds.has(l.id));
      campaignInput.value = adapter.getDefaultCampaignTitle(chosen);
    }

    function updateSelectionSummary() {
      const count = selectedIds.size;
      const noun = adapter.itemNoun || 'call list';
      statusText.textContent =
        count === 0
          ? `Select 1 or more ${noun}s.`
          : `${count} ${noun}${count > 1 ? 's' : ''} selected.`;
      generateBtn.disabled = count === 0;
    }

    function renderItems() {
      const query = searchInput.value.trim().toLowerCase();
      const filtered = allItems.filter((item) => {
        if (!query) return true;
        return (
          (item.name || '').toLowerCase().includes(query) ||
          (item.batchName || '').toLowerCase().includes(query)
        );
      });

      if (filtered.length === 0) {
        listContainer.innerHTML = `<div class="scms-list-empty">No matching ${adapter.itemNoun || 'call list'}s found.</div>`;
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

        if (item.batchName) {
          const batchSpan = document.createElement('span');
          batchSpan.className = 'scms-tag';
          batchSpan.textContent = item.batchName;
          metaRow.appendChild(batchSpan);
        }

        if (item.statusLabel || item.status) {
          const statusSpan = document.createElement('span');
          const isActive = item.isActive !== undefined ? item.isActive : item.status === 'ACTIVE';
          statusSpan.className =
            'scms-tag ' + (isActive ? 'scms-tag-active' : 'scms-tag-muted');
          statusSpan.textContent = item.statusLabel || item.status;
          metaRow.appendChild(statusSpan);
        }

        if (detectedCounts.has(item.id)) {
          const hitCount = detectedCounts.get(item.id);
          const countSpan = document.createElement('span');
          countSpan.className =
            'scms-tag ' + (hitCount > 0 ? 'scms-tag-hits' : 'scms-tag-muted');
          countSpan.textContent = `${hitCount} calls`;
          metaRow.appendChild(countSpan);
        }

        info.appendChild(titleRow);
        if (metaRow.childNodes.length > 0) info.appendChild(metaRow);
        row.appendChild(checkbox);
        row.appendChild(info);
        listContainer.appendChild(row);
      }
    }

    function applyPreferredTabMatch(queryText, replaceSelection = false) {
      const q = (queryText || '').trim().toLowerCase();
      if (!q) return 0;

      const exact = allItems.filter((item) => (item.name || '').trim().toLowerCase() === q);
      const matches =
        exact.length > 0
          ? exact
          : allItems.filter((item) => (item.name || '').toLowerCase().includes(q));

      if (matches.length === 0) return 0;
      if (replaceSelection) selectedIds.clear();
      for (const m of matches) selectedIds.add(m.id);
      renderItems();
      syncCampaignTitle();
      updateSelectionSummary();
      return matches.length;
    }

    if (preferredTabInput && selectMyTabBtn) {
      const triggerTabFind = async () => {
        const val = preferredTabInput.value.trim();
        if (adapter.savePreferredTab) {
          await adapter.savePreferredTab(val);
        }
        const matchedCount = applyPreferredTabMatch(val, true);
        if (matchedCount > 0) {
          statusText.textContent = `Matched ${matchedCount} tab${matchedCount > 1 ? 's' : ''} for "${val}".`;
          if (!callerInput.value.trim()) {
            callerInput.value = val;
          }
        } else if (val) {
          statusText.textContent = `No tab matching "${val}" found.`;
        }
      };

      selectMyTabBtn.addEventListener('click', triggerTabFind);
      preferredTabInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          triggerTabFind();
        }
      });
    }

    searchInput.addEventListener('input', renderItems);

    dateInput.addEventListener('change', () => {
      detectedCounts.clear();
      renderItems();
    });

    filterOptionInput.addEventListener('change', () => {
      detectedCounts.clear();
      renderItems();
    });

    autoDetectBtn.addEventListener('click', async () => {
      const candidates = adapter.getAutoDetectCandidates
        ? adapter.getAutoDetectCandidates(allItems)
        : allItems;
      if (candidates.length === 0) return;

      autoDetectBtn.disabled = true;
      autoDetectBtn.textContent = 'Scanning...';
      statusText.textContent = `Scanning ${candidates.length} ${adapter.itemNoun || 'list'}s...`;

      const filterOpts = {
        dateKey: dateInput.value,
        callerId: currentUser.id,
        callerName: callerInput.value.trim(),
        filterEnabled: filterOptionInput.checked
      };

      try {
        for (let i = 0; i < candidates.length; i += 4) {
          const batch = candidates.slice(i, i + 4);
          const results = await Promise.allSettled(
            batch.map((item) => adapter.scanItemCount(item, filterOpts))
          );

          batch.forEach((item, idx) => {
            const res = results[idx];
            if (res.status === 'fulfilled') {
              const count = Number(res.value) || 0;
              detectedCounts.set(item.id, count);
              if (count > 0) {
                selectedIds.add(item.id);
              }
            }
          });

          renderItems();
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
      const chosenItems = allItems.filter((l) => selectedIds.has(l.id));
      if (chosenItems.length === 0) return;

      generateBtn.disabled = true;
      generateBtn.textContent = 'Generating...';
      statusText.textContent = 'Fetching call records...';
      copyBadge.textContent = '';

      const filterOpts = {
        dateKey: dateInput.value,
        callerId: currentUser.id,
        callerName: callerInput.value.trim(),
        filterEnabled: filterOptionInput.checked
      };

      try {
        const detailResults = await Promise.all(
          chosenItems.map(async (item) => {
            const stats = await adapter.fetchItemStats(item, filterOpts);
            detectedCounts.set(item.id, stats.totalCalls);
            return stats;
          })
        );

        renderItems();

        lastReportPayload = {
          campaignTitle:
            campaignInput.value.trim() || adapter.getDefaultCampaignTitle(chosenItems),
          dateKey: dateInput.value,
          callerName: callerInput.value.trim() || currentUser.name,
          categories: detailResults,
          callTarget: Math.max(0, Number(callTargetInput.value) || 0),
          receiveTarget: Math.max(0, Number(receiveTargetInput.value) || 0)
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

        const totalCalls = detailResults.reduce((sum, c) => sum + c.totalCalls, 0);
        const totalAnswered = detailResults.reduce((sum, c) => sum + c.answered, 0);
        modalProgress = { totalCalls, answered: totalAnswered };
        refreshModalTargetMeters();

        if (adapter.sourceKey && (dateInput.value === getTodayDateKey() || adapter.alwaysSyncProgress)) {
          await saveDailyProgress(adapter.sourceKey, {
            dateKey: getTodayDateKey(),
            totalCalls,
            answered: totalAnswered
          });
        }

        if (adapter.onAfterGenerate) {
          adapter.onAfterGenerate({
            chosenItems,
            campaignTitle: campaignInput.value.trim(),
            callerName: callerInput.value.trim(),
            preferredTab: preferredTabInput ? preferredTabInput.value.trim() : ''
          });
        }

        const copied = await copyText(report);
        copyAgainBtn.hidden = false;
        copyBadge.textContent = copied ? '✅ Copied to clipboard!' : '⚠️ Click Copy Again';
        copyBadge.className = 'scms-copy-badge ' + (copied ? 'is-ok' : 'is-err');

        if (totalCalls > 0) {
          statusText.textContent = `Done! ${totalCalls} calls summarized and copied.`;
        } else if (adapter.getZeroCallsHint) {
          statusText.textContent = adapter.getZeroCallsHint(detailResults, filterOpts);
        } else {
          statusText.textContent = `Report generated (0 calls found for ${formatDisplayDate(dateInput.value)}).`;
        }
      } catch (err) {
        statusText.textContent = `Error: ${err.message}`;
      } finally {
        generateBtn.disabled = selectedIds.size === 0;
        generateBtn.textContent = 'Generate & Copy Report';
      }
    });

    // Load format settings, target settings and initial items
    loadFormatSettings().then((loadedFormat) => {
      formatState = loadedFormat;
      if (loadedFormat.customReportFormat) {
        customFormatInput.value = loadedFormat.customReportFormat;
      }
      refreshFormatIndicators();
    });

    loadTargetSettings().then((loadedTargets) => {
      targetState = loadedTargets;
      if (loadedTargets.dailyCallTarget > 0) {
        callTargetInput.value = String(loadedTargets.dailyCallTarget);
      }
      if (loadedTargets.dailyReceiveTarget > 0) {
        receiveTargetInput.value = String(loadedTargets.dailyReceiveTarget);
      }
      if (adapter.sourceKey) {
        modalProgress = getProgressForSource(loadedTargets, adapter.sourceKey);
      }
      refreshModalTargetMeters();
    });

    try {
      const initData = await adapter.loadInitialData();
      allItems = initData.items || [];
      currentUser = initData.user || { id: null, name: '' };

      callerInput.value = currentUser.name || '';
      for (const id of initData.preselectedIds || []) {
        selectedIds.add(id);
      }

      if (preferredTabInput && initData.preferredTab) {
        preferredTabInput.value = initData.preferredTab;
        if (selectedIds.size === 0) {
          applyPreferredTabMatch(initData.preferredTab, false);
        }
      }

      if (initData.savedCampaignTitle && !campaignManuallyEdited) {
        campaignInput.value = initData.savedCampaignTitle;
      }

      renderItems();
      syncCampaignTitle();
      updateSelectionSummary();

      // Load remembered campaign title for pre-selected combo
      if (adapter.loadRememberedCampaignTitle && selectedIds.size > 0) {
        const chosen = allItems.filter((l) => selectedIds.has(l.id));
        const remembered = await adapter.loadRememberedCampaignTitle(chosen);
        if (remembered && !campaignManuallyEdited) {
          campaignInput.value = remembered;
        }
      }
    } catch (err) {
      listContainer.innerHTML = `<div class="scms-list-empty">${err.message}</div>`;
      statusText.textContent = adapter.loadErrorHint || 'Failed to load data.';
      generateBtn.disabled = true;
    }
  }

  window.SCMSReportShared = {
    FAB_ID,
    DOCK_ID,
    BACKDROP_ID,
    OUTCOME_META,
    toLocalDateKey,
    parseFlexibleDateKey,
    getTodayDateKey,
    formatDisplayDate,
    pct,
    getNumberBadge,
    normalizeBdPhone,
    copyText,
    aggregateCategoryCalls,
    DEFAULT_REPORT_TEMPLATE,
    AI_FORMAT_PROMPT,
    validateCustomTemplate,
    renderReportWithTemplate,
    generateReportText,
    createSampleReportPayload,
    loadFormatSettings,
    saveFormatSettings,
    computeTargetCountdown,
    loadTargetSettings,
    saveTargetSettings,
    saveDailyProgress,
    getProgressForSource,
    ensureTargetHud,
    refreshTargetHudUi,
    ensureFab,
    closeReportModal,
    openReportModal
  };
})();
