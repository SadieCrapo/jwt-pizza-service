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
const requests = {}; // { method, path, status, latency, count }
const authAttempts = { success: 0, failure: 0 };
const purchases = {
  success: { orders: 0, pizzas: 0, revenue: 0, latency: 0 },
  failure: { orders: 0, pizzas: 0, revenue: 0, latency: 0 },
};
const activeUsers = {};
const ACTIVE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

// Function to track when a pizza is purchased
function pizzaPurchase(success, latency, revenue, pizzas) {
  purchases[success].orders++;
  purchases[success].pizzas += pizzas;
  purchases[success].revenue += revenue;
  purchases[success].latency += latency;
}

// Function to track authenticated users who have made a request in the last 5 minutes
function trackActiveUser(req, res, path) {
  if (!req.user) return; // not logged in

  const isLogout =
    req.method === 'DELETE' &&
    path === '/api/auth/' &&
    res.statusCode >= 200 && res.statusCode < 300;

  if (isLogout) {
    delete activeUsers[req.user.id];
  } else {
    activeUsers[req.user.id] = Date.now();
  }
}

function getActiveUserCount() {
  const cutoff = Date.now() - ACTIVE_WINDOW_MS;
  Object.keys(activeUsers).forEach((id) => {
    if (activeUsers[id] < cutoff) {
      delete activeUsers[id];
    }
  });
  return Object.keys(activeUsers).length;
}

// Middleware to track requests
function requestTracker(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    const latency = Date.now() - start;  // milliseconds
    const path = req.route ? req.baseUrl + req.route.path : 'unknown';
    const status = `${Math.floor(res.statusCode / 100)}xx`;
    const endpoint = `[${req.method}] ${path} ${status}`;

    requests[endpoint] = requests[endpoint] || {method: req.method, path, status, latency: 0, count: 0};
    requests[endpoint].latency += latency;
    requests[endpoint].count++;

    trackActiveUser(req, res, path);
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
    const { method, path, status, latency, count } = requests[endpoint];
    const attributes = { method, path, status };

    metrics.push(createMetric('requests', count, '1', 'sum', 'asInt', attributes));
    metrics.push(createMetric('request_latency', latency, 'ms', 'sum', 'asDouble', attributes));
  });

  metrics.push(createMetric('cpu_percent', getCpuUsagePercentage(), '%', 'gauge', 'asDouble', {}));

  metrics.push(createMetric('memory_percent', getMemoryUsagePercentage(), '%', 'gauge', 'asDouble', {}));

  Object.keys(authAttempts).forEach((success) => {
    metrics.push(createMetric('auth_attempt', authAttempts[success], '1', 'sum', 'asInt', { success }));
  });

  Object.keys(purchases).forEach((success) => {
    const { orders, pizzas, revenue, latency } = purchases[success];

    metrics.push(createMetric('purchase', orders, '1', 'sum', 'asInt', { success }));
    metrics.push(createMetric('purchase_latency', latency, 'ms', 'sum', 'asDouble', { success }));

    if (success === 'success') {
      metrics.push(createMetric('pizza', pizzas, '1', 'sum', 'asInt', {}));
      metrics.push(createMetric('revenue', revenue, '1', 'sum', 'asDouble', {}));
    }
  });

  metrics.push(createMetric('active_user', getActiveUserCount(), '1', 'gauge', 'asInt', {}));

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

module.exports = { requestTracker, authTracker, pizzaPurchase };