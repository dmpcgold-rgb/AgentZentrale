# AgentZentrale Trading-Desk (Paper / Beobachtung)

Eigenständiges Python-Backend, React-Native-Modul in AgentZentrale; ein Update des Desks verlangt keinen Neustart bestehender AgentZentrale- oder WESTbahn-Dienste. Keine Broker-Verbindung, keine Live-Orders. Paper-Guthaben und Trades sind virtuell. Der Dienst beginnt gestoppt; der Operator startet ihn über die App. Funktionsstand siehe unten.

## Private Installation auf Oracle per Docker Compose

1. Vor dem Installieren freie CPU/RAM/Disk und Oracle-Tarif im existierenden Konto kontrollieren. Diese Anleitung legt keine Instanz, Cloud-Disk, öffentliche Freigabe und keinen kostenpflichtigen Dienst an. Verwende einen eigenen Compose-Projektnamen und halte Abstand von den produktiven AgentZentrale- und WESTbahn-Containern.
2. Docker Compose v2 mit PostgreSQL 17 und Redis 7 (erforderliche Container-Images für die Architektur vorher prüfen). Installiere das Projekt aus einem geprüften Commit. In `trading-desk/backend` arbeiten. Der lokale Port 8787 muss frei sein.
3. Verwende ein bereits verschlüsseltes privates Host-Dateisystem oder einen vom Betreiber separat verwalteten Secret Store. Das folgende Beispiel setzt einen **bereits entschlüsselten Mount** voraus. Nicht auf ein unverschlüsseltes Standardverzeichnis ausweichen:

   ```sh
   export DESK_SECRETS_DIR=/mnt/desk-encrypted/secrets
   sudo install -d -m 0700 "$DESK_SECRETS_DIR"
   for name in desk_token desk_audit_key desk_db_password; do
     sudo sh -c 'umask 077; set -C; openssl rand -hex 32 > "$1"' sh "$DESK_SECRETS_DIR/$name" || exit 1
     sudo chmod 0444 "$DESK_SECRETS_DIR/$name"
   done
   sudo --preserve-env=DESK_SECRETS_DIR docker compose up -d --build
   curl --fail http://127.0.0.1:8787/health
   ```

   Der private Mount-Ordner darf nur für root sichtbar sein; die isoliert in Container eingebundenen Secret-Dateien sind für deren Dienstbenutzer lesbar. Keine Secrets ausgeben, in Builds übertragen, in Logs ablegen, als URL-Query verwenden oder ins Git-Repository committen.
4. Über bestehenden privaten TLS-Reverse-Proxy eine **eigene** Adresse mit vertrauenswürdigem Zertifikat auf Loopback-Port 8787 verbinden. WebSocket Upgrades unter `/v1/desk/ws` unterstützen, Header `Authorization` weiterreichen, niemals protokollieren. Kein Port 8787, 5432 oder 6379 im öffentlichen Netzwerk freigeben. In AgentZentrale → Markt → Trading-Desk die neue private HTTPS-Adresse und den eigenen Desk-Token eingeben; Android SecureStore hält nur diesen Zugangs-Token.
5. In der App zunächst Beobachtungsmodus wählen, starten, den ersten geprüften Kurs und die Ereignisse beobachten, App schließen und die weiteren Ereignisse prüfen. Danach Paper erst bewusst starten. Marktdaten müssen bei einem Provider-Ausfall als veraltet gelten. Auf den separaten Healthcheck und die Worker-Ereignisse achten; ein erfolgreicher HTTP-Healthcheck allein bestätigt keine funktionierenden Kursquellen.
6. Mit einem separaten Überwachungsprozess im privaten Netzwerk in kurzen Abständen `/health` und die Aktualität der Analyse prüfen; nach mehrfachen Fehlern melden. Eine Außenprüfung des Oracle-Servers ist von diesem Modul getrennt.

## Backup / Wiederherstellung

`backend/scripts/backup.sh` stellt PostgreSQL als verschlüsseltes age-Archiv bereit. Erfordert Docker Compose, age, den öffentlichen Empfänger als `DESK_BACKUP_AGE_RECIPIENT` und ein privates Verzeichnis als `DESK_BACKUP_DIR` (gleicher, persistenter Mount). Geplant einmal täglich aufrufen. Archiv und protokollierte Journal-Endsignatur unabhängig und zugriffsgeschützt ablegen. Private age-Identität, Audit-Schlüssel und Deployment-Konfiguration getrennt sichern. In einer **isolierten Test-DB** mit passender PostgreSQL-Version und dazugehörigem Audit-Schlüssel den Dump testweise einspielen, Journalkette per GET `/v1/desk/audit` prüfen, Stichproben auf Rollen, Historie und Paper-Portfolio. Keine Wiederherstellung in der laufenden Produktion ohne separates Umschaltverfahren.

## Claude: nur ausdrückliche Kostenfreigabe

Ohne diese Variablen ist kein Modellaufruf möglich. Lokale Regeln entscheiden und setzen Risikolimits durch; Claude kann optional eine Erklärung zu einer gezielt angesprochenen Rolle ergänzen und hat keinen Zugang zu Orders, privaten Chat-Texten, Zugangsdaten oder weiteren Tools. Keine News-Titel werden an Claude weitergegeben.

- `DESK_ENABLE_PAID_CLAUDE=true` erst nach Freigabe setzen; `ANTHROPIC_API_KEY_FILE` als privaten Secret-Mount bereitstellen.
- `DESK_CLAUDE_MODEL` auf ein unterstütztes Modell mit strukturierten Antworten setzen. `DESK_CLAUDE_INPUT_USD_PER_M` und `DESK_CLAUDE_OUTPUT_USD_PER_M` auf durch den Account geprüfte Preisobergrenzen setzen. Providerseitige Ausgabenlimits zusätzlich konfigurieren. App-Budget kann Abweichungen einer Provider-Rechnung nicht garantieren.
- `DESK_CLAUDE_DAY_USD`, `DESK_CLAUDE_MONTH_USD` sowie das individuelle Budget der gewünschten Rolle müssen positiv sein. Unklare Abrechnungen belegen vorsorglich die volle Reservierung. Budgetverbrauch nutzt UTC. Keine automatischen Wiederholungen unklar abgerechneter Aufrufe.
- Implementiert nach der [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create). Tests nutzen HTTP-Testantworten; kein API-Anruf oder Kosten ausgelöst.

## Umfang und Prüfstatus

- Echte kryptografisch transportierte Kraken-Spot-Snapshots für BTC/USD und ETH/USD, echte abgeschlossene 1-h-Kerzen. Quelle und Zeitstempel im UI. Nachrichtenkontext: verifizierte geldpolitische Veröffentlichungen der [Federal Reserve](https://www.federalreserve.gov/feeds/feeds.htm). Ein zeitlicher Zusammenhang ist kein Beweis, warum sich ein Kurs bewegt hat.
- Nicht für Aktien/ETF-Intradayorders, Unternehmensmeldungen oder Sekundärnachrichten freigeschaltet. Die vorhandene Marktübersicht von AgentZentrale bleibt separat erhalten. Keine kostenpflichtige Quelle eingerichtet und kein Massive.
- Postgres ist die Quelle für dauerhafte Jobs, Journal und Ledger. Redis dient als Signalweg; Polling übernimmt bei Ausfall. Stopp/Moduswechsel entwertet ältere Arbeitsaufträge, bevor sie Trades schreiben können. Das Audit-Journal kann Manipulation erkennen; unabhängige Prüfpunkte sind für beweisbare Trunkierungsschutz nötig.
- Paper-Fills aus frischen Kursen mit konfigurierten Spread-, Slippage- und Gebührenannahmen. Keine Garantie realistischer Fills in illiquiden Märkten. Kein Hebel, keine Shorts. Vom Datenprovider abhängige virtuelle Stop-/Zielauslösung; kein Echtzeit-Broker-Stop.
- Rollenjournal und Strategieversionierung sind vorhanden. Kein selbstmodifizierendes Lernsystem. Post-Trade-Lernen, automatische Pushes bei geschlossener App, zusätzliche Modelladapter und ein verifizierter Dauerbetrieb auf Oracle sind noch nicht Bestandteil dieses Stands. Die Vorschau behauptet keine 1:1-Pixel-Übereinstimmung.
