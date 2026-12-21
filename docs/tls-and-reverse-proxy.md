# TLS, reverse proxy and security headers (ICI2-124)

Post-defense revision A3 (security). This is the production plan for HTTPS in front of ICI Local 2.0. The Nginx configuration below is a **template that has not been run against a real server**; validate it on the production machine with `nginx -t` and the checks in section 7 before go-live.

## 1. Topology

```
Browser ──HTTPS 443──▶ Nginx ──HTTP──▶ Spring Boot API   127.0.0.1:8081   (/api/**)
                         │
                         └──────────▶ static web app files (output of `npm run build`, the frontend `dist/` folder)
PostgreSQL listens on 127.0.0.1:5432 only.
```

- Only Nginx is reachable from the network. Ports **80** (redirect to HTTPS and certificate renewal) and **443** are open. **8081 and 5432 must never be exposed.** The API is already bound to `127.0.0.1` (`server.address` in `application.yml`) and the database port is published on `127.0.0.1` only (`compose.yaml`).
- Example firewall rule set on Ubuntu: `ufw default deny incoming`, `ufw allow 22/tcp` (restrict to the admin network), `ufw allow 80/tcp`, `ufw allow 443/tcp`, `ufw enable`.

## 2. Certificate

| Option | When it fits | Cost | Renewal |
|---|---|---|---|
| Let's Encrypt (certbot) | The server has a public DNS name and ports 80/443 are reachable from the internet | Free | Automatic, certificates last 90 days; certbot's systemd timer renews at about 60 days |
| Commercial domain-validated certificate | The school wants a vendor and support contract | Paid per year; **get a vendor quote** | Manual or vendor tool, yearly |
| Internal certificate authority | The system is only used on the campus network and has no public name | No certificate fee; staff time to install the CA on each computer | Set by the CA policy |

Recommendation: Let's Encrypt if the server has a public name (the public `/apply` form needs one anyway); otherwise a commercial certificate. A **self-signed** certificate is not acceptable for production: browsers warn applicants, and teaching users to click through warnings defeats the purpose of TLS.

Renewal checklist: `certbot renew --dry-run` after setup; confirm the timer with `systemctl list-timers | grep certbot`; add a calendar reminder 14 days before expiry for any manually renewed certificate; reload Nginx after renewal (`--deploy-hook "systemctl reload nginx"`).

## 3. Nginx template

```nginx
# /etc/nginx/sites-available/ici-local
limit_req_zone $binary_remote_addr zone=ici_login:10m rate=10r/m;
limit_req_zone $binary_remote_addr zone=ici_apply:10m rate=30r/m;

server {
    listen 80;
    server_name ici.example.edu.ph;                       # replace with the real name
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl http2;
    server_name ici.example.edu.ph;

    ssl_certificate     /etc/letsencrypt/live/ici.example.edu.ph/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/ici.example.edu.ph/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_timeout 1d;
    ssl_session_cache shared:ssl:10m;
    ssl_session_tickets off;

    # Matches spring.servlet.multipart (5 MB per file, 6 MB per request).
    client_max_body_size 6m;
    server_tokens off;

    # --- Web app (static files built from ICILocal2.0/frontend) ---
    root /var/www/ici-local/dist;
    index index.html;
    # Headers for the web app files only. They sit inside this location on purpose: Nginx inherits server-level add_header
    # lines into every location that defines none, which would duplicate them on the API responses below.
    # Start with Content-Security-Policy-Report-Only, watch the browser console for violations during UAT, then rename it
    # to Content-Security-Policy.
    location / {
        try_files $uri /index.html;                         # client-side routes such as /sign-in
        add_header Strict-Transport-Security "max-age=31536000" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-Frame-Options "DENY" always;
        add_header Referrer-Policy "no-referrer" always;
        add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;
        add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;
    }

    # --- API ---
    location /api/ {
        proxy_pass http://127.0.0.1:8081;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;      # OVERWRITE, never $proxy_add_x_forwarded_for
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }
    # Second layer of throttling in front of the application's own limits.
    location = /api/auth/login { limit_req zone=ici_login burst=5 nodelay; limit_req_status 429; proxy_pass http://127.0.0.1:8081; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header Host $host; }
    location /api/public/enrollment/ { limit_req zone=ici_apply burst=10 nodelay; limit_req_status 429; client_max_body_size 6m; proxy_pass http://127.0.0.1:8081; proxy_set_header X-Forwarded-For $remote_addr; proxy_set_header Host $host; }
}
```

Notes
- The **`X-Forwarded-For` overwrite is mandatory.** The application rate limits (public form and staff sign-in) read that header only when `PUBLIC_APPLY_TRUST_FORWARDED_FOR=true` and `LOGIN_TRUST_FORWARDED_FOR=true` are set, and they trust the first value. Appending instead of overwriting would let a client forge its address. See `docs/public-apply-security.md` and `docs/authentication.md`.
- The API sends its own security headers (section 4), so the `/api/` locations add none. Keep every `add_header` inside `location /` (the web app files); an `add_header` at server level would be inherited by `/api/` and duplicate the API's headers.
- Nginx's `limit_req` is a second layer. The application limits stay on (5 failed sign-ins per username, 30 per address; 5 public submissions per minute per address).

## 4. Headers the API sends (built in, `SecurityConfiguration`)

Every API response, including 401 and 403 errors, now carries:

| Header | Value | Why |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | Stops browsers guessing a download is a script (already on by default; now explicit) |
| `X-Frame-Options` | `DENY` | No embedding in frames (already on by default; now explicit) |
| `Content-Security-Policy` | `frame-ancestors 'none'; base-uri 'none'; form-action 'none'` | Blocks framing, `<base>` injection and form posts from API responses. It deliberately does **not** set `default-src 'none'` because some browsers' built-in PDF viewer breaks under it for report downloads |
| `Referrer-Policy` | `no-referrer` | URLs (which can contain record ids) are never sent to other sites |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` | The system uses none of these browser features |
| `Strict-Transport-Security` | `max-age=31536000` | Browsers refuse plain HTTP to this host for a year. Sent on every response because the API cannot tell it is behind HTTPS; browsers ignore it over plain HTTP. `includeSubDomains` and `preload` are deliberately off |
| `Cache-Control` | `no-cache, no-store, max-age=0, must-revalidate` | Already on; sensitive records are not cached |

**HSTS warning.** Once a browser has seen the header it will not connect over HTTP for a year. Turn it on only after HTTPS works on the real host name. If TLS is later removed or the certificate lapses, users get a hard failure with no click-through.

## 5. What the web app's Content-Security-Policy must allow

The web app is a Vite/React build that loads only its own scripts, styles and images (a search of the source found no external URLs). The template policy in section 3 therefore uses `'self'` everywhere, plus `style-src 'unsafe-inline'` because React applies some styles inline. Keep it in **Report-Only** mode through UAT, check the console on every main screen (sign-in, enrollment queue, requirements drawer, grade entry, reports and PDF downloads), then enforce it. If a future change adds a CDN, font host or analytics script, the policy must be updated first.

## 6. Cost items for the SAD cost table

These are the line items this task adds. Amounts marked "quote" are not known and must come from a vendor or the school's IT office; none are guessed here.

| Item | One-time | Yearly | Source |
|---|---|---|---|
| TLS certificate, Let's Encrypt | 0 | 0 | Free service; needs a public domain name |
| TLS certificate, commercial DV (alternative) | 0 | quote | Vendor quote |
| Domain name for the system | 0 | quote | Registrar quote; required for any public certificate |
| Nginx reverse proxy | 0 | 0 | Open source |
| Setup and hardening by IT staff (proxy, certificate, firewall, header checks) | staff time | staff time (renewal checks) | School IT estimate |
| External TLS and header scan (SSL Labs, testssl.sh) | 0 | 0 | Free tools |

## 7. Verification before go-live

1. `nginx -t` passes; `curl -I http://ici.example.edu.ph/` returns `301` to HTTPS.
2. `curl -sI https://ici.example.edu.ph/` and `curl -sI https://ici.example.edu.ph/api/auth/me` show the headers in section 4 once each (no duplicates, no conflicting values).
3. Port scan from outside the server shows only 22 (admin network), 80 and 443; `8081` and `5432` are closed.
4. Run [SSL Labs](https://www.ssllabs.com/ssltest/) or `testssl.sh` and confirm no TLS 1.0/1.1, no weak ciphers, and a valid chain.
5. Sign in with a wrong password six times from two different machines: each machine is limited separately, which proves the forwarded-address overwrite works (they must not share one bucket).
6. Submit a test enrollment with a 7 MB file; expect `413` from Nginx, not a timeout.
7. Renewal: `certbot renew --dry-run` succeeds.
