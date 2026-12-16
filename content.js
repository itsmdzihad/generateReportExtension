(() => {
  'use strict';

  const BTN_CLASS = 'scms-phone-copy-btn';
  const IGNORED_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
    'TITLE',
    'CODE',
    'PRE',
    'SVG'
  ]);

  // Matches BD mobile numbers with optional +88 / 0088 / 88 prefix, or local 01[3-9]...
  // Captures the local part starting from 01 (or 1 when preceded by 88) without the +88/88 prefix.
  const BD_PHONE_REGEX =
    /(?<![\dA-Za-z])(?:(?:\+|00)?88[\s-]?(0?[\s-]?1[3-9](?:[\s-]?\d){8})|(0[\s-]?1[3-9](?:[\s-]?\d){8}))(?![\dA-Za-z])/;

  const COPY_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>' +
    '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>' +
    '</svg>';

  const CHECK_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="20 6 9 17 4 12"></polyline>' +
    '</svg>';

  const textNodeToButton = new WeakMap();
  const buttonToTextNode = new WeakMap();
  const activeButtons = new Set();

  let isEnabled = true;
  let observer = null;
  let scanTimer = null;
  let isMutatingSelf = false;

  function extractLocalBdPhone(text) {
    if (!text) return null;
    const match = BD_PHONE_REGEX.exec(text);
    if (!match) return null;

    const rawLocal = match[1] || match[2];
    if (!rawLocal) return null;

    let digits = rawLocal.replace(/\D/g, '');
    if (digits.length === 10 && digits.startsWith('1')) {
      digits = '0' + digits;
    }

    if (!/^01[3-9]\d{8}$/.test(digits)) {
      return null;
    }

    return digits;
  }

  function shouldIgnoreElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (el.closest && el.closest('.' + BTN_CLASS)) return true;

    let cur = el;
    while (cur && cur !== document.documentElement) {
      if (cur.tagName && IGNORED_TAGS.has(cur.tagName.toUpperCase())) return true;
      if (cur.isContentEditable) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  async function copyToClipboard(text, anchorEl) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // Fallback below
    }

    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';

      const container = (anchorEl && anchorEl.parentElement) || document.body;
      container.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      textarea.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  function incrementCopyCount() {
    try {
      if (!chrome?.storage?.local) return;
      chrome.storage.local.get({ copyCount: 0 }, (res) => {
        if (chrome.runtime?.lastError) return;
        const next = (Number(res.copyCount) || 0) + 1;
        chrome.storage.local.set({ copyCount: next });
      });
    } catch (_) {
      // Ignore if extension context was reloaded
    }
  }

  function getInsertionPoint(textNode) {
    const parent = textNode.parentElement;
    if (!parent) return null;

    const inlineInteractive = parent.closest('a, button');
    if (
      inlineInteractive &&
      inlineInteractive.parentElement &&
      (inlineInteractive.textContent || '').trim().length <= 32
    ) {
      return {
        parent: inlineInteractive.parentElement,
        referenceNode: inlineInteractive.nextSibling
      };
    }

    return {
      parent,
      referenceNode: textNode.nextSibling
    };
  }

  function setButtonDefaultContent(btn) {
    btn.classList.remove('is-copied');
    btn.innerHTML = `${COPY_ICON_SVG}<span class="scms-phone-copy-label">Copy</span>`;
  }

  function setButtonCopiedContent(btn) {
    btn.classList.add('is-copied');
    btn.innerHTML = `${CHECK_ICON_SVG}<span class="scms-phone-copy-label">Copied</span>`;
  }

  function createCopyButton(textNode, phone) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BTN_CLASS;
    btn.dataset.phone = phone;
    btn.title = `Copy ${phone}`;
    btn.setAttribute('aria-label', `Copy phone number ${phone}`);
    setButtonDefaultContent(btn);

    let resetTimer = null;

    btn.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();

      const livePhone =
        extractLocalBdPhone(textNode.nodeValue || '') || btn.dataset.phone;
      if (!livePhone) return;

      const copied = await copyToClipboard(livePhone, btn);
      if (!copied) return;

      incrementCopyCount();
      isMutatingSelf = true;
      setButtonCopiedContent(btn);
      isMutatingSelf = false;

      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        if (!btn.isConnected) return;
        isMutatingSelf = true;
        setButtonDefaultContent(btn);
        isMutatingSelf = false;
      }, 1500);
    });

    return btn;
  }

  function attachOrUpdateButton(textNode, phone) {
    const parent = textNode.parentElement;
    if (!parent || shouldIgnoreElement(parent)) return;

    let btn = textNodeToButton.get(textNode);
    if (btn) {
      btn.dataset.phone = phone;
      btn.title = `Copy ${phone}`;
      btn.setAttribute('aria-label', `Copy phone number ${phone}`);

      if (!btn.isConnected) {
        const spot = getInsertionPoint(textNode);
        if (spot) {
          isMutatingSelf = true;
          spot.parent.insertBefore(btn, spot.referenceNode);
          isMutatingSelf = false;
        }
      }
      activeButtons.add(btn);
      return;
    }

    const spot = getInsertionPoint(textNode);
    if (!spot) return;

    btn = createCopyButton(textNode, phone);
    textNodeToButton.set(textNode, btn);
    buttonToTextNode.set(btn, textNode);
    activeButtons.add(btn);

    isMutatingSelf = true;
    spot.parent.insertBefore(btn, spot.referenceNode);
    isMutatingSelf = false;
  }

  function reconcileExistingButtons() {
    for (const btn of Array.from(activeButtons)) {
      const textNode = buttonToTextNode.get(btn);
      if (!textNode || !textNode.isConnected) {
        isMutatingSelf = true;
        btn.remove();
        isMutatingSelf = false;
        activeButtons.delete(btn);
        continue;
      }

      const phone = extractLocalBdPhone(textNode.nodeValue || '');
      if (!phone) {
        isMutatingSelf = true;
        btn.remove();
        isMutatingSelf = false;
        activeButtons.delete(btn);
        textNodeToButton.delete(textNode);
        continue;
      }

      btn.dataset.phone = phone;
      btn.title = `Copy ${phone}`;
      btn.setAttribute('aria-label', `Copy phone number ${phone}`);
    }
  }

  function scanRoot(root) {
    if (!isEnabled || !root) return;

    reconcileExistingButtons();

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || node.nodeValue.length < 11) {
          return NodeFilter.FILTER_REJECT;
        }
        if (shouldIgnoreElement(node.parentElement)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    const matches = [];
    let current;
    while ((current = walker.nextNode())) {
      const phone = extractLocalBdPhone(current.nodeValue);
      if (phone) {
        matches.push({ textNode: current, phone });
      }
    }

    for (const { textNode, phone } of matches) {
      attachOrUpdateButton(textNode, phone);
    }
  }

  function removeAllButtons() {
    isMutatingSelf = true;
    for (const btn of Array.from(activeButtons)) {
      const textNode = buttonToTextNode.get(btn);
      if (textNode) textNodeToButton.delete(textNode);
      btn.remove();
      activeButtons.delete(btn);
    }
    // Also remove any stray buttons if any existed
    document.querySelectorAll('.' + BTN_CLASS).forEach((el) => el.remove());
    isMutatingSelf = false;
  }

  function scheduleScan() {
    if (!isEnabled) return;
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      if (document.body) {
        scanRoot(document.body);
      }
    }, 60);
  }

  function startObserver() {
    if (observer || !document.body) return;
    observer = new MutationObserver((mutations) => {
      if (isMutatingSelf || !isEnabled) return;

      let relevant = false;
      for (const m of mutations) {
        const targetEl =
          m.target.nodeType === Node.ELEMENT_NODE
            ? m.target
            : m.target.parentElement;
        if (targetEl && targetEl.closest && targetEl.closest('.' + BTN_CLASS)) {
          continue;
        }
        relevant = true;
        break;
      }

      if (relevant) {
        scheduleScan();
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  function init() {
    if (!chrome?.storage?.local) {
      scanRoot(document.body);
      startObserver();
      return;
    }

    chrome.storage.local.get({ enabled: true }, (res) => {
      isEnabled = res.enabled !== false;
      if (isEnabled && document.body) {
        scanRoot(document.body);
      }
      startObserver();
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.enabled) return;
      isEnabled = changes.enabled.newValue !== false;
      if (isEnabled) {
        scanRoot(document.body);
      } else {
        removeAllButtons();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
