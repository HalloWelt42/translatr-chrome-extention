/**
 * Smart Translator - Der gemeinsame Übersetzer hinter der Leitstelle
 *
 * Er führt den Speicher aller Übersetzungen und entscheidet selbst, was daraus kommt und was die KI rechnet. Die
 * Erweiterung schickt Texte mit Nummern und bekommt sie mit Nummern zurück; Schlüssel für den Speicher bildet sie nicht.
 *
 * Schnittstelle eines Übersetzungswegs (auch BrowserTranslator):
 *   lookup(content, { onHits, signal })     nur nachschlagen
 *   translate(content, { onHits, signal })  Fehlendes übersetzen
 *   beide liefern { missing: number[], failed: {nr, reason}[] } und werfen bei Störungen
 *   stats, sites, sources, texts, preview, remove  Übersicht und Löschen
 * content: { direction: {von, nach, fachgebiet}, source: {art, adresse, titel} | null, texts: {nr, text, format, abschnitt}[] }
 */

const TranslatorService = {
  POLL_S: 20,
  RETRIES: 3,
  RETRY_MS: 1500,
  PATH: '/v1/uebersetzer/',

  async lookup(content, { onHits, signal }) {
    const answer = await this._call('POST', 'uebersetzungen/abrufen', { body: this._request(content), signal });
    onHits(this._hits(answer.treffer, false));
    return { missing: answer.fehlt, failed: [] };
  },

  async translate(content, { onHits, signal, onAlive = () => {} }) {
    let texts = content.texts;
    for (let round = 0; ; round++) {
      // Ohne Abbruchsignal: sonst ginge die Kennung verloren, und die KI rechnete für niemanden weiter
      const answer = await this._call('POST', 'uebersetzungen/anfordern', { body: this._request({ ...content, texts }) });
      if (signal?.aborted) {
        if (answer.lauf) this._cancel(answer.lauf);
        throw signal.reason;
      }
      onHits(this._hits(answer.treffer, false));
      if (!answer.lauf) {
        if (answer.meldung && answer.fehlt.length) throw new Error(answer.meldung);
        return { missing: answer.fehlt, failed: [] };
      }
      const open = new Set(answer.fehlt);
      const run = await this._follow(answer.lauf, open, { onHits, signal, onAlive });
      if (run) return run;
      // Der Übersetzer wurde neu gestartet und kennt den Lauf nicht mehr: einmal neu anfordern, Fertiges ist gespeichert
      if (round > 0) throw new Error(chrome.i18n.getMessage('errServiceRestarted'));
      texts = texts.filter((t) => open.has(t.nr));
    }
  },

  async _follow(run, open, { onHits, signal, onAlive }) {
    let from = 0;
    try {
      for (;;) {
        const state = await this._call('GET', `laeufe/${run}`, { query: { ab: from, warten_s: this.POLL_S }, signal, retry: true, missingOk: true });
        if (!state) return null;
        onAlive();
        if (state.treffer.length) {
          state.treffer.forEach((t) => open.delete(t.nr));
          onHits(this._hits(state.treffer, true));
        }
        from = state.weiter;
        if (state.zustand === 'laeuft') continue;
        const failed = state.fehler.map((f) => ({ nr: f.nr, reason: f.grund }));
        failed.forEach((f) => open.delete(f.nr));
        if (state.zustand !== 'fertig') throw new Error(state.meldung || chrome.i18n.getMessage('errPageTranslation'));
        return { missing: [...open], failed };
      }
    } catch (e) {
      if (signal?.aborted) this._cancel(run);
      throw e;
    }
  },

  _cancel(run) { this._call('DELETE', `laeufe/${run}`, {}).catch(() => {}); },

  // === Übersicht und Löschen ===

  async stats() {
    const { bestand } = await this._call('GET', 'stand');
    return { texts: bestand.texte, pages: bestand.quellen, bytes: bestand.platte_mb * 1024 * 1024 };
  },

  /** Domains mit der Zahl ihrer Seiten, die größte zuerst; Texte ohne Seite haben keine Domain */
  async sites() {
    const sites = new Map();
    for (const { art, bereich, quellen } of await this._call('GET', 'bereiche')) {
      const key = `${art} ${bereich}`;
      const known = sites.get(key) || { art, site: bereich, pages: 0 };
      sites.set(key, { ...known, pages: known.pages + quellen });
    }
    return [...sites.values()].sort((a, b) => b.pages - a.pages || a.site.localeCompare(b.site));
  },

  async sources({ search = '', site, art, after, limit = 50 } = {}) {
    const list = await this._call('GET', 'quellen', { query: { suche: search, bereich: site, art, weiter: after, grenze: limit } });
    return {
      entries: list.eintraege.map((q) => ({ id: q.kennung, site: q.bereich, address: q.adresse, title: q.titel, texts: q.texte, used: q.benutzt })),
      after: list.weiter
    };
  },

  async texts({ source, after, limit = 50 }) {
    const list = await this._call('GET', `quellen/${source}/texte`, { query: { weiter: after, grenze: limit } });
    return {
      entries: list.eintraege.map((t) => ({ id: t.kennung, section: t.abschnitt, original: t.original, translation: t.fassungen[0]?.uebersetzung || '' })),
      after: list.weiter
    };
  },

  /** @param {{ source?, section?, site?, art?, text? }} choice */
  async preview(choice) {
    const answer = await this._call('POST', 'loeschen/vorschau', { body: this._choice(choice) });
    return { token: answer.kennung, texts: answer.folgen.texte, removed: answer.folgen.texte_weg, kept: answer.folgen.bleiben_gemeinsam + answer.folgen.bleiben_von_hand };
  },

  async remove(token) {
    let job = await this._call('POST', 'loeschen', { body: { vorschau: token } });
    while (job.zustand === 'wartet' || job.zustand === 'laeuft') {
      await new Promise((r) => setTimeout(r, 150));
      job = await this._call('GET', `auftraege/${job.id}`, { retry: true });
    }
    if (job.zustand !== 'fertig') throw new Error(job.fehler || chrome.i18n.getMessage('errDelete'));
    return { removed: job.ergebnis?.texte ?? 0 };
  },

  _choice({ source, section, site, art, text }) {
    if (text) return { text, auch_gemeinsame: true };
    if (source) return section === undefined ? { quelle: source } : { quelle: source, abschnitt: section };
    return { art, bereich: site };
  },

  // === Leitung ===

  _request({ direction, source, texts }) {
    const ton = toneFor(direction.nach);
    return { richtung: direction, quelle: source, texte: texts, ...(ton && { hinweise: { ton } }) };
  },

  _hits(list, fresh) { return list.map((t) => ({ nr: t.nr, translation: t.uebersetzung, fresh })); },

  async _call(method, path, { body, query, signal, retry = false, missingOk = false } = {}) {
    const settings = await chrome.storage.sync.get(['leitstelleUrl', 'leitstelleModel']);
    const configError = LeitstelleTransport.configError(settings);
    if (configError) throw LeitstelleTransport.fatal(configError);
    const key = await LeitstelleTransport.key();
    if (!key) throw LeitstelleTransport.fatal(chrome.i18n.getMessage('errLeitstelleNoKey'));
    const base = LeitstelleTransport.baseUrl(settings.leitstelleUrl);
    const params = Object.entries(query || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
    const url = `${base}${this.PATH}${path}${params.length ? `?${new URLSearchParams(params)}` : ''}`;

    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetch(url, { method, headers: LeitstelleTransport.headers(key), body: body && JSON.stringify(body), signal });
      } catch (e) {
        if (signal?.aborted) throw e;
        if (retry && attempt < this.RETRIES) { await new Promise((r) => setTimeout(r, this.RETRY_MS)); continue; }
        throw LeitstelleTransport.fatal(chrome.i18n.getMessage('errLeitstelleUnreachable', [base]));
      }
      if (response.ok) return response.status === 204 ? null : response.json();
      if (response.status === 404 && missingOk) return null;
      if (response.status >= 500 && retry && attempt < this.RETRIES) { await new Promise((r) => setTimeout(r, this.RETRY_MS)); continue; }
      throw await this._error(response);
    }
  },

  async _error(response) {
    const data = await response.json().catch(() => ({}));
    if (data.error) return LeitstelleTransport.toError(response.status, data.error);
    const detail = typeof data.detail === 'string' ? data.detail : data.detail?.[0]?.msg;
    return new Error(chrome.i18n.getMessage('errLeitstelleFailed', [String(response.status), detail || '']));
  }
};
