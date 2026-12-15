"""Logging proxy: listens on 127.0.0.1:8090, forwards to 127.0.0.1:8092, and appends every
POST /v1/chat/completions body to the capture file (one JSON object per line)."""
import http.client, http.server, json, sys, time

UPSTREAM = ('127.0.0.1', 8092)
CAPTURE = sys.argv[1]
HOP = {'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'host'}


class Proxy(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def _forward(self):
        n = int(self.headers.get('content-length') or 0)
        body = self.rfile.read(n) if n else None
        if body and self.command == 'POST' and self.path.endswith('/chat/completions'):
            with open(CAPTURE, 'a') as f:
                f.write(json.dumps({'t': time.time(), 'path': self.path, 'body': json.loads(body)}) + '\n')
        up = http.client.HTTPConnection(*UPSTREAM, timeout=900)
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        up.request(self.command, self.path, body=body, headers=headers)
        r = up.getresponse()
        self.send_response(r.status)
        for k, v in r.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        self.send_header('transfer-encoding', 'chunked')
        self.send_header('connection', 'close')
        self.end_headers()
        while chunk := r.read1(65536):
            self.wfile.write(b'%x\r\n%s\r\n' % (len(chunk), chunk))
            self.wfile.flush()
        self.wfile.write(b'0\r\n\r\n')
        self.close_connection = True

    do_GET = do_POST = do_DELETE = do_PUT = _forward

    def log_message(self, *a):
        pass


http.server.ThreadingHTTPServer(('127.0.0.1', 8090), Proxy).serve_forever()
