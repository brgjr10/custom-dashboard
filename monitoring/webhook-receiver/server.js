const http = require('http');
const https = require('https');
const url = require('url');

const PORT = process.env.PORT || 5000;
const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL || '';
const SLACK_WEBHOOK_URL_CRITICAL = process.env.SLACK_WEBHOOK_URL_CRITICAL || SLACK_WEBHOOK_URL;
const SLACK_WEBHOOK_URL_WARNING = process.env.SLACK_WEBHOOK_URL_WARNING || SLACK_WEBHOOK_URL;
const SLACK_WEBHOOK_URL_INFO = process.env.SLACK_WEBHOOK_URL_INFO || SLACK_WEBHOOK_URL;

// Generic webhook configuration
const GENERIC_WEBHOOK_URL = process.env.GENERIC_WEBHOOK_URL || '';
const GENERIC_WEBHOOK_URL_CRITICAL = process.env.GENERIC_WEBHOOK_URL_CRITICAL || GENERIC_WEBHOOK_URL;
const GENERIC_WEBHOOK_URL_WARNING = process.env.GENERIC_WEBHOOK_URL_WARNING || GENERIC_WEBHOOK_URL;
const GENERIC_WEBHOOK_URL_INFO = process.env.GENERIC_WEBHOOK_URL_INFO || GENERIC_WEBHOOK_URL;
const GENERIC_WEBHOOK_HEADERS = process.env.GENERIC_WEBHOOK_HEADERS ? JSON.parse(process.env.GENERIC_WEBHOOK_HEADERS) : {};
const GENERIC_WEBHOOK_METHOD = process.env.GENERIC_WEBHOOK_METHOD || 'POST';
const GENERIC_WEBHOOK_TEMPLATE = process.env.GENERIC_WEBHOOK_TEMPLATE || 'alertmanager';

function postToWebhook(webhookUrl, payload, headers = {}, method = 'POST') {
  if (!webhookUrl) {
    console.log('[webhook] No webhook URL configured, skipping notification');
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const parsed = new URL(webhookUrl);
    const data = JSON.stringify(payload);
    const options = {
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      method: method,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...headers
      }
    };

    const req = https.request(options, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve());
    });

    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function formatAlertMessage(alert, severity) {
  const icons = {
    critical: ':rotating_light:',
    warning: ':warning:',
    info: ':information_source:'
  };

  return {
    text: `${icons[severity] || ':bell:'} *${severity.toUpperCase()}: ${alert.labels.alertname}*`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `${severity.toUpperCase()}: ${alert.labels.alertname}`,
          emoji: true
        }
      },
      {
        type: 'section',
        fields: [
          {
            type: 'mrkdwn',
            text: `*Instance:*\n${alert.labels.instance || 'N/A'}`
          },
          {
            type: 'mrkdwn',
            text: `*Container:*\n${alert.labels.name || 'N/A'} (${alert.labels.id?.substring(0, 12) || 'N/A'})`
          },
          {
            type: 'mrkdwn',
            text: `*Severity:*\n${alert.labels.severity || severity}`
          },
          {
            type: 'mrkdwn',
            text: `*Started:*\n${new Date(alert.startsAt).toLocaleString()}`
          }
        ]
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Summary:* ${alert.annotations.summary}\n*Description:* ${alert.annotations.description}`
        }
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Alertmanager | ${alert.labels.alertname} | ${alert.status}`
          }
        ]
      }
    ]
  };
}

function formatGenericPayload(alert, severity, template = 'alertmanager') {
  if (template === 'simple') {
    return {
      alertname: alert.labels.alertname,
      severity: alert.labels.severity || severity,
      status: alert.status,
      instance: alert.labels.instance,
      summary: alert.annotations.summary,
      description: alert.annotations.description,
      startsAt: alert.startsAt,
      endsAt: alert.endsAt
    };
  }
  // Default Alertmanager-compatible format
  return {
    version: '4',
    groupKey: alert.labels.alertname,
    status: alert.status,
    receiver: 'webhook',
    groupLabels: { alertname: alert.labels.alertname },
    commonLabels: alert.labels,
    commonAnnotations: alert.annotations,
    externalURL: '',
    alerts: [
      {
        status: alert.status,
        labels: alert.labels,
        annotations: alert.annotations,
        startsAt: alert.startsAt,
        endsAt: alert.endsAt,
        generatorURL: alert.generatorURL || ''
      }
    ]
  };
}

function getWebhookUrlForSeverity(severity, alertSeverity) {
  const effSeverity = alertSeverity || severity;
  let slackUrl = SLACK_WEBHOOK_URL;
  let genericUrl = GENERIC_WEBHOOK_URL;

  if (effSeverity === 'critical') {
    slackUrl = SLACK_WEBHOOK_URL_CRITICAL;
    genericUrl = GENERIC_WEBHOOK_URL_CRITICAL;
  } else if (effSeverity === 'warning') {
    slackUrl = SLACK_WEBHOOK_URL_WARNING;
    genericUrl = GENERIC_WEBHOOK_URL_WARNING;
  } else if (effSeverity === 'info') {
    slackUrl = SLACK_WEBHOOK_URL_INFO;
    genericUrl = GENERIC_WEBHOOK_URL_INFO;
  }

  return { slack: slackUrl, generic: genericUrl };
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const path = parsedUrl.pathname;

  if (req.method === 'GET' && path === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', uptime: process.uptime() }));
  }

  if (req.method === 'POST' && (path === '/alerts' || path.startsWith('/alerts/'))) {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        const alerts = payload.alerts || [];
        const severity = path === '/alerts/critical' ? 'critical' :
                         path === '/alerts/warning' ? 'warning' :
                         path === '/alerts/info' ? 'info' : 'default';

        console.log(`[webhook] Received ${alerts.length} alerts (${severity})`);

        for (const alert of alerts) {
          // Log alert
          console.log(`[webhook] Alert: ${alert.labels.alertname} - ${alert.status} - ${alert.annotations.summary}`);

          // Determine webhook URLs based on severity
          const urls = getWebhookUrlForSeverity(severity, alert.labels.severity);

          // Send to Slack
          if (urls.slack) {
            try {
              const slackPayload = formatAlertMessage(alert, alert.labels.severity || severity);
              await postToWebhook(urls.slack, slackPayload);
              console.log(`[webhook] Sent to Slack: ${alert.labels.alertname}`);
            } catch (e) {
              console.error(`[webhook] Failed to send to Slack: ${e.message}`);
            }
          }

          // Send to generic webhook
          if (urls.generic) {
            try {
              const genericPayload = formatGenericPayload(alert, alert.labels.severity || severity, GENERIC_WEBHOOK_TEMPLATE);
              await postToWebhook(urls.generic, genericPayload, GENERIC_WEBHOOK_HEADERS, GENERIC_WEBHOOK_METHOD);
              console.log(`[webhook] Sent to generic webhook: ${alert.labels.alertname}`);
            } catch (e) {
              console.error(`[webhook] Failed to send to generic webhook: ${e.message}`);
            }
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', received: alerts.length }));
      } catch (e) {
        console.error(`[webhook] Error processing alert: ${e.message}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, () => {
  console.log(`Webhook receiver listening on port ${PORT}`);
  console.log(`Slack webhook configured: ${SLACK_WEBHOOK_URL ? 'yes' : 'no'}`);
  console.log(`Critical webhook: ${SLACK_WEBHOOK_URL_CRITICAL ? 'yes' : 'no'}`);
  console.log(`Warning webhook: ${SLACK_WEBHOOK_URL_WARNING ? 'yes' : 'no'}`);
  console.log(`Info webhook: ${SLACK_WEBHOOK_URL_INFO ? 'yes' : 'no'}`);
  console.log(`Generic webhook configured: ${GENERIC_WEBHOOK_URL ? 'yes' : 'no'}`);
  console.log(`Generic critical webhook: ${GENERIC_WEBHOOK_URL_CRITICAL ? 'yes' : 'no'}`);
  console.log(`Generic warning webhook: ${GENERIC_WEBHOOK_URL_WARNING ? 'yes' : 'no'}`);
  console.log(`Generic info webhook: ${GENERIC_WEBHOOK_URL_INFO ? 'yes' : 'no'}`);
  console.log(`Generic webhook template: ${GENERIC_WEBHOOK_TEMPLATE}`);
});
