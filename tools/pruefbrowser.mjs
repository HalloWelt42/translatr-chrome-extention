// Gemeinsames Werkzeug der Prüfstände: startet den Prüf-Chrome mit der Erweiterung und bedient Seiten wie ein Mensch.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Der geteilte Prüf-Browser; PRUEFBROWSER nennt einen anderen Ort
const { oeffneSeite } = await import(process.env.PRUEFBROWSER || path.join(os.homedir(), "Entwicklung/Werkzeuge/Appkern/oberflaeche/werkzeuge/browser.mjs"));

export const HIER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const warte = (ms) => new Promise((r) => setTimeout(r, ms));

export async function starte({ ziel, einstellungen, schluessel }) {
  fs.mkdirSync(ziel, { recursive: true });
  const befunde = [], fehler = [], beginn = Date.now();
  const ok = (was, wahr, mehr = "") => { befunde.push({ was, wahr: Boolean(wahr) }); console.log(`${String(Math.round((Date.now() - beginn) / 1000)).padStart(3)} s ${wahr ? "ok    " : "FEHLER"} ${was}${mehr !== "" && (!wahr || typeof mehr === "string") ? `: ${typeof mehr === "string" ? mehr : JSON.stringify(mehr)}` : ""}`); };
  const seite = await oeffneSeite({ erweiterungen: true, frist: 90000, schalter: ["--enable-unsafe-extension-debugging"] });
  const pruefe = (m, was) => { if (m.error) throw new Error(`${was}: ${m.error.message}`); return m.result; };
  let welt = null, id = null;
  seite.beiEreignis((m) => {
    if (m.method === "Runtime.executionContextCreated" && m.params.context.auxData?.type === "isolated" && m.params.context.origin.startsWith("chrome-extension://")) welt = m.params.context.id;
    if (m.method === "Runtime.executionContextsCleared") welt = null;
    // Nur eigene Fehler zählen; fremde Seiten werfen genug eigene
    if (m.method === "Runtime.exceptionThrown" && JSON.stringify(m.params).includes(`chrome-extension://${id}`)) fehler.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type) && m.params.stackTrace?.callFrames.some((f) => f.url.includes(`chrome-extension://${id}`))) {
      fehler.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
    }
  });
  await seite.rufe("Runtime.enable");
  await seite.rufe("Page.enable");
  id = pruefe(await seite.rufeBrowser("Extensions.loadUnpacked", { path: HIER }), "Erweiterung laden").id;
  const EXT = `chrome-extension://${id}`;

  const b = {
    seite, EXT, ok, befunde, fehler,
    groesse: (breite, hoehe = 900) => seite.rufe("Emulation.setDeviceMetricsOverride", { width: breite, height: hoehe, deviceScaleFactor: 1.5, mobile: false }),
    async gehe(url, ms = 300) {
      // Ein Tab im Hintergrund zeichnet keine Bilder: Mausereignisse und Beobachter hingen dann sekundenlang
      await seite.rufe("Page.bringToFront");
      pruefe(await seite.rufe("Page.navigate", { url }), `öffnen ${url}`);
      await warte(ms);
    },
    async werte(ausdruck, inWelt = false) {
      if (inWelt) for (let i = 0; i < 100 && !welt; i++) await warte(100);
      const r = pruefe(await seite.rufe("Runtime.evaluate", { expression: ausdruck, awaitPromise: true, returnByValue: true, ...(inWelt ? { contextId: welt } : {}) }), "auswerten");
      if (r.exceptionDetails) throw new Error(`${ausdruck.slice(0, 90)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      return r.result.value;
    },
    welt: (ausdruck) => b.werte(ausdruck, true),
    async bis(ausdruck, ms = 8000, inWelt = false) {
      const ende = Date.now() + ms;
      let wert;
      do {
        try { wert = await b.werte(ausdruck, inWelt); } catch { wert = null; }
        if (wert) return wert;
        await warte(100);
      } while (Date.now() < ende);
      return wert;
    },
    async foto(name, ganz = false) {
      const r = pruefe(await seite.rufe("Page.captureScreenshot", { format: "png", captureBeyondViewport: ganz }), "Foto");
      fs.writeFileSync(path.join(ziel, `${name}.png`), Buffer.from(r.data, "base64"));
    },
    async maus(type, p, mehr = {}) { await seite.rufe("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1, ...mehr }); },
    mitte: (ausdruck, inWelt = false) => b.werte(`(() => { const e = ${ausdruck}; if (!e) return null; e.scrollIntoView({ block: "center", behavior: "instant" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, inWelt),
    async klick(ausdruck, { halten = 0 } = {}) {
      const p = await b.mitte(ausdruck);
      if (!p) throw new Error(`nicht gefunden: ${ausdruck}`);
      await b.maus("mouseMoved", p);
      await b.maus("mousePressed", p);
      if (halten) await warte(halten);
      await b.maus("mouseReleased", p);
      await warte(150);
    },
    async setze(werteSync, werteLokal = {}) {
      await b.gehe(`${EXT}/pages/donate.html`);
      await b.werte(`Promise.all([chrome.storage.sync.set(${JSON.stringify(werteSync)}), chrome.storage.local.set(${JSON.stringify(werteLokal)})]).then(() => true)`);
    },
    /** Öffnet eine Adresse in einem zweiten Tab im Hintergrund */
    async zweiterTab(url) { pruefe(await seite.rufeBrowser("Target.createTarget", { url, background: true }), "zweiter Tab"); },
    /** Seitenleiste oder Popup als Seite; "vorderer Tab" ist dabei der mit der Adresse `vorn` */
    async fenster(datei, vorn) {
      if (b._ersatz) await seite.rufe("Page.removeScriptToEvaluateOnNewDocument", { identifier: b._ersatz });
      const source = `if (globalThis.chrome?.tabs) { const frage = chrome.tabs.query.bind(chrome.tabs); chrome.tabs.query = async (q) => q.active ? (await frage({})).filter((t) => t.url?.startsWith(${JSON.stringify(vorn)})) : frage(q); }`;
      b._ersatz = pruefe(await seite.rufe("Page.addScriptToEvaluateOnNewDocument", { source }), "Ersatz").identifier;
      await b.gehe(`${EXT}/${datei}`, 700);
    },
    info: () => b.welt("swtInstance.pageInfo()"),
    /** Wartet, bis auf der Seite nichts mehr läuft */
    async fertig(ms = 20000) {
      await b.bis("Boolean(globalThis.swtInstance?.session)", 8000, true);
      await b.bis("(() => { const s = swtInstance.session; const p = swtInstance.pageInfo(); return s._running === 0 && !s._looking && !p.isTranslating; })()", ms, true);
      return b.info();
    },
    async ende() {
      ok("keine eigenen Fehler in der Konsole", !fehler.length, fehler.slice(0, 5));
      await seite.schliesse();
      const schlecht = befunde.filter((x) => !x.wahr).length;
      console.log(`\n${befunde.length} Befunde, ${schlecht} Fehler, ${Math.round((Date.now() - beginn) / 1000)} s`);
      process.exitCode = schlecht ? 1 : 0;
    }
  };
  ok("Erweiterung geladen", id);
  await warte(500);
  await b.setze(einstellungen, { leitstelleKey: schluessel });
  return b;
}
