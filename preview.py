"""Serve the studio and its evaluation-only model on the loopback interface."""

from argparse import ArgumentParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


PROJECT = Path(__file__).resolve().parent
LOCAL_MODEL = "hrnet-w32-ap10k-local.onnx"


class PreviewHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PROJECT), **kwargs)

    def translate_path(self, path):
        if urlsplit(path).path == f"/models/{LOCAL_MODEL}":
            return str(PROJECT / "review" / "models" / LOCAL_MODEL)
        return super().translate_path(path)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4173)
    port = parser.parse_args().port
    with ThreadingHTTPServer(("127.0.0.1", port), PreviewHandler) as server:
        print(f"Studio preview at http://127.0.0.1:{port}/studio.html", flush=True)
        server.serve_forever()
