#!/usr/bin/env bash
# Run on a fresh Ubuntu/Debian server as root, inside the unpacked folder:  bash hub/deploy/setup.sh
set -e
apt-get update -y && apt-get install -y docker.io docker-compose-v2 curl unzip iptables-persistent >/dev/null
# Oracle images ship iptables rules that block everything but SSH: open the web ports (the cloud firewall rule in the console is separate)
for p in 80 443; do iptables -C INPUT -p tcp --dport $p -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport $p -j ACCEPT; done
netfilter-persistent save >/dev/null 2>&1 || true
IP=$(curl -s https://api.ipify.org)
export DOMAIN="${DOMAIN:-${IP//./-}.sslip.io}"      # free hostname that points at this server; use your own domain by setting DOMAIN
cd "$(dirname "$0")"
cp ../hub.py ../admin.py . 2>/dev/null || true
cd ../..
docker compose -f hub/deploy/docker-compose.yml --project-directory . up -d --build
echo "Hub address: https://$DOMAIN"
sleep 8; curl -s "https://$DOMAIN/health" || echo "(certificate may need a minute; retry the line above)"
