#!/bin/bash
# HTTPS for the relay on the bare IP. Adds one nginx file, removes it again if nginx rejects it.
set -euo pipefail
IP=${1:?usage: setup-ip-https.sh PUBLIC_IP}; F=/etc/nginx/sites-available/media-publish-ip; L=/etc/nginx/sites-enabled/media-publish-ip
W=/var/www/media-publish-acme; C=/etc/nginx/media-publish; A=/root/.acme.sh/acme.sh
undo() { rm -f $L; nginx -t -q && systemctl reload nginx; echo "FAILED, nginx file removed"; }
trap undo ERR
nginx -t -q; echo nginx-ok-before
mkdir -p $W; install -d -m 700 $C
http() { cat <<N
server {
    listen 80;
    server_name $IP;
    location /.well-known/acme-challenge/ { root $W; }
    location / { return 404; }
}
N
}
http > $F; ln -sf $F $L; nginx -t -q; systemctl reload nginx
if [ ! -e $A ]; then
  D=$(mktemp -d); git clone -q --depth 1 https://gitee.com/neilpang/acme.sh "$D/a"
  cd "$D/a"; ./acme.sh --install --home /root/.acme.sh --noprofile >/dev/null; cd /; rm -rf "$D"
fi
$A --version | tail -1
$A --issue --server letsencrypt -d $IP -w $W --cert-profile shortlived --days 4 2>&1 | grep -vE '^[A-Za-z0-9+/=]{40,}$|CERT' | tail -8
{ http; cat <<N
server {
    listen 443 ssl default_server;
    server_name $IP;
    ssl_certificate $C/cert.pem;
    ssl_certificate_key $C/key.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;
    client_max_body_size 25m;
    location /v2/ {
        proxy_pass http://127.0.0.1:8787;
        proxy_read_timeout 90s;
    }
    location / { return 404; }
}
N
} > $F.new
$A --install-cert -d $IP --key-file $C/key.pem --fullchain-file $C/cert.pem --reloadcmd "systemctl reload nginx" 2>&1 | tail -2
mv $F.new $F; nginx -t -q; systemctl reload nginx
openssl x509 -in $C/cert.pem -noout -issuer -dates
crontab -l | grep acme.sh
sleep 1; echo "https: $(curl -s -m 8 https://$IP/v2/egress-ip)"
