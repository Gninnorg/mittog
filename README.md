# Mittog Roskilde

En lille Node.js-server, der viser afgange fra Roskilde mod København H, København Syd og Østerport. Data hentes fra [mittog.dk](https://mittog.dk/) og præsenteres som en lokal webtabel og et JSON-API.

## Funktioner

- Henter afgangstavlen for Roskilde hvert 15. sekund.
- Filtrerer til tog, der har destination eller stop ved København H (`KH`), København Syd (`NEL`) eller Østerport (`KK`).
- Viser afgange, der ligger højst 60 minutter ude i fremtiden.
- Viser forventet afgang, ankomst, rejsetid, forsinkelse, spor, vognantal og København-stops.
- Markerer aflyste tog, forsinkelser og sporskift.
- Opdaterer webtabellen i browseren hvert 30. sekund.

## Krav

- Node.js 18 eller nyere, da serveren bruger den indbyggede `fetch`-funktion.
- Netværksadgang til mittogs API.

Projektet har ingen npm-afhængigheder.

## Kørsel

```bash
node server.mjs
```

Åbn derefter [http://localhost:3000](http://localhost:3000).

Porten kan ændres med miljøvariablen `PORT`:

```bash
PORT=8080 node server.mjs
```

Serveren har ingen indbygget login eller autentificering.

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

## Home Assistant via MQTT — designforslag

> Denne integration er ikke implementeret. Nedenstående er alene et forslag til en senere udvidelse.

En mulig arkitektur er:

```text
mittog.dk → Node-server → MQTT-broker → Home Assistant → Dashboard
```

Node-serveren kan publicere det seneste afgangssnapshot som JSON til `mittog/roskilde/departures`. En separat statuskanal kan bruge MQTT Last Will til at markere publisheren som `online` eller `offline`.

I Home Assistant kan dataene eksponeres gennem én MQTT-sensor:

- Sensorens state kan være antallet af tog.
- Afgangslisten kan ligge i sensorens attributter.
- Et Markdown-kort med en Jinja-template kan omdanne attributterne til en tabel.
- MQTT Discovery kan bruges til automatisk oprettelse af sensoren.

Hvis kun den aktuelle tabel er nødvendig, kan sensoren udelades fra Recorder for at undgå unødig historik og databasevækst.

## Datakilde og begrænsninger

Data kommer fra [mittogs departure-API for Roskilde](https://api.mittog.dk/api/departure/RO/). Projektet er afhængigt af, at dette endpoint og dets dataformat fortsat er tilgængeligt og uændret.

Beregninger af vognantal, ankomst og rejsetid er baseret på de oplysninger, som API-et returnerer. Projektet er ikke tilknyttet mittog.dk eller togoperatørerne, og data bør ikke bruges som eneste grundlag for sikkerheds- eller driftskritiske beslutninger.
