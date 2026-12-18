const enabledToggle = document.getElementById('enabledToggle');
const sheetsCopyToggle = document.getElementById('sheetsCopyToggle');
const sheetsDebuggerToggle = document.getElementById('sheetsDebuggerToggle');
const sheetsAutoDateToggle = document.getElementById('sheetsAutoDateToggle');
const sheetsOutlineToggle = document.getElementById('sheetsOutlineToggle');
const copyAppsScriptBtn = document.getElementById('copyAppsScriptBtn');
const appsScriptReqHint = document.getElementById('appsScriptReqHint');
const preferredTabInput = document.getElementById('preferredTabInput');
const outlineTabInput = document.getElementById('outlineTabInput');
const outlineWebAppUrlInput = document.getElementById('outlineWebAppUrlInput');
const popupTargetSourceEl = document.getElementById('popupTargetSource');
const popupCallTargetInput = document.getElementById('popupCallTarget');
const popupReceiveTargetInput = document.getElementById('popupReceiveTarget');
const popupCallProgressEl = document.getElementById('popupCallProgress');
const popupRecvProgressEl = document.getElementById('popupRecvProgress');
const popupCallFillEl = document.getElementById('popupCallFill');
const popupRecvFillEl = document.getElementById('popupRecvFill');
const statusHintEl = document.getElementById('statusHint');
const openReportBtn = document.getElementById('openReportBtn');

let activeTabSource = '';

function buildCombinedAppsScript(outlineTabName) {
  const safeTabLiteral = JSON.stringify(String(outlineTabName || '').trim());
  return `var DEFAULT_OUTLINE_TAB = ${safeTabLiteral};

function onEdit(e) {
  var range = e && e.range;
  if (!range || range.getRow() <= 1 || range.getNumRows() > 1 || range.getNumColumns() > 1) return;
  var sheet = range.getSheet();
  var lastCol = sheet.getLastColumn();
  if (lastCol < 2) return;
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h || '').trim().toLowerCase().replace(/\\s+/g, ' ');
  });
  var statusCol = headers.findIndex(function (h) { return /^(status|call status)$/.test(h); }) + 1;
  var dateCol = headers.findIndex(function (h) { return /^(calling date|call date|date)$/.test(h); }) + 1;
  if (statusCol <= 0 || dateCol <= 0 || range.getColumn() !== statusCol) return;
  var val = String((e.value !== undefined ? e.value : range.getDisplayValue()) || '').trim();
  if (!val) return;
  var dateCell = sheet.getRange(range.getRow(), dateCol);
  if (!String(dateCell.getDisplayValue() || '').trim()) {
    var tz = (e.source && e.source.getSpreadsheetTimeZone()) || Session.getScriptTimeZone();
    dateCell.setNumberFormat('@').setValue(Utilities.formatDate(new Date(), tz, 'dd.MM.yy'));
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var targetName = String(payload.outlineTabName || DEFAULT_OUTLINE_TAB || '').trim();
    if (!targetName) {
      return jsonOut({ ok: false, error: 'Outline tab name is required.' });
    }
    var sheet = ss.getSheetByName(targetName);
    if (!sheet) {
      var allSheets = ss.getSheets();
      var lower = targetName.toLowerCase();
      for (var s = 0; s < allSheets.length; s++) {
        if (allSheets[s].getName().trim().toLowerCase() === lower) {
          sheet = allSheets[s];
          break;
        }
      }
    }
    if (!sheet) {
      return jsonOut({ ok: false, error: 'Outline tab not found: ' + targetName });
    }

    var email = String(payload.email || '').trim();
    var name = String(payload.name || '').trim();
    var phone = String(payload.phone || '').trim();
    if (!email) {
      return jsonOut({ ok: false, error: 'Email is empty.' });
    }

    var lastCol = Math.max(sheet.getLastColumn(), 3);
    var lastRow = Math.max(sheet.getLastRow(), 1);
    var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    var headers = values[0].map(function (h) {
      return String(h || '').trim().toLowerCase().replace(/\\s+/g, ' ');
    });

    var emailCol = headers.findIndex(function (h) {
      return /^(email|e-mail|email address|student email|mail|e-mail address)$/.test(h);
    }) + 1;
    var nameCol = headers.findIndex(function (h) {
      return /^(full name|name|student name|learner name)$/.test(h);
    }) + 1;
    var phoneCol = headers.findIndex(function (h) {
      return /^(mobile|phone|phone number|mobile number|contact|contact number)$/.test(h);
    }) + 1;
    if (emailCol <= 0) emailCol = 1;

    var maxUsedRow = 1;
    var duplicateRow = 0;
    var emailLower = email.toLowerCase();
    for (var r = 1; r < values.length; r++) {
      var rowVals = values[r];
      var hasAny = false;
      for (var c = 0; c < rowVals.length; c++) {
        var cellStr = String(rowVals[c] || '').trim();
        if (cellStr) {
          hasAny = true;
          if (!duplicateRow && cellStr.toLowerCase() === emailLower) {
            duplicateRow = r + 1;
          }
        }
      }
      if (hasAny) maxUsedRow = r + 1;
    }

    if (duplicateRow && !payload.force) {
      return jsonOut({ ok: false, reason: 'duplicate', duplicateRow: duplicateRow, tabName: sheet.getName() });
    }

    var targetRow = maxUsedRow + 1;
    sheet.getRange(targetRow, emailCol).setNumberFormat('@').setValue(email);
    if (nameCol > 0 && nameCol !== emailCol && name) {
      sheet.getRange(targetRow, nameCol).setValue(name);
    }
    if (phoneCol > 0 && phoneCol !== emailCol && phoneCol !== nameCol && phone) {
      sheet.getRange(targetRow, phoneCol).setNumberFormat('@').setValue(phone);
    }
    SpreadsheetApp.flush();

    return jsonOut({ ok: true, row: targetRow, tabName: sheet.getName() });
  } catch (err) {
    return jsonOut({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    lock.releaseLock();
  }
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}`;
}

function getTodayDateKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeTargetStats(made, target) {
  const safeMade = Math.max(0, Number(made) || 0);
  const safeTarget = Math.max(0, Number(target) || 0);
  if (safeTarget <= 0) {
    return { made: safeMade, target: 0, remaining: 0, extra: 0, pct: 0, reached: false };
  }
  const remaining = Math.max(0, safeTarget - safeMade);
  const extra = Math.max(0, safeMade - safeTarget);
  const pct = Math.min(100, Math.round((safeMade / safeTarget) * 100));
  return {
    made: safeMade,
    target: safeTarget,
    remaining,
    extra,
    pct,
    reached: safeMade >= safeTarget
  };
}

function formatCountdownSummary(stats) {
  if (stats.target <= 0) return `${stats.made}`;
  if (stats.reached) {
    return stats.extra > 0
      ? `${stats.made}/${stats.target} (Done +${stats.extra})`
      : `${stats.made}/${stats.target} (Done!)`;
  }
  return `${stats.made}/${stats.target} • ${stats.remaining} left`;
}

function renderTargetsAndProgress(state) {
  const todayKey = getTodayDateKey();
  const bySource = state.dailyProgressBySource || {};
  const preferredSource = activeTabSource || state.lastProgressSource || 'scms';
  const entry =
    (bySource[preferredSource] && bySource[preferredSource].dateKey === todayKey
      ? bySource[preferredSource]
      : null) ||
    (bySource.sheets && bySource.sheets.dateKey === todayKey ? bySource.sheets : null) ||
    (bySource.scms && bySource.scms.dateKey === todayKey ? bySource.scms : null) || {
      totalCalls: 0,
      answered: 0
    };

  if (popupTargetSourceEl) {
    const labelMap = { sheets: 'Google Sheets', scms: 'SCMS' };
    popupTargetSourceEl.textContent = labelMap[preferredSource] || 'Today';
  }

  const callTarget = Math.max(0, Number(state.dailyCallTarget) || 0);
  const recvTarget = Math.max(0, Number(state.dailyReceiveTarget) || 0);

  if (document.activeElement !== popupCallTargetInput) {
    popupCallTargetInput.value = callTarget > 0 ? String(callTarget) : '';
  }
  if (document.activeElement !== popupReceiveTargetInput) {
    popupReceiveTargetInput.value = recvTarget > 0 ? String(recvTarget) : '';
  }

  const callStats = computeTargetStats(entry.totalCalls, callTarget);
  const recvStats = computeTargetStats(entry.answered, recvTarget);
  const recvRate =
    callStats.made > 0
      ? ` (${((recvStats.made / callStats.made) * 100).toFixed(2)}%)`
      : '';

  popupCallProgressEl.textContent = formatCountdownSummary(callStats);
  popupRecvProgressEl.textContent =
    recvStats.target > 0
      ? `${recvStats.made}/${recvStats.target}${recvRate} • ${
          recvStats.reached
            ? recvStats.extra > 0
              ? `Done +${recvStats.extra}`
              : 'Done!'
            : `${recvStats.remaining} left`
        }`
      : `${recvStats.made}${recvRate}`;
  popupCallFillEl.style.width = `${callStats.pct}%`;
  popupRecvFillEl.style.width = `${recvStats.pct}%`;
  popupCallFillEl.classList.toggle('is-done', callStats.reached);
  popupRecvFillEl.classList.toggle('is-done', recvStats.reached);
}

function updateOutlineRequirementUi() {
  const outlineName = String(outlineTabInput?.value || '').trim();
  const webAppUrl = String(outlineWebAppUrlInput?.value || '').trim();
  const hasOutlineTab = outlineName.length > 0;
  const hasWebApp = /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/i.test(webAppUrl);

  if (outlineTabInput) {
    outlineTabInput.classList.toggle('is-required-empty', !hasOutlineTab);
  }
  if (copyAppsScriptBtn) {
    copyAppsScriptBtn.disabled = !hasOutlineTab;
  }
  if (appsScriptReqHint) {
    if (!hasOutlineTab) {
      appsScriptReqHint.textContent = 'Enter Outline Tab Name first to copy script & enable Send Outline.';
      appsScriptReqHint.classList.remove('is-ready');
    } else if (hasWebApp) {
      appsScriptReqHint.textContent = `Ready: Send Outline runs Apps Script for "${outlineName}" (zero banner).`;
      appsScriptReqHint.classList.add('is-ready');
    } else {
      appsScriptReqHint.textContent = `Tab "${outlineName}" ready. Copy → Deploy Web App (Anyone) → paste URL below.`;
      appsScriptReqHint.classList.remove('is-ready');
    }
  }
}

function renderState(res) {
  const scmsEnabled = res.enabled === true;
  const sheetsEnabled = res.sheetsCopyEnabled !== false;
  const useDebugger = res.sheetsUseDebugger === true;
  const autoFillDate = res.sheetsAutoFillDate === true;
  const outlineEnabled = res.sheetsOutlineEnabled !== false;

  enabledToggle.checked = scmsEnabled;
  sheetsCopyToggle.checked = sheetsEnabled;
  if (sheetsDebuggerToggle) sheetsDebuggerToggle.checked = useDebugger;
  if (sheetsAutoDateToggle) sheetsAutoDateToggle.checked = autoFillDate;
  if (sheetsOutlineToggle) sheetsOutlineToggle.checked = outlineEnabled;

  if (scmsEnabled) {
    statusHintEl.textContent =
      'SCMS copy buttons & Report Generator are active.';
    statusHintEl.classList.remove('is-paused');
  } else {
    statusHintEl.textContent =
      'SCMS copy buttons are off (Report Generator stays active).';
    statusHintEl.classList.add('is-paused');
  }
}

function refreshFromStorage() {
  chrome.storage.local.get(
    {
      enabled: false,
      sheetsCopyEnabled: true,
      sheetsUseDebugger: false,
      sheetsAutoFillDate: false,
      sheetsOutlineEnabled: true,
      sheetsPreferredTab: '',
      sheetsOutlineTab: '',
      sheetsOutlineWebAppUrl: '',
      dailyCallTarget: 0,
      dailyReceiveTarget: 0,
      dailyProgressBySource: {},
      lastProgressSource: 'scms'
    },
    (res) => {
      if (document.activeElement !== preferredTabInput) {
        preferredTabInput.value = res.sheetsPreferredTab || '';
      }
      if (outlineTabInput && document.activeElement !== outlineTabInput) {
        outlineTabInput.value = res.sheetsOutlineTab || '';
      }
      if (outlineWebAppUrlInput && document.activeElement !== outlineWebAppUrlInput) {
        outlineWebAppUrlInput.value = res.sheetsOutlineWebAppUrl || '';
      }
      renderState(res);
      updateOutlineRequirementUi();
      renderTargetsAndProgress(res);
    }
  );
}

if (chrome?.tabs?.query) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const url = tabs?.[0]?.url || '';
    if (url.startsWith('https://docs.google.com/spreadsheets/')) {
      activeTabSource = 'sheets';
    } else if (url.startsWith('https://scms.programming-hero.org/')) {
      activeTabSource = 'scms';
    }
    refreshFromStorage();
  });
} else {
  refreshFromStorage();
}

enabledToggle.addEventListener('change', () => {
  chrome.storage.local.set({ enabled: enabledToggle.checked });
});

sheetsCopyToggle.addEventListener('change', () => {
  chrome.storage.local.set({ sheetsCopyEnabled: sheetsCopyToggle.checked });
});

if (sheetsDebuggerToggle) {
  sheetsDebuggerToggle.addEventListener('change', () => {
    const sheetsUseDebugger = sheetsDebuggerToggle.checked;
    chrome.storage.local.set({ sheetsUseDebugger });
    if (!sheetsUseDebugger) {
      chrome.runtime.sendMessage({ type: 'DETACH_ALL_DEBUGGERS' }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
}

sheetsAutoDateToggle.addEventListener('change', () => {
  chrome.storage.local.set({ sheetsAutoFillDate: sheetsAutoDateToggle.checked });
});

if (sheetsOutlineToggle) {
  sheetsOutlineToggle.addEventListener('change', () => {
    chrome.storage.local.set({ sheetsOutlineEnabled: sheetsOutlineToggle.checked });
  });
}

copyAppsScriptBtn.addEventListener('click', async () => {
  const outlineName = String(outlineTabInput?.value || '').trim();
  if (!outlineName) {
    updateOutlineRequirementUi();
    outlineTabInput?.focus();
    return;
  }
  try {
    await navigator.clipboard.writeText(buildCombinedAppsScript(outlineName));
    const orig = copyAppsScriptBtn.textContent;
    copyAppsScriptBtn.textContent = `Copied script for "${outlineName}"! Deploy Web App & paste URL`;
    setTimeout(() => {
      copyAppsScriptBtn.textContent = orig;
    }, 2600);
  } catch (_) {
    statusHintEl.textContent = 'Could not copy Apps Script to clipboard.';
  }
});

preferredTabInput.addEventListener('input', () => {
  chrome.storage.local.set({ sheetsPreferredTab: preferredTabInput.value.trim() });
});

if (outlineTabInput) {
  outlineTabInput.addEventListener('input', () => {
    chrome.storage.local.set({ sheetsOutlineTab: outlineTabInput.value.trim() });
    updateOutlineRequirementUi();
  });
}

if (outlineWebAppUrlInput) {
  outlineWebAppUrlInput.addEventListener('input', () => {
    chrome.storage.local.set({ sheetsOutlineWebAppUrl: outlineWebAppUrlInput.value.trim() });
    updateOutlineRequirementUi();
  });
}

function saveTargetInput(key, inputEl) {
  const val = Math.max(0, Math.floor(Number(inputEl.value) || 0));
  chrome.storage.local.set({ [key]: val });
}

popupCallTargetInput.addEventListener('input', () => saveTargetInput('dailyCallTarget', popupCallTargetInput));
popupReceiveTargetInput.addEventListener('input', () => saveTargetInput('dailyReceiveTarget', popupReceiveTargetInput));

openReportBtn.addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const activeTab = tabs && tabs[0];
    const url = activeTab?.url || '';
    const isSupported =
      url.startsWith('https://scms.programming-hero.org/') ||
      url.startsWith('https://docs.google.com/spreadsheets/');

    if (!activeTab || !activeTab.id || !isSupported) {
      statusHintEl.textContent =
        'Open SCMS or a Google Sheet first, then click Generate Report.';
      statusHintEl.classList.add('is-paused');
      return;
    }

    chrome.tabs.sendMessage(
      activeTab.id,
      { type: 'OPEN_REPORT_MODAL' },
      () => {
        if (chrome.runtime.lastError) {
          statusHintEl.textContent =
            'Please refresh the page once and try again.';
          statusHintEl.classList.add('is-paused');
          return;
        }
        window.close();
      }
    );
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (
    changes.enabled ||
    changes.sheetsCopyEnabled ||
    changes.sheetsUseDebugger ||
    changes.sheetsAutoFillDate ||
    changes.sheetsOutlineEnabled ||
    changes.dailyCallTarget ||
    changes.dailyReceiveTarget ||
    changes.dailyProgressBySource ||
    changes.lastProgressSource
  ) {
    refreshFromStorage();
  }
});
