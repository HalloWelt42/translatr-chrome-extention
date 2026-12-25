/**
 * Zugang zum gemeinsamen Übersetzer (background/translator-service.js) gegen nachgebaute Antworten
 */

const { loadBackground, i18nMock, PROVIDER_SCRIPTS } = require('./load-background');

const content = { direction: { von: 'en', nach: 'de', fachgebiet: '' }, source: { art: 'seite', adresse: 'https://a.test/x' }, texts: [{ nr: 0, text: 'Hi' }, { nr: 1, text: 'You' }] };
const hit = (nr, text) => ({ nr, uebersetzung: text, modell: 'm', herkunft: 'ki', kennung: 'k' });
const run = (values) => ({ kennung: 'l', zustand: 'laeuft', meldung: '', gesamt: 2, treffer: [], weiter: 0, fehler: [], ...values });

let calls, answers, service;

beforeEach(() => {
  calls = [];
  answers = [];
  const fetchMock = async (url, { method, body, signal }) => {
    calls.push(`${method} ${url.replace('https://l.test/v1/uebersetzer/', '')}`);
    calls.bodies = [...(calls.bodies || []), body && JSON.parse(body)];
    const next = answers.shift();
    if (typeof next === 'function') return next(signal);
    const [status, data] = next;
    return { ok: status < 400, status, json: async () => data };
  };
  const evaluate = loadBackground({
    fetch: fetchMock, URLSearchParams,
    chrome: { i18n: i18nMock(), storage: { sync: { get: async () => ({ leitstelleUrl: 'https://l.test/v1' }) }, local: { get: async () => ({ leitstelleKey: 'geheim' }) } } }
  }, [...PROVIDER_SCRIPTS, 'background/translator-service.js']);
  service = evaluate('TranslatorService');
  service.RETRY_MS = 1;
});

const translate = async (signal = new AbortController().signal) => {
  const hits = [];
  const end = await service.translate(content, { signal, onHits: (h) => hits.push(...h) });
  return { hits, end };
};

test('Nachschlagen: Treffer und Fehlendes', async () => {
  answers.push([200, { treffer: [hit(0, 'Hallo')], fehlt: [1] }]);
  const hits = [];
  const end = await service.lookup(content, { onHits: (h) => hits.push(...h) });
  expect(hits).toEqual([{ nr: 0, translation: 'Hallo', fresh: false }]);
  expect(end).toEqual({ missing: [1], failed: [] });
});

test('Deutsch bekommt beim Nachschlagen und Übersetzen dieselbe feste Anrede, andere Sprachen keine', async () => {
  const empty = [200, { treffer: [], fehlt: [] }];
  answers.push(empty, empty, empty);
  await service.lookup(content, { onHits: () => {} });
  await translate();
  await service.lookup({ ...content, direction: { von: 'de', nach: 'en', fachgebiet: '' } }, { onHits: () => {} });
  expect(calls.bodies.map((b) => b.hinweise)).toEqual([{ ton: 'Sie, sachlich' }, { ton: 'Sie, sachlich' }, undefined]);
});

test('Übersetzen: erst der Speicher, dann der Lauf in Teilen', async () => {
  answers.push([200, { treffer: [hit(0, 'Hallo')], fehlt: [1], lauf: 'l' }], [200, run()], [200, run({ zustand: 'fertig', treffer: [hit(1, 'Du')], weiter: 1 })]);
  const { hits, end } = await translate();
  expect(hits.map((h) => [h.nr, h.fresh])).toEqual([[0, false], [1, true]]);
  expect(end).toEqual({ missing: [], failed: [] });
  expect([...calls]).toEqual(['POST uebersetzungen/anfordern', 'GET laeufe/l?ab=0&warten_s=20', 'GET laeufe/l?ab=0&warten_s=20']);
});

test('Gescheiterte Texte kommen mit Grund zurück', async () => {
  answers.push([200, { treffer: [], fehlt: [0, 1], lauf: 'l' }], [200, run({ zustand: 'fertig', treffer: [hit(0, 'Hallo')], fehler: [{ nr: 1, grund: 'Marke fehlt' }] })]);
  expect((await translate()).end).toEqual({ missing: [], failed: [{ nr: 1, reason: 'Marke fehlt' }] });
});

test('Übersetzer neu gestartet: nur das Offene noch einmal', async () => {
  answers.push([200, { treffer: [], fehlt: [0, 1], lauf: 'l' }], [200, run({ treffer: [hit(0, 'Hallo')], weiter: 1 })], [404, { detail: 'weg' }],
    [200, { treffer: [], fehlt: [1], lauf: 'm' }], [200, run({ zustand: 'fertig', treffer: [hit(1, 'Du')], weiter: 1 })]);
  const { hits } = await translate();
  expect(hits.map((h) => h.nr)).toEqual([0, 1]);
  expect(calls.bodies[3].texte.map((t) => t.nr)).toEqual([1]);
});

test('Abbrechen beendet den Lauf bei der KI', async () => {
  const abort = new AbortController();
  answers.push([200, { treffer: [], fehlt: [0, 1], lauf: 'l' }],
    (signal) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error('abort'))); abort.abort(); }), [204, null]);
  await expect(translate(abort.signal)).rejects.toThrow('abort');
  await new Promise((r) => setTimeout(r, 5));
  expect(calls.at(-1)).toBe('DELETE laeufe/l');
});

test('Abbruch mitten im Anfordern: der Lauf wird trotzdem abbestellt', async () => {
  const abort = new AbortController();
  answers.push((signal) => new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('abort')));
    setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ treffer: [], fehlt: [0, 1], lauf: 'l' }) }), 5);
    abort.abort();
  }), [204, null]);
  await expect(translate(abort.signal)).rejects.toThrow();
  await new Promise((r) => setTimeout(r, 15));
  expect([...calls]).toEqual(['POST uebersetzungen/anfordern', 'DELETE laeufe/l']);
});

test('Kurze Aussetzer beim Warten werden wiederholt, eine Anforderung nicht', async () => {
  answers.push([200, { treffer: [], fehlt: [0, 1], lauf: 'l' }], [503, {}], [200, run({ zustand: 'fertig', treffer: [hit(0, 'a'), hit(1, 'b')] })]);
  expect((await translate()).hits).toHaveLength(2);
  answers.push([503, { error: { code: 'dienst_nicht_erreichbar', message: 'aus' } }]);
  await expect(translate()).rejects.toThrow('errLeitstelleFailed|503|aus');
});

test('Fehlendes Recht wird als solches gemeldet', async () => {
  answers.push([403, { error: { code: 'faehigkeit_nicht_erlaubt', message: 'uebersetzen' } }]);
  await expect(translate()).rejects.toMatchObject({ fatal: true, message: 'errLeitstelleForbidden|uebersetzen' });
});

test('Domains verschiedener Apps zählen zusammen, die größte zuerst', async () => {
  answers.push([200, [{ app: 'A', art: 'seite', bereich: 'a.test', quellen: 2 }, { app: 'A', art: 'seite', bereich: 'b.test', quellen: 3 }, { app: 'B', art: 'seite', bereich: 'a.test', quellen: 4 }]]);
  expect(await service.sites()).toEqual([{ art: 'seite', site: 'a.test', pages: 6 }, { art: 'seite', site: 'b.test', pages: 3 }]);
});

test.each([
  ['Text', { text: 't' }, { text: 't', auch_gemeinsame: true }],
  ['Seite', { source: 'q' }, { quelle: 'q' }],
  ['Abschnitt', { source: 'q', section: 'Kapitel' }, { quelle: 'q', abschnitt: 'Kapitel' }],
  ['Domain', { site: 'a.test', art: 'seite' }, { art: 'seite', bereich: 'a.test' }]
])('Löschen nach Zuordnung: %s', async (_, choice, expected) => {
  answers.push([200, { kennung: 'v', folgen: { texte: 5, texte_weg: 3, bleiben_gemeinsam: 1, bleiben_von_hand: 1 } }]);
  expect(await service.preview(choice)).toEqual({ token: 'v', texts: 5, removed: 3, kept: 2 });
  expect(calls.bodies[0]).toEqual(expected);
});
