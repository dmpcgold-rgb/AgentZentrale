# Trading-Desk: echte Android-Server-Pushs

Die App verwendet den nativen Android-Gerätetoken über `expo-notifications`.
Der private Trading-Desk sendet über Firebase Cloud Messaging HTTP v1; die App
emuliert dabei keine Serververbindung durch geplante lokale Meldungen.

## Einrichten

1. Im eigenen Firebase-Projekt eine Android-App mit der Paket-ID
   `at.agentzentrale.mobile` registrieren. Die App-Konfiguration
   `google-services.json` abrufen (kein Dienstkontoschlüssel).
2. In GitHub Actions `DESK_GOOGLE_SERVICES_B64` mit der Base64-kodierten
   Android-App-Konfiguration hinterlegen. Alternativ für einen lokalen
   nativen Build `DESK_GOOGLE_SERVICES_FILE` auf die Konfigurationsdatei
   setzen. Der Build prüft Paket und Projekt. Nicht im Repo ablegen.
3. Separat auf dem eigenen Desk-Server nur den autorisierten FCM-Sendezugang
   konfigurieren. Die FCM-Projekt-ID muss dieselbe sein wie in der APK.
   Den Google-Dienstkontoschlüssel niemals ins APK, Repository, GitHub-Log
   oder als `DESK_GOOGLE_SERVICES_B64` einfügen. Die Android-Konfiguration
   ist dagegen zwangsläufig aus einer dafür gebauten APK lesbar.
4. Signiertes APK als Update installieren. In **Markt → Trading-Desk →
   Einstellungen** die private Desk-Verbindung einrichten. Unter
   **Server-Push auf diesem Android-Gerät** aktivieren und Android die
   Benachrichtigungsberechtigung erlauben.
5. Mit **Echten Test-Push senden** testen. „Vom Server angenommen“ ist
   keine Bestätigung der Zustellung. Für den Hintergrundtest die App
   normal verlassen (nicht in Android zwangsweise beenden), danach den
   serverseitigen Test auf einem autorisierten Weg auslösen und den
   tatsächlichen Eintrag im Benachrichtigungsfeld prüfen.
6. Über **Gerät vom Server-Push abmelden** den serverseitigen Eintrag
   entfernen. Beim Wechsel zu einer anderen Desk-URL oder Trennen versucht
   die App zuerst die alte Registrierung zu entfernen.

Kanal: `desk-trading-v2`. FCM sendet eine sichtbare
`message.notification` plus `data: {desk: "v2"}` und verwendet im
Android-Abschnitt dieselbe Kanal-ID. Der native Hintergrundempfang hängt
nicht vom JS-Prozess ab. Internet, Google Play-Dienste, Android-Berechtigung,
Kanalstatus und Systembeschränkungen bestimmen den tatsächlichen Empfang.

Ohne Firebase-App-Konfiguration baut und läuft das APK normal. Die
Einstellung meldet dann, dass echter Desk-Push in diesem Build nicht
verfügbar ist. Es gibt keinen lokalen Ersatztest, der sich als Push ausgibt.
Vorhandene lokale Markt-Warnungen bleiben separat.

## Prüfumfang

`npm test`: Plattform-/Buildgrenzen, Android-Kanal und Einwilligung,
authentifizierte feste API-Routen, keine Tokens in URLs, persistierte
Bestätigung, Abmeldung und Android-Tokenrotation. Expo-Bundle und
Prebuild mit lokalen Testdaten prüfen die bedingte Einbettung der
FCM-Konfiguration. Der echte Hintergrundempfang auf einem Samsung
braucht einen konfigurierten FCM-Sender und ein entsprechend gebautes APK.
