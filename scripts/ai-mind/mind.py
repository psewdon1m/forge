"""Run Omni in a networkless container. Its only model transport is a bounded parent pipe."""
import json
import os
from pathlib import Path
import threading
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

lock = threading.Lock()


class Inference(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        if self.path != "/v1/chat/completions" or not 0 < length < 3000000:
            return self.send_error(400)
        body = json.loads(self.rfile.read(length))
        with lock:
            print(json.dumps({"inference": body}), flush=True)
            result = json.loads(sys.stdin.readline())
        reply = json.dumps(result).encode()
        self.send_response(400 if "error" in result else 200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)


job = json.loads(sys.stdin.readline())
server = ThreadingHTTPServer(("127.0.0.1", 0), Inference)
threading.Thread(target=server.serve_forever, daemon=True).start()
os.environ["OPENAI_BASE_URL"] = f"http://127.0.0.1:{server.server_port}/v1"
os.environ["OPENAI_API_KEY"] = "local-inference-only"
from omni_agent.mcp.server import SenseHost

host = SenseHost(workdir="/tmp/omni", python=sys.executable, model=job["model"])
evidence = Path("/tmp/evidence.txt")
evidence.write_text(job["evidence"], encoding="utf-8")
result = host.omni_ask(job["question"], [str(evidence)], preset="omni")
print(json.dumps({"answer":result}), flush=True)
