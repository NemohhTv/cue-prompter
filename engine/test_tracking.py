"""Replays real recordings through the recogniser and tracker, and compares with the true word times.
usage: python test_tracking.py <recording 16k mono wav> <word times json> [filler wav]"""
import sys, json, time, wave, random, numpy as np
from asr import Recogniser, RATE
from tracker import Tracker

def wav(p): return np.frombuffer(wave.open(p).readframes(10**9), np.int16).astype(np.float32) / 32768
A = wav(sys.argv[1]); W = json.load(open(sys.argv[2])); F = wav(sys.argv[3]) if len(sys.argv) > 3 else None
R = Recogniser(); random.seed(4)
HOP, LAG = .2, .1            # recognise every 0.2 s; the result shows 0.1 s after the audio (measured below as 'pass')
grid = lambda t: round(t / HOP) * HOP
cut = lambda a, b: A[round(a * RATE):round(b * RATE)]
cache, cost = {}, []
def listen(a):               # scenarios share most of their audio, so identical windows are recognised once
    k = hash(a.tobytes())
    if k not in cache:
        t0 = time.perf_counter(); cache[k] = R.text(a) if R.speaking(a) else ''; cost.append(time.perf_counter() - t0)
    return cache[k]
idx = lambda t: sum(w['e'] <= t for w in W)

def gap_after(t):   # a natural pause close to t
    i = max(1, idx(t)); c = range(max(1, i - 12), min(len(W), i + 12)); i = max(c, key=lambda i: W[i]['s'] - W[i - 1]['e'])
    return i, grid((W[i]['s'] + W[i - 1]['e']) / 2)

def run(name, parts, script, wmap):
    """parts: (audio, truth function local time -> script words completed, or None for off-script)"""
    audio = np.concatenate([p[0] for p in parts]); T = Tracker(); T.load(script)
    edges = np.cumsum([0] + [len(p[0]) / RATE for p in parts]); n = 1; errs = []; path = []; adlib = []; recover = {}
    while round(n * HOP * RATE) <= len(audio):
        end = round(n * HOP * RATE); txt = listen(audio[max(0, end - int(R.WINDOW * RATE)):end]); n += 1
        if txt: T.hear(txt)
        t = end / RATE + LAG
        k = min(len(parts) - 1, int(np.searchsorted(edges, t, 'right')) - 1); f = parts[k][1]
        if f is None: adlib.append(T.word); continue
        true = wmap(min(w_end, f(t - edges[k]))); e = T.word - true; path.append((t, true, T.word))
        if abs(e) <= 4 and k not in recover: recover[k] = float(round(t - edges[k], 1))
        if t - edges[k] > 3: errs.append(e)
    x = np.array(errs); end = script and T.word >= len(script) - 2
    print(f"{name:26s} median {np.median(x):+.0f} words | within 3: {np.mean(abs(x) <= 3):4.0%} | within 6: {np.mean(abs(x) <= 6):4.0%} | worst {x.min():+d}/{x.max():+d} | "
          f"pass {np.median(cost)*1e3:.0f} ms | synced after {list(recover.values())} s" + (f" | drift in ad-lib {max(adlib)-min(adlib)} words" if adlib else '') + ('' if end else ' | DID NOT REACH END'), flush=True)
    return x

S = [dict(t=w['w']) for w in W]; same = lambda i: i; L = min(len(A) / RATE, 60)
w_end = idx(L); L = grid(W[w_end - 1]['e'] + .4); Sx = S[:w_end]
run('straight read', [(cut(0, L), idx)], Sx, same)
# headings the reader never says
H, m = [], []
for i, w in enumerate(Sx):
    if i % 45 == 0: H += [dict(t=x, k='heading') for x in 'What Beyond Actually Means'.split()]
    m.append(len(H)); H.append(w)
m.append(len(H)); run('unspoken headings', [(cut(0, L), idx)], H, lambda i: m[i])
# script worded differently from what is said (1 word in 8 changed or missing)
P, m = [], []
for w in Sx:
    m.append(len(P)); r = random.random()
    if r < .06: continue
    P.append(dict(t=random.choice(W)['w']) if r < .125 else w)
m.append(len(P)); run('paraphrased 12%', [(cut(0, L), idx)], P, lambda i: m[i])
i1, t1 = gap_after(L * .3); i2, t2 = gap_after(L * .5)
run('retake: goes back', [(cut(0, t2), idx), (cut(t1, L), lambda t: idx(t + t1))], Sx, same)
run('skips a section', [(cut(0, t1), idx), (cut(t2, L), lambda t: idx(t + t2))], Sx, same)
if F is not None:
    run('10 s ad-lib then resumes', [(cut(0, t1), idx), (F[RATE * 20:RATE * 30], None), (cut(t1, L), lambda t: idx(t + t1))], Sx, same)
