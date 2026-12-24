/**
 * Zustand der Seite für Popup und Seitenleiste (shared/page-state.js)
 */

require('../shared/page-state.js');
const { PageState } = globalThis.SWT;

const info = (values) => ({ isTranslating: false, isTranslated: false, translatedCount: 0, remaining: 0, ...values });

describe('PageState.derive', () => {
  test.each([
    ['keine Auskunft', null, 'unavailable'],
    ['nichts begonnen', info(), 'idle'],
    ['läuft', info({ isTranslating: true, translatedCount: 5, remaining: 15 }), 'translating'],
    ['läuft schlägt fertig', info({ isTranslating: true, isTranslated: true }), 'translating'],
    ['fertig', info({ isTranslated: true, translatedCount: 20 }), 'translated'],
    ['teilweise', info({ translatedCount: 10, remaining: 5 }), 'partial'],
    ['angehalten vor dem ersten Text', info({ remaining: 5 }), 'partial']
  ])('%s', (_, given, expected) => expect(PageState.derive(given)).toBe(expected));
});

describe('PageState.deriveActions', () => {
  const enabled = (given) => Object.entries(PageState.deriveActions(given)).filter(([, a]) => a.enabled).map(([name]) => name);

  test.each([
    ['keine Auskunft: alles gesperrt', null, []],
    ['nichts begonnen', info(), ['translate']],
    ['etwas im Speicher', info({ cacheAvailable: true }), ['translate', 'loadCache']],
    ['läuft: nur umschalten', info({ isTranslating: true, translatedCount: 5, remaining: 5 }), ['view']],
    ['teilweise: fortsetzen und umschalten', info({ translatedCount: 5, remaining: 5 }), ['continue', 'view']],
    ['fertig: umschalten', info({ isTranslated: true, translatedCount: 5 }), ['view']],
    ['Original gezeigt: zurück oder weiter übersetzen', info({ translatedCount: 5, remaining: 5, showsOriginal: true }), ['translate', 'view']]
  ])('%s', (_, given, expected) => expect(enabled(given)).toEqual(expected));

  test('Die Zahl am Fortsetzen nennt, was offen ist', () => {
    expect(PageState.deriveActions(info({ translatedCount: 5, remaining: 7 })).continue.badge).toBe('7');
    expect(PageState.deriveActions(info({ isTranslated: true, translatedCount: 5 })).continue.badge).toBe('');
  });

  test('Die Karte weiß, was gerade gezeigt wird', () => {
    expect(PageState.deriveActions(info({ isTranslated: true })).view.shows).toBe('translation');
    expect(PageState.deriveActions(info({ isTranslated: true, showsOriginal: true })).view.shows).toBe('original');
  });
});
