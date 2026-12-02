const http = require('http');
const https = require('https');
const url = require('url');

const PORT = process.env.PORT || 5000;
const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL || '';
const SLACK_WEBHOOK_URL_CRITICAL = process.env.SLACK_WEBHOOK_URL_CRITICAL || SLACK_WEBHOOK_URL;
const SLACK_WEBHOOK_URL_WARNING = process.env.SLACK_WEBHOOK_URL_WARNING || SLACK_WEBHOOK_URL;
const SLACK_WEBHOOK_URL_INFO = process.env.SLACK_WEBHOOK_URL_INFO || SLACK_WEBHOOK_URL;

function postToSlack(webhookUrl, payload) {
  if (!webhookUrl) {
    console.log('[webhook] No Slack webhook URL configured, skipping Slack notification');
    return Promise.resolve();
  }
  
  return new Promise((resolve, reject) => {
    const parsed = new URL(webhookUrl);
    const data = JSON.stringify(payload);
    const options = {
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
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
          
          // Determine webhook URL based on severity
          let webhookUrl = SLACK_WEBHOOK_URL;
          if (alert.labels.severity === 'critical' || severity === 'critical') {
            webhookUrl = SLACK_WEBHOOK_URL_CRITICAL;
          } else if (alert.labels.severity === 'warning' || severity === 'warning') {
            webhookUrl = SLACK_WEBHOOK_URL_WARNING;
          } else if (alert.labels.severity === 'info' || severity === 'info') {
            webhookUrl = SLACK_WEBHOOK_URL_INFO;
          }
          
          // Send to Slack
          try {
            const slackPayload = formatAlertMessage(alert, alert.labels.severity || severity);
            await postToSlack(webhookUrl, slackPayload);
            console.log(`[webhook] Sent to Slack: ${alert.labels.alertname}`);
          } catch (e) {
            console.error(`[webhook] Failed to send to Slack: ${e.message}`);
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
});
