/**
 * Smart Translator - Übersetzungswege
 *
 * Eine Wahrheit für alle Teile der Erweiterung (Service Worker, Content-Skripte, Seiten):
 * - leitstelle: Vorgabe, die eigene Leitstelle vermittelt zu den Sprachmodellen
 * - lmstudio, libretranslate: Alternativen ohne eigene Leitstelle
 *
 * Das Modell wählt immer die Erweiterung, nie die Leitstelle: jede Anfrage an die Leitstelle nennt es
 * (Einstellung leitstelleModel, sonst LEITSTELLE_DEFAULT_MODEL).
 *
 * Wartet die Leitstelle (ausgelastet, Rechner schläft), legt der Service Worker den
 * Wartestand unter WAIT_KEY in chrome.storage.local ab; jede Oberfläche hört mit onWait zu.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};

  SWT.Providers = {
    DEFAULT: 'leitstelle',
    LLM_TYPES: ['leitstelle', 'lmstudio'],
    WAIT_KEY: 'providerWait',
    // Name der Leitung zwischen Seite und Service Worker
    PAGE_PORT: 'swt-page',
    // Fachgebiet, wie es der Übersetzer als Teil der Richtung führt; ohne Eintrag: allgemein
    SUBJECTS: { automotive: 'Kfz', technical: 'Technik und IT', medical: 'Medizin', legal: 'Recht' },
    // Ohne Vorgabe: die Adresse der eigenen Leitstelle steht in den Einstellungen (mit oder ohne /v1)
    LEITSTELLE_DEFAULT_URL: '',
    // Modell für die Leitstelle, solange in den Einstellungen keines gewählt ist
    LEITSTELLE_DEFAULT_MODEL: 'qwen/qwen3-next-80b',

    LABEL_KEYS: {
      leitstelle: 'providerLeitstelle',
      lmstudio: 'providerLMStudio',
      libretranslate: 'providerLibre'
    },

    /** Gewählter Weg oder die Vorgabe, wenn noch keiner gespeichert ist */
    current(apiType) {
      return apiType || this.DEFAULT;
    },

    /** Läuft der Weg über ein Sprachmodell (Prompts, Fachkontexte, Sprachliste LM)? */
    isLlm(apiType) {
      return this.LLM_TYPES.includes(this.current(apiType));
    },

    /** Versteht der Weg Marken im Satz (<x1>)? Sonst gehen Satzteile einzeln hinaus */
    keepsMarks(apiType) {
      return this.isLlm(apiType);
    },

    subject(context) {
      return this.SUBJECTS[context] || '';
    },

    label(apiType) {
      const key = this.LABEL_KEYS[this.current(apiType)];
      return (key && chrome.i18n.getMessage(key)) || this.current(apiType);
    },

    /** Modell, das die Erweiterung der Leitstelle nennt: die Wahl in den Einstellungen, sonst die Vorgabe */
    leitstelleModel(settings) {
      return (settings?.leitstelleModel || '').trim() || this.LEITSTELLE_DEFAULT_MODEL;
    },

    /** Kennung des Übersetzers für den Zwischenspeicher (Weg und Modell) */
    translatorId(settings) {
      const apiType = this.current(settings.apiType);
      if (apiType === 'leitstelle') return `leitstelle:${this.leitstelleModel(settings)}`;
      if (apiType === 'lmstudio' && settings.lmStudioModel) return `lmstudio:${settings.lmStudioModel}`;
      return apiType;
    },

    /** Ruft callback(wartestand | null) auf, sobald der Service Worker den Wartestand ändert */
    onWait(callback) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[this.WAIT_KEY]) {
          callback(changes[this.WAIT_KEY].newValue || null);
        }
      });
    }
  };
})(globalThis);
