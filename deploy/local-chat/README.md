# Privater Chat ohne API-Gebühren
Diese Erweiterung schaltet nur `POST /chat` auf ein lokales Textmodell um. Die
bisherigen Verbindungen, Freigaben, Aufgaben, Kalender und Buchungsfunktionen
bleiben getrennt. Das Modell hat keine Werkzeuge, keine Zugangsdaten, keinen
öffentlichen Listener und kein ausgehendes Netzwerk. Es gibt keinen
automatischen Ausweichversuch zur kostenpflichtigen OpenAI-API.

## Modell und Ressourcen
Qwen3-0.6B-Q8_0 (Apache 2.0) von
[Qwen](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF), Revision
`23749fefcc72300e3a2ad315e1317431b06b590a`, Dateigröße 639446688 Byte.
SHA-256 `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031`.
Den absoluten Pfad zum überprüften GGUF in `AGENTZENTRALE_LOCAL_MODEL` setzen.
Der Inferenzdienst darf nur für das isolierte interne Compose-Netz erreichbar
sein. Die bestehenden Netzwerkverbindungen des Gateways nicht ersetzen; die
Überlagerung erwartet das übliche Compose-Standardnetz.
Die Grenzwerte schützen den Host; die Antwortqualität entspricht nicht GPT.

## Freigabe am bestehenden Server
Erst mit nichtprivaten Testfragen auf vergleichbarer ARM-Hardware prüfen, dass
Modell und Gateway innerhalb des Android-Zeitlimits antworten. Vor einer
Übernahme das echte private Gateway-Image und persistente Daten/Netze prüfen,
Produktions- und Rollback-Image sichern, laufende Arbeiten ausschließen und
einen authentifizierten Health- und Chat-Test durchführen. Niemals einen
WESTbahn-Lauf oder Kauf als Test auslösen. Keine vorhandenen Secrets in dieser
Datei oder in das Modell übernehmen.
