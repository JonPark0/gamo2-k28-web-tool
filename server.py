#!/usr/bin/env python3
"""Lightweight LAN HTTPS + HTTP server for Gamo2 K28 Web Tool.

WebHID requires a Secure Context (https:// or localhost), so HTTPS on 0.0.0.0:8443
is served using the self-signed certificate in .cert/.
HTTP on 0.0.0.0:8080 is also served for local convenience (or redirect).
"""

import http.server
import os
import ssl
import threading

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
CERT_FILE = os.path.join(ROOT_DIR, ".cert", "cert.pem")
KEY_FILE = os.path.join(ROOT_DIR, ".cert", "key.pem")
HTTPS_PORT = 8443
HTTP_PORT = 8080


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)


def run_https():
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", HTTPS_PORT), QuietHandler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(certfile=CERT_FILE, keyfile=KEY_FILE)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    print(f"[HTTPS] Listening on https://0.0.0.0:{HTTPS_PORT}", flush=True)
    httpd.serve_forever()


def run_http():
    httpd = http.server.ThreadingHTTPServer(("0.0.0.0", HTTP_PORT), QuietHandler)
    print(f"[HTTP]  Listening on http://0.0.0.0:{HTTP_PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    t_http = threading.Thread(target=run_http, daemon=True)
    t_http.start()
    run_https()
