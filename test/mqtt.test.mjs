import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  createDiscoveryConfig,
  createMqttPayload,
  createMqttPublisher,
  readMqttConfig,
} from '../mqtt.mjs';

const topics = {
  departures: 'mittog/roskilde/departures',
  status: 'mittog/roskilde/status',
  discovery: 'homeassistant/sensor/mittog_roskilde/config',
};

class FakeClient extends EventEmitter {
  publications = [];
  ended = false;
  failNext = false;

  async publishAsync(topic, payload, options) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Testfejl');
    }
    this.publications.push({ topic, payload, options });
  }

  async endAsync() {
    this.ended = true;
    this.emit('close');
  }
}

function createLogger() {
  const errors = [];
  return {
    errors,
    log() {},
    error(...args) {
      errors.push(args);
    },
  };
}

function createSnapshot(label = 'Re 123') {
  return {
    station: 'RO',
    lastOk: '2026-12-19T17:25:00Z',
    created: '2026-12-19T17:24:55Z',
    departures: [
      {
        trainId: 'train-1',
        number: '123',
        label,
        expected: '2026-12-19T17:30:00Z',
        minutesToDeparture: 5,
        arrival: {
          station: 'København H',
          expected: '2026-12-19T17:55:00Z',
          travelMinutes: 25,
        },
        delayMinutes: 2,
        track: '2',
        trackChanged: false,
        cancelled: false,
        carriages: 4,
        cphStops: ['København H'],
        composition: ['ABS-11'],
        doors: [{ number: 1, services: [] }],
      },
    ],
  };
}

test('MQTT er deaktiveret uden MQTT_HOST', () => {
  assert.equal(readMqttConfig({}), null);
});

test('MQTT-konfiguration bruger standardværdier og Last Will', () => {
  const config = readMqttConfig({ MQTT_HOST: 'broker.local' });
  assert.equal(config.url, 'mqtt://broker.local:1883');
  assert.deepEqual(config.topics, topics);
  assert.equal(config.options.clientId, 'mittog-roskilde-server');
  assert.equal(config.options.keepalive, 60);
  assert.equal(config.options.reconnectPeriod, 5000);
  assert.deepEqual(config.options.will, {
    topic: topics.status,
    payload: 'offline',
    qos: 1,
    retain: true,
  });
});

test('MQTT-konfiguration understøtter TLS, login og egne emner', () => {
  const config = readMqttConfig({
    MQTT_HOST: 'broker.local',
    MQTT_PORT: '8883',
    MQTT_TLS: 'true',
    MQTT_USER: 'test-user',
    MQTT_PASSWORD: 'test-password',
    MQTT_CLIENT_ID: 'test-client',
    MQTT_BASE_TOPIC: '/custom/tog/',
    MQTT_DISCOVERY_PREFIX: '/ha/',
    MQTT_KEEPALIVE: '30',
    MQTT_RECONNECT_PERIOD: '1000',
  });
  assert.equal(config.url, 'mqtts://broker.local:8883');
  assert.equal(config.options.username, 'test-user');
  assert.equal(config.options.password, 'test-password');
  assert.equal(config.options.clientId, 'test-client');
  assert.equal(config.options.keepalive, 30);
  assert.equal(config.options.reconnectPeriod, 1000);
  assert.equal(config.topics.departures, 'custom/tog/departures');
  assert.equal(config.topics.discovery, 'ha/sensor/mittog_roskilde/config');
});

test('Ugyldig MQTT-konfiguration afvises', () => {
  assert.throws(() => readMqttConfig({ MQTT_HOST: 'mqtt://broker.local' }), /MQTT_HOST/);
  assert.throws(() => readMqttConfig({ MQTT_HOST: 'broker.local', MQTT_PORT: '70000' }), /MQTT_PORT/);
  assert.throws(() => readMqttConfig({ MQTT_HOST: 'broker.local', MQTT_PORT: '1.5' }), /MQTT_PORT/);
  assert.throws(() => readMqttConfig({ MQTT_HOST: 'broker.local', MQTT_BASE_TOPIC: 'bad/#' }), /MQTT_BASE_TOPIC/);
});

test('MQTT-payload indeholder kun de aftalte togfelter', () => {
  const payload = createMqttPayload(createSnapshot());
  assert.deepEqual(payload, {
    station: 'RO',
    lastOk: '2026-12-19T17:25:00Z',
    trainCount: 1,
    departures: [
      {
        label: 'Re 123',
        expected: '2026-12-19T17:30:00Z',
        minutesToDeparture: 5,
        arrival: {
          station: 'København H',
          expected: '2026-12-19T17:55:00Z',
          travelMinutes: 25,
        },
        delayMinutes: 2,
        track: '2',
        trackChanged: false,
        cancelled: false,
        carriages: 4,
        cphStops: ['København H'],
      },
    ],
  });
});

test('MQTT-payload håndterer en tom afgangsliste', () => {
  assert.deepEqual(createMqttPayload({ station: 'RO', lastOk: null, departures: [] }), {
    station: 'RO',
    lastOk: null,
    trainCount: 0,
    departures: [],
  });
});

test('Discovery-konfiguration peger på de rigtige emner', () => {
  const config = createDiscoveryConfig(topics);
  assert.equal(config.object_id, 'mittog_roskilde');
  assert.equal(config.unique_id, 'mittog_roskilde_departures');
  assert.equal(config.state_topic, topics.departures);
  assert.equal(config.json_attributes_topic, topics.departures);
  assert.equal(config.value_template, '{{ value_json.trainCount }}');
  assert.equal(config.availability_topic, topics.status);
  assert.equal(config.payload_available, 'online');
  assert.equal(config.payload_not_available, 'offline');
  assert.deepEqual(config.device.identifiers, ['mittog_roskilde']);
});

test('Publisher gemmer snapshot indtil forbindelse og publicerer retained QoS 1', async () => {
  const client = new FakeClient();
  const publisher = createMqttPublisher({ client, topics, logger: createLogger() });
  assert.equal(await publisher.publishSnapshot(createSnapshot()), false);
  assert.equal(client.publications.length, 0);

  client.emit('connect');
  await publisher.whenIdle();
  assert.deepEqual(client.publications.map((publication) => publication.topic), [
    topics.status,
    topics.discovery,
    topics.departures,
  ]);
  for (const publication of client.publications) {
    assert.deepEqual(publication.options, { qos: 1, retain: true });
  }
  assert.equal(client.publications[0].payload, 'online');
  assert.equal(JSON.parse(client.publications[1].payload).unique_id, 'mittog_roskilde_departures');
  assert.equal(JSON.parse(client.publications[2].payload).trainCount, 1);

  const nextSnapshot = createSnapshot('IC 456');
  nextSnapshot.departures.push({ ...nextSnapshot.departures[0], label: 'Re 789' });
  assert.equal(await publisher.publishSnapshot(nextSnapshot), true);
  await publisher.whenIdle();
  const departurePublications = client.publications.filter((publication) => publication.topic === topics.departures);
  assert.equal(departurePublications.length, 2);
  const latestPayload = JSON.parse(departurePublications.at(-1).payload);
  assert.equal(latestPayload.trainCount, 2);
  assert.equal(latestPayload.departures[0].label, 'IC 456');
  await publisher.close();
});

test('Publisher genpublicerer status, Discovery og seneste snapshot ved genforbindelse', async () => {
  const client = new FakeClient();
  const publisher = createMqttPublisher({ client, topics, logger: createLogger() });
  client.emit('connect');
  await publisher.whenIdle();
  await publisher.publishSnapshot(createSnapshot('Re 123'));
  await publisher.whenIdle();

  client.emit('close');
  client.emit('connect');
  await publisher.whenIdle();

  const statusPublications = client.publications.filter((publication) => publication.topic === topics.status);
  const discoveryPublications = client.publications.filter((publication) => publication.topic === topics.discovery);
  const departurePublications = client.publications.filter((publication) => publication.topic === topics.departures);
  assert.deepEqual(statusPublications.map((publication) => publication.payload), ['online', 'online']);
  assert.equal(discoveryPublications.length, 2);
  assert.equal(departurePublications.length, 2);
  assert.equal(JSON.parse(departurePublications.at(-1).payload).departures[0].label, 'Re 123');
  await publisher.close();
});

test('Publisher fortsætter efter en publiceringsfejl', async () => {
  const client = new FakeClient();
  const logger = createLogger();
  const publisher = createMqttPublisher({ client, topics, logger });
  client.failNext = true;
  client.emit('connect');
  await publisher.whenIdle();
  assert.equal(logger.errors.length, 1);

  await publisher.publishSnapshot(createSnapshot());
  await publisher.whenIdle();
  assert.equal(client.publications.at(-1).topic, topics.departures);
  await publisher.close();
});

test('Close publicerer offline retained og stopper klienten', async () => {
  const client = new FakeClient();
  const publisher = createMqttPublisher({ client, topics, logger: createLogger() });
  client.emit('connect');
  await publisher.whenIdle();
  await publisher.close();

  assert.equal(client.ended, true);
  const lastPublication = client.publications.at(-1);
  assert.equal(lastPublication.topic, topics.status);
  assert.equal(lastPublication.payload, 'offline');
  assert.deepEqual(lastPublication.options, { qos: 1, retain: true });

  const publicationCount = client.publications.length;
  assert.equal(await publisher.publishSnapshot(createSnapshot()), false);
  assert.equal(client.publications.length, publicationCount);
  await publisher.close();
  assert.equal(client.publications.length, publicationCount);
});
