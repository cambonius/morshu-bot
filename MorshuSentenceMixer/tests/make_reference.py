"""
Generates reference output from the original Python MorshuTalk for the JS parity test.
random.choice is pinned to the first element so the segment selection is deterministic.

    python tests/make_reference.py      (needs ../MorshuTalk and its requirements)
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), "MorshuTalk"))

import morshutalk.morshu as mm  # noqa: E402

mm.random.choice = lambda seq: seq[0]

SENTENCES = [
    "Lamp oil? Rope? Bombs? You want it? It's yours my friend, as long as you have enough rubies.",
    "Sorry Link, I can't give credit. Come back when you're a little mmmm...richer.",
    "Thank you for the follow, xXGamerDude42Xx!",
    "Ninja just donated $25.50. Thanks for the support!",
    "We reached 1,500 followers on the 3rd of May in 1999 and 2005.",
    "Hello chat, how is everyone doing today? Don't forget to hydrate.",
    "Kappa PogChamp LUL monkaS OMEGALUL",
    "The quick brown fox jumps over the lazy dog; she sells sea shells.",
    "Raid incoming from streamerperson with 120 viewers",
    "I read the book yesterday, now I will read another. Live streams are live!",
    "Thanks for the 12 month resub, glorpthwax!",
    "zyxwvut qwerty aeiou bcdfg strengths rhythm",
    "1000000 3.14159 42nd 101st 2010 1800 1105",
]


def main():
    g2p = mm.g2p
    out = []
    for text in SENTENCES:
        phonemes = g2p.run_with_progress(text)
        m = mm.Morshu()
        m.load_text(text)
        out.append({
            "text": text,
            "phonemes": list(phonemes),
            "g2p_phoneme_set": None,
            "morshu_starts": [int(x) for x in m.audio_segment_timings["morshu"]],
            "output_ms": [int(x) for x in m.audio_segment_timings["output"]],
            "length_ms": len(m.out_audio),
        })
    out[0]["g2p_phoneme_set"] = list(g2p.phonemes)
    with open(os.path.join(HERE, "reference.json"), "w") as f:
        json.dump(out, f, indent=1)
    print("wrote tests/reference.json")


if __name__ == "__main__":
    main()
