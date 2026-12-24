/**
 * Reiner Text: Absätze finden, Zeichnungen stehen lassen, wieder umbrechen (content/plain-text.js)
 */

require('../content/plain-text.js');
const { read, join, wrap } = globalThis.SWT.PlainText;

const pieces = (text) => read(text).parts.map((p) => text.slice(p.start, p.end));
const kinds = (text) => read(text).parts.map((p) => p.kind);

describe('read', () => {
  test('Absätze und Überschriften ohne Einrückung und Nummern', () => {
    const text = '1.  Introduction\n\n   Plants need water, and they need\n   it every single day.\n';
    expect(kinds(text)).toEqual(['heading', 'prose']);
    expect(join(pieces(text)[1])).toBe('Plants need water, and they need it every single day.');
    expect(read(text).parts[1]).toMatchObject({ first: 3, rest: 3 });
  });

  test('Listenpunkte einzeln, das Zeichen bleibt draußen', () => {
    const text = '   o  The first point of the list goes\n      over two lines.\n   o  The second point is short.\n';
    expect(pieces(text).map(join)).toEqual(['The first point of the list goes over two lines.', 'The second point is short.']);
    expect(read(text).parts[0]).toMatchObject({ first: 6, rest: 6 });
  });

  test('Zeichnungen, Tabellen und Grammatik bleiben stehen', () => {
    expect(pieces('   +-----+-----+\n   | one | two |\n   +-----+-----+\n')).toEqual([]);
    expect(pieces('   Name       Type       Meaning\n   version    integer    number\n   length     integer    bytes\n')).toEqual([]);
    expect(pieces('   message = header [ body ]\n')).toEqual([]);
  });

  test('Verzeichnis: nur die Titel', () => {
    expect(pieces('   1. Introduction ............. 2\n   2. Message Format ........... 3\n')).toEqual(['Introduction', 'Message Format']);
  });

  test('Seitenumbruch und Kopfzeilen bleiben stehen', () => {
    expect(pieces('Doe              Standards Track          [Page 1]\n\f\nRFC 9999         Garden Protocol        May 2026\n')).toEqual([]);
  });
});

describe('join und wrap', () => {
  test('Ein Bindestrich am Zeilenende bekommt kein Leerzeichen', () => {
    expect(join('a request-\n   response model')).toBe('a request-response model');
  });

  test('Umbruch auf Breite mit Einzug', () => {
    const [text] = wrap([{ text: 'eins zwei drei vier fünf sechs' }], { width: 14, first: 3, rest: 3 });
    expect(text.split('\n')).toEqual(['eins zwei', '   drei vier', '   fünf sechs']);
  });

  test('Feste Stücke werden nie zerteilt', () => {
    const out = wrap([{ text: 'Siehe ' }, { text: 'RFC 2119 Anhang', fixed: true }, { text: ' für mehr' }], { width: 12, first: 0, rest: 0 });
    expect(out[1]).toBe('RFC 2119 Anhang');
    expect(out.join('').replace(/\s+/g, ' ')).toBe('Siehe RFC 2119 Anhang für mehr');
  });
});
