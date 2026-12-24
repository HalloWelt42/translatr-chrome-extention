/**
 * Smart Translator - Leitung der Seiten (Gegenstück zu content/connection.js)
 *
 * Jede Anfrage einer Seite läuft für sich; schließt die Seite oder bricht jemand ab, enden auch ihre Aufträge bei der KI.
 */

function translatorFor(settings) {
  return SWT.Providers.current(settings.apiType) === 'leitstelle' ? TranslatorService : BrowserTranslator;
}

function servePages() {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SWT.Providers.PAGE_PORT) return;
    const running = new Map();        // Nummer der Anfrage -> AbortController
    let open = true;
    const send = (message) => { if (open) try { port.postMessage(message); } catch { open = false; } };
    port.onDisconnect.addListener(() => { open = false; running.forEach((abort) => abort.abort()); });
    port.onMessage.addListener(async (message) => {
      if (message.type === 'cancel') return void running.get(message.id)?.abort();
      const { type, id, direction, source, texts } = message;
      const abort = new AbortController();
      running.set(id, abort);
      const { signal } = abort;
      try {
        const translator = translatorFor(await chrome.storage.sync.get('apiType'));
        const counts = { cached: 0, fresh: 0 };
        const end = await translator[type === 'translate' ? 'translate' : 'lookup']({ direction, source, texts }, {
          signal,
          onHits: (hits) => {
            if (!hits.length) return;
            counts[hits[0].fresh ? 'fresh' : 'cached'] += hits.length;
            send({ type: 'hits', id, hits });
          },
          // Ein Lebenszeichen über die Leitung hält den Service Worker wach, solange die KI rechnet
          onAlive: () => send({ type: 'alive', id })
        });
        countTexts(counts);
        send({ type: 'end', id, ...end });
      } catch (e) {
        if (!signal.aborted) send({ type: 'end', id, missing: [], failed: [], error: e.message });
      } finally {
        running.delete(id);
      }
    });
  });
}
