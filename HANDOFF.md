# Handoff: Last Light – Santorini

Stand: 30.12.2026. 73/73 Tests und `npm run build` laufen durch, keine angefangene Arbeit offen.
Aufbau, Steuerung und Quellen stehen in der [README](./README.md), hier steht nur, was man sonst nicht sieht.

## Worum es geht

Zombie-Shooter im Browser (Three.js r182), solo oder mit bis zu vier Spielern im Splitscreen. Der User will einen Look
**in Richtung Apex Legends**: realistisch, nicht cartoonig, aber flüssig auf seiner **RTX 2070 Super**.

## Der User

- Schreibt locker und direkt, meist Deutsch. Kurz antworten, konkret sagen, wie er es testen kann.
- Er beurteilt nach Aussehen und Gefühl. Änderungen an Optik oder Bewegung immer im echten Spiel ansehen
  (Screenshots, auch im Splitscreen), Tests allein reichen nicht.
- Modelle nicht von Hand in Blender bauen, das ist früher gescheitert. Gute freie Assets und Mocap nehmen.
- Keine Mai-Code-Modelle verwenden.

## Zuletzt fertig geworden

- **Dunkler**: Mond, Himmelslicht und Umgebungslicht stark gesenkt (`src/night.js`, `environmentIntensity` in `src/main.js`),
  13 statt 21 Laternen an (`dead: true` bzw. `lit = false` in `src/world.js`), weniger helle Fenster und Türlampen. Der User
  will unbeleuchtete Ecken wirklich dunkel. Der Mondrand der Zombies (`moonRim`) muss dazu passen, sonst leuchten sie blau.
- **Burster**: visiert 0,4 s an, sieht Spieler bis 26 m (`LOCK_TIME`, `LOCK_RANGE`), rennt mit 5,9 m/s.
  Tödlicher Körpertreffer (auch Messer) zündet die Weste zu 80 % (`VEST_CHANCE`, `setsOffVest`), Kopf- und Gliedmaßentreffer nie.
- **Explosion** (`src/zombieBehavior.js`): Spieler 95 Schaden bis 2,2 m, fallend auf 20 bei 6 m. Zombies bis 3,6 m 100 Schaden,
  weiter außen nur Gliedmaßen (`blastWounds`, ein Arm bleibt immer). Explosionen laufen erst nach der Zombie-Schleife,
  weil sie andere Zombies aus der Liste nehmen.
- Der Ladebildschirm zeichnet Figuren, Explosion und Trümmer einmal mit eigener Kamera (`warmCamera`). Die Menükamera sieht
  den Platz nicht mehr; ohne die eigene Kamera ruckelte die erste Explosion fast 400 ms.

- **Einstellungen in Reitern** (`#settings`, `src/settingsScreen.js`): Graphics, Sound, Controls, Game. Erreichbar über Esc und
  das Hauptmenü. Solange der Sound-Reiter offen ist, läuft der Ton auch in der Pause, damit man die Regler hört.
- **Einstellungen als Datei** (`settings-store.js`, `src/settingsStore.js`): Der Browser merkt sich Einstellungen nur pro Adresse,
  also getrennt für 5173, 5174, `localhost` und jeden Browser. Deshalb schreibt der Vite-Server sie zusätzlich nach
  `settings.local.json` im Projektordner (`GET`/`PUT /settings`, auch bei `npm run preview`). Beim Laden zählt der neuere Stand
  (`savedAt`) aus Datei und Browser; war die Datei hinten, wird sie nachgezogen. Gespeichert wird nur bei Änderungen, 0,4 s
  gesammelt und beim Verlassen der Seite sofort. Die Datei ist lesbar und von Hand änderbar, Löschen setzt nichts zurück,
  solange der Browser noch seinen Stand hat. Auch die Wahl „2 Player / Solo“ (`settings.squad`) wird jetzt gemerkt.
  Achtung: Nach Änderungen an `vite.config.js` oder den Plugins lädt Vite die Seite beim ersten Aufruf einmal von selbst neu.
- **Splitscreen für 3 und 4 Spieler**: `splitScreen(count)` in `src/gameplay.js` liefert je Spieler ein Rechteck (2: übereinander,
  3: oben einer groß, unten zwei, 4: Viertel). `player.view` steuert Viewport (`viewport()` in `src/main.js`), Kamera-Seitenverhältnis
  und HUD; der Nachbearbeitungs-Shader (`src/presentation.js`) bekommt die Rechtecke über `setViews` und liest nie aus einem
  fremden Bild. Bei vier Spielern sitzt die Wellenanzeige klein in der Bildmitte (`#hud[data-players="4"]`), sonst oben.
  Spieler 3 und 4 (Onyx, Iris) haben keine Tasten und brauchen einen Controller (`KEYBOARD_PLAYERS` in `src/gamepads.js`);
  reichen die Pads nicht, bekommen sie zuerst eins, Spieler 2 nimmt dann die Pfeiltasten. Sie benutzen dieselben zwei
  Figuren wie Spieler 1 und 2. Es bleibt bei zwei Lichtern für alle Mündungsfeuer (`updateFlashLights`), die hellsten zuerst.
  Gemessen bei 1920×1072, „High“, 38 Zombies: 2 Spieler rund 63 FPS, 3 Spieler 44, 4 Spieler 40–55 (CPU 17–19 ms, GPU 15–17 ms);
  4 Spieler ohne Zombies 63–71. Mit simulierten Pads getestet.
- **Wellengröße**: `waveSize` = Solo-Welle × (1 + 0,5 je weiterem Spieler), `crowdSize` = wie viele davon gleichzeitig leben
  (alte Formel: +3 je weiterem Spieler, höchstens 38). Solo ist unverändert.
- **Controller für alle Spieler** (`src/gamepads.js`, `src/padSettings.js`, Reiter Controls): `settings.players[0..3]` hält je Spieler
  Gerät (`keyboard`, `auto` oder ein Pad), Empfindlichkeit und Belegung. `assign()` verteilt die Pads einmal pro Bild und gibt nie
  eins doppelt aus. Spieler 1 steht ab Werk auf Tastatur + Maus. Alte Einstellungen (`pad`, `sensitivity`) übernimmt
  `cleanPlayers`. Mit zwei simulierten Pads getestet, nicht mit zwei echten. Jedes Pad, das der Browser meldet, Belegung je Controller-Art frei änderbar, Blickgeschwindigkeit,
  Totzone, Kurve, Invertieren, Vibration. Sprint ist auf dem Pad ein Klick statt Halten.
- **GameCube-Adapter**: Der User hat den WUP-028 mit Zadig-WinUSB-Treiber (für Dolphin). Den sieht kein Browser als Gamepad,
  und WebUSB verweigert ihn (HID-Klasse ist gesperrt). Deshalb liest der Vite-Server ihn selbst: `gamecube-bridge.js`
  (Plugin, Paket `usb`), Server-Sent Events unter `/gamecube/events`, Auswertung in `src/gamecube.js`. Der Adapter gehört
  immer nur einem Programm: Die Brücke hält ihn nur, solange eine sichtbare Spielseite zuhört. Den Treiber nicht tauschen,
  sonst geht Dolphin nicht mehr. Getestet mit dem echten Adapter in Ruhelage; Tasten und Sticks konnte ich nicht drücken,
  die Bit-Belegung folgt Dolphins Quelltext.
- **Zielhilfe** (`src/aimAssist.js`): bremst und zieht leicht zu Zombies nahe am Fadenkreuz, nur bei Stick-Eingabe und
  freier Sicht. Die Zielliste enthält ausschließlich Zombies.

- **Neue Map** (`src/town.js`, 64 × 64 m statt 48 × 48): Kirchplatz, Westhof (Medizin), Osthof (Munition), Marktgasse,
  Promenade, Terrasse mit Windmühle und Taverne. Die Buchstaben im Plan sagen, wohin ein Haus schaut (`^ v < >`).
  Regeln, per Test gesichert: jeder Block umrundbar, keine Sackgassen, keine Tür vor einer Wand. Spawns sind die neun
  Torbögen (`G`), möglichst nie näher als 11 m am Spieler. `HALF` ist die halbe Kantenlänge, nirgends mehr feste 24.
- **Nacht** (`src/night.js`): Sterne, Mond (NASA-Karte), Meer, Laternen. Feste Laternen sind als Konstanten in den Shader
  gebacken (`lamps.finish()` muss vor dem ersten Zeichnen laufen), nur Mündungsfeuer, Explosion, Feuer und
  Flackerlampen sind echte `PointLight`s. Mit lauter echten Lichtern war der Splitscreen deutlich langsamer.
- **C4-Weste** (`src/bomb.js`): misst den Körper in der Bindepose und legt Gurte, Blöcke, Tape und Kabel darauf, geskinnt.
- **Explosion** (`src/explosion.js`): Feuer, Rauch, Staub, Funken, Trümmer, Brandfleck, Lichtblitz, Kamerawackeln
  (`player.shake`), Sound `explosion.flac`. Der Träger wird in Gliedmaßen zerrissen.
- Ansturm und Nahbereich laufen nur geradeaus, wenn der Weg frei ist (`walkable`), sonst blieb der Burster an niedrigen
  Mauern hängen. `findPath` startet neben Wänden und Treppen vom nächsten freien Punkt.
- Requisiten stark vereinfacht (`SIMPLIFY` in `art/fetch_props.mjs`, Originale in `art/_work/props-full`), Stadt in Sektoren
  gebatcht. Kollisionen laufen über einen Raster-Index (`nearby` in `src/gameplay.js`).
- Der Stand davor liegt als `art/_work/backup-night-map.zip` bereit (gezippt, weil `npm test` sonst dessen Tests mitnimmt).

- Schaden: normale Zombies (Schlurfer, Renner, Sprinter) haben in Welle 1–5 `NORMAL_HEALTH` = 100 und nach je fünf Wellen
  20 % mehr (120 ab Welle 6, 144 ab 11, `zombieHealth` in `src/gameplay.js`), Kopf zählt `HEADSHOT` = 2×.
  Pistole 34 (anfangs 3 Körper/2 Kopf), M4 50 (anfangs 2 Körper/1 Kopf). Arm- und Beintreffer kosten weiterhin
  kein Leben. Werkzeug-Zombies und Burster behalten `70 + Welle·9`.
- Jeder Schraubenschlüssel-Treffer kostet fest 34 Leben (`WRENCH_DAMAGE`, `blowDamage`), auch beide Schläge der Charge:
  drei Treffer töten. Krallen bleiben bei `(14 + Welle bis 10) · power`.
- Punkte (`killPoints`, `HEADSHOT_SCORE` in `src/gameplay.js`): einfache Zombies 1, Schraubenschlüssel 2, Burster 4, tödlicher
  Kopftreffer ×2. `award()` sammelt die Kills eines Bildes in `player.gains`, `showPoints()` zeigt sie nach `updateZombies` als
  eine Zeile über dem Fadenkreuz (`.point-popup`) und zählt `player.score` hoch. Wer die Weste zündet, bekommt auch die
  Zombies, die die Explosion tötet (`zombie.setOffBy`); zündet der Burster selbst, bekommt niemand etwas.
- Treffersounds aus echten CC0-Aufnahmen: `hit-body-*` (nasser Einschlag), `hit-head-*` (Knochenknacken), dazu der
  Hitmarker im Kopf des Spielers (`audio.hit()` in `src/audio.js`): 50 ms nach dem Schuss, dessen Nachhall dafür auf 0,5
  zurückgeht (`lastShot`). Körper: tiefer Schlag 620→330 Hz plus kurzer Tick 3,4 kHz, Kopf: heller Doppel-Ping.
  Gemessen (15 m, 40–130 ms nach dem Schuss): Pistole Körper +13 dB unter 700 Hz, Kopf +5 dB über 1,8 kHz; beim M4 hört
  man vor allem den zurückgenommenen Schuss, weil es selbst viel Bass hat. Nach Gehör hat das noch niemand abgestimmt.
- Trefferwolke (`gore.mist()` in `src/gore.js`): zwei bis drei Billboards pro Treffer (dichter Stoß, dünner Schleier, jedes
  zweite Mal ein Spritzer), jedes mit anderer Form aus vier (`mistTexture`: Stoß, Fächer, Tropfen, Riss; pro Sitzung neu
  gezeichnet), zufälliger Größe, Drehung, Streckung und Deckkraft 50–75 %. Der User fand die erste Fassung zu groß, zu
  auffällig und zu gleichförmig; sie ist jetzt 20 % kleiner und dunkler.
  Unbeleuchtet (nur `world.lamps.lightAt` dimmt auf 65 %), im Shader mit Mindestgröße am Bildschirm (`-view.z*.027`, höchstens
  3,5-fach), damit man Treffer auch auf 30 m sieht. Unabhängig von „Effects Detail“. Das Mesh ist immer in der Szene, der
  Shader ist also ab dem ersten Bild kompiliert.
- Jeder M4-Kopfschuss (Waffe mit `headBurst: true`) lässt den Kopf platzen und tötet damit, auch Werkzeug-Zombies und
  Burster: `hurtZombie` setzt dafür das Leben auf 0. `zombie.burstHead()` in `src/characters.js` skaliert den
  Kopfknochen auf fast 0 (wird jedes Bild nach dem Mixer erneut gesetzt), setzt einen Halsstumpf und liefert
  Schädelbrocken. `burstHead()` in `src/main.js` macht Blutfontäne, Nebel, Bluten am Stumpf, Lache und Spur.
  Der Fleck-Ringpuffer in `src/gore.js` hat dafür 320 statt 90 Plätze, sonst überschrieben die Tropfen die Lache.
- Test „Schraubenschlüssel rollt nicht“ war wackelig (Seitenwert 0,12–0,19 gegen Schwelle 0,15), Schwelle jetzt 0,05.

- Browser-Kürzel im Spiel aus: Während einer Runde schluckt ein Capture-Listener in `src/main.js` alle Strg/Alt/Meta-
  Kombinationen und F5 (Entwicklertools bleiben frei), Strg+A überall; Textauswahl per CSS aus. Strg+W/T/N lässt der
  Browser nur im echten Vollbild mit Keyboard Lock abfangen: Einstellung „Fullscreen in game“ (Standard an,
  `enterFullscreen` beim Start/Fortsetzen, Esc bleibt frei). Ohne Vollbild fragt `beforeunload` vor dem Verlassen.

- Ton fiel nach 2–4 Wellen aus: Der Audio-Thread war überlastet (HRTF-Panner, Hunderte gleichzeitiger Quellen,
  Audio-Uhr lief nur noch mit 0,2–0,3× Echtzeit). Jetzt `equalpower`, Stimmenbudget (`crowded`, `LIMIT`) und ein
  Wächter (`watchClock`), der das Budget senkt, wenn die Audio-Uhr hinterherhinkt. Waffen, Treffer und Warnsignale
  sind nie betroffen.
- Schraubenschlüssel-Zombie: eigene Mocap-Pipeline-Animationen `AttackTool` (Ausholen über die Schulter, Ausfallschritt,
  Schlag nach vorn unten, Treffer bei 0,62 s) und `AttackCharge` (zwei Schritte nach vorn, auf jedem ein Schlag, Treffer
  bei 0,55 s und 1,05 s). Lange Rohrzange am Griffende, Faust bleibt auch beim Gehen geschlossen. Alle Handkeys bauen die
  Handfläche aus derselben Querachse (`wrench_hand` in `art/mocap.py`), sonst dreht sich die Zange zwischen zwei Keys
  einmal komplett in der Hand. Treffer zählen nur, wenn der Zangenkopf (`zombie.toolTip`) am Spieler ist.
  Werkzeug-Zombies joggen (3,1–3,9 m/s, schnelle Beschleunigung). Ihre Schläge laufen schneller als in der Mocap
  (`TEMPO` in `src/characters.js`: Schlag 1,3×, Charge 1,5×), Trefferzeiten und Lunge werden mitskaliert.
  Normalschlag: stehen bei 1,35 m, Schlag ab 2,0 m. Charge (2,0 m Weg) zwischen 2,0 und 3,4 m, danach 2,5–4 s Pause
  (`chargeWait`). Trefferradius um den Zangenkopf 0,85 m.
- schnellere Zombie-Wellen mit Rennern, kurzen Sprints und Schraubenschluessel-Traegern; ab Welle 5 ein Burster mit Lock-on
- echte Waffenaufnahmen statt Synthese, Nachladegeräusche liegen auf der Bewegung
- Messer auf Slot 3 (links Hieb, rechts Stich), Lauftempo nach Gewicht: Messer > Pistole > M4
- festes Spraypattern wie in Apex (Kamera und Kugel ziehen gemeinsam hoch), Pistole schneller (0,15 s) mit Klick-Puffer
- Zombie-Gänge aus Mocap, Greifen, Krabbeln, Schlurfer und Renner
- Arme und Beine abschießbar, ohne dass der Zombie Leben verliert
- ruhigerer Waffen-Sprint, Absprung und Landung (Koop-Figur und Egosicht)
- Ruckler beim ersten Waffenwechsel und bei „Effects Detail“ behoben

Rückmeldung des Users dazu steht noch aus.

## Worauf du achten musst

**Kein Git.** Es gibt kein Zurück, also vor größeren Umbauten sichern. `downloads/` nicht löschen:
Dort liegen die beiden Sketchfab-Waffenpakete, die der User selbst geladen hat.

**Shader-Ruckler.** Die häufigste Falle:
- Lichter nie über `visible` schalten, sondern Intensität 0 (`fireLight.userData.lit`). Sonst kompiliert die ganze Stadt neu.
- Funken und Leuchtspuren kommen aus Pools. Ihre Materialien nicht löschen.
- `warmGuns` in `src/main.js` zeichnet alle Waffen vorab, neue Waffen in `RIGS` sind automatisch dabei.
- Bekannt und offen: Schatten an/aus ruckelt einmal etwa 0,5 s.

**Matrizen.** `scene.matrixWorldAutoUpdate` ist `false`, `render()` aktualisiert einmal pro Bild.
Wer vorher Weltpositionen braucht, muss selbst aktualisieren.

**Zombies.** Geometrien pro Kombination fehlender Gliedmaßen sind gecacht und geteilt, nicht löschen.
Trefferzeit und Animation hängen zusammen: `STRIKE_TIME` für Krallen, beim Werkzeugschlag die Marke aus dem Clip
(`TOOL_CONTACT`/`CHARGE` in `art/mocap.py`, zur Laufzeit `zombie.strikeTimes`). Abstände pro Angriff liefert `threat`
(`stand`, `swing`, `reach`, beim Werkzeug auch `charge`).
Der Charge-Clip spielt auf der Stelle (Vorwärtsweg herausgerechnet); `main.js` schiebt den Körper mit derselben
Smoothstep-Kurve (`zombie.lunge`: `start`, `end`, `distance`) vor. Beides zusammen ändern, sonst rutschen die Füße.
Wellenmix, Sprint und Burster-Zustandswechsel stehen in `src/zombieBehavior.js`.

**Animationen ändern.** Nicht das GLB anfassen, sondern die Quelle, dann neu bauen:
- Figuren: `art/mocap.py` (Tabelle `GAITS`, `weigh_down` dämpft Hopsen und Wanken), danach
  `python art/build_characters.py --keep-paint [name]`. Das Flag überspringt das langsame Backen der Texturen.
- Arme, Waffen und Messer: `node art/build_fps_rig.mjs` (Messerposen: `KNIFE_CLIPS`; der Trefferzeitpunkt steht als `hit` in `WEAPONS`)
- Waffensounds: `python art/build_sounds.py`. Neue Nachladeclips brauchen neue Zeiten in `RELOADS` (`src/audio.js`).
- `art/sources/` (rund 2,7 GB) wird nur dafür gebraucht, nicht zum Spielen.

**Rückstoß.** Muster stehen in `src/gameplay.js` (Grad rechts/hoch pro Schuss). Der Versatz liegt in `player.kick`, nicht in
`yaw`/`pitch`. Blickbewegungen immer über `turnAim` leiten, sonst sackt das Visier nach dem Gegenziehen ab.

**Ton.** Neue Positionsgeräusche über `output()` und `track()` laufen lassen und unwichtige mit `crowded(LIMIT.…)` absichern.
Kein HRTF verwenden, das hat den Audio-Thread schon einmal lahmgelegt.

**Windows.** `Set-Content` in PowerShell 5.1 zerstört leicht Umlaute, besser mit Node, Python oder dem Editor schreiben.
Auch ein Skript per Pipe an `node -` zu schicken zerstört Sonderzeichen (↗, ·, ×): Skript als Datei anlegen.
Neue Dateien in `public/` sieht Vite erst nach einem Neustart und liefert bis dahin `index.html` aus (Status 200).

## Leistung

Gemessen bei 1600×900, „High“, 24 Zombies und Dauerfeuer, Median pro Bild:

| | CPU | GPU | FPS |
|---|---|---|---|
| Solo | 6–7 ms | 6 ms | 60 |
| Splitscreen | 10 ms | 8–9 ms | 60 |

Der Testbrowser ist bei 60 FPS gedeckelt. Im Splitscreen liegen 5 % der Bilder bei 14–15 ms CPU oder mehr,
da ist wenig Luft. Größter Hebel auf der GPU sind die Schatten.
Die Tabelle stammt von der alten Map. Im direkten Vergleich (24 Zombies, Splitscreen, ungedeckelt, 1600×900) braucht die
neue 12–18 ms pro Bild, die alte 11–16 ms. Viele echte Lichter oder feine Requisiten machen das sofort zunichte.

## Testen

`npm test`, `npm run build`, `npm run dev`. Im Dev-Modus gibt `window.__lastLight` Zugriff auf Spieler,
Zombies, `spawnZombie` und mehr, praktisch für Playwright. Meine Messskripte sind gelöscht.
Playwright ist nicht im Projekt installiert. Gamepads lassen sich im Test simulieren, indem man `navigator.getGamepads`
ersetzt; `window.__lastLight.pads` und `.gamecube` geben Zugriff auf Pad-Verwaltung und Adapter.

## Mögliche nächste Schritte

Nichts davon ist beauftragt, erst den User fragen:
- Online-Koop. Hat er früher als Wunsch erwähnt, bisher gibt es nur Splitscreen.
- Mehr Reserve im Splitscreen, vor allem zu viert (CPU-gebunden: Zombies werden pro Bild viermal gezeichnet).
- Eigene Figuren oder Farben für Spieler 3 und 4.
- Weitere Waffen oder Zombie-Typen.
