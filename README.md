# Smart Web Translator

Browser-Erweiterung (Manifest V3) für Übersetzungen über die eigene Leitstelle; ohne eigene Leitstelle alternativ mit LM Studio direkt oder LibreTranslate.

![Bildschirmfoto 2026-04-04 um 03.49.26.png](media/Bildschirmfoto%202026-04-04%20um%2003.49.26.png)


## Ergenisse Beispiel mit svelte-Doku

### Original

![Bildschirmfoto 2026-04-04 um 05.12.12.png](media/Bildschirmfoto%202026-04-04%20um%2005.12.12.png)

### mit LM Studio und Qwen3.5 80b

![Bildschirmfoto 2026-04-04 um 05.11.49.png](media/Bildschirmfoto%202026-04-04%20um%2005.11.49.png)

## Voraussetzungen

Vorgabe ist die eigene **Leitstelle**: sie vermittelt die Übersetzung an das passende Sprachmodell im Heimnetz (Fassade im OpenAI-Format, Schlüssel der Anwendung als Bearer). In der Erweiterung werden Adresse und Schlüssel eingetragen, das Modell ist vorbelegt; der Schlüssel bleibt im lokalen Speicher des Browsers.

Ohne eigene Leitstelle wird eines der folgenden Übersetzungs-Backends benötigt (nicht enthalten):

- **[LibreTranslate](https://github.com/LibreTranslate/LibreTranslate)** - Open-Source Übersetzungsserver, selbst gehostet oder öffentliche Instanz ([Installationsanleitung für Raspberry Pi](https://github.com/HalloWelt42/raspberry_pi_projects/tree/main/libretranslate_projekt))
- **[LM Studio](https://lmstudio.ai/)** - Lokales LLM mit OpenAI-kompatibler API (für Fachübersetzungen mit Kfz, IT, Medizin, Recht)

## Funktionen

- **Seite übersetzen** - Übersetzt zuerst, was zu sehen ist, und beim Blättern das Nächste; auf Wunsch die ganze Seite sofort
- **Weiterklicken** - Die nächste Seite derselben Website übersetzt sich von selbst weiter, wahlweise nur aus dem Cache oder gar nicht
- **Umschalten** - Zwischen Original und Übersetzung, ohne neu zu laden; das Original steht danach wieder genau da
- **Texte und RFCs** - Reine Textseiten behalten Einrückung, Umbruch, Zeichnungen und Tabellen
- **Auswahl übersetzen** - Text markieren, Symbol anklicken
- **Cache** - Was einmal übersetzt ist, kommt sofort wieder; Übersicht nach Domain, Seite, Abschnitt und Text, Löschen auf jeder Ebene
- **Seitenleiste** - Texte übersetzen, Seite steuern, Cache verwalten
- **Fachgebiete** - Kfz, Technik und IT, Medizin, Recht (mit Sprachmodell)
- **Original beim Überfahren**, **Vorlesen**, **Export** als Markdown oder Text

## Installation

1. `chrome://extensions` öffnen
2. "Entwicklermodus" aktivieren
3. "Entpackte Erweiterung laden"
4. Diesen Ordner auswählen

## Einstellungen

### Übersetzungs-Backend

Leitstelle, LibreTranslate und LM Studio werden als Accordion-Panels konfiguriert. Das aktive Backend ist aufgeklappt, die anderen eingeklappt. Klick auf den Header wechselt.

- **Leitstelle** (Vorgabe): Adresse und Schlüssel eintragen, "Verbindung prüfen", Modell wählen (Vorgabe `qwen/qwen3-next-80b`, festgelegt in `shared/providers.js`). Die Erweiterung nennt das Modell bei jeder Anfrage; die Leitstelle wählt nie selbst eines und lehnt Anfragen ohne Modell mit `modell_fehlt` ab. Ist sie ausgelastet oder schläft der Rechner mit dem Modell, wartet die Erweiterung und zeigt den Grund an.
- **LibreTranslate**: Server-URL eingeben, optional API-Key
- **LM Studio**: Server-URL eingeben, Modell auswählen
- Temperatur, Max Tokens und Sprachliste gelten für beide Sprachmodell-Wege (Leitstelle und LM Studio)

### Übersetzungs-Cache

Mit der Leitstelle liegt der Cache beim gemeinsamen Übersetzer dahinter und gilt für alle Geräte. Er entscheidet je Text, ob die Antwort schon vorliegt oder die KI rechnet. Mit LM Studio direkt oder LibreTranslate liegt der Cache in diesem Browser (IndexedDB).

## Projektstruktur

```
manifest.json
service-worker.js                 # Hintergrund: Nachrichten, Kontextmenü, einzelne Begriffe
content/                          # Läuft in der Webseite
  plain-text.js                   # Reiner Text: Absätze finden, wieder umbrechen
  segment.js                      # Ein Abschnitt: lesen, Übersetzung einsetzen, zurücknehmen
  scanner.js                      # Zerlegt die Seite in Abschnitte
  connection.js                   # Leitung zum Hintergrund
  page-session.js                 # Ablauf einer Seite: Cache fragen, übersetzen, blättern, umschalten
  page-control.js                 # Verbindet Ablauf, Anzeige und Einstellungen
  translator.js, translator-ui.js # Auswahl, Karte, Fortschritt
  translator-export.js            # Export
background/
  page-port.js                    # Leitung zur Seite
  translator-service.js           # Gemeinsamer Übersetzer hinter der Leitstelle
  browser-translator.js           # Übersetzer und Cache in diesem Browser
  follow.js                       # Merkt sich je Tab, ob weiter übersetzt wird
  providers/                      # Leitstelle, LM Studio, LibreTranslate
shared/                           # Einstellungen, Zustand der Seite, Symbole, Meldungen
popup/, pages/                    # Popup, Seitenleiste, Einstellungen, Anleitung
tests/                            # Jest
tools/                            # Prüfstand im echten Browser
```

Näheres: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Prüfen

```
npm test                          # Jest
node tools/pruefstand.mjs         # Prüf-Browser gegen eine nachgestellte Leitstelle
node tools/pruefweb.mjs --seite name=https://...   # echte Seite über die eigene Leitstelle
```

## Lizenz

**Nicht-kommerzielle Nutzung** - Siehe [LICENSE](LICENSE) · [Datenschutz](PRIVACY.md) · [Nutzungsbedingungen](TERMS.md)

Erlaubt: Private Nutzung, Installation, persönliche Anpassungen, Teilen mit Quellenangabe

Verboten: Kommerzielle Nutzung, Verkauf, Einbindung in kommerzielle Produkte

---

![Bildschirmfoto 2026-04-04 um 03.48.40.png](media/Bildschirmfoto%202026-04-04%20um%2003.48.40.png)

![Bildschirmfoto 2026-04-04 um 03.48.55.png](media/Bildschirmfoto%202026-04-04%20um%2003.48.55.png)

---

## Unterstützen

Smart Translator ist ein privates Open-Source-Projekt. Kein Tracking, keine Werbung, keine Kompromisse.

Wenn dir das Projekt gefällt, kannst du über die Danke-Seite in der Extension "Danke sagen" - oder direkt hier:

[![Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/HalloWelt42)

**Crypto:**

| Coin | Adresse |
|------|---------|
| BTC | `bc1qnd599khdkv3v3npmj9ufxzf6h4fzanny2acwqr` |
| DOGE | `DL7tuiYCqm3xQjMDXChdxeQxqUGMACn1ZV` |
| ETH | `0x8A28fc47bFFFA03C8f685fa0836E2dBe1CA14F27` |

Copyright (c) 2025-2026 HalloWelt42
