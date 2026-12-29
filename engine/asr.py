"""Speech recognition: faster-whisper over a short rolling window. NVIDIA graphics card if there is one, otherwise the processor."""
import os, sys, types
import numpy as np
import parts

RATE = 16000


class NeedsDownload(Exception): pass


class Recogniser:
    WINDOW = 4.0

    def __init__(self):
        gpu = parts.has_nvidia(); errors = []
        if parts.missing(gpu): raise NeedsDownload(gpu)
        sys.modules.setdefault('av', types.ModuleType('av'))      # only used to open media files, which Cue never does
        if gpu:
            os.add_dll_directory(parts.CUDA_DIR); os.environ['PATH'] = parts.CUDA_DIR + os.pathsep + os.environ['PATH']
        from faster_whisper import WhisperModel
        from faster_whisper.vad import get_speech_timestamps, VadOptions
        self._vad, self._opt = get_speech_timestamps, VadOptions(threshold=.45, min_speech_duration_ms=60, min_silence_duration_ms=100, speech_pad_ms=0)
        for name, dev, ct in ([('small.en', 'cuda', 'float16')] if gpu else []) + [('tiny.en', 'cpu', 'int8')]:
            if not parts.model_ready(name): continue
            try:
                self.model = WhisperModel(parts.model_dir(name), device=dev, compute_type=ct)
                self.label = f"{name} on {'graphics card' if dev == 'cuda' else 'processor'}"
                self.text(np.random.default_rng(0).normal(0, .01, RATE).astype(np.float32))       # first run is slow: do it now
                return
            except Exception as e: errors.append(f'{name}/{dev}: {e}')
        raise RuntimeError('The speech model could not start. ' + ' | '.join(errors))

    def speaking(self, audio):
        """Is there speech in the last ~0.5 s?"""
        a = audio[-int(1.2 * RATE):]
        if len(a) < 1600 or np.abs(a[-RATE // 2:]).max() < .003: return False
        ts = self._vad(a, self._opt)
        return bool(ts) and ts[-1]['end'] > len(a) - .5 * RATE

    def text(self, audio):
        a = audio[-int(self.WINDOW * RATE):]
        peak = float(np.abs(a).max()) if len(a) else 0
        if peak and peak < .3: a = a * min(.3 / peak, 20)                                          # quiet mics
        segs, _ = self.model.transcribe(a, language='en', beam_size=1, temperature=0.0, without_timestamps=True,
                                        condition_on_previous_text=False, max_new_tokens=60)
        return ' '.join(s.text.strip() for s in segs)
