# Mittog Roskilde

En lille Node.js-server, der viser afgange fra Roskilde mod København H, København Syd og Østerport. Data hentes fra [mittog.dk](https://mittog.dk/) og præsenteres som en lokal webtabel og et JSON-API.

## Funktioner

- Henter afgangstavlen for Roskilde hvert 15. sekund.
- Filtrerer til tog, der har destination eller stop ved København H (`KH`), København Syd (`NEL`) eller Østerport (`KK`).
- Viser afgange, der ligger højst 60 minutter ude i fremtiden.
- Viser forventet afgang, ankomst, rejsetid, forsinkelse, spor, vognantal og København-stops.
- Markerer aflyste tog, forsinkelser og sporskift.
- Opdaterer webtabellen i browseren hvert 30. sekund.
- Publicerer valgfrit afgange til MQTT og Home Assistant, når `MQTT_HOST` er konfigureret.

## Krav

- Node.js 18 eller nyere, da serveren bruger den indbyggede `fetch`-funktion.
- Netværksadgang til mittogs API.
- En MQTT-broker, hvis MQTT-publicering skal bruges.
- Docker og Docker Compose, hvis containerløsningen bruges.

Projektet bruger [`mqtt`](https://www.npmjs.com/package/mqtt) som sin direkte npm-afhængighed.

## Kørsel

Installér afhængighederne, og start serveren:

```bash
npm ci
npm start
```

Brug `npm start` ved efterfølgende start. Åbn derefter [http://localhost:3000](http://localhost:3000).

Porten kan ændres med miljøvariablen `PORT`:

```bash
PORT=8080 npm start
```

Serveren har ingen indbygget login eller autentificering.

## Docker Compose

Docker-løsningen bygger kun Node-serveren. MQTT-brokeren skal findes i forvejen og være netværksmæssigt tilgængelig fra containeren.

```bash
docker compose up --build -d
```

Compose læser MQTT-værdierne fra shell-miljøet eller en lokal `.env`-fil i projektmappen. Et eksempel på en lokal fil er:

```dotenv
MQTT_HOST=mosquitto.local
MQTT_PORT=1883
MQTT_TLS=false
MQTT_USER=mittog
MQTT_PASSWORD=udskift-mig
```

Erstat placeholder-værdierne med dine egne. Opret `.env` lokalt, og commit den aldrig. Filen er også udeladt fra Docker build-conteksten via `.dockerignore`.

Compose videresender kun de navngivne variabler til containeren. Værdierne krypteres ikke og kan ses via `docker inspect` for brugere med adgang til Docker, så beskyt både `.env`-filen og Docker-adgangen.

Hvis brokeren kører på Docker-hosten, peger `localhost` inde i `.env` på selve containeren og ikke på hosten. Brug brokerens faktiske værtsnavn eller IP-adresse.

Webserveren publiceres som standard kun på `127.0.0.1:3000`. Se loggene og stop løsningen med:

```bash
docker compose logs -f mittog
docker compose down
```

## HTTP-endpoints

| Endpoint | Beskrivelse |
| --- | --- |
| `/` | Webtabellen med de aktuelle afgange |
| `/api/departures` | Bearbejdede afgange som JSON |
| `/api/raw` | Det seneste rå JSON-svar fra mittog |

`/api/departures` indeholder blandt andet:

- `scheduled` og `expected`: planlagt og forventet afgang som ISO-tidsstempler.
- `minutesToDeparture`: minutter til forventet afgang.
- `arrival`: forventet ankomst og rejsetid for det første matchede København-stop.
- `delayMinutes`: beregnet forsinkelse i minutter.
- `track` og `trackChanged`: aktuelle sporoplysninger.
- `cancelled`: om afgangen er markeret som aflyst.
- `carriages`: estimeret samlet vognantal.
- `composition`: de enheder, der indgår i togstammen.
- `cphStops`: matchede stop i København.

## Konfiguration

De væsentligste indstillinger står øverst i `server.mjs`:

| Indstilling | Formål |
| --- | --- |
| `STATION` | Afgangsstation; `RO` for Roskilde |
| `TARGETS` | Destinations- og stopkoder, der skal medtages |
| `WINDOW_MINUTES` | Hvor langt frem i tiden afgange vises |
| `POLL_MS` | Interval mellem API-hentninger |
| `STATION_NAMES` | Visningsnavne for stationskoder |
| `PRODUCT_PREFIX` | Oversættelse af produktkoder til toglabels |
| `UNIT_CARRIAGES` | Antal vogne pr. kendt togsættype |

Vognantallet er et estimat baseret på `UnitId`. `MG` tælles som fire vogne, `MFA` og `MFB` som to vogne pr. enhed, mens øvrige enheder som udgangspunkt tælles som én vogn.

## MQTT og Home Assistant

MQTT er deaktiveret som standard. Sæt `MQTT_HOST` for at aktivere publicering. Serverens web-side og HTTP-API fungerer uændret, uanset om MQTT er aktiveret.

### MQTT-konfiguration

| Miljøvariabel | Standard | Beskrivelse |
| --- | --- | --- |
| `MQTT_HOST` | Ikke sat | Brokerens værtsnavn eller IP-adresse; aktiverer MQTT |
| `MQTT_PORT` | `1883` | Brokerens port |
| `MQTT_TLS` | `false` | Sæt til `true` eller `1` for `mqtts` |
| `MQTT_USER` | Ikke sat | Valgfrit brugernavn |
| `MQTT_PASSWORD` | Ikke sat | Valgfri adgangskode |
| `MQTT_CLIENT_ID` | `mittog-roskilde-server` | MQTT-klientens ID |
| `MQTT_BASE_TOPIC` | `mittog/roskilde` | Præfiks for data- og statusemner |
| `MQTT_DISCOVERY_PREFIX` | `homeassistant` | Home Assistants Discovery-præfiks |
| `MQTT_KEEPALIVE` | `60` | Keepalive i sekunder |
| `MQTT_RECONNECT_PERIOD` | `5000` | Ventetid mellem genforbindelser i millisekunder |

`MQTT_HOST` skal angives uden protokol. Brug `MQTT_TLS=true` i stedet for at skrive `mqtts://` i værtsnavnet. Et eksempel uden login er:

```bash
MQTT_HOST=mosquitto.local MQTT_PORT=1883 npm start
```

Brug `MQTT_USER` og `MQTT_PASSWORD` via et secret-management-system, hvis brokeren kræver login.

### Emner og publicering

| Emne | Indhold |
| --- | --- |
| `mittog/roskilde/departures` | Komplet afgangssnapshot som JSON |
| `mittog/roskilde/status` | `online` eller `offline` |
| `homeassistant/sensor/mittog_roskilde/config` | MQTT Discovery-konfiguration |

Alle beskeder publiceres med QoS 1 og Retained. Publisheren bruger Last Will til `offline` ved et uventet forbindelsestab og publicerer selv `offline` ved kontrolleret nedlukning. Ved genforbindelse publiceres status, Discovery og det seneste snapshot igen.

Payloaden indeholder `station`, `lastOk`, `trainCount` og `departures`. Hver afgang indeholder de felter, som tabellen bruger: `label`, `expected`, `minutesToDeparture`, `arrival`, `delayMinutes`, `track`, `trackChanged`, `cancelled`, `carriages` og `cphStops`.

### Home Assistant

MQTT Discovery opretter `sensor.mittog_roskilde`:

- State er antallet af tog fra `trainCount`.
- `departures`, `lastOk` og `station` er tilgængelige som attributter.
- Sensoren bliver `unavailable`, når statusemnet er `offline`.
- Et Markdown-kort med Jinja kan løbe gennem `state_attr('sensor.mittog_roskilde', 'departures')` og generere tabellen.

Hvis kun den aktuelle tabel er nødvendig, kan sensoren udelades fra Recorder for at undgå unødig historik og databasevækst. Slå broker-persistence til, hvis retained beskeder også skal bevares ved en broker-genstart.

### Tests

```bash
npm test
```

Testene bruger en falsk MQTT-klient og kræver derfor hverken broker eller netværksadgang.

## Datakilde og begrænsninger

Data kommer fra [mittogs departure-API for Roskilde](https://api.mittog.dk/api/departure/RO/). Projektet er afhængigt af, at dette endpoint og dets dataformat fortsat er tilgængeligt og uændret.

Beregninger af vognantal, ankomst og rejsetid er baseret på de oplysninger, som API-et returnerer. Projektet er ikke tilknyttet mittog.dk eller togoperatørerne, og data bør ikke bruges som eneste grundlag for sikkerheds- eller driftskritiske beslutninger.
