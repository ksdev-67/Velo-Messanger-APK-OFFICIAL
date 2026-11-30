#!/usr/bin/env python3
"""Generates the Velo sound set (soft bell/glass tones, light reverb) as 16-bit mono WAV files.
Run:  python3 make_sounds.py <output-folder>
The same files are used by the app screens (www/sounds) and by Android notification channels (res/raw)."""
import sys, wave
import numpy as np

SR = 44100
OUT = sys.argv[1] if len(sys.argv) > 1 else '.'

def env(n, attack=0.004, tau=0.15):
    t = np.arange(n) / SR
    a = np.minimum(1.0, t / attack)
    return a * np.exp(-t / tau)

def bell(freq, dur, tau=0.16, bright=1.0, vib=0.0):
    n = int(SR * dur)
    t = np.arange(n) / SR
    f = freq * (1 + vib * np.sin(2 * np.pi * 5 * t))
    ph = 2 * np.pi * np.cumsum(f) / SR
    y = (np.sin(ph) + 0.38 * bright * np.sin(2.0 * ph) * np.exp(-t / (tau * 0.7))
         + 0.14 * bright * np.sin(3.01 * ph) * np.exp(-t / (tau * 0.45))
         + 0.05 * bright * np.sin(5.4 * ph) * np.exp(-t / (tau * 0.25)))
    return y * env(n, 0.004, tau)

def place(buf, y, at):
    i = int(SR * at)
    end = min(len(buf), i + len(y))
    buf[i:end] += y[:end - i]

def reverb(x, amount=0.22):
    out = x.copy()
    for d, g in ((0.031, 0.55), (0.047, 0.42), (0.071, 0.30), (0.103, 0.20), (0.149, 0.12)):
        k = int(SR * d)
        out[k:] += amount * g * x[:-k]
    return out

def finish(x, peak, fade=0.02):
    x = reverb(x)
    x = x / (np.max(np.abs(x)) + 1e-9) * peak
    n = int(SR * fade)
    x[-n:] *= np.linspace(1, 0, n)
    return x

def save(name, x):
    pcm = (np.clip(x, -1, 1) * 32767).astype('<i2')
    with wave.open(f'{OUT}/{name}.wav', 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
    print(name, round(len(x) / SR, 2), 's')

# message sent: a quick, clean "pop-swoosh" (rising sine glide with a soft tail)
def sent():
    n = int(SR * 0.22)
    t = np.arange(n) / SR
    f = 420 + (900 - 420) * (1 - np.exp(-t / 0.045))
    ph = 2 * np.pi * np.cumsum(f) / SR
    y = np.sin(ph) * env(n, 0.003, 0.055) + 0.2 * np.sin(2 * ph) * env(n, 0.003, 0.03)
    return finish(np.concatenate([y, np.zeros(int(SR * 0.12))]), 0.55)

# message received: two-note glass chime (B5 -> E6)
def received():
    buf = np.zeros(int(SR * 0.95))
    place(buf, bell(987.77, 0.8, 0.14), 0.0)
    place(buf, bell(1318.51, 0.8, 0.2), 0.115)
    return finish(buf, 0.85)

# incoming call ringtone: gentle rising arpeggio played twice, then a pause (loops via the notification / audio element)
def ringtone():
    buf = np.zeros(int(SR * 3.2))
    notes = [659.25, 783.99, 987.77, 1318.51]
    for rep, base in enumerate((0.0, 1.45)):
        for i, f in enumerate(notes):
            place(buf, bell(f, 0.9, 0.22 + 0.03 * i, 0.9), base + i * 0.17)
        place(buf, bell(329.63, 1.0, 0.3, 0.5) * 0.6, base)
    return finish(buf, 0.9)

# outgoing "calling…" tone: soft double pulse, then silence
def ringback():
    buf = np.zeros(int(SR * 3.0))
    for at in (0.0, 0.5):
        n = int(SR * 0.38)
        t = np.arange(n) / SR
        y = 0.6 * np.sin(2 * np.pi * 440 * t) + 0.6 * np.sin(2 * np.pi * 480 * t)
        e = np.minimum(1, t / 0.03) * np.minimum(1, (0.38 - t) / 0.06)
        place(buf, y * e, at)
    return finish(buf, 0.35)

def connect():
    buf = np.zeros(int(SR * 0.7))
    place(buf, bell(783.99, 0.5, 0.1), 0.0)
    place(buf, bell(1174.66, 0.55, 0.16), 0.1)
    return finish(buf, 0.7)

def ended():
    buf = np.zeros(int(SR * 0.8))
    place(buf, bell(880.0, 0.5, 0.11), 0.0)
    place(buf, bell(587.33, 0.6, 0.18), 0.13)
    return finish(buf, 0.6)

for name, fn in (('velo_send', sent), ('velo_receive', received), ('velo_ringtone', ringtone),
                 ('velo_ringback', ringback), ('velo_call_connect', connect), ('velo_call_end', ended)):
    save(name, fn())
