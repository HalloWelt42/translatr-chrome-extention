# Smart Translator - Aufbau

## Überblick

```
Webseite                         Hintergrund                       Dienst
scanner -> page-session   --->   page-port
   Abschnitte  | connection         |-- translator-service  --->   Leitstelle -> Übersetzer (Cache, KI)
   einsetzen <-|          <---      |-- browser-translator  --->   LM Studio oder LibreTranslate
                                          IndexedDB
```

Beide Übersetzer im Hintergrund haben dieselbe Schnittstelle: `lookup`, `translate`, `stats`, `sites`, `sources`, `texts`, `preview`, `remove`. Die Webseite und die Seitenleiste wissen nicht, welcher von beiden antwortet.

## Eine Seite übersetzen

1. `scanner.js` läuft die Seite ab und fasst Text mit seinen Verweisen und Auszeichnungen zu Abschnitten zusammen. Verweise werden zu Marken (`<x1>Text</x1>`), Unübersetzbares zu `⟦2⟧`. Quelltext, Adressen und Bezeichner bleiben stehen.
2. `page-session.js` bündelt gleiche Texte und fragt für alle zuerst den Cache (`lookup`).
3. Was fehlt, geht in kleinen Aufträgen an die KI (`translate`): zuerst das Sichtbare, dann bis zweieinhalb Bildschirme voraus, Menüs nach dem Haupttext. Kleine Aufträge zeigen nach wenigen Sekunden etwas und folgen dem Blättern.
4. `segment.js` schreibt die Übersetzung in die vorhandenen Textknoten. Es gibt keine Hüllen um den Text: Seiten mit eigenem Aufbau halten Verweise auf ihre Knoten und gingen sonst kaputt.
5. Passen die Marken einer Übersetzung nicht, wird der Satz einmal in Teilen übersetzt, sonst bleibt das Original.

Ändert sich die Seite (Weiterklicken ohne Neuladen, Nachladen, aufgeklappte Menüs), liest die Sitzung nur die geänderten Stellen neu.

## Reiner Text

`plain-text.js` erkennt in Textseiten (etwa RFCs) Absätze, Listen, Überschriften und Verzeichnisse. Zeichnungen, Tabellen, Grammatik und Seitenköpfe bleiben stehen. Die Übersetzung wird auf die Breite des Dokuments umbrochen und eingerückt.

## Weiterklicken

`follow.js` merkt sich je Tab und Website, dass übersetzt wird (`chrome.storage.session`). `followMode` bestimmt, was die nächste Seite tut: `auto` übersetzt weiter, `cache` zeigt nur Vorhandenes, `off` nichts.

Gemerkt wird der Wunsch des Menschen, nicht der Stand der Sitzung: Begann die Seite mit dem Hinweis "Übersetzung verfügbar" oder gab es eine Störung, übersetzt die nächste trotzdem weiter. Nur wer selbst anhält, bekommt danach nichts mehr übersetzt. Aufträge, deren Texte beim Wechsel verschwunden sind, bestellt die Sitzung einzeln ab, damit die neue Seite sofort an der Reihe ist.

## Zustand der Seite

`shared/page-state.js` leitet aus der Auskunft der Seite ab, welche Knöpfe in Popup und Seitenleiste frei sind.

| Zustand | Bedeutung |
|---------|-----------|
| `unavailable` | Seite antwortet nicht |
| `idle` | nichts begonnen |
| `translating` | läuft |
| `partial` | ein Teil ist übersetzt |
| `translated` | alles ist übersetzt |

## Löschen

Text, Abschnitt, Seite oder Domain: erst die Vorschau mit den Folgen, dann das Löschen genau dieser Auswahl. Texte, die auch andere Seiten benutzen, bleiben. In der Oberfläche löscht eine Sekunde Halten.

## Einstellungen (`shared/storage.js`)

| Name | Vorgabe | Bedeutung |
|------|---------|-----------|
| `apiType` | `leitstelle` | Weg der Übersetzung |
| `wholePage` | `false` | alles sofort statt beim Blättern |
| `followMode` | `auto` | Verhalten beim Weiterklicken |
| `autoLoadCache` | `false` | Vorhandenes beim Öffnen anzeigen |
| `skipCodeBlocks` | `true` | Quelltext auslassen |
| `keepQuotes` | `false` | `<blockquote>` im Original lassen; aus, weil Anleitungen damit ihre Hinweise auszeichnen |

Der Schlüssel der Leitstelle liegt nur in `chrome.storage.local`.

Die Anrede steht fest in `background/prompts.js` (`TONES`), für Deutsch "Sie, sachlich". Sie geht mit jeder Anfrage an den Übersetzer und zählt dort zum Schlüssel im Cache: Eine Änderung lässt alles neu übersetzen. Ein eigener Prompt in den Einstellungen bestimmt die Anrede selbst.
