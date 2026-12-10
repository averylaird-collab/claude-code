"""Build the "Tabletop" game sounds from JDSherbert's Tabletop Games SFX Pack.

The pack itself is not in this repository (its licence doesn't allow sharing the raw sounds). Download it from
https://jdsherbert.itch.io/tabletop-games-sfx-pack, unzip it, and run:

    python3 scripts/make-tabletop-sounds.py "<unzipped folder>/Mono/wav (HD)"

Writes client/public/sounds/tabletop/*.wav: two move variants, capture, castle, check and promotion.
Game start, game end and the low-time tick reuse our own Wood sounds.
"""
import os, subprocess, sys, wave
import numpy as np

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), '..', 'client', 'public', 'sounds', 'tabletop')


def load(folder, name):
    path = os.path.join(folder, f'JDSherbert - Tabletop Games SFX Pack - {name}.wav')
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    # start 3 ms before the sound begins, so taps feel instant
    on = int(np.argmax(np.abs(x) > 0.02 * np.abs(x).max()))
    return x[max(0, on - int(0.003 * SR)):]


def cut(x, ms, fade_ms):
    x = x[:int(ms / 1000 * SR)].copy()
    f = int(fade_ms / 1000 * SR)
    x[-f:] *= np.linspace(1, 0, f) ** 2
    return x


def mix(*parts):
    """parts: (signal, start_ms, gain)"""
    n = max(int(s / 1000 * SR) + len(x) for x, s, _ in parts)
    y = np.zeros(n)
    for x, s, g in parts:
        i = int(s / 1000 * SR); y[i:i + len(x)] += g * x
    return y


def tone(freq, ms, gain):
    t = np.arange(int(ms / 1000 * SR)) / SR
    env = np.minimum(t / 0.005, 1) * np.exp(-t / (ms / 1000 / 4))
    return gain * env * np.sin(2 * np.pi * freq * t)


def save(name, x, peak_db):
    x = x / np.abs(x).max() * 10 ** (peak_db / 20)
    with wave.open(os.path.join(OUT, name + '.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((x * 32767).astype('<i2').tobytes())


def main(folder):
    os.makedirs(OUT, exist_ok=True)
    a = cut(load(folder, 'Piece Impact - 1'), 260, 90)
    b = cut(load(folder, 'Piece Impact - 2'), 260, 90)
    save('move1', a, -5)
    save('move2', b, -5)
    save('capture', mix((b, 0, 1), (a, 16, 0.75)), -2)          # two pieces knocking: heavier and louder
    save('castle', mix((a, 0, 1), (b, 115, 0.9)), -5)           # king, then rook
    save('check', mix((b, 0, 1), (tone(880, 220, 0.12), 25, 1)), -3)
    save('promote', mix((a, 0, 1), (tone(1047, 220, 0.1), 50, 1), (tone(1568, 320, 0.1), 130, 1)), -4)
    print('wrote', sorted(os.listdir(OUT)))


if __name__ == '__main__':
    main(sys.argv[1])
