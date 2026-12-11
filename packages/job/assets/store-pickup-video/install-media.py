"""Stage only the licensed media from the Tokyo handoff ZIP into this private build.

Run: python install-media.py <handoff.zip>
The application source and this checksum list may live in the public repository.
Keep the raw media in the ignored media/ directory or a private read-only volume.
"""

import hashlib
import sys
from pathlib import Path
from zipfile import ZipFile


FILES = {
    "bgm-energy-drink-reo.mp3": "7d3e6cd1ac74c5ec1ba00e03e74a5c89d02f8481150042e502ef2551cc06608d",
    "se-spotlight1.mp3": "0fc73f2e375a4dac38b366ef6c5a05e9cbafeef075899d65f98e64ca19d06be3",
    "se-machdash1.mp3": "3b8b49fecf8d6f58af8175181c432cf5897faf7e8db735afbcb4a28ec18bd36e",
    "se-metal-logo2.mp3": "564141e20618a2c7887fb14a1df11d221f947d4a12b0769f6ed86c88ce27a0cb",
    "se-kira2.mp3": "ddd05cdaa40365d7a823dbb59034daea68b22b86dc4027457c7609d7fca16fcf",
    "se-text-impact2.mp3": "e2aaf13e5cbd264295a39075b841816dcd0ece1db79442be0b6a384c1abe4e6d",
    "se-shine4.mp3": "a204e2f18a0429f6f7299afa1fb87829c13e660878776e0be359c04f60369b00",
    "logo-manman.png": "b47b663e84696cf90a947afb9bcb91dcbef5dc6b912edb9f566614fd2aebe7ab",
    "card-back.jpg": "74a7289ca2b823371207721d78611fdb98be47b0e1d9e75c461891e11f57a6ad",
}


def install(archive_path):
    verified = {}
    with ZipFile(archive_path) as archive:
        for name, digest in FILES.items():
            with archive.open("handoff/assets/store-pickup-video/" + name) as stream:
                data = stream.read(8 * 1024 * 1024)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"Unexpected pickup video asset: {name}")
            verified[name] = data
    destination = Path(__file__).resolve().parent / "media"
    destination.mkdir(exist_ok=True)
    for name, data in verified.items():
        (destination / name).write_bytes(data)


if __name__ == "__main__":
    install(sys.argv[1])
