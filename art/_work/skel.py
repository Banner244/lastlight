import json
from pathlib import Path
d = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\sources\makehuman")
sk = json.loads((d/"default.mhskel").read_text())
print(sk.keys())
bones = sk["bones"]
for n, b in bones.items():
    if n.endswith(".R") and any(k in n for k in ("arm","wrist","finger","metacarpal","clavicle","shoulder")):
        print(n, {k: v for k, v in b.items() if k != "reference"})
w = json.loads((d/"default_weights.mhw").read_text())
print(w.keys(), len(w["weights"]))
print([k for k in w["weights"] if k.endswith(".R")][:80])
