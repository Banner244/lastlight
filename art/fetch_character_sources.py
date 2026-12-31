"""Download the inputs of build_characters.py and paint_viewmodel_arms.py into art/sources (about 1 GB).

Usage: python art/fetch_character_sources.py
Licences are listed in public/assets/LICENSE.txt.
"""

import io
import json
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "sources"
PACKS = ["makehuman_system_assets", "skins03", "shoes01"]
PACK_URL = "https://files.makehumancommunity.org/asset_packs/{0}/{0}_cc0.zip"
MPFB = "https://api.github.com/repos/makehumancommunity/mpfb2/zipball/v2.0.18"
FABRICS = ["caban", "denim_fabric_04", "brown_leather", "fabric_leather_02", "bi_stretch", "stretch_poplin", "scuba_suede"]
CMU = "https://raw.githubusercontent.com/una-dinosauria/cmu-mocap/master/data/{0:03d}/{1}.bvh"
CMU_CLIPS = ["90_16", "90_18", "09_01", "35_17", "118_20"]
STYLE = "https://zenodo.org/api/records/8127870/files/100STYLE.zip/content"
STYLE_CLIPS = ["LimpRight_ID", "LimpRight_FW", "Heavyset_FR", "Old_ID", "BentForward_FW", "BentForward_FR", "Depressed_ID", "Depressed_FW", "Depressed_FR",
               "LeanLeft_ID", "Drunk_FW", "Drunk_FR", "Swat_ID", "Swat_FW", "Swat_BW", "Swat_SW"]


def get(url, **headers):
    return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "last-light-art-pipeline", **headers}), timeout=120)


def fetch(url, target):
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        print("fetch", url)
        with get(url) as response:
            target.write_bytes(response.read())


class RemoteFile(io.RawIOBase):
    """Seekable HTTP file, so single clips can be read out of the 1.4 GB archive."""

    BLOCK = 1 << 22

    def __init__(self, url):
        self.url, self.at, self.blocks = url, 0, {}
        with get(url, Range="bytes=0-0") as response:
            self.size = int(response.headers["Content-Range"].split("/")[1])

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.at

    def seek(self, offset, whence=0):
        self.at = [offset, self.at + offset, self.size + offset][whence]
        return self.at

    def block(self, i):
        for attempt in range(6):
            if i in self.blocks:
                break
            try:
                end = min(self.size, (i + 1) * self.BLOCK) - 1
                with get(self.url, Range=f"bytes={i * self.BLOCK}-{end}") as response:
                    self.blocks[i] = response.read()
            except OSError:
                if attempt == 5:
                    raise
                time.sleep(5 * (attempt + 1))
        return self.blocks[i]

    def readinto(self, buffer):
        count = min(len(buffer), self.size - self.at)
        if count <= 0:
            return 0
        i, start = divmod(self.at, self.BLOCK)
        data = self.block(i)[start:start + count]
        buffer[:len(data)] = data
        self.at += len(data)
        return len(data)


for name in PACKS:
    archive = ROOT / "packs" / f"{name}.zip"
    fetch(PACK_URL.format(name), archive)
    if not (ROOT / "x" / name).exists():
        zipfile.ZipFile(archive).extractall(ROOT / "x" / name)
fetch(MPFB, ROOT / "packs" / "mpfb2.zip")
if not (ROOT / "x" / "mpfb").exists():
    source = zipfile.ZipFile(ROOT / "packs" / "mpfb2.zip")
    source.extractall(ROOT / "x" / "mpfb", [n for n in source.namelist() if "/data/" in n])
for asset in FABRICS:
    with get(f"https://api.polyhaven.com/files/{asset}") as response:
        files = json.load(response)
    fetch(files["Diffuse"]["1k"]["jpg"]["url"], ROOT / "polyhaven" / asset / f"{asset}_diff_1k.jpg")
for clip in CMU_CLIPS:
    fetch(CMU.format(int(clip.split("_")[0]), clip), ROOT / "mocap" / f"cmu_{clip}.bvh")
missing = [c for c in STYLE_CLIPS if not (ROOT / "mocap" / f"{c}.bvh").exists()]
if missing:
    archive = zipfile.ZipFile(io.BufferedReader(RemoteFile(STYLE)))
    for clip in missing:
        print("fetch", clip)
        (ROOT / "mocap" / f"{clip}.bvh").write_bytes(archive.read(f"100STYLE/{clip.split('_')[0]}/{clip}.bvh"))
