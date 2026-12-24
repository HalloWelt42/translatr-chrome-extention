// Popup
// Refactored: Nutzt SWT.Utils, SWT.Toast, SWT.ApiBadge

// ==========================================================================
// Renderer: Wendet State auf DOM an, keine Logik
// ==========================================================================
const PopupRenderer = {
  applyPage(info) {
    const actions = SWT.PageState.deriveActions(info);
    const translateBtn = document.getElementById('translatePage');
    const viewBtn = document.getElementById('restorePage');
    translateBtn.classList.toggle('disabled', !actions.translate.enabled && !actions.continue.enabled);
    translateBtn.classList.toggle('active', actions.translate.active);
    viewBtn.classList.toggle('disabled', !actions.view.enabled);
    viewBtn.querySelector('span:last-child').textContent =
      chrome.i18n.getMessage(actions.view.shows === 'original' ? 'btnShowTranslation' : 'statusOriginal');
    document.getElementById('cacheStatus').classList.toggle('hidden', !actions.loadCache.enabled);
  },

  setButtonLoading(btn, loading, sourceLang, targetLang) {
    btn.disabled = loading;
    if (loading) {
      const from = SWT.Utils.getLangName(sourceLang || 'auto');
      const to = SWT.Utils.getLangName(targetLang || 'de');
      btn.innerHTML = `<div class="spinner"></div> ${from} \u2192 ${to}`;
    } else {
      btn.innerHTML = `${SWT.Icons.svg('translate')} Übersetzen`;
    }
  },

  setSpeakButton(btn, mode) {
    const icons = { idle: 'volumeUp', speaking: 'stop' };
    const labels = { idle: chrome.i18n.getMessage('btnReadAloud'), speaking: chrome.i18n.getMessage('btnStop') };
    btn.innerHTML = `${SWT.Icons.svg(icons[mode])} ${labels[mode]}`;
  },

  showResult(box, text, isError) {
    box.classList.add('show');
    box.classList.toggle('error', isError);
    box.textContent = text;
  }
};

// ==========================================================================
// Controller
// ==========================================================================
document.addEventListener('DOMContentLoaded', async () => {
  await loadSettings();
  setupEventListeners();
  updateActionStates();

  setInterval(updateActionStates, 5000);

  chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'PAGE_STATUS_CHANGED') {
      updateActionStates();
    }
  });

  // Storage-Listener: Einstellungen live aktualisieren
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    if (changes.apiType || changes.languagesLibre || changes.languagesLM) {
      loadSettings();
    }
    if (changes.sourceLang) {
      const el = document.getElementById('sourceLang');
      if (el) el.value = changes.sourceLang.newValue;
    }
    if (changes.targetLang) {
      const el = document.getElementById('targetLang');
      if (el) el.value = changes.targetLang.newValue;
    }
  });
});

async function updateActionStates() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const info = tab?.id ? await chrome.tabs.sendMessage(tab.id, { action: 'GET_PAGE_INFO' }).catch(() => null) : null;
  PopupRenderer.applyPage(info);
}

async function loadSettings() {
  const settings = await chrome.storage.sync.get([
    'sourceLang', 'targetLang', 'apiType',
    'serviceUrl', 'lmStudioUrl', 'leitstelleUrl',
    'languagesLibre', 'languagesLM'
  ]);

  // Sprachenlisten dynamisch befüllen
  const apiType = SWT.Providers.current(settings.apiType);
  const defaults = SWT.Storage.defaultSettings;
  const languages = SWT.Providers.isLlm(apiType)
    ? (settings.languagesLM || defaults.languagesLM)
    : (settings.languagesLibre || defaults.languagesLibre);
  populateLanguageSelects(languages, settings.sourceLang || 'auto', settings.targetLang || 'de');

  const configuredUrl = {
    leitstelle: settings.leitstelleUrl ?? defaults.leitstelleUrl,
    lmstudio: settings.lmStudioUrl,
    libretranslate: settings.serviceUrl
  };
  const apiConfigured = !!configuredUrl[apiType];

  document.querySelectorAll('#translateBtn, #translatePage').forEach(el => {
    if (!apiConfigured) {
      el.classList.add('disabled');
      el.style.opacity = '0.4';
    } else {
      el.classList.remove('disabled');
      el.style.opacity = '';
    }
  });

  SWT.ApiBadge.update(apiType);

  // LED-Status
  const apiLed = document.getElementById('apiLed');
  if (apiLed) apiLed.className = 'led led-green';
  document.getElementById('cacheBadgeText').textContent = chrome.i18n.getMessage(apiType === 'leitstelle' ? 'cacheServer' : 'cacheBrowser');
}

function setupEventListeners() {
  const translateBtn = document.getElementById('translateBtn');
  const inputText = document.getElementById('inputText');
  const resultBox = document.getElementById('resultBox');
  const resultActions = document.getElementById('resultActions');

  // Quick Translate
  translateBtn.addEventListener('click', async () => {
    const text = inputText.value.trim();
    if (!text) return;

    const sourceLang = document.getElementById('sourceLang').value;
    const targetLang = document.getElementById('targetLang').value;

    PopupRenderer.setButtonLoading(translateBtn, true, sourceLang, targetLang);

    try {
      const response = await chrome.runtime.sendMessage({
        action: 'TRANSLATE', text, source: sourceLang, target: targetLang
      });

      if (response.success) {
        PopupRenderer.showResult(resultBox, response.translatedText, false);
        resultActions.style.display = 'flex';

        await chrome.runtime.sendMessage({
          action: 'ADD_TO_HISTORY',
          entry: { original: text, translated: response.translatedText,
                   source: sourceLang, target: targetLang, timestamp: Date.now() }
        });
      } else {
        PopupRenderer.showResult(resultBox, 'Fehler: ' + (response.error || 'Unbekannt'), true);
      }
    } catch (error) {
      PopupRenderer.showResult(resultBox, 'Verbindungsfehler: ' + error.message, true);
    }

    PopupRenderer.setButtonLoading(translateBtn, false);
  });

  // Enter zum Übersetzen
  inputText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      translateBtn.click();
    }
  });

  // Sprachen speichern
  document.getElementById('sourceLang').addEventListener('change', saveLanguages);
  document.getElementById('targetLang').addEventListener('change', saveLanguages);

  // Sprachen tauschen
  document.getElementById('swapLangs').addEventListener('click', () => {
    const source = document.getElementById('sourceLang');
    const target = document.getElementById('targetLang');
    if (source.value !== 'auto') {
      const temp = source.value;
      source.value = target.value;
      target.value = temp;
      saveLanguages();
    }
  });

  // Kopieren
  document.getElementById('copyResult').addEventListener('click', () => {
    navigator.clipboard.writeText(resultBox.textContent);
    SWT.Toast.show('Kopiert!');
  });

  // Click-to-Copy auf resultBox
  resultBox.addEventListener('click', () => {
    const text = resultBox.textContent.trim();
    if (text && !resultBox.classList.contains('error')) {
      navigator.clipboard.writeText(text);
      resultBox.classList.add('copied');
      SWT.Toast.show('Übersetzung kopiert!');
      setTimeout(() => resultBox.classList.remove('copied'), 1500);
    }
  });

  // Vorlesen mit Toggle
  const speakBtn = document.getElementById('speakResult');
  speakBtn.addEventListener('click', () => {
    if (speechSynthesis.speaking) {
      speechSynthesis.cancel();
      PopupRenderer.setSpeakButton(speakBtn, 'idle');
      return;
    }

    PopupRenderer.setSpeakButton(speakBtn, 'speaking');

    const targetLang = document.getElementById('targetLang').value;
    const utterance = new SpeechSynthesisUtterance(resultBox.textContent);
    utterance.lang = SWT.Utils.getLangCode(targetLang);
    utterance.onend = () => PopupRenderer.setSpeakButton(speakBtn, 'idle');
    speechSynthesis.speak(utterance);
  });

  // Cache laden
  document.getElementById('loadCacheBtn')?.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.sendMessage(tab.id, { action: 'LOAD_CACHED_TRANSLATION' });
    window.close();
  });

  // Page Actions -- datengetrieben
  const pageActions = {
    translatePage: { action: 'TRANSLATE_PAGE', data: { mode: 'continue' } },
    restorePage:   { action: 'TOGGLE_TRANSLATION' }
  };

  for (const [id, cfg] of Object.entries(pageActions)) {
    document.getElementById(id).addEventListener('click', async () => {
      const btn = document.getElementById(id);
      if (btn.classList.contains('disabled')) return;
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.tabs.sendMessage(tab.id, { action: cfg.action, ...(cfg.data || {}) }).catch(() => {});
      window.close();
    });
  }

  // Sidepanel öffnen
  document.getElementById('openSidepanel').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  });

  // Danke / Spende
  document.getElementById('openDonateCard').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('pages/donate.html') });
    window.close();
  });

  // GitHub
  document.getElementById('openGithub').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: 'https://github.com/HalloWelt42/translatr-chrome-extention' });
  });

  // Footer Links
  document.getElementById('openOptions').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  document.getElementById('manageCache').addEventListener('click', async (e) => {
    e.preventDefault();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.sidePanel.open({ tabId: tab.id });
    setTimeout(() => chrome.runtime.sendMessage({ action: 'SIDEPANEL_SHOW_CACHE' }), 300);
    window.close();
  });

  document.getElementById('openGuide').addEventListener('click', (e) => {
    e.preventDefault();
    const guidePage = chrome.i18n.getUILanguage().startsWith('de') ? 'guide.html' : 'guide_en.html';
    chrome.tabs.create({ url: chrome.runtime.getURL('pages/' + guidePage) });
  });
}

async function saveLanguages() {
  const sourceLang = document.getElementById('sourceLang').value;
  const targetLang = document.getElementById('targetLang').value;
  await chrome.storage.sync.set({ sourceLang, targetLang });
}

function populateLanguageSelects(languages, selectedSource, selectedTarget) {
  const sourceEl = document.getElementById('sourceLang');
  const targetEl = document.getElementById('targetLang');
  sourceEl.innerHTML = '';
  targetEl.innerHTML = '';

  for (const lang of languages) {
    sourceEl.appendChild(new Option(lang.name, lang.code));
    if (lang.code !== 'auto') {
      targetEl.appendChild(new Option(lang.name, lang.code));
    }
  }

  sourceEl.value = selectedSource;
  targetEl.value = selectedTarget;
  // Fallback falls gespeicherte Sprache nicht mehr in der Liste ist
  if (!sourceEl.value) sourceEl.value = 'auto';
  if (!targetEl.value) targetEl.value = 'de';
}

// Wartestand der Leitstelle (ausgelastet, Rechner schläft) als Hinweis statt Fehler
SWT.Providers.onWait((state) => {
  if (state) SWT.Toast.show(state.text, 'info', 5000);
});
