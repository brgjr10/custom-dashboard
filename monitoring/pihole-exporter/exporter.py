#!/usr/bin/env python3
"""
Pi-hole Prometheus Exporter
Exposes Pi-hole stats as Prometheus metrics for Grafana dashboards.
"""

import os
import time
import json
import logging
import requests
from prometheus_client import start_http_server, Gauge, Counter, Histogram, CollectorRegistry
from prometheus_client.core import REGISTRY

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

PIHOLE_URL = os.getenv('PIHOLE_URL', 'http://pihole:80')
PIHOLE_PASSWORD = os.getenv('PIHOLE_PASSWORD', '')
EXPORTER_PORT = int(os.getenv('EXPORTER_PORT', '9617'))
SCRAPE_INTERVAL = int(os.getenv('SCRAPE_INTERVAL', '30'))

# Prometheus metrics
dns_queries_total = Counter('pihole_dns_queries_total', 'Total DNS queries', ['instance'])
dns_queries_blocked_total = Counter('pihole_dns_queries_blocked_total', 'Total blocked DNS queries', ['instance'])
dns_queries_forwarded_total = Counter('pihole_dns_queries_forwarded_total', 'Total forwarded DNS queries', ['instance'])
dns_queries_cached_total = Counter('pihole_dns_queries_cached_total', 'Total cached DNS queries', ['instance'])

dns_queries_rate = Gauge('pihole_dns_queries_rate', 'DNS queries per second', ['instance'])
dns_queries_blocked_rate = Gauge('pihole_dns_queries_blocked_rate', 'Blocked DNS queries per second', ['instance'])
dns_queries_forwarded_rate = Gauge('pihole_dns_queries_forwarded_rate', 'Forwarded DNS queries per second', ['instance'])

block_rate_percent = Gauge('pihole_block_rate_percent', 'Percentage of queries blocked', ['instance'])
clients_total = Gauge('pihole_clients_total', 'Total unique clients', ['instance'])

# Query types
dns_queries_by_type = Counter('pihole_dns_queries_type_total', 'DNS queries by type', ['instance', 'type'])

# Reply types
dns_queries_by_reply_type = Counter('pihole_dns_queries_reply_type_total', 'DNS queries by reply type', ['instance', 'reply_type'])

# Status
dns_queries_by_status = Counter('pihole_dns_queries_by_status_total', 'DNS queries by status', ['instance', 'status'])

# Upstream servers
dns_queries_by_upstream = Counter('pihole_dns_queries_forwarded_by_upstream_total', 'DNS queries forwarded by upstream', ['instance', 'upstream'])

# Top domains (blocked)
dns_queries_blocked_by_domain = Counter('pihole_dns_queries_blocked_by_domain_total', 'Blocked queries by domain', ['instance', 'domain'])

# Top clients
dns_queries_by_client = Counter('pihole_dns_queries_by_client_total', 'Queries by client', ['instance', 'client'])

# Gravity
gravity_last_update = Gauge('pihole_gravity_last_update_timestamp_seconds', 'Last gravity update timestamp', ['instance'])
gravity_domains = Gauge('pihole_gravity_domains_total', 'Number of domains in gravity list', ['instance'])

# Recent queries (for table panel)
recent_queries = []

class PiHoleExporter:
    def __init__(self, url, password):
        self.url = url.rstrip('/')
        self.password = password
        self.session = requests.Session()
        self.sid = None
        self.csrf = None
        self.last_stats = {}
        
    def authenticate(self):
        """Authenticate with Pi-hole API"""
        if not self.password:
            logger.info("No password configured, trying unauthenticated access")
            return True
            
        try:
            auth_url = f"{self.url}/api/auth"
            response = self.session.post(
                auth_url,
                json={"password": self.password},
                timeout=10
            )
            
            if response.status_code == 200:
                data = response.json()
                session_data = data.get('session', {})
                self.sid = session_data.get('sid') or data.get('token')
                self.csrf = session_data.get('csrf')
                
                if self.sid:
                    self.session.cookies.set('sid', self.sid)
                    logger.info("Successfully authenticated with Pi-hole")
                    return True
                    
            logger.error(f"Authentication failed: {response.status_code} - {response.text}")
            return False
            
        except Exception as e:
            logger.error(f"Authentication error: {e}")
            return False
    
    def get_headers(self):
        """Get headers for authenticated requests"""
        headers = {}
        if self.sid:
            headers['Cookie'] = f'sid={self.sid}'
        if self.csrf:
            headers['X-CSRF-TOKEN'] = self.csrf
        return headers
    
    def fetch_stats(self):
        """Fetch stats from Pi-hole API"""
        try:
            # Try new API first
            stats_url = f"{self.url}/api/stats/summary"
            response = self.session.get(stats_url, headers=self.get_headers(), timeout=10)
            
            if response.status_code == 401:
                logger.info("Session expired, re-authenticating...")
                if self.authenticate():
                    response = self.session.get(stats_url, headers=self.get_headers(), timeout=10)
            
            if response.status_code == 200:
                return response.json()
            
            # Fallback to legacy API
            logger.info("New API failed, trying legacy API...")
            legacy_url = f"{self.url}/api.php"
            params = {'summary': '', 'auth': self.password} if self.password else {'summary': ''}
            response = self.session.get(legacy_url, params=params, timeout=10)
            
            if response.status_code == 200:
                return response.json()
                
            logger.error(f"Failed to fetch stats: {response.status_code}")
            return None
            
        except Exception as e:
            logger.error(f"Error fetching stats: {e}")
            return None
    
    def fetch_query_log(self, limit=100):
        """Fetch recent query log"""
        try:
            query_url = f"{self.url}/api/query_log"
            params = {'limit': limit}
            response = self.session.get(query_url, headers=self.get_headers(), params=params, timeout=10)
            
            if response.status_code == 401:
                if self.authenticate():
                    response = self.session.get(query_url, headers=self.get_headers(), params=params, timeout=10)
            
            if response.status_code == 200:
                data = response.json()
                return data.get('data', [])
            
            return []
        except Exception as e:
            logger.error(f"Error fetching query log: {e}")
            return []
    
    def fetch_gravity_info(self):
        """Fetch gravity list info"""
        try:
            gravity_url = f"{self.url}/api/gravity"
            response = self.session.get(gravity_url, headers=self.get_headers(), timeout=10)
            
            if response.status_code == 401:
                if self.authenticate():
                    response = self.session.get(gravity_url, headers=self.get_headers(), timeout=10)
            
            if response.status_code == 200:
                return response.json()
            
            return None
        except Exception as e:
            logger.error(f"Error fetching gravity info: {e}")
            return None
    
    def update_metrics(self):
        """Update all Prometheus metrics"""
        instance = self.url.replace('http://', '').replace('https://', '')
        
        stats = self.fetch_stats()
        if not stats:
            return
        
        # Handle both new and legacy API formats
        if 'queries' in stats:
            # New API format
            queries = stats.get('queries', {})
            total = queries.get('total', 0)
            blocked = queries.get('blocked', 0)
            forwarded = queries.get('forwarded', 0)
            cached = queries.get('cached', 0)
            clients = stats.get('clients', {}).get('total', 0)
            percent_blocked = queries.get('percent_blocked', 0)
        else:
            # Legacy API format
            total = stats.get('dns_queries_today', 0)
            blocked = stats.get('ads_blocked_today', 0)
            forwarded = stats.get('queries_forwarded', 0)
            cached = stats.get('queries_cached', 0)
            clients = stats.get('clients_ever_seen', 0)
            percent_blocked = stats.get('ads_percentage_today', 0)
        
        # Calculate rates (simple delta from last scrape)
        if instance in self.last_stats:
            last = self.last_stats[instance]
            time_delta = time.time() - last.get('time', time.time())
            if time_delta > 0:
                dns_queries_rate.labels(instance=instance).set((total - last.get('total', 0)) / time_delta)
                dns_queries_blocked_rate.labels(instance=instance).set((blocked - last.get('blocked', 0)) / time_delta)
                dns_queries_forwarded_rate.labels(instance=instance).set((forwarded - last.get('forwarded', 0)) / time_delta)
        
        # Initialize last_stats for this instance if not present
        if instance not in self.last_stats:
            self.last_stats[instance] = {
                'total': total,
                'blocked': blocked,
                'forwarded': forwarded,
                'cached': cached,
                'total_reported': 0,
                'blocked_reported': 0,
                'forwarded_reported': 0,
                'cached_reported': 0,
                'time': time.time()
            }
        
        # Update counters (these are cumulative) - FIX: use reported values for delta
        last = self.last_stats[instance]
        dns_queries_total.labels(instance=instance).inc(total - last.get('total_reported', 0))
        dns_queries_blocked_total.labels(instance=instance).inc(blocked - last.get('blocked_reported', 0))
        dns_queries_forwarded_total.labels(instance=instance).inc(forwarded - last.get('forwarded_reported', 0))
        dns_queries_cached_total.labels(instance=instance).inc(cached - last.get('cached_reported', 0))
        
        # Update reported values after incrementing
        self.last_stats[instance]['total_reported'] = total
        self.last_stats[instance]['blocked_reported'] = blocked
        self.last_stats[instance]['forwarded_reported'] = forwarded
        self.last_stats[instance]['cached_reported'] = cached
        self.last_stats[instance]['total'] = total
        self.last_stats[instance]['blocked'] = blocked
        self.last_stats[instance]['forwarded'] = forwarded
        self.last_stats[instance]['cached'] = cached
        self.last_stats[instance]['time'] = time.time()
        
        # Gauges
        block_rate_percent.labels(instance=instance).set(percent_blocked)
        clients_total.labels(instance=instance).set(clients)
        
        # Fetch query log for detailed metrics
        query_log = self.fetch_query_log(1000)
        if query_log:
            self.process_query_log(instance, query_log)
        
        # Fetch gravity info
        gravity = self.fetch_gravity_info()
        if gravity:
            gravity_last_update.labels(instance=instance).set(gravity.get('last_update', 0))
            gravity_domains.labels(instance=instance).set(gravity.get('domains', 0))
        
        logger.info(f"Updated metrics for {instance}: {total} queries, {blocked} blocked, {percent_blocked:.2f}% blocked")
    
    def process_query_log(self, instance, queries):
        """Process query log for detailed metrics"""
        type_counts = {}
        reply_type_counts = {}
        status_counts = {}
        upstream_counts = {}
        domain_counts = {}
        client_counts = {}
        
        for q in queries:
            # Query type
            qtype = q.get('type', 'UNKNOWN')
            type_counts[qtype] = type_counts.get(qtype, 0) + 1
            
            # Reply type
            reply = q.get('reply', 'UNKNOWN')
            reply_type_counts[reply] = reply_type_counts.get(reply, 0) + 1
            
            # Status
            status = q.get('status', 'UNKNOWN')
            status_counts[status] = status_counts.get(status, 0) + 1
            
            # Upstream (if forwarded)
            if q.get('forward') and q.get('upstream'):
                upstream = q.get('upstream')
                upstream_counts[upstream] = upstream_counts.get(upstream, 0) + 1
            
            # Blocked domains
            if status in ('blocked', 'gravity', 'regex', 'blocklist'):
                domain = q.get('domain', 'unknown')
                domain_counts[domain] = domain_counts.get(domain, 0) + 1
            
            # Clients
            client = q.get('client', 'unknown')
            client_counts[client] = client_counts.get(client, 0) + 1
        
        # Update metrics
        for qtype, count in type_counts.items():
            dns_queries_by_type.labels(instance=instance, type=qtype).inc(count)
        
        for reply, count in reply_type_counts.items():
            dns_queries_by_reply_type.labels(instance=instance, reply_type=reply).inc(count)
        
        for status, count in status_counts.items():
            dns_queries_by_status.labels(instance=instance, status=status).inc(count)
        
        for upstream, count in upstream_counts.items():
            dns_queries_by_upstream.labels(instance=instance, upstream=upstream).inc(count)
        
        for domain, count in list(domain_counts.items())[:50]:  # Top 50
            dns_queries_blocked_by_domain.labels(instance=instance, domain=domain).inc(count)
        
        for client, count in list(client_counts.items())[:50]:  # Top 50
            dns_queries_by_client.labels(instance=instance, client=client).inc(count)

def main():
    logger.info(f"Starting Pi-hole Exporter on port {EXPORTER_PORT}")
    logger.info(f"Pi-hole URL: {PIHOLE_URL}")
    logger.info(f"Scrape interval: {SCRAPE_INTERVAL}s")
    
    exporter = PiHoleExporter(PIHOLE_URL, PIHOLE_PASSWORD)
    
    # Initial authentication
    if PIHOLE_PASSWORD:
        exporter.authenticate()
    
    # Start Prometheus HTTP server
    start_http_server(EXPORTER_PORT)
    logger.info(f"Prometheus metrics available at http://0.0.0.0:{EXPORTER_PORT}/metrics")
    
    # Main loop
    while True:
        try:
            exporter.update_metrics()
        except Exception as e:
            logger.error(f"Error in main loop: {e}")
        
        time.sleep(SCRAPE_INTERVAL)

if __name__ == '__main__':
    main()
