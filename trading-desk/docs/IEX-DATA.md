# Authorisierter optionaler Aktien- und ETF-Kursfeed (read-only)

Die Ansicht unterstützt jetzt AAPL, MSFT, NVDA (US-Aktien) sowie SPY und
QQQ (US-ETFs) über Alpaca Basic/IEX. Keine kostenpflichtige Datenstufe,
keine SIP-Abfrage und keine Order-Schnittstelle. Der Dienst legt kein
Konto an. Ohne ausdrücklich konfigurierte Eigentümer-Zugangsdaten zeigt
er für diese Instrumente keine Kurse an.

- Verwende nur ein eigenes, zugelassenes Paper-Konto mit IEX-Datenrecht
  für die private Einzelbenutzer-Nutzung. Teile den Feed nicht weiter.
- Serverseitig: `DESK_ALPACA_IEX_ENABLED=1`.
- Zugangsdaten über den serverseitigen Secret Store einbinden
  (`DESK_ALPACA_KEY_ID_FILE`, `DESK_ALPACA_SECRET_KEY_FILE`), alternativ die
  gleichnamigen Umgebungsvariablen ohne `_FILE`. Keine Schlüssel im APK,
  Git, Chat oder in den Anforderungstexten.
- Datenbasis ist ein IEX-Handelsplatz, nicht der gesamte US-Markt. Anzeige
  benennt Quelle, gelieferten Kurszeitpunkt, Regelhandel offen/geschlossen
  und Datenstatus. Der letzte IEX-Umsatz ist kein offizieller Schlusskurs.
- Historische Kerzen sind abgeschlossen und enden mindestens 16 Minuten
  vor Abruf. Kurse außerhalb des Regelhandels, verspätete Meldungen und
  fehlende Handelsticks werden nicht als Live-Kurse dargestellt. Alle
  IEX-Instrumente bleiben reine Beobachtung ohne Paper- oder Live-Orders.
- Öffentliche Kurse auf der Website der Wiener Börse wurden nicht
  als Datenfeed angebunden. Ein separater Alpaca-Adapter ist kein Ersatz
  für eine bewilligte Wiener-Börse-Datenlizenz.

Primärquellen: [Alpaca Basic und IEX](https://docs.alpaca.markets/us/docs/about-market-data-api),
[History Bars](https://docs.alpaca.markets/us/reference/stockbars),
[Latest Trade](https://docs.alpaca.markets/us/reference/stocklatesttradesingle-1),
[Marktuhr](https://docs.alpaca.markets/us/reference/legacyclock),
[Wiener Börse: Verträge und Dokumente](https://www.wienerborse.at/marktdaten/market-data-sales/vertraege-dokumente/).
