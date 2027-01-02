"""A stand-in llama-server for an embedding model: its vectors count letters, and it writes down what it was sent.

Run as a program by test_benchmark_embedder.py, with llama-server's own
arguments. STAND_IN_LOG names the file each request is appended to.
STAND_IN_FAILS_AFTER makes it exit at the request after that many.
"""

import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer


def option(name: str) -> str:
    return sys.argv[sys.argv.index(name) + 1]


class Handler(BaseHTTPRequestHandler):
    embedded = 0

    def _answer(self, body) -> None:
        payload = json.dumps(body).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        answers = {'/v1/models': {'data': [{'id': option('--alias')}]}, '/props': {'build_info': 'b1-stand-in'}}
        self._answer(answers.get(self.path, {'status': 'ok'}))

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        Handler.embedded += 1
        if Handler.embedded > int(os.environ.get('STAND_IN_FAILS_AFTER', '1000000')):
            os._exit(1)
        with open(os.environ['STAND_IN_LOG'], 'a') as log:
            log.write(json.dumps({**body, 'authorization': self.headers.get('Authorization')}) + '\n')
        # Like the real model, it reads the instruction without letting it drown the query.
        texts = [text.rsplit('Query:', 1)[-1] for text in body['input']]
        vectors = [[float(text.count(chr(97 + i))) for i in range(26)] for text in texts]
        self._answer({'data': [{'embedding': vector} for vector in vectors]})

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    if 'STAND_IN_FAILS_TO_LOAD' in os.environ:
        sys.exit('the stand-in could not load')
    print('stand-in started with', *sys.argv[1:], flush=True)
    HTTPServer((option('--host'), int(option('--port'))), Handler).serve_forever()
