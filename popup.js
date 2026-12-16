const enabledToggle = document.getElementById('enabledToggle');
const copyCountEl = document.getElementById('copyCount');
const statusHintEl = document.getElementById('statusHint');
const openReportBtn = document.getElementById('openReportBtn');

function renderState(enabled, copyCount) {
  enabledToggle.checked = enabled;
  copyCountEl.textContent = String(copyCount || 0);

  if (enabled) {
    statusHintEl.textContent =
      'Copy buttons are active beside phone numbers on SCMS.';
    statusHintEl.classList.remove('is-paused');
  } else {
    statusHintEl.textContent =
      'Paused. Toggle on to show copy buttons on SCMS.';
    statusHintEl.classList.add('is-paused');
  }
}

chrome.storage.local.get({ enabled: true, copyCount: 0 }, (res) => {
  renderState(res.enabled !== false, res.copyCount || 0);
});

enabledToggle.addEventListener('change', () => {
  const enabled = enabledToggle.checked;
  chrome.storage.local.set({ enabled });
  renderState(enabled, Number(copyCountEl.textContent) || 0);
});

openReportBtn.addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const activeTab = tabs && tabs[0];
    if (
      !activeTab ||
      !activeTab.id ||
      !activeTab.url ||
      !activeTab.url.startsWith('https://scms.programming-hero.org/')
    ) {
      statusHintEl.textContent =
        'Open scms.programming-hero.org first, then click Generate Report.';
      statusHintEl.classList.add('is-paused');
      return;
    }

    chrome.tabs.sendMessage(
      activeTab.id,
      { type: 'OPEN_REPORT_MODAL' },
      () => {
        if (chrome.runtime.lastError) {
          statusHintEl.textContent =
            'Please refresh the SCMS tab once and try again.';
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
  chrome.storage.local.get({ enabled: true, copyCount: 0 }, (res) => {
    renderState(res.enabled !== false, res.copyCount || 0);
  });
});
