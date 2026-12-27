#!/usr/bin/env python3
"""A simulated OpenID Connect provider, Microsoft and Google, for the single sign-on tests (#161).

It is never a real identity provider: it signs whoever the browser says it is. It runs only in
the `mock` compose profile, and prisma-web talks to it only when SSO_GOOGLE_ISSUER and
SSO_MICROSOFT_AUTHORITY point at it (docs/sso.md).

Two faces, as the real ones have:
- the browser's: `MOCK_SSO_PUBLIC_URL` (the authorization endpoint, published on the host);
- prisma-web's: `MOCK_SSO_INTERNAL_URL` (the issuer, the token endpoint and the keys).

The authorization endpoint shows a form asking who signs in. A test can skip the form by adding
`mock_user=<email>` (and `mock_unverified=1`, `mock_deny=1`, `mock_hd=<domain>`) to the URL.

Uses only the standard library: the RSA key is made at start, and the ID token is signed with
RS256 (PKCS #1 v1.5 over SHA-256) by hand.
"""

import base64
import hashlib
import html
import json
import os
import secrets
import socket
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PUBLIC = os.environ.get("MOCK_SSO_PUBLIC_URL", "http://127.0.0.1:8092").rstrip("/")
INTERNAL = os.environ.get("MOCK_SSO_INTERNAL_URL", "http://sso-mock:8092").rstrip("/")
BIND = int(os.environ.get("MOCK_SSO_PORT", "8092"))
# client_id -> client_secret the token endpoint accepts.
CLIENTS = {"mock-google-client": "mock-google-secret", "mock-microsoft-client": "mock-microsoft-secret"}


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def is_probable_prime(n, rounds=40):
    if n < 2:
        return False
    for p in (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37):
        if n % p == 0:
            return n == p
    d, s = n - 1, 0
    while d % 2 == 0:
        d, s = d // 2, s + 1
    for _ in range(rounds):
        a = secrets.randbelow(n - 3) + 2
        x = pow(a, d, n)
        if x in (1, n - 1):
            continue
        for _ in range(s - 1):
            x = pow(x, 2, n)
            if x == n - 1:
                break
        else:
            return False
    return True


def prime(bits):
    while True:
        c = secrets.randbits(bits) | (1 << (bits - 1)) | (1 << (bits - 2)) | 1
        if is_probable_prime(c):
            return c


def rsa_key(bits=2048):
    e = 65537
    while True:
        p, q = prime(bits // 2), prime(bits // 2)
        phi = (p - 1) * (q - 1)
        if p != q and phi % e:
            n = p * q
            if n.bit_length() == bits:
                return n, e, pow(e, -1, phi)


N, E, D = rsa_key()
KID = "mock-" + hashlib.sha256(str(N).encode()).hexdigest()[:12]
K = (N.bit_length() + 7) // 8
SHA256_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def sign(msg):
    t = SHA256_PREFIX + hashlib.sha256(msg).digest()
    em = b"\x00\x01" + b"\xff" * (K - len(t) - 3) + b"\x00" + t
    return pow(int.from_bytes(em, "big"), D, N).to_bytes(K, "big")


def jwt(claims):
    head = b64u(json.dumps({"alg": "RS256", "typ": "JWT", "kid": KID}).encode())
    body = b64u(json.dumps(claims).encode())
    return f"{head}.{body}.{b64u(sign(f'{head}.{body}'.encode()))}"


JWKS = {"keys": [{"kty": "RSA", "use": "sig", "alg": "RS256", "kid": KID,
                  "n": b64u(N.to_bytes(K, "big")), "e": b64u(E.to_bytes(3, "big"))}]}

# code -> what the token endpoint answers for it, once.
CODES = {}


def provider_of(path):
    """('google', None) or ('microsoft', tenant) and the rest of the path."""
    parts = path.strip("/").split("/")
    if parts[:1] == ["google"]:
        return "google", None, "/".join(parts[1:])
    if parts[:1] == ["microsoft"] and len(parts) >= 3 and parts[2] == "v2.0":
        return "microsoft", parts[1], "/".join(parts[3:])
    return None, None, None


def issuer(provider, tenant):
    return f"{INTERNAL}/google" if provider == "google" else f"{INTERNAL}/microsoft/{tenant}/v2.0"


def claims_for(provider, tenant, email, verified, hd, client_id, nonce):
    now = int(time.time())
    sub = hashlib.sha256(f"{provider}:{tenant}:{email.lower()}".encode()).hexdigest()[:24]
    c = {"iss": issuer(provider, tenant), "aud": client_id, "sub": sub, "iat": now, "exp": now + 600,
         "nonce": nonce, "name": email.split("@")[0]}
    if provider == "google":
        c.update(email=email, email_verified=verified)
        domain = email.split("@")[-1].lower()
        if hd or domain != "gmail.com":
            c["hd"] = hd or domain
    else:
        c.update(tid=tenant, oid=sub, preferred_username=email)
        if verified:
            c["email"] = email
    return c


FORM = """<!doctype html><html><head><meta charset="utf-8"><title>Simulated {name}</title></head>
<body style="font-family:sans-serif;max-width:28rem;margin:4rem auto">
<h1>Simulated {name} sign-in</h1><p>A test provider: it signs in whoever you type.</p>
<form method="get" action="">{hidden}
<label>Email <input name="mock_user" type="email" required autofocus></label>
<p><label><input type="checkbox" name="mock_unverified" value="1"> Email not verified</label></p>
<p><button type="submit">Sign in</button> <button type="submit" name="mock_deny" value="1" formnovalidate>Cancel</button></p>
</form></body></html>"""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print("sso-mock:", fmt % args, flush=True)

    def send(self, status, body, ctype="application/json", headers=()):
        raw = body if isinstance(body, bytes) else (json.dumps(body) if ctype == "application/json" else body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        q = dict(urllib.parse.parse_qsl(url.query))
        if url.path == "/health":
            return self.send(200, {"ok": True})
        provider, tenant, rest = provider_of(url.path)
        if not provider:
            return self.send(404, {"error": "not_found"})
        prefix = "google" if provider == "google" else f"microsoft/{tenant}/v2.0"
        if rest == ".well-known/openid-configuration":
            return self.send(200, {
                "issuer": issuer(provider, tenant),
                "authorization_endpoint": f"{PUBLIC}/{prefix}/authorize",
                "token_endpoint": f"{INTERNAL}/{prefix}/token",
                "jwks_uri": f"{INTERNAL}/{prefix}/keys",
                "response_types_supported": ["code"],
                "id_token_signing_alg_values_supported": ["RS256"],
                "code_challenge_methods_supported": ["S256"],
            })
        if rest == "keys":
            return self.send(200, JWKS)
        if rest == "authorize":
            return self.authorize(provider, tenant, q)
        return self.send(404, {"error": "not_found"})

    def authorize(self, provider, tenant, q):
        redirect = q.get("redirect_uri", "")
        if q.get("client_id") not in CLIENTS or not redirect.startswith(("http://", "https://")):
            return self.send(400, {"error": "invalid_request"})
        if q.get("response_type") != "code" or q.get("code_challenge_method") != "S256" or "openid" not in q.get("scope", "").split():
            return self.send(400, {"error": "invalid_request", "detail": "code flow, S256 and openid required"})
        back = lambda extra: self.send(302, b"", "text/plain", [("Location", redirect + ("&" if "?" in redirect else "?") + urllib.parse.urlencode({**extra, "state": q.get("state", "")}))])
        if q.get("mock_deny"):
            return back({"error": "access_denied", "error_description": "the user cancelled"})
        email = q.get("mock_user")
        if not email:
            keep = {k: v for k, v in q.items() if not k.startswith("mock_")}
            hidden = "".join(f'<input type="hidden" name="{html.escape(k)}" value="{html.escape(v)}">' for k, v in keep.items())
            return self.send(200, FORM.format(name="Microsoft" if provider == "microsoft" else "Google", hidden=hidden), "text/html; charset=utf-8")
        code = secrets.token_urlsafe(24)
        CODES[code] = {
            "client_id": q["client_id"], "redirect_uri": redirect, "challenge": q.get("code_challenge", ""),
            "claims": claims_for(provider, tenant, email, not q.get("mock_unverified"), q.get("mock_hd"), q["client_id"], q.get("nonce", "")),
        }
        return back({"code": code})

    def do_POST(self):
        provider, tenant, rest = provider_of(urllib.parse.urlsplit(self.path).path)
        if rest != "token":
            return self.send(404, {"error": "not_found"})
        n = int(self.headers.get("Content-Length") or 0)
        f = dict(urllib.parse.parse_qsl(self.rfile.read(n).decode()))
        entry = CODES.pop(f.get("code", ""), None)
        if CLIENTS.get(f.get("client_id")) != f.get("client_secret"):
            return self.send(401, {"error": "invalid_client"})
        if not entry or f.get("grant_type") != "authorization_code" or entry["client_id"] != f.get("client_id") or entry["redirect_uri"] != f.get("redirect_uri"):
            return self.send(400, {"error": "invalid_grant"})
        verifier = f.get("code_verifier", "")
        if b64u(hashlib.sha256(verifier.encode()).digest()) != entry["challenge"]:
            return self.send(400, {"error": "invalid_grant", "error_description": "PKCE verification failed"})
        return self.send(200, {"token_type": "Bearer", "expires_in": 600, "access_token": secrets.token_urlsafe(16),
                               "id_token": jwt(entry["claims"])})


if __name__ == "__main__":
    print(f"sso-mock: listening on :{BIND} (browser {PUBLIC}, prisma-web {INTERNAL}), key {KID}", flush=True)
    class Server(ThreadingHTTPServer):
        address_family = socket.AF_INET6  # dual-stack: IPv4 arrives as ::ffff:a.b.c.d

    Server(("::", BIND), Handler).serve_forever()
