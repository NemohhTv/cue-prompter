"""Cue's voice engine. Talks JSON lines with the app over stdin/stdout. All audio stays in memory on this PC."""
import sys, os, json, time, threading, queue, re, zipfile
import numpy as np
import parts
from tracker import Tracker

RATE, KEEP = 16000, 6 * 16000
out_lock = threading.Lock()


def emit(ev, **k):
    with out_lock:
        sys.stdout.write(json.dumps({'ev': ev, **k}) + '\n'); sys.stdout.flush()


class Mic:
    def __init__(self):
        self.buf = np.zeros(0, np.float32); self.total = 0; self.lock = threading.Lock()
        self.stream = None; self.name = None; self.last = 0; self.peak = 0.0; self.fake = None

    def push(self, x):
        with self.lock:
            self.buf = np.concatenate([self.buf, x])[-KEEP:]; self.total += len(x)
            self.last = time.time(); self.peak = max(self.peak, float(np.abs(x).max()) if len(x) else 0)

    def _cb(self, data, frames, t, status):
        ch = int(np.argmax((data ** 2).sum(0)))          # XLR interfaces often put the voice on one side only
        self.push(data[:, ch].copy())

    @staticmethod
    def devices(refresh=False):
        import sounddevice as sd
        if refresh: sd._terminate(); sd._initialize()
        found = []
        for i, d in enumerate(sd.query_devices()):
            if d['max_input_channels'] and 'WASAPI' in sd.query_hostapis(d['hostapi'])['name']:
                found.append((i, d['name'], d['max_input_channels']))
        return found

    def open(self, name):
        import sounddevice as sd
        self.close()
        test = os.environ.get('CUE_TEST_WAV')
        if test:                                         # automated tests play a recording in place of the mic
            import wave
            a = np.frombuffer(wave.open(test).readframes(10**9), np.int16).astype(np.float32) / 32768
            stop = self.fake = threading.Event()
            def feed():
                t0 = time.time(); i = 0
                while not stop.is_set() and i < len(a):
                    n = int((time.time() - t0) * RATE)
                    if n > i: self.push(a[i:n]); i = n
                    time.sleep(.03)
            threading.Thread(target=feed, daemon=True).start(); self.name = name; return
        dev = next((d for d in self.devices(True) if d[1] == name), None)
        if dev is None: raise RuntimeError(f'Microphone not found: {name}' if name else 'No microphone chosen')
        self.stream = sd.InputStream(device=dev[0], samplerate=RATE, channels=min(2, dev[2]), dtype='float32', blocksize=480,
                                     callback=self._cb, extra_settings=sd.WasapiSettings(auto_convert=True))
        self.stream.start(); self.name = name; self.last = time.time()

    def close(self):
        if self.fake: self.fake.set(); self.fake = None
        if self.stream:
            try: self.stream.close()
            except Exception: pass
        self.stream = None

    @property
    def is_open(self): return self.stream is not None or self.fake is not None

    def read(self, since):
        with self.lock: return self.buf[-max(0, min(len(self.buf), self.total - since)):].copy() if self.total > since else self.buf[:0]


def docx_text(path):
    import xml.etree.ElementTree as ET
    W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    blocks = []
    for p in ET.fromstring(zipfile.ZipFile(path).read('word/document.xml')).iter(W + 'p'):
        t = ''.join('\n' if n.tag == W + 'br' else ' ' if n.tag == W + 'tab' else (n.text or '') for n in p.iter() if n.tag in (W + 't', W + 'br', W + 'tab'))
        st = p.find(f'{W}pPr/{W}pStyle')
        if t.strip(): blocks.append({'h': bool(st is not None and re.match(r'heading|title', st.get(W + 'val', ''), re.I)), 't': t.strip(), 'b': all(r.find(f'{W}rPr/{W}b') is not None and r.find(f'{W}rPr/{W}b').get(W + 'val') not in ('0', 'false') for r in p.iter(W + 'r') if ''.join(r.itertext()).strip())})
    return blocks


class Engine:
    def __init__(self):
        self.q = queue.Queue(); self.mic = Mic(); self.tracker = Tracker(); self.rec = None
        self.running = self.monitor = False; self.want = None; self.since = 0; self.hist = []; self.retry = 0; self.state = None; self.fetching = False

    def load(self):
        if self.rec or self.fetching: return
        emit('model', state='loading')
        try:
            from asr import Recogniser, NeedsDownload
            try: self.rec = Recogniser(); emit('model', state='ready', label=self.rec.label)
            except NeedsDownload as n:
                gpu = n.args[0]; emit('model', state='needs', gpu=gpu, size=parts.missing(gpu))
        except Exception as e: emit('model', state='error', message=str(e)[:600])

    def fetch(self):
        if self.fetching: return
        self.fetching = True; last = [-1]
        def progress(p):
            n = int(p * 100)
            if n != last[0]: last[0] = n; emit('model', state='downloading', pct=n)
        def work():
            try: gpu = parts.has_nvidia(); progress(0); parts.fetch(gpu, progress); self.q.put({'c': 'load'})
            except Exception as e: emit('model', state='needs', gpu=gpu, size=parts.missing(gpu), message=str(e)[:300])
            self.fetching = False
        threading.Thread(target=work, daemon=True).start()

    def set_state(self, s):
        if s != self.state: self.state = s; emit('state', state=s)

    def sync_mic(self):
        need = (self.running or self.monitor) and self.want
        if not need:
            if self.mic.is_open: self.mic.close()
            return
        dead = self.mic.is_open and not self.mic.fake and time.time() - self.mic.last > 2
        if self.mic.is_open and self.mic.name == self.want and not dead: return
        if time.time() < self.retry: return
        try: self.mic.open(self.want); self.since = self.mic.total; emit('mic', ok=True, name=self.want)
        except Exception as e:
            self.mic.close(); self.retry = time.time() + 2; emit('mic', ok=False, name=self.want, message=str(e)[:300])

    def seek(self, word):
        self.tracker.seek(word); self.since = self.mic.total; self.hist = []

    def command(self, m):
        c = m.get('c')
        if c == 'script':
            self.tracker.load(m['words'], m.get('pos', 0)); self.hist = []
        elif c == 'start':
            self.load()
            if self.rec: self.running = True; self.since = self.mic.total; self.hist = []; self.state = None
        elif c == 'stop': self.running = False; self.set_state('stopped')
        elif c == 'mic': self.want = m['name']; self.retry = 0
        elif c == 'monitor': self.monitor = m['on']
        elif c == 'seek': self.seek(m['word'])
        elif c == 'strict': self.tracker.strict = m['v']
        elif c == 'fetch': self.fetch()
        elif c == 'load': self.load()
        elif c == 'unload':
            self.running = False; self.rec = None
            import gc; gc.collect(); emit('model', state='unloaded')
        elif c == 'devices':
            try: names = [d[1] for d in Mic.devices(refresh=not self.mic.is_open)]
            except Exception as e: names = []; emit('mic', ok=False, message=str(e)[:300])
            emit('devices', names=names)
        elif c == 'docx':
            try: emit('docx', id=m['id'], blocks=docx_text(m['path']))
            except Exception as e: emit('docx', id=m['id'], error=str(e)[:200])

    def listen(self):
        a = self.mic.read(self.since)
        if len(a) < RATE * .3 or not self.rec.speaking(a): return self.set_state('waiting')
        now = time.time(); text = self.rec.text(a)
        if not text: return
        before = self.tracker.word; ok = self.tracker.hear(text); w = self.tracker.word
        if w < before or w > before + 12: self.hist = []
        self.hist = [h for h in self.hist if now - h[0] < 3] + [(now, w)]
        span = self.hist[-1][0] - self.hist[0][0]
        rate = (self.hist[-1][1] - self.hist[0][1]) / span if span > .8 else 0
        if ok: self.good = now
        self.set_state('following' if now - getattr(self, 'good', 0) < 1 else 'offscript')
        emit('pos', word=w, rate=round(max(0, min(6, rate)), 2) if ok else 0, heard=' '.join(text.split()[-10:]))

    def loop(self):
        level = 0
        while True:
            try:
                m = self.q.get(timeout=.03)
                while m is not None: self.command(m); m = self.q.get_nowait() if not self.q.empty() else None
            except queue.Empty: pass
            self.sync_mic(); now = time.time()
            if self.mic.is_open and now - level > .07:
                emit('level', v=round(self.mic.peak, 4)); self.mic.peak = 0; level = now
            if self.running and self.rec and self.mic.is_open and now - getattr(self, 'tick', 0) >= .14:
                self.tick = now; self.listen()


def main():
    sys.stdin.reconfigure(encoding='utf-8'); sys.stdout.reconfigure(encoding='utf-8')
    e = Engine()
    def reader():
        for line in sys.stdin:
            if line.strip(): e.q.put(json.loads(line))
        os._exit(0)                                      # the app has gone
    threading.Thread(target=reader, daemon=True).start()
    e.command({'c': 'devices'}); e.load()
    e.loop()


if __name__ == '__main__': main()
