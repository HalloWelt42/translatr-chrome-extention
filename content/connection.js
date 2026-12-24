/**
 * Smart Translator - Leitung der Seite zum Service Worker
 *
 * Eine Anfrage trägt Texte mit Nummern, die Antwort kommt in Teilen: Treffer, sobald sie da sind, zum Schluss was
 * fehlt oder gescheitert ist. Beendet der Browser den Service Worker, verbindet sich die Leitung neu und stellt
 * offene Anfragen noch einmal; Fertiges kommt dann aus dem Speicher.
 */

(function (root) {
  const SWT = root.SWT = root.SWT || {};
  const MAX_RETRIES = 3;

  class Connection {
    constructor() {
      this._open = new Map();
      this._next = 1;
      this._port = null;
    }

    /**
     * @param {'lookup'|'translate'} type nur nachschlagen oder Fehlendes übersetzen
     * @param {{ direction, source, texts }} content
     * @param {(hits: {nr, translation, fresh}[]) => void} onHits
     * @param {AbortSignal} [signal] bestellt nur diese Anfrage ab
     * @returns {Promise<{ missing: number[], failed: {nr, reason}[], error?: string, cancelled?: boolean }>}
     */
    ask(type, content, onHits, signal) {
      return new Promise((resolve) => {
        const id = this._next++;
        signal?.addEventListener('abort', () => this._cancel(id), { once: true });
        this._open.set(id, { message: { type, id, ...content }, onHits, resolve, retries: 0 });
        this._send(id);
      });
    }

    cancelAll() { for (const id of [...this._open.keys()]) this._cancel(id); }

    _cancel(id) {
      const request = this._open.get(id);
      if (!request) return;
      this._open.delete(id);
      try { this._port?.postMessage({ type: 'cancel', id }); } catch { /* Leitung ist schon zu */ }
      request.resolve({ missing: [], failed: [], cancelled: true });
    }

    _connect() {
      if (this._port) return this._port;
      const port = chrome.runtime.connect({ name: SWT.Providers.PAGE_PORT });
      port.onMessage.addListener((m) => this._receive(m));
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        this._port = null;
        this._reconnect();
      });
      this._port = port;
      return port;
    }

    _send(id) {
      const request = this._open.get(id);
      if (!request) return;
      if (!chrome.runtime?.id) return this._finish(id, { error: chrome.i18n?.getMessage?.('errReloadPage') || '' });
      try { this._connect().postMessage(request.message); } catch { this._port = null; this._retry(id); }
    }

    _reconnect() { for (const id of [...this._open.keys()]) this._retry(id); }

    _retry(id) {
      const request = this._open.get(id);
      if (!request) return;
      if (++request.retries > MAX_RETRIES) return this._finish(id, { error: chrome.i18n.getMessage('errWorkerGone') });
      setTimeout(() => this._send(id), 300 * request.retries);
    }

    _receive(message) {
      const request = this._open.get(message.id);
      if (!request) return;
      if (message.type === 'hits') { request.retries = 0; request.onHits(message.hits); }
      else if (message.type === 'end') this._finish(message.id, message);
    }

    _finish(id, { missing = [], failed = [], error }) {
      const request = this._open.get(id);
      this._open.delete(id);
      request?.resolve({ missing, failed, error });
    }
  }

  SWT.Connection = Connection;
})(globalThis);
