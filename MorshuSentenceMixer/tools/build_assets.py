"""
Builds the static assets used by the web Morshu Sentence Mixer from the original
MorshuTalk project (https://github.com/n0spaces/MorshuTalk, MIT) and g2p_en.

Run once (requires the original MorshuTalk folder next to this project, plus
`pip install g2p_en`):

    python tools/build_assets.py

Outputs:
    assets/morshu.wav          - Morshu's original audio (copied unchanged)
    assets/frames/N.png        - 154 transparent sprite frames (10 fps, copied unchanged)
    assets/eng_to_ipa.json     - NRL letter-to-sound rules (copied unchanged)
    assets/cmudict.txt         - compact CMU pronouncing dictionary (same one g2p_en uses)
    assets/homographs.txt      - g2p_en homograph table
"""

import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MORSHUTALK = os.path.join(os.path.dirname(ROOT), "MorshuTalk")
ASSETS = os.path.join(ROOT, "assets")

# Phoneme -> single character code. Must match PHONEME_CODES in js/engine/g2p.js
PHONEMES = [
    "AA", "AE", "AH", "AO", "AW", "AY", "B", "CH", "D", "DH", "EH", "ER", "EY",
    "F", "G", "HH", "IH", "IY", "JH", "K", "L", "M", "N", "NG", "OW", "OY", "P",
    "R", "S", "SH", "T", "TH", "UH", "UW", "V", "W", "Y", "Z", "ZH",
]
CODES = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM"
assert len(CODES) == len(PHONEMES)
P2C = dict(zip(PHONEMES, CODES))


def strip_stress(p):
    return p[:-1] if p[-1] in "012" else p


def encode(pron):
    return "".join(P2C[strip_stress(p)] for p in pron)


def main():
    if not os.path.isdir(MORSHUTALK):
        sys.exit(f"MorshuTalk not found at {MORSHUTALK}")

    os.makedirs(os.path.join(ASSETS, "frames"), exist_ok=True)
    shutil.copy(os.path.join(MORSHUTALK, "morshutalk", "morshu.wav"), os.path.join(ASSETS, "morshu.wav"))
    shutil.copy(os.path.join(MORSHUTALK, "morshutalk", "rules", "eng_to_ipa.json"),
                os.path.join(ASSETS, "eng_to_ipa.json"))
    for i in range(154):
        shutil.copy(os.path.join(MORSHUTALK, "morshutalkgui", "res", f"{i}.png"),
                    os.path.join(ASSETS, "frames", f"{i}.png"))

    # CMU dict, exactly as g2p_en loads it (nltk's cmudict). g2p_en uses the first pronunciation.
    from nltk.corpus import cmudict
    cmu = cmudict.dict()
    lines = []
    for word in sorted(cmu):
        # The text normaliser only keeps [a-z' -], so other entries can never be looked up.
        if not re.fullmatch(r"[a-z'\-]+", word):
            continue
        lines.append(f"{word} {encode(cmu[word][0])}")
    with open(os.path.join(ASSETS, "cmudict.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines))
    print(f"cmudict.txt: {len(lines)} words")

    import g2p_en
    src = os.path.join(os.path.dirname(g2p_en.__file__), "homographs.en")
    out = []
    with open(src, encoding="utf-8") as f:
        for line in f.read().splitlines():
            if line.startswith("#") or not line.strip():
                continue
            head, p1, p2, pos = line.strip().split("|")
            out.append(f"{head.lower()}|{encode(p1.split())}|{encode(p2.split())}|{pos}")
    with open(os.path.join(ASSETS, "homographs.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(out))
    print(f"homographs.txt: {len(out)} entries")


if __name__ == "__main__":
    main()
