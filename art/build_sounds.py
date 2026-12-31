"""Cuts and masters the recorded weapon sounds: art/sources/sounds/*.wav -> public/assets/audio/*.flac.

All sources are CC0 (see public/assets/LICENSE.txt). A close microphone alone sounds like a dry pop, so every shot
layers the close recording, the same gun recorded further away (body and echo), a low thump and the moving metal.
Needs NumPy and imageio-ffmpeg. Usage: python art/build_sounds.py
"""
import subprocess
from pathlib import Path

import imageio_ffmpeg
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SOURCE, OUTPUT = ROOT / 'art' / 'sources' / 'sounds', ROOT / 'public' / 'assets' / 'audio'
FFMPEG, RATE = imageio_ffmpeg.get_ffmpeg_exe(), 44100


def load(name, start=0.0, end=None):
    raw = subprocess.run([FFMPEG, '-v', 'error', '-i', str(SOURCE / name), '-ac', '2', '-ar', str(RATE), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    sound = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)
    return sound[int(start * RATE):None if end is None else int(end * RATE)].copy()


def band(sound, low=None, high=None):
    """Gentle zero-phase 12 dB/octave filter."""
    spectrum, f = np.fft.rfft(sound, axis=0), np.maximum(np.fft.rfftfreq(len(sound), 1 / RATE), 1e-3)
    if low: spectrum *= (1 / (1 + (low / f) ** 4) ** 0.5)[:, None]
    if high: spectrum *= (1 / (1 + (f / high) ** 4) ** 0.5)[:, None]
    return np.fft.irfft(spectrum, len(sound), axis=0)


def pitch(sound, factor):
    at = np.arange(0, len(sound) - 1, factor)
    return np.stack([np.interp(at, np.arange(len(sound)), sound[:, c]) for c in range(2)], axis=1)


def fade(sound, attack=0.001, release=0.05):
    a, r = max(1, int(attack * RATE)), min(len(sound), int(release * RATE))
    sound[:a] *= np.linspace(0, 1, a)[:, None]
    sound[-r:] *= np.linspace(1, 0, r)[:, None] ** 2
    return sound


def drive(sound, amount):
    return np.tanh(sound * amount)


def peak(sound, level=0.95):
    return sound * (level / np.abs(sound).max())


def mix(length, *layers):
    out = np.zeros((int(length * RATE), 2))
    for sound, gain, at in layers:
        start = int(at * RATE); part = sound[:len(out) - start]
        out[start:start + len(part)] += part * gain
    return out


def onset(sound, share=0.2):
    return int(np.argmax(np.abs(sound).max(axis=1) > share * np.abs(sound).max()))


def shot_at(name, about):
    """One shot, cut 2 ms before the blast."""
    window = load(name, about - 0.08, about + 1.6)
    return peak(window[max(0, onset(window) - int(0.002 * RATE)):], 1)


def thump(start, end, decay):
    t = np.arange(int(0.3 * RATE)) / RATE
    sweep = end + (start - end) * np.exp(-t * 28)
    return np.repeat((np.sin(2 * np.pi * np.cumsum(sweep) / RATE) * np.exp(-t / decay))[:, None], 2, axis=1)


def save(name, sound, level=0.95, mono=False):
    OUTPUT.mkdir(parents=True, exist_ok=True)
    data = np.clip(peak(sound, level), -1, 1)
    if mono: data = data.mean(axis=1, keepdims=True)
    target = OUTPUT / f'{name}.flac'
    subprocess.run([FFMPEG, '-y', '-v', 'error', '-f', 'f32le', '-ar', str(RATE), '-ac', str(data.shape[1]), '-i', '-', '-sample_fmt', 's16', '-compression_level', '12', str(target)],
                   input=data.astype(np.float32).tobytes(), check=True)
    print(f'{name:14} {len(data) / RATE:.2f} s  {target.stat().st_size / 1024:.0f} KB')


# ---------------------------------------------------------------- shots
SLIDE = band(fade(load('reload.wav', 1.17, 1.45), release=0.12), 900)
BOLT = band(fade(load('gunreload1.wav', 1.27, 1.55), release=0.15), 500)
RIFLE = [(('D_32P.wav', 0.70), ('D_24P.wav', 0.545)), (('D_32P.wav', 5.645), ('D_24P.wav', 3.91)), (('D_32P.wav', 0.70), ('D_24P.wav', 3.91)), (('D_32P.wav', 5.645), ('D_24P.wav', 0.545))]
PISTOL = [(('X_39P.wav', 1.405), ('X_31P.wav', 1.085)), (('X_39P.wav', 6.44), ('X_31P.wav', 5.24)), (('X_39P.wav', 10.66), ('X_31P.wav', 1.085))]
for i, (near, far) in enumerate(RIFLE):
    # The far microphone caught the supersonic crack first; its muzzle blast is the second peak, 34 ms later.
    distant = shot_at(*far)[int(0.034 * RATE):]
    body = mix(1.1, (drive(shot_at(*near), 5), 1, 0), (band(drive(distant, 5), 180), 0.55, 0.004), (thump(140, 46, 0.055), 0.6, 0), (peak(BOLT, 1), 0.17, 0.03 + i * 0.002))
    save(f'rifle-{i + 1}', fade(drive(pitch(body, 1 + (i - 1.5) * 0.012), 1.4), 0.0005, 0.45))
for i, (near, far) in enumerate(PISTOL):
    body = mix(1.0, (drive(shot_at(*near), 5), 1, 0), (band(drive(shot_at(*far), 6), 220), 0.5, 0.002), (thump(175, 58, 0.04), 0.5, 0), (peak(SLIDE, 1), 0.24, 0.035 + i * 0.003))
    save(f'pistol-{i + 1}', fade(drive(pitch(body, 1 + (i - 1) * 0.015), 1.3), 0.0005, 0.45))

# ---------------------------------------------------------------- handling
save('pistol-out', fade(load('reload.wav', 0.08, 0.24)), 0.8, mono=True)
save('pistol-in', fade(drive(load('reload.wav', 0.57, 0.92), 1.5), release=0.1), 0.9, mono=True)
save('pistol-slide', fade(drive(load('reload.wav', 1.17, 1.58), 1.2), release=0.15), 0.9, mono=True)
save('rifle-out', fade(drive(load('assaultriflereload1_0.wav', 0.12, 0.6), 3), release=0.15), 0.8, mono=True)
seat = load('assaultriflereload1_0.wav', 1.035, 1.19)
save('rifle-in', fade(mix(0.34, (peak(drive(load('clipload1.wav', 0.05), 2), 1), 0.9, 0), (peak(fade(seat), 1), 0.7, 0.025)), release=0.1), 0.95, mono=True)
save('rifle-bolt', fade(drive(load('gunreload1.wav', 1.27, 1.58), 1.4), release=0.12), 0.95, mono=True)
save('dry-fire', fade(load('equipment_clicks3.wav', 0.88, 1.1)), 0.8, mono=True)
save('pistol-draw', fade(load('equipment_clicks3.wav', 2.79, 3.1)), 0.7, mono=True)
save('rifle-draw', fade(load('equipment_clicks3.wav', 2.05, 2.5)), 0.75, mono=True)

# Brass on stone, picked out of the pistol recordings by its high ring.
for i, (start, end) in enumerate([(1.275, 1.42), (5.43, 5.6)]):
    save(f'casing-{i + 1}', fade(band(load('X_31P.wav', start, end), 3200), release=0.08), 0.7, mono=True)

save('knife-draw', fade(band(load('knife-unsheathe-04.wav'), 250)), 0.8, mono=True)
for i, name in enumerate(['sword-knife-clash-16.wav', 'sword-knife-clash-24.wav']):
    save(f'knife-clank-{i + 1}', fade(load(name), release=0.12), 0.85, mono=True)


# ---------------------------------------------------------------- bullet hits
def cut(name, start=0.0, length=0.3, release=0.1):
    """From the first loud moment after start, a fixed length."""
    window = load(name, start, start + length + 0.6)
    return peak(fade(window[max(0, onset(window, 0.3) - int(0.003 * RATE)):][:int(length * RATE)], 0.0005, release), 1)


def decay(sound, tau):
    return sound * np.exp(-np.arange(len(sound)) / RATE / tau)[:, None]


# Body: a wet slap with the punch of a fist in a sandbag underneath.
for i, name in enumerate(['impactsplat06.mp3.flac', 'impactsplat07.mp3.flac', 'impactsplat01.mp3.flac']):
    body = mix(0.26, (decay(cut(name, 0, 0.26, 0.1), 0.06), 0.9, 0.004), (thump(165, 55, 0.045), 0.9, 0), (band(cut(name, 0, 0.05, 0.03), 1800), 0.35, 0.002))
    save(f'hit-body-{i + 1}', drive(band(body, 45), 1.8), 0.9, mono=True)
# Head: the skull cracks first, then the wet part.
for i, (start, wet) in enumerate([(0.0, 'impactsplat04.mp3.flac'), (0.6, 'impactsplat02.mp3.flac')]):
    crack = decay(band(cut('crack12.mp3.flac', start, 0.12, 0.08), 900), 0.04)
    head = mix(0.42, (crack, 1, 0), (decay(cut(wet, 0, 0.34, 0.16), 0.1), 0.8, 0.012), (thump(230, 70, 0.03), 0.6, 0))
    save(f'hit-head-{i + 1}', drive(band(head, 70), 2.2), 0.95, mono=True)
# The whole head goes: splitting bone, a big wet blast and the spray coming down.
burst = mix(1.2, (decay(cut('crack12.mp3.flac', 0.7, 0.55, 0.25), 0.18), 1, 0), (decay(cut('crack11.mp3.flac', 0.0, 0.7, 0.35), 0.25), 0.6, 0.03),
            (decay(cut('impactsplat05.mp3.flac', 0, 0.9, 0.4), 0.3), 0.8, 0.05), (thump(120, 38, 0.09), 1.1, 0))
save('head-burst', drive(band(burst, 40), 2), 0.95, mono=True)

# ---------------------------------------------------------------- explosion
# C4 has a hard crack in front of the boom, then the walls answer and stones come down.
def recording(name, length):
    sound = load(name)
    return fade(peak(sound[max(0, onset(sound, 0.15) - int(0.002 * RATE)):][:int(length * RATE)], 1), 0.0005, length * 0.5)


crack = decay(band(cut('D_32P.wav', 0.6, 0.35, 0.2), 700), 0.05)
rubble = np.zeros((int(2.2 * RATE), 2)); dice = np.random.default_rng(4)
for _ in range(46):
    grain = pitch(cut('equipment_clicks3.wav', dice.choice([0.88, 2.05]), 0.09, 0.06), dice.uniform(0.35, 0.8))
    start = int((0.35 + dice.exponential(0.42)) * RATE)
    if start + len(grain) < len(rubble): rubble[start:start + len(grain)] += grain * dice.uniform(0.03, 0.13)
boom = mix(2.9, (drive(recording('chunky-explosion.mp3', 2.4), 2.4), 1, 0.004), (band(recording('muffled-distant-explosion.wav', 2.8), None, 900), 0.75, 0.03),
           (crack, 0.9, 0), (thump(95, 27, 0.28), 1.3, 0), (rubble, 1, 0))
save('explosion', fade(drive(band(boom, 24), 1.7), 0.0005, 0.9))
