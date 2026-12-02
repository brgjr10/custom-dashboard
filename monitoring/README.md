# Home Lab Monitoring Stack

This directory contains a complete monitoring stack for the home lab including:

- **Prometheus** - Metrics collection and alerting rules
- **Alertmanager** - Alert routing and deduplication
- **Grafana** - Dashboards and visualization
- **Webhook Receiver** - Receives alerts from Alertmanager and forwards to Slack
- **Pi-hole Exporter** - Exposes Pi-hole metrics for Grafana
- **Node Exporter** - Host system metrics
- **cAdvisor** - Container metrics

## Quick Start

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```

2. Edit `.env` with your configuration:
   - `SLACK_WEBHOOK_URL_*` - Slack webhook URLs for different severity levels
   - `PIHOLE_URL` - Pi-hole API URL (e.g., http://pihole:80)
   - `PIHOLE_PASSWORD` - Pi-hole web UI password
   - `GRAFANA_ADMIN_PASSWORD` - Grafana admin password

3. Start the stack:
   ```bash
   docker-compose up -d
   ```

## Services

| Service | Port | Description |
|---------|------|-------------|
| Prometheus | 9090 | Metrics and alerting |
| Alertmanager | 9093 | Alert management |
| Grafana | 3000 | Dashboards |
| Webhook Receiver | 5000 | Alert webhook endpoint |
| Pi-hole Exporter | 9617 | Pi-hole metrics |
| Node Exporter | 9100 | Host metrics |
| cAdvisor | 8080 | Container metrics |

## Grafana Dashboards

Pre-configured dashboards are automatically provisioned:

1. **Pi-hole Query Log Analysis** (`pihole-query-analysis`)
   - DNS query rates (total, blocked, forwarded)
   - Block rate percentage
   - Query types distribution
   - Top blocked domains
   - Top querying clients
   - Reply types breakdown
   - Upstream DNS server usage
   - Query status distribution
   - Gravity list updates

2. **Docker Container Monitoring** (`docker-monitoring`)
   - Running container count
   - Memory/CPU usage gauges
   - Container memory/CPU/network/disk usage over time
   - Container details table with health status

## Alerting

Alert rules are defined in `prometheus/rules/docker-alerts.yml`:

- **ContainerDown** - Container stopped for >1min (critical)
- **ContainerRestarting** - Frequent restarts (warning)
- **ContainerHighMemoryUsage** - Memory >85% (warning)
- **ContainerHighCPUUsage** - CPU >85% (warning)
- **ContainerOOMKilled** - OOM killed (critical)
- **ContainerDiskPressure** - Disk >85% (warning)
- **ContainerNetworkErrors** - Network errors >10/s (warning)
- **ContainerHealthCheckFailing** - Health check failing >3min (warning)
- **DockerDaemonDown** - Docker daemon unreachable (critical)
- **DockerHighContainerCount** - >100 containers (info)

### Slack Integration

Configure Slack webhooks in `.env`:

```bash
SLACK_WEBHOOK_URL_CRITICAL=https://hooks.slack.com/services/XXX/YYY/ZZZ
SLACK_WEBHOOK_URL_WARNING=https://hooks.slack.com/services/XXX/YYY/ZZZ
SLACK_WEBHOOK_URL_INFO=https://hooks.slack.com/services/XXX/YYY/ZZZ
```

Or use a single webhook for all:
```bash
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/XXX/YYY/ZZZ
```

Alerts are routed by severity:
- **Critical** → `#alerts-critical` channel, 1h repeat interval
- **Warning** → `#alerts-warning` channel, 4h repeat interval
- **Info** → `#alerts-info` channel, 24h repeat interval

## Pi-hole Exporter

The Pi-hole exporter (`pihole-exporter/`) connects to the Pi-hole API and exposes metrics at `/metrics`. It supports both authenticated and unauthenticated access.

Metrics exposed:
- `pihole_dns_queries_total` - Total queries
- `pihole_dns_queries_blocked_total` - Blocked queries
- `pihole_dns_queries_forwarded_total` - Forwarded queries
- `pihole_dns_queries_cached_total` - Cached queries
- `pihole_block_rate_percent` - Block percentage
- `pihole_clients_total` - Unique clients
- `pihole_dns_queries_type_total` - Queries by type (A, AAAA, CNAME, etc.)
- `pihole_dns_queries_reply_type_total` - Reply types (IP, NXDOMAIN, CNAME, etc.)
- `pihole_dns_queries_by_status_total` - Status distribution
- `pihole_dns_queries_forwarded_by_upstream_total` - Upstream server usage
- `pihole_dns_queries_blocked_by_domain_total` - Top blocked domains
- `pihole_dns_queries_by_client_total` - Top clients
- `pihole_gravity_last_update_timestamp_seconds` - Last gravity update
- `pihole_gravity_domains_total` - Domains in gravity list

## Custom Dashboards

To add custom dashboards:

1. Create dashboard JSON in `grafana/dashboards/`
2. Restart Grafana: `docker-compose restart grafana`

Dashboards are auto-loaded from the provisioned directory.

## Troubleshooting

### Prometheus targets down
```bash
# Check Prometheus targets page at http://localhost:9090/targets
# Verify network connectivity between containers
```

### Pi-hole exporter not scraping
```bash
# Check exporter logs
docker logs pihole-exporter

# Verify Pi-hole API access
curl http://pihole:80/api/stats/summary
```

### Alerts not firing
```bash
# Check Alertmanager at http://localhost:9093
# Verify alert rules loaded in Prometheus at http://localhost:9090/rules
# Check webhook receiver logs
docker logs webhook-receiver
```

## Security Notes

- All services run on `network_mode: host` for simplicity
- In production, consider using a dedicated Docker network
- Change default Grafana password in `.env`
- Use secrets management for Slack webhooks and Pi-hole password
- Alertmanager config uses environment variable substitution for secrets

## Updating

```bash
docker-compose pull
docker-compose up -d
```
