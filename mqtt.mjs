import mqtt from 'mqtt';

const DEFAULT_BASE_TOPIC = 'mittog/roskilde';
const DEFAULT_DISCOVERY_PREFIX = 'homeassistant';
const DEVICE_ID = 'mittog_roskilde';

function normalizeTopic(value, fallback, name) {
  const topic = String(value || fallback).replace(/^\/+|\/+$/g, '');
  if (!topic || /[#+]/.test(topic)) {
    throw new Error(`${name} skal være et gyldigt MQTT-emne uden + eller #`);
  }
  return topic;
}

function numberSetting(value, fallback, name, minimum = 0) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number < minimum) {
    throw new Error(`${name} skal være et tal på mindst ${minimum}`);
  }
  return number;
}

export function readMqttConfig(env = process.env) {
  if (!env.MQTT_HOST) return null;
  if (env.MQTT_HOST.includes('://')) {
    throw new Error('MQTT_HOST må ikke indeholde protokol; brug MQTT_TLS i stedet');
  }

  const port = numberSetting(env.MQTT_PORT, 1883, 'MQTT_PORT', 1);
  if (!Number.isInteger(port) || port > 65535) {
    throw new Error('MQTT_PORT skal være et heltal mellem 1 og 65535');
  }

  const baseTopic = normalizeTopic(env.MQTT_BASE_TOPIC, DEFAULT_BASE_TOPIC, 'MQTT_BASE_TOPIC');
  const discoveryPrefix = normalizeTopic(
    env.MQTT_DISCOVERY_PREFIX,
    DEFAULT_DISCOVERY_PREFIX,
    'MQTT_DISCOVERY_PREFIX'
  );
  const topics = {
    departures: `${baseTopic}/departures`,
    status: `${baseTopic}/status`,
    discovery: `${discoveryPrefix}/sensor/${DEVICE_ID}/config`,
  };
  const useTls = env.MQTT_TLS === 'true' || env.MQTT_TLS === '1';
  const options = {
    clientId: env.MQTT_CLIENT_ID || 'mittog-roskilde-server',
    keepalive: numberSetting(env.MQTT_KEEPALIVE, 60, 'MQTT_KEEPALIVE'),
    reconnectPeriod: numberSetting(env.MQTT_RECONNECT_PERIOD, 5000, 'MQTT_RECONNECT_PERIOD'),
    connectTimeout: 10000,
    will: {
      topic: topics.status,
      payload: 'offline',
      qos: 1,
      retain: true,
    },
  };

  if (env.MQTT_USER) options.username = env.MQTT_USER;
  if (env.MQTT_PASSWORD) options.password = env.MQTT_PASSWORD;

  return {
    url: `${useTls ? 'mqtts' : 'mqtt'}://${env.MQTT_HOST}:${port}`,
    options,
    topics,
  };
}

export function createMqttPayload(snapshot) {
  const departures = Array.isArray(snapshot?.departures) ? snapshot.departures : [];
  return {
    station: snapshot?.station ?? 'RO',
    lastOk: snapshot?.lastOk ?? null,
    trainCount: departures.length,
    departures: departures.map((train) => ({
      label: train.label || train.number || '',
      expected: train.expected ?? null,
      minutesToDeparture: train.minutesToDeparture ?? null,
      arrival: train.arrival ? {
        station: train.arrival.station ?? null,
        expected: train.arrival.expected ?? null,
        travelMinutes: train.arrival.travelMinutes ?? null,
      } : null,
      delayMinutes: train.delayMinutes ?? null,
      track: train.track ?? null,
      trackChanged: Boolean(train.trackChanged),
      cancelled: Boolean(train.cancelled),
      carriages: train.carriages ?? null,
      cphStops: Array.isArray(train.cphStops) ? train.cphStops : [],
    })),
  };
}

export function createDiscoveryConfig(topics) {
  return {
    name: 'Mittog Roskilde',
    object_id: DEVICE_ID,
    unique_id: 'mittog_roskilde_departures',
    state_topic: topics.departures,
    value_template: '{{ value_json.trainCount }}',
    json_attributes_topic: topics.departures,
    availability_topic: topics.status,
    payload_available: 'online',
    payload_not_available: 'offline',
    icon: 'mdi:train',
    unit_of_measurement: 'tog',
    device: {
      identifiers: [DEVICE_ID],
      name: 'Mittog Roskilde',
      model: 'Afgangstavle for Roskilde',
    },
  };
}

export function createMqttPublisher({ client, topics, logger = console }) {
  let connected = false;
  let closed = false;
  let latestSnapshot = null;
  let queue = Promise.resolve();

  const logError = (message, error) => {
    logger.error?.(message, error?.message || error);
  };
  const publish = (topic, payload) => client.publishAsync(topic, payload, { qos: 1, retain: true });
  const enqueue = (task) => {
    queue = queue.then(async () => {
      try {
        return await task();
      } catch (error) {
        logError('MQTT publicering fejlede:', error);
        return false;
      }
    });
    return queue;
  };
  const publishSnapshotNow = (snapshot) => publish(
    topics.departures,
    JSON.stringify(createMqttPayload(snapshot))
  );

  client.on('connect', () => {
    if (closed) return;
    connected = true;
    enqueue(async () => {
      await publish(topics.status, 'online');
      await publish(topics.discovery, JSON.stringify(createDiscoveryConfig(topics)));
      if (latestSnapshot) await publishSnapshotNow(latestSnapshot);
      logger.log?.('MQTT forbundet');
      return true;
    });
  });
  client.on('close', () => {
    connected = false;
  });
  client.on('offline', () => {
    connected = false;
  });
  client.on('error', (error) => {
    logError('MQTT fejl:', error);
  });

  return {
    publishSnapshot(snapshot) {
      latestSnapshot = snapshot;
      if (closed || !connected) return Promise.resolve(false);
      return enqueue(async () => {
        if (closed || !connected) return false;
        await publishSnapshotNow(snapshot);
        return true;
      });
    },
    whenIdle() {
      return queue;
    },
    async close() {
      if (closed) return;
      closed = true;
      await enqueue(async () => {
        if (connected) await publish(topics.status, 'offline');
        connected = false;
        await client.endAsync();
        return true;
      });
    },
  };
}

export function createMqttClientPublisher(config, logger = console) {
  const client = mqtt.connect(config.url, config.options);
  return createMqttPublisher({ client, topics: config.topics, logger });
}
