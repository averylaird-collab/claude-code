"""Make Prizemate's game sounds from scratch (no recordings, so we own them outright).

Each sound is built by "modal synthesis": a very short knock excites a few resonances that ring and die away,
which is how a wooden piece landing on a wooden board sounds. Run: python3 scripts/make-sounds.py
Writes 16-bit mono WAV files to client/public/sounds/.
"""
import os, wave
import numpy as np

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), '..', 'client', 'public', 'sounds')
rng = np.random.default_rng(64)

def silence(sec): return np.zeros(int(SR * sec))

def knock(dur=0.16, pitch=1.0, bright=1.0, body=1.0, click=1.0):
    """One piece landing on the board."""
    t = np.arange(int(SR * dur)) / SR
    # resonances: (frequency Hz, decay seconds, loudness)
    modes = [(230, 0.028, 0.30 * body), (540, 0.030, 0.85), (1080, 0.022, 0.60), (1720, 0.016, 0.42 * bright),
             (2650, 0.010, 0.30 * bright), (3900, 0.006, 0.18 * bright)]
    y = np.zeros_like(t)
    for f, d, a in modes:
        f *= pitch * (1 + rng.uniform(-0.015, 0.015))
        ph = rng.uniform(0, 2 * np.pi)
        y += a * np.exp(-t / d) * np.sin(2 * np.pi * f * t + ph)
    # the hard first contact: a burst of bright noise a couple of milliseconds long
    n = rng.standard_normal(len(t)) * np.exp(-t / 0.0011)
    n = np.diff(n, prepend=0)  # tilt towards high frequencies
    y += 0.35 * click * n
    # soft attack (0.4 ms) so it doesn't pop
    a = int(SR * 0.0004); y[:a] *= np.linspace(0, 1, a)
    return y

def bell(freq, dur, gain=1.0):
    """A soft marimba-like note for game start and end."""
    t = np.arange(int(SR * dur)) / SR
    y = (np.sin(2 * np.pi * freq * t) * np.exp(-t / 0.42)
         + 0.28 * np.sin(2 * np.pi * freq * 3.93 * t) * np.exp(-t / 0.09)
         + 0.08 * np.sin(2 * np.pi * freq * 9.2 * t) * np.exp(-t / 0.03))
    a = int(SR * 0.003); y[:a] *= np.linspace(0, 1, a)
    return gain * y

def mix(*parts):
    """parts: (start seconds, samples)."""
    end = max(int(SR * s) + len(x) for s, x in parts)
    y = np.zeros(end)
    for s, x in parts: i = int(SR * s); y[i:i + len(x)] += x
    return y

def save(name, y, peak_db=-3.0):
    y = y / np.max(np.abs(y)) * 10 ** (peak_db / 20)
    f = int(SR * 0.008); y[-f:] *= np.linspace(1, 0, f)
    with wave.open(os.path.join(OUT, name + '.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((y * 32767).astype('<i2').tobytes())
    print(f'{name}.wav  {len(y) / SR:.2f}s')

os.makedirs(OUT, exist_ok=True)
# Moves: three slightly different knocks, picked at random, so quick games don't sound mechanical.
for i, p in enumerate([1.0, 0.96, 1.04]):
    save(f'move{i + 1}', knock(pitch=p), -5)
# Capture: the taken piece is knocked aside, then the capturing piece lands harder and brighter.
save('capture', mix((0, knock(0.09, 1.35, 1.4, 0.4, 1.6) * 0.55), (0.028, knock(0.18, 0.92, 1.3, 1.25, 1.5))), -2)
# Castling: king, then rook.
save('castle', mix((0, knock(0.12, 1.02) * 0.9), (0.11, knock(0.16, 0.95))), -4)
# Check: a firm knock with a short bright ring on top.
save('check', mix((0, knock(0.2, 1.08, 1.2, 1.0, 1.2)), (0.01, bell(1567.98, 0.28, 0.32))), -3)
# Promotion: a knock and a rising two-note sparkle.
save('promote', mix((0, knock()), (0.05, bell(1318.5, 0.25, 0.30)), (0.13, bell(1975.5, 0.35, 0.30))), -4)
# Game start: two rising notes. Game end: two falling notes.
save('start', mix((0, bell(783.99, 0.6, 0.9)), (0.13, bell(1046.5, 0.8, 0.8))), -6)
save('end', mix((0, bell(1046.5, 0.6, 0.85)), (0.16, bell(659.25, 0.9, 0.9))), -6)
# Low time: a quiet double tick.
save('lowtime', mix((0, bell(2093, 0.08, 0.6)), (0.12, bell(2093, 0.12, 0.6))), -10)
