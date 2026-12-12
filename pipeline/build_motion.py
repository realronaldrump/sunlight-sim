"""Retarget CMU walk 02_01 and the two sides of conversation 18_08 / 19_08.
Source units are degrees, translation in the original ASF units and 120 frames/s.
Ship only normalized control curves. The game solves limb lengths and foot contact.
"""

from pathlib import Path
import hashlib
import json
import numpy as np
import requests

ROOT = Path(__file__).resolve().parents[1]
TAKES = {
    "02_01": "1503c481f4726e640c77888f0c841dd3be0694684bcd32296cf53685c6fc1492",
    "18_08": "0c6295c0d06385ca51b500f82365f601d2314055825527ffbf537f78410407a4",
    "19_08": "313da39fb626b016cee7725db86796beaa58f31d8894f9eac9d043d05ec8c5b7",
}


def read(take):
    data = ROOT / "data/raw/characters/motion" / (take + ".amc")
    data.parent.mkdir(parents=True, exist_ok=True)
    raw = (
        data.read_bytes()
        if data.exists()
        else requests.get(
            f"https://mocap.cs.cmu.edu/subjects/{take[:2]}/{take}.amc", timeout=(10, 60)
        ).content
    )
    if hashlib.sha256(raw).hexdigest() != TAKES[take]:
        raise ValueError("Unexpected CMU take " + take)
    if not data.exists():
        data.write_bytes(raw)
    rows = {}
    for line in raw.decode().splitlines():
        if not line or not line[0].islower():
            continue
        channel, *values = line.split()
        rows.setdefault(channel, []).append(list(map(float, values)))
    return {key: np.asarray(v).T for key, v in rows.items()}


def curve(signal, start, end, count, centered=True):
    # Symmetric low-pass then interpolate. Preserve time relationships between actors.
    signal = np.convolve(signal, np.hanning(11) / 5, mode="same")
    x = np.interp(
        np.linspace(start, end, count, endpoint=False), np.arange(len(signal)), signal
    )
    if centered:
        x -= x.mean()
    x /= max(0.001, np.percentile(abs(x), 98))
    return np.rint(np.clip(x, -1, 1) * 127).astype(int).tolist()


def bake():
    a = read("02_01")
    stride = {
        "rise": a["root"][1],
        "roll": a["root"][5],
        "yaw": a["lowerback"][1] + a["thorax"][1],
        "leftArm": a["lhumerus"][0],
        "rightArm": a["rhumerus"][0],
        "leftKnee": np.maximum(a["ltibia"][0] - 35, 0),
        "rightKnee": np.maximum(a["rtibia"][0] - 35, 0),
    }
    walk = {key: curve(v, 132, 263, 48, "Knee" not in key) for key, v in stride.items()}
    talk = []
    for take in ["18_08", "19_08"]:
        a = read(take)
        tracks = {
            "shift": a["root"][0],
            "nod": a["head"][0] + a["lowerneck"][0],
            "turn": a["thorax"][1] + a["lowerback"][1] + a["upperneck"][1],
            "lean": a["thorax"][0] + a["lowerback"][0],
            "left": np.maximum(a["lradius"][0] - 30, 0),
            "right": np.maximum(a["rradius"][0] - 30, 0),
            "leftSweep": a["lhumerus"][1],
            "rightSweep": a["rhumerus"][1],
        }
        talk.append(
            {
                k: curve(v, 48, 1968, 240, k not in ("left", "right"))
                for k, v in tracks.items()
            }
        )
    path = ROOT / "client/src/skier/assets/captured-motion.json"
    path.write_text(
        json.dumps(dict(walk=walk, talk=talk), separators=(",", ":")) + "\n"
    )
    print("CMU gait and paired gestures", path.stat().st_size, "bytes")


if __name__ == "__main__":
    bake()
