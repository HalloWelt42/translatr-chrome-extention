// Prüfung an echten Webseiten über die echte Leitstelle. Was dabei gespeichert wird, bleibt im gemeinsamen Speicher, bis es
// mit --raeumen wieder gelöscht wird (nur die Quellen dieses Laufs).
//   LEITSTELLE_URL=https://... LEITSTELLE_SCHLUESSEL_DATEI=~/... node tools/pruefweb.mjs --ziel <ordner> --seite <name>=<adresse> [--ganz] [--raeumen]
import fs from "node:fs";
import path from "node:path";
import { starte, warte } from "./pruefbrowser.mjs";

const arg = (n, vorgabe) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : vorgabe; };
const [name, adresse] = arg("seite").split(/=(.*)/s);
const ziel = path.resolve(arg("ziel", "pruefstand/web"));
const schluessel = fs.readFileSync(process.env.LEITSTELLE_SCHLUESSEL_DATEI, "utf8").trim();
const b = await starte({ ziel, schluessel, einstellungen: { apiType: "leitstelle", leitstelleUrl: process.env.LEITSTELLE_URL, wholePage: process.argv.includes("--ganz") } });
const { ok } = b;
// Alles Sichtbare als Text, dazu Bau und Bild der Seite zum Vergleich
const ABZUG = `(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const t = []; while (w.nextNode()) if (!w.currentNode.parentElement.closest('script,style,.swt-ui')) t.push(w.currentNode.data); return t.join('').replace(/\\s+/g, ' '); })()`;
const HOEHE = "document.documentElement.scrollHeight";
const BREITE = "document.documentElement.scrollWidth - document.documentElement.clientWidth";
const PAARE = `[...swtInstance.session.units.values()].filter((u) => u.state === 'done').map((u) => [u.text, u.translation])`;

try {
  await b.groesse(1200, 850);
  let t = Date.now();
  await b.gehe(adresse, 500);
  await b.fertig(30000);
  const vorher = { text: await b.werte(ABZUG), hoehe: await b.werte(HOEHE), breite: await b.werte(BREITE) };
  await b.foto(`${name}-1-original`);
  t = Date.now();
  await b.welt("swtInstance.startPage({ translate: true }).then((r) => { globalThis.__start = r; }), true");
  await b.bis("swtInstance.session.status.done > 0", 40000, true);
  const erste = Date.now() - t;
  const frisch = await b.bis("swtInstance.session.status.counts.fresh > 0 || !swtInstance.session.status.working", 30000, true) && Date.now() - t;
  const info = await b.fertig(Number(arg("frist", "20")) * 1000);
  await warte(300);
  await b.foto(`${name}-2-deutsch`);
  ok("übersetzt", info.translatedCount > 0 && !info.error, `${info.translatedCount} Texte, erste nach ${(erste / 1000).toFixed(1)} s, erste neue nach ${(frisch / 1000).toFixed(1)} s, alle sichtbaren nach ${((Date.now() - t) / 1000).toFixed(1)} s, offen ${info.remaining}, gescheitert ${info.failed} ${info.error || ""}`);
  ok("kein Querrollen durch die Übersetzung", (await b.werte(BREITE)) <= vorher.breite + 2, [vorher.breite, await b.werte(BREITE)]);
  const scheitern = await b.welt("[...swtInstance.session.units.values()].filter((u) => u.state === 'failed').map((u) => [u.reason, u.text.slice(0, 160)])");
  if (scheitern.length) console.log("gescheitert:", JSON.stringify(scheitern.slice(0, 5), null, 1));

  // Blättern
  await b.werte("scrollBy({ top: innerHeight * 3, behavior: 'instant' }), true");
  await warte(500);
  const danach = await b.fertig(15000);
  await b.foto(`${name}-3-geblaettert`);
  ok("Blättern übersetzt weiter", danach.translatedCount > info.translatedCount || (await b.welt("swtInstance.session.status.ahead")) === 0, `${info.translatedCount} -> ${danach.translatedCount}`);
  const offen = await b.welt("[...swtInstance.session.units.values()].filter((u) => u.state !== 'done').map((u) => [u.state, u.text.slice(0, 80), u.segments.size, [...u.segments][0]?.container.tagName])");
  if (offen.length) console.log(`offen ${offen.length}:`, JSON.stringify(offen.slice(0, 4)));
  const paare = await b.welt(PAARE);
  fs.writeFileSync(path.join(ziel, `${name}-paare.json`), JSON.stringify(paare, null, 1));

  // Umschalten
  await b.werte("scrollTo({ top: 0, behavior: 'instant' }), true");
  await b.welt("swtInstance.showView('original'), true");
  await warte(400);
  const original = await b.werte(ABZUG);
  // Ändert die Seite sich selbst (lädt nach), zählt, ob jede eigene Stelle wieder ihr Original zeigt
  const falsch = await b.welt("[...swtInstance.session.units.values()].flatMap((u) => [...u.segments]).filter((s) => s.connected && (s.showing !== 'original' || [...s._original].some(([n, t]) => n.isConnected && n.data !== t))).map((s) => s.text.slice(0, 80))");
  ok("Original steht wieder genau da", original === vorher.text || !falsch.length, falsch.slice(0, 3));
  if (original !== vorher.text) console.log("  die Seite hat sich selbst geändert,", unterschied(vorher.text, original).slice(0, 260));
  await b.welt("swtInstance.showView('translation'), true");
  await warte(500);
  ok("wieder Übersetzung", (await b.werte(ABZUG)) !== vorher.text);

  // Neu laden: aus dem Speicher
  await b.fertig(5000);
  t = Date.now();
  await b.gehe(adresse, 0);
  await b.bis("swtInstance?.session?.status.done > 0", 20000, true);
  const neu = await b.info();
  ok("Neu geladen: aus dem Speicher", neu.counts?.cache > 0, `${neu.counts?.cache} aus dem Speicher nach ${((Date.now() - t) / 1000).toFixed(1)} s samt Laden`);

  const weiter = arg("weiter");
  if (weiter) {
    await b.fertig(20000);
    await b.klick(weiter);
    await b.bis(`location.href.split('#')[0] !== ${JSON.stringify(adresse)}`, 8000);
    await warte(1200);
    const folge = await b.fertig(40000);
    await b.foto(`${name}-4-weiter`);
    ok("Weiterklicken übersetzt die nächste Seite", folge.translatedCount > 0, `${await b.werte("location.href")}: ${folge.translatedCount} Texte`);
  }
} catch (e) {
  ok("läuft durch", false, e.stack);
}
if (process.argv.includes("--raeumen")) {
  await b.gehe(`${b.EXT}/pages/donate.html`);
  const weg = await b.werte(`(async () => {
    const frage = async (ask, w) => { const r = await chrome.runtime.sendMessage({ action: 'MEMORY', ask, with: w }); if (!r.success) throw new Error(r.error); return r.result; };
    const site = ${JSON.stringify(new URL(adresse).hostname)};
    let n = 0;
    for (const q of (await frage('sources', { site, art: 'seite', limit: 100 })).entries) n += (await frage('remove', (await frage('preview', { source: q.id })).token)).removed;
    return n; })()`);
  console.log(`geräumt: ${weg} Texte`);
}
await b.ende();

function unterschied(x, y) {
  if (x === y) return "";
  let i = 0;
  while (x[i] === y[i] && i < x.length) i++;
  return `ab ${i}: ${JSON.stringify(x.slice(i - 40, i + 80))} statt ${JSON.stringify(y.slice(i - 40, i + 80))}`;
}
