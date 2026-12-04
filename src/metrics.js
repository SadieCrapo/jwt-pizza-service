const config = require('./config');
const os = require('os');

function getCpuUsagePercentage() {
  const cpuUsage = os.loadavg()[0] / os.cpus().length;
  return cpuUsage.toFixed(2) * 100;
}

function getMemoryUsagePercentage() {
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  const usedMemory = totalMemory - freeMemory;
  const memoryUsage = (usedMemory / totalMemory) * 100;
  return memoryUsage.toFixed(2);
}

// Metrics stored in memory
const requests = {};
const authAttempts = { success: 0, failure: 0 };
let greetingChangedCount = 0;

// Function to track when the greeting is changed
function greetingChanged() {
  greetingChangedCount++;
}

// Middleware to track requests
function requestTracker(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    const latency = Date.now() - start;  // milliseconds
    const path = req.route ? req.baseUrl + req.route.path : 'unknown';
    const endpoint = `[${req.method}] ${path}`;

    requests[endpoint] = requests[endpoint] || {method: req.method, path, latency: 0, count: 0};
    requests[endpoint].latency += latency;
    requests[endpoint].count++;
  });
  next();
}

// Middleware to track auth attempts
function authTracker(req, res, next) {
  res.on('finish', () => {
    (res.statusCode >= 200 && res.statusCode < 300) ? authAttempts.success++ : authAttempts.failure++;
  });
  next();
}

// This will periodically send metrics to Grafana
setInterval(() => {
  const metrics = [];
  Object.keys(requests).forEach((endpoint) => {
    const { method, path, latency, count } = requests[endpoint];
    const attributes = { method, path };

    metrics.push(createMetric('requests', count, '1', 'sum', 'asInt', attributes));
    metrics.push(createMetric('request_latency', latency, 'ms', 'sum', 'asDouble', attributes));
  });

  metrics.push(createMetric('cpu_percent', getCpuUsagePercentage(), '%', 'gauge', 'asDouble', {}));

  metrics.push(createMetric('memory_percent', getMemoryUsagePercentage(), '%', 'gauge', 'asDouble', {}));

  Object.keys(authAttempts).forEach((success) => {
    metrics.push(createMetric('auth_attempt', authAttempts[success], '1', 'sum', 'asInt', { success }));
  });

  metrics.push(createMetric('greetingChange', greetingChangedCount, '1', 'sum', 'asInt', {}));

  sendMetricToGrafana(metrics);
}, 10000);

function createMetric(metricName, metricValue, metricUnit, metricType, valueType, attributes) {
  attributes = { ...attributes, source: config.metrics.source };

  const metric = {
    name: metricName,
    unit: metricUnit,
    [metricType]: {
      dataPoints: [
        {
          [valueType]: metricValue,
          timeUnixNano: Date.now() * 1000000,
          attributes: [],
        },
      ],
    },
  };

  Object.keys(attributes).forEach((key) => {
    metric[metricType].dataPoints[0].attributes.push({
      key: key,
      value: { stringValue: attributes[key] },
    });
  });

  if (metricType === 'sum') {
    metric[metricType].aggregationTemporality = 'AGGREGATION_TEMPORALITY_CUMULATIVE';
    metric[metricType].isMonotonic = true;
  }

  return metric;
}

function sendMetricToGrafana(metrics) {
  const body = {
    resourceMetrics: [
      {
        scopeMetrics: [
          {
            metrics,
          },
        ],
      },
    ],
  };

  fetch(`${config.metrics.endpointUrl}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${config.metrics.accountId}:${config.metrics.apiKey}`, 'Content-Type': 'application/json' },
  })
    .then((response) => {
      if (!response.ok) {
        throw new Error(`HTTP status: ${response.status}`);
      }
      console.log("metrics sent");
    })
    .catch((error) => {
      console.error('Error pushing metrics:', error);
    });
}

module.exports = { requestTracker, authTracker, greetingChanged };