(() => {
  'use strict';

  function decodeHtmlEntities(str) {
    if (!str) return '';
    return str
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
  }

  function parseTabsFromHtmlView(html) {
    const tabs = [];
    const seen = new Set();

    // Pattern 1: <li id="sheet-button-12345"><a ...>Tab Name</a></li>
    const liRegex = /id="sheet-button-(\d+)"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = liRegex.exec(html)) !== null) {
      const gid = m[1];
      const name = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
      if (gid && name && !seen.has(gid)) {
        seen.add(gid);
        tabs.push({ id: gid, gid, name });
      }
    }

    if (tabs.length > 0) return tabs;

    // Pattern 2: Google Sheets htmlview JS items.push({name: "...", ... gid=... or gid: "..."})
    const jsBlockRegex = /items\.push\(\s*\{([\s\S]*?)\}\s*\)/g;
    while ((m = jsBlockRegex.exec(html)) !== null) {
      const block = m[1];
      const nameMatch = block.match(/name\s*:\s*("(?:[^"\\]|\\.)*")/);
      if (!nameMatch) continue;
      const decodedBlock = block
        .replace(/\\u0026/gi, '&')
        .replace(/\\u003d/gi, '=')
        .replace(/\\x26/gi, '&')
        .replace(/\\x3d/gi, '=');
      const gidMatch =
        decodedBlock.match(/gid\s*[:=]\s*["']?(\d+)["']?/i) ||
        decodedBlock.match(/[?&#]gid=(\d+)/i);
      if (!gidMatch) continue;
      try {
        const name = JSON.parse(nameMatch[1]);
        const gid = gidMatch[1];
        if (gid && name && !seen.has(gid)) {
          seen.add(gid);
          tabs.push({ id: gid, gid, name });
        }
      } catch (_) {
        // Ignore malformed entry
      }
    }

    return tabs;
  }

  async function fetchSpreadsheetTitle(spreadsheetId) {
    try {
      const res = await fetch(
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/htmlview`,
        { credentials: 'include' }
      );
      if (!res.ok) return '';
      const html = await res.text();
      const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
      if (!titleMatch) return '';
      return decodeHtmlEntities(titleMatch[1])
        .replace(/\s*-\s*Google\s+(Sheets|Drive)\s*$/i, '')
        .trim();
    } catch (_) {
      return '';
    }
  }

  async function handleFetchSheetsTabs(spreadsheetId) {
    const id = encodeURIComponent(spreadsheetId);
    const url = `https://docs.google.com/spreadsheets/d/${id}/htmlview`;
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });

    if (res.url && res.url.includes('accounts.google.com')) {
      return { ok: false, error: 'Please sign in to Google in this browser first.' };
    }
    if (!res.ok) {
      return { ok: false, error: `Could not read spreadsheet (${res.status}).` };
    }

    const html = await res.text();
    const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
    const title = titleMatch
      ? decodeHtmlEntities(titleMatch[1])
          .replace(/\s*-\s*Google\s+(Sheets|Drive)\s*$/i, '')
          .trim()
      : '';

    const tabs = parseTabsFromHtmlView(html);
    return { ok: true, title, tabs };
  }

  async function handleFetchSheetCsv(spreadsheetId, gid) {
    const id = encodeURIComponent(spreadsheetId);
    const gidParam = encodeURIComponent(String(gid || '0'));
    const cacheBust = Date.now();
    const urls = [
      `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gidParam}&_=${cacheBust}`,
      `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&gid=${gidParam}&_=${cacheBust}`
    ];

    let lastError = 'Failed to export sheet CSV.';

    for (const url of urls) {
      try {
        const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
        if (res.url && res.url.includes('accounts.google.com')) {
          return { ok: false, error: 'Please sign in to Google in this browser first.' };
        }
        if (!res.ok) {
          lastError = `Sheet export failed (${res.status}).`;
          continue;
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const text = await res.text();

        if (contentType.includes('text/html') || text.trimStart().startsWith('<!DOCTYPE html')) {
          lastError = 'Google returned HTML instead of CSV (check sheet access permissions).';
          continue;
        }

        return { ok: true, csv: text };
      } catch (err) {
        lastError = err.message || lastError;
      }
    }

    return { ok: false, error: lastError };
  }

  const attachedDebuggerTabs = new Set();

  if (chrome?.debugger?.onDetach) {
    chrome.debugger.onDetach.addListener((source) => {
      if (source && typeof source.tabId === 'number') {
        attachedDebuggerTabs.delete(source.tabId);
      }
    });
  }

  if (chrome?.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      attachedDebuggerTabs.delete(tabId);
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function dbgAttach(tabId) {
    return new Promise((resolve, reject) => {
      if (!chrome?.debugger?.attach) {
        reject(new Error('Debugger API unavailable.'));
        return;
      }
      if (attachedDebuggerTabs.has(tabId)) {
        resolve();
        return;
      }
      chrome.debugger.attach({ tabId }, '1.3', () => {
        if (chrome.runtime.lastError) {
          const msg = chrome.runtime.lastError.message || '';
          if (/another debugger is already attached/i.test(msg)) {
            reject(new Error(msg));
            return;
          }
          // Already attached by us in a prior run
          if (/already attached/i.test(msg)) {
            attachedDebuggerTabs.add(tabId);
            resolve();
            return;
          }
          reject(new Error(msg));
          return;
        }
        attachedDebuggerTabs.add(tabId);
        resolve();
      });
    });
  }

  function dbgDetach(tabId) {
    return new Promise((resolve) => {
      attachedDebuggerTabs.delete(tabId);
      if (!chrome?.debugger?.detach) {
        resolve();
        return;
      }
      chrome.debugger.detach({ tabId }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  }

  function dbgCmd(tabId, method, params = {}) {
    return new Promise((resolve, reject) => {
      chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(result);
      });
    });
  }

  function queryTabCellState(tabId, targetRef) {
    return new Promise((resolve) => {
      if (!chrome?.tabs?.sendMessage) {
        resolve(null);
        return;
      }
      chrome.tabs.sendMessage(
        tabId,
        { type: 'VERIFY_SHEET_CELL_READY', targetRef },
        (res) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(res || null);
        }
      );
    });
  }

  async function cdpClickPoint(tabId, pt) {
    const x = Math.round(pt.x);
    const y = Math.round(pt.y);
    await dbgCmd(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none'
    });
    await dbgCmd(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1
    });
    await dbgCmd(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1
    });
  }

  async function cdpPressKey(tabId, key, code, keyCode, modifiers = 0) {
    await dbgCmd(tabId, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers
    });
    if (key === 'Enter') {
      await dbgCmd(tabId, 'Input.dispatchKeyEvent', {
        type: 'char',
        text: '\r',
        unmodifiedText: '\r',
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        modifiers
      });
    }
    await dbgCmd(tabId, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers
    });
  }

  async function focusAndNavigateToCell(tabId, targetRef, nameBoxPoint) {
    try {
      await cdpClickPoint(tabId, nameBoxPoint);
    } catch (_) {
      // Stale attachment recovery
      attachedDebuggerTabs.delete(tabId);
      await dbgAttach(tabId);
      await cdpClickPoint(tabId, nameBoxPoint);
    }
    await sleep(65);
    await cdpPressKey(tabId, 'a', 'KeyA', 65, 2); // Ctrl+A
    await sleep(20);
    await cdpPressKey(tabId, 'Backspace', 'Backspace', 8, 0);
    await sleep(20);
    await dbgCmd(tabId, 'Input.insertText', { text: String(targetRef) });
    await sleep(35);
    await cdpPressKey(tabId, 'Enter', 'Enter', 13, 0);
    await sleep(140);

    return queryTabCellState(tabId, targetRef);
  }

  async function writeVerifiedCellViaCdp(tabId, { targetRef, value, nameBoxPoint, formulaBarPoint }) {
    const verify = await focusAndNavigateToCell(tabId, targetRef, nameBoxPoint);
    if (!verify || !verify.matchedRef) {
      return {
        ok: false,
        reason: 'navigation_mismatch',
        activeRef: verify?.activeRef || ''
      };
    }
    if (!verify.isEmpty) {
      return {
        ok: false,
        reason: 'already_filled',
        existingValue: verify.formulaValue || ''
      };
    }

    if (formulaBarPoint && Number.isFinite(formulaBarPoint.x) && Number.isFinite(formulaBarPoint.y)) {
      await cdpClickPoint(tabId, formulaBarPoint);
      await sleep(65);
      await cdpPressKey(tabId, 'a', 'KeyA', 65, 2);
      await sleep(20);
    }
    await dbgCmd(tabId, 'Input.insertText', { text: String(value) });
    await sleep(45);
    await cdpPressKey(tabId, 'Enter', 'Enter', 13, 0);
    await sleep(105);

    return { ok: true, targetRef, value };
  }

  async function handleAutoFillSheetCell(tabId, payload) {
    const { targetRef, value, nameBoxPoint, formulaBarPoint } = payload || {};
    if (!tabId || !targetRef || !value || !nameBoxPoint) {
      return { ok: false, reason: 'invalid_payload' };
    }

    try {
      await dbgAttach(tabId);
      return await writeVerifiedCellViaCdp(tabId, {
        targetRef,
        value,
        nameBoxPoint,
        formulaBarPoint
      });
    } catch (err) {
      return { ok: false, reason: 'debugger_error', error: err.message || String(err) };
    }
  }

  async function handleAutoFillSheetRowCells(tabId, payload) {
    const { startRow, cells, maxProbe = 4, nameBoxPoint, formulaBarPoint } = payload || {};
    const validCells = Array.isArray(cells)
      ? cells.filter((c) => c && c.colLetter && String(c.value || '').trim() !== '')
      : [];
    if (!tabId || !startRow || startRow < 2 || validCells.length === 0 || !nameBoxPoint) {
      return { ok: false, reason: 'invalid_payload' };
    }

    try {
      await dbgAttach(tabId);

      let chosenRow = null;
      let firstWritten = false;
      const firstCell = validCells[0];

      // Probe forward up to maxProbe rows so a teammate's concurrent edit never gets overwritten
      for (let offset = 0; offset < maxProbe; offset += 1) {
        const candidateRow = startRow + offset;
        const firstRef = `${firstCell.colLetter}${candidateRow}`;
        const res = await writeVerifiedCellViaCdp(tabId, {
          targetRef: firstRef,
          value: firstCell.value,
          nameBoxPoint,
          formulaBarPoint
        });
        if (res.ok) {
          chosenRow = candidateRow;
          firstWritten = true;
          break;
        }
        if (res.reason !== 'already_filled') {
          return res;
        }
      }

      if (!firstWritten || chosenRow === null) {
        return { ok: false, reason: 'already_filled' };
      }

      const writtenRefs = [`${firstCell.colLetter}${chosenRow}`];
      for (let i = 1; i < validCells.length; i += 1) {
        const cell = validCells[i];
        const targetRef = `${cell.colLetter}${chosenRow}`;
        const res = await writeVerifiedCellViaCdp(tabId, {
          targetRef,
          value: cell.value,
          nameBoxPoint,
          formulaBarPoint
        });
        if (res.ok) {
          writtenRefs.push(targetRef);
        }
      }

      return { ok: true, row: chosenRow, writtenRefs };
    } catch (err) {
      return { ok: false, reason: 'debugger_error', error: err.message || String(err) };
    }
  }

  async function handleSendOutlineViaAppsScript(payload) {
    const { webAppUrl, outlineTabName, email, name, phone, force } = payload || {};
    const cleanUrl = String(webAppUrl || '').trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec(?:\?.*)?$/i.test(cleanUrl)) {
      return { ok: false, reason: 'invalid_webapp_url', error: 'Invalid Apps Script Web App URL.' };
    }
    if (!String(outlineTabName || '').trim() || !String(email || '').trim()) {
      return { ok: false, reason: 'invalid_payload', error: 'Outline tab name and email are required.' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(cleanUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'send_outline',
          outlineTabName: String(outlineTabName).trim(),
          email: String(email).trim(),
          name: String(name || '').trim(),
          phone: String(phone || '').trim(),
          force: Boolean(force)
        }),
        redirect: 'follow',
        cache: 'no-store',
        signal: controller.signal
      });

      if (res.url && res.url.includes('accounts.google.com')) {
        return {
          ok: false,
          reason: 'auth_required',
          error: 'Apps Script Web App requires "Who has access: Anyone" when deploying.'
        };
      }

      const text = await res.text();
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      } catch (_) {
        // Fallback error below
      }
      return {
        ok: false,
        reason: 'bad_response',
        error: `Unexpected response from Apps Script (${res.status}).`
      };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, reason: 'timeout', error: 'Apps Script request timed out.' };
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'FETCH_SHEETS_TABS') {
      handleFetchSheetsTabs(msg.spreadsheetId)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === 'FETCH_SHEET_CSV') {
      handleFetchSheetCsv(msg.spreadsheetId, msg.gid)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === 'FETCH_SPREADSHEET_TITLE') {
      fetchSpreadsheetTitle(msg.spreadsheetId)
        .then((title) => sendResponse({ ok: true, title }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === 'AUTO_FILL_SHEET_CELL') {
      handleAutoFillSheetCell(sender?.tab?.id, msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === 'AUTO_FILL_SHEET_ROW_CELLS') {
      handleAutoFillSheetRowCells(sender?.tab?.id, msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === 'SEND_OUTLINE_VIA_APPS_SCRIPT') {
      handleSendOutlineViaAppsScript(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === 'DETACH_SHEET_DEBUGGER') {
      const tabId = sender?.tab?.id;
      if (typeof tabId === 'number') {
        dbgDetach(tabId).then(() => sendResponse({ ok: true }));
      } else {
        sendResponse({ ok: true });
      }
      return true;
    }

    if (msg.type === 'DETACH_ALL_DEBUGGERS') {
      const tabIds = Array.from(attachedDebuggerTabs);
      Promise.all(tabIds.map((id) => dbgDetach(id))).then(() => sendResponse({ ok: true }));
      return true;
    }
  });
})();
