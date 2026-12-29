"""One-time download of the speech model and, on NVIDIA PCs, the CUDA libraries. Official sources, pinned versions, SHA-256 checked."""
import hashlib, os, shutil, urllib.request, zipfile

HOME = os.environ.get('CUE_PARTS') or os.path.join(os.path.expanduser('~'), '.cue-prompter', 'voice')
HF = 'https://huggingface.co/Systran/faster-whisper-{}/resolve/{}/{}'
PYPI = 'https://files.pythonhosted.org/packages/'
SMALL = {'small.en': ('d1d751a5f8271d482d14ca55d9e2deeebbae577f', 483545366, '62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a'),
         'tiny.en': ('0d3d19a32d3338f10357c0889762bd8d64bbdeba', 75537502, '1a5afae06a4db91c975c9a9d78be5cc110ee4ea022ad57d55492e4550e936b2a')}
CUDA = [('20/e2/fc9a0e985249d873150276d5afb02e39a66817fedbf1a385724393e505ed/nvidia_cublas_cu12-12.9.2.10-py3-none-win_amd64.whl', 553162896,
         '623f43027d40d44ceadf0043f002bd25cf353e8f13ce90b9a87057019f560661'),
        ('c7/bd/1d6709d2223e99f04079f16005f8ae6e11a14ee16b5eab6833686cf72fe1/nvidia_cudnn_cu12-9.28.1.4-py3-none-win_amd64.whl', 696300805,
         '3467aafa9b260e6adf5fbbfc0e21d180133305b42032aa1160be2d3142bb8b09')]
CUDA_DIR = os.path.join(HOME, 'cuda-12.9-9.28')


def has_nvidia():
    if os.environ.get('CUE_CPU'): return False
    try:
        import ctranslate2
        return ctranslate2.get_cuda_device_count() > 0
    except Exception: return False


def model_dir(name): return os.path.join(HOME, name + '-' + SMALL[name][0][:8])
def model_ready(name): return os.path.exists(os.path.join(model_dir(name), 'done'))
def cuda_ready(): return os.path.exists(os.path.join(CUDA_DIR, 'done'))


def missing(gpu):
    """Bytes still to download."""
    n = 0 if model_ready('small.en' if gpu else 'tiny.en') else SMALL['small.en' if gpu else 'tiny.en'][1]
    return n + (sum(c[1] for c in CUDA) if gpu and not cuda_ready() else 0)


def _get(url, to, size, sha, tick):
    part = to + '.part'; have = os.path.getsize(part) if os.path.exists(part) else 0
    if size and have > size: os.remove(part); have = 0
    if not size or have < size:
        r = urllib.request.Request(url, headers={'User-Agent': 'cue', **({'Range': f'bytes={have}-'} if have else {})})
        with urllib.request.urlopen(r, timeout=30) as res:
            if have and res.status != 206: have = 0
            tick(have)
            with open(part, 'ab' if have else 'wb') as f:
                while True:
                    b = res.read(1 << 20)
                    if not b: break
                    f.write(b); tick(len(b))
    else: tick(have)
    if sha:
        h = hashlib.sha256()
        with open(part, 'rb') as f:
            while b := f.read(1 << 22): h.update(b)
        if h.hexdigest() != sha:
            if os.path.getsize(part) >= size: os.remove(part)          # damaged. A short file is kept, to resume
            raise RuntimeError('The download was interrupted or damaged. Try again.')
    os.replace(part, to)


def fetch(gpu, progress):
    total = max(1, missing(gpu)); got = 0
    def tick(n):
        nonlocal got
        got += n; progress(min(1, got / total))
    os.makedirs(HOME, exist_ok=True)
    if shutil.disk_usage(HOME).free < total * 2.5: raise RuntimeError(f'Not enough disk space. About {total * 2.5 / 1e9:.1f} GB needs to be free.')
    name = 'small.en' if gpu else 'tiny.en'
    if not model_ready(name):
        d = model_dir(name); os.makedirs(d, exist_ok=True); rev, size, sha = SMALL[name]
        for f in ('config.json', 'tokenizer.json', 'vocabulary.txt'): _get(HF.format(name, rev, f), os.path.join(d, f), 0, None, lambda n: None)
        if not os.path.exists(os.path.join(d, 'model.bin')): _get(HF.format(name, rev, 'model.bin'), os.path.join(d, 'model.bin'), size, sha, tick)
        open(os.path.join(d, 'done'), 'w').close()
    if gpu and not cuda_ready():
        os.makedirs(CUDA_DIR, exist_ok=True)
        for path, size, sha in CUDA:
            w = os.path.join(HOME, path.rsplit('/', 1)[1])
            if not os.path.exists(w): _get(PYPI + path, w, size, sha, tick)
            else: tick(size)
            with zipfile.ZipFile(w) as z:
                for m in z.namelist():
                    if m.lower().endswith('.dll'):
                        with z.open(m) as a, open(os.path.join(CUDA_DIR, os.path.basename(m)), 'wb') as b: shutil.copyfileobj(a, b, 1 << 22)
        open(os.path.join(CUDA_DIR, 'done'), 'w').close()
        for path, *_ in CUDA:
            w = os.path.join(HOME, path.rsplit('/', 1)[1])
            if os.path.exists(w): os.remove(w)
