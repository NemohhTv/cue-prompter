"""Works out where in a known script the reader is, from noisy recognised text.

The recogniser hands over the last few seconds of speech on every pass. The most recent
words are aligned to the script with a local alignment that favours recent words. Nearby
forward moves are accepted easily. Jumps (retakes, skipped sections) need stronger
evidence, seen on two passes in a row. Ad-libs match nothing, so the position holds.
"""
import re
from functools import lru_cache

STOP = set("a an the and or but so of to in on at for is are was were be been it its this that these those i you he she "
           "we they them his her your my our me us with as by from if then than there here do did does have has had will "
           "would can could just not no yes like up out all one what when who how which about into get got go going".split())
SLANG = {'gonna': 'going to', 'wanna': 'want to', 'gotta': 'got to', 'kinda': 'kind of', 'sorta': 'sort of', 'lemme': 'let me',
         'gimme': 'give me', 'cause': 'because', 'ok': 'okay', 'vs': 'versus', 'alright': 'all right', 'dunno': 'do not know',
         'cannot': 'can not', "can't": 'can not', "won't": 'will not', "let's": 'let us', '&': 'and', '%': 'percent', '+': 'plus'}
IS_WORDS = set('it that what who he she there here where how this'.split())
ONES = ('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen '
        'eighteen nineteen').split()
TENS = 'x x twenty thirty forty fifty sixty seventy eighty ninety'.split()


def say(n):
    if n < 20: return [ONES[n]]
    if n < 100: return [TENS[n // 10]] + ([ONES[n % 10]] if n % 10 else [])
    if n < 1000: return [ONES[n // 100], 'hundred'] + (say(n % 100) if n % 100 else [])
    for size, name in ((10**12, 'trillion'), (10**9, 'billion'), (10**6, 'million'), (1000, 'thousand')):
        if n >= size: return say(n // size) + [name] + (say(n % size) if n % size else [])


def number(s):
    plain = s.replace(',', '')
    if len(plain) > 15: return [ONES[int(c)] for c in plain]
    n = int(plain)
    if ',' not in s and len(s) == 4 and 1100 <= n <= 2099 and not 2000 <= n <= 2009:      # a year
        return say(n // 100) + (['hundred'] if n % 100 == 0 else (['oh'] if n % 100 < 10 else []) + say(n % 100))
    return say(n)


@lru_cache(20000)
def tokens(word):
    """Spoken tokens for one written word: "15,000" -> fifteen thousand, "they're" -> they are."""
    w = word.lower().replace('\u2019', "'").replace('\u2018', "'")
    out = []
    for m in re.finditer(r"\$?\d[\d,]*(?:\.\d+)?|[^\W\d_]+(?:'[^\W\d_]+)*|[&%+]", w):
        t = m.group()
        if t[0] == '$' or t[0].isdigit():
            cash = t[0] == '$'
            whole, _, dec = t.lstrip('$').rstrip(',').partition('.')
            out += number(whole)
            if dec: out += (say(int(dec)) if cash else ['point'] + [ONES[int(c)] for c in dec])
            if cash: out.append('dollars')
            continue
        if t in SLANG: out += SLANG[t].split(); continue
        if "'" in t:
            a, b = t.split("'", 1)
            if t.endswith("n't"): out += [t[:-3], 'not']; continue
            if b in ('re', 'll', 've', 'm', 'd'): out += [a, {'re': 'are', 'll': 'will', 've': 'have', 'm': 'am', 'd': 'would'}[b]]; continue
            if b == 's' and a in IS_WORDS: out += [a, 'is']; continue
            t = t.replace("'", '')
        out.append(t)
    return tuple(out)


@lru_cache(200000)
def sim(a, b):
    if a == b: return 1.0
    la, lb = len(a), len(b)
    if min(la, lb) <= 2 or abs(la - lb) > max(la, lb) * .5: return 0.0
    prev = list(range(lb + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return 1 - prev[lb] / max(la, lb)


def weight(t): return .55 if t in STOP else 1.25 if len(t) >= 7 else 1.0


class Tracker:
    TAIL, BACK, AHEAD, DECAY = 12, 45, 45, .86

    def __init__(self, strict=.5):
        self.strict = strict
        self.load([])

    def load(self, words, keep=None):
        """words: [{'t': text, 'k': 'heading'|'cue'|...}]. Headings and [cues] are optional to say."""
        self.toks, self.owner, self.free, self.last = [], [], [], []
        for i, w in enumerate(words):
            ts = tokens(w['t'])
            for k, t in enumerate(ts):
                self.toks.append(t); self.owner.append(i)
                self.free.append(w.get('k') in ('heading', 'cue')); self.last.append(k == len(ts) - 1)
        self.n_words = len(words)
        self.where = {}
        for j, t in enumerate(self.toks): self.where.setdefault(t, []).append(j)
        self.pos = 0            # script tokens already spoken
        self.pending = None
        self.misses = 0
        if keep is not None: self.seek(keep)

    def seek(self, word):
        """Reader (or a click) moved to the start of this word."""
        self.pos = next((j for j, o in enumerate(self.owner) if o >= word), len(self.toks))
        self.pending = None; self.misses = 0

    @property
    def word(self):
        """Display words completed."""
        if self.pos <= 0: return 0
        j = self.pos - 1
        return self.owner[j] + (1 if self.last[j] else 0)

    def _pair(self, h, s, partial):
        x = sim(h, s)
        cut = .52 + .26 * self.strict
        if x >= .84: return weight(s) * x
        if partial and len(h) >= 3 and s.startswith(h): return weight(s) * .7
        if x >= cut: return weight(s) * .5
        return -.7

    def _align(self, hyp, lo, hi):
        """Best score for each script index where the newest recognised word lands."""
        S = self.toks; n = hi - lo; NEG = -9.0
        prev = [0.0] * (n + 1); prev2 = None
        matched = [False] * (n + 1)
        for i, h in enumerate(hyp):
            final = i == len(hyp) - 1
            cur = [NEG] * (n + 1); hit = [False] * (n + 1)
            for j in range(1, n + 1):
                s = S[lo + j - 1]
                best = max(prev[j - 1], 0) * self.DECAY
                p = self._pair(h, s, final)
                v, m = best + p, p > 0
                if j > 1 and len(h) > 4 and h == S[lo + j - 2] + s:                  # "makerskins" = maker skins
                    v, m = max(prev[j - 2], 0) * self.DECAY + 1.2, True
                if i and len(s) > 4 and hyp[i - 1] + h == s and prev2 is not None:
                    v, m = max(prev2[j - 1], 0) * self.DECAY + 1.2, True
                skip_h = prev[j] * self.DECAY - (.3 if final else .5)                # an extra spoken word
                if skip_h > v: v, m = skip_h, matched[j]
                skip_s = cur[j - 1] - (0 if self.free[lo + j - 1] else .45)          # a script word not said
                if skip_s > v: v, m = skip_s, False
                cur[j] = v; hit[j] = m
            prev2, prev, matched = prev, cur, hit
        return [(prev[j], lo + j) for j in range(1, n + 1) if matched[j]]

    def _spoken_gap(self, a, b): return sum(1 for f in self.free[min(a, b):max(a, b)] if not f)

    def hear(self, text):
        """Feed the recogniser's text for the last few seconds. Returns True if a match backed the position."""
        hyp = [t for w in text.split() for t in tokens(w)][-self.TAIL:]
        if not hyp or not self.toks: return False
        k = .75 + .5 * self.strict
        lo, hi = max(0, self.pos - self.BACK), min(len(self.toks), self.pos + self.AHEAD)
        near = far = None
        for v, e in self._align(hyp, lo, hi):
            d = e - self.pos
            gap = self._spoken_gap(self.pos, e)
            if -3 <= d and gap <= 9:
                v -= .05 * gap if d >= 0 else .15 * gap
                if near is None or v > near[0]: near = (v, e, gap)
            else:
                v -= .5 + .012 * gap
                if far is None or v > far[0]: far = (v, e, gap)
        near_ok = near and near[0] >= k * (.95 if near[2] <= 2 else 1.5 if near[2] <= 5 else 2.1)
        if far and far[0] >= 2.3 * k and far[0] > (near[0] if near else 0) + .7:
            if self._confirm(far[1]): return True
            return False
        if near_ok:
            self.pending = None; self.misses = 0
            if near[1] > self.pos: self.pos = near[1]                                 # ignore small backward jitter
            return True
        self.misses += 1
        if self.misses >= 3:
            g = self._global(hyp, lo, hi)
            if g and g[0] >= 3.1 * k: return self._confirm(g[1])
        self.pending = None if self.misses > 3 and not far else self.pending
        return False

    def _confirm(self, end):
        """A jump must be seen twice, at a place that moves the way speech does."""
        if self.pending is not None and -2 <= end - self.pending <= 8:
            self.pos = end; self.pending = None; self.misses = 0
            return True
        self.pending = end
        return False

    def _global(self, hyp, lo, hi):
        spots = set()
        for t in sorted(set(hyp[-6:]), key=lambda t: len(self.where.get(t, ()))):
            at = self.where.get(t, ())
            if t in STOP or len(at) > 25: continue
            for j in at:
                if not lo <= j < hi: spots.add(j // 12)
            if len(spots) > 40: break
        found = []
        for s in spots:
            found += self._align(hyp, max(0, s * 12 - 12), min(len(self.toks), s * 12 + 24))
        found.sort(reverse=True)
        if not found: return None
        rival = next((f for f in found if abs(f[1] - found[0][1]) > 10), None)
        if rival and found[0][0] - rival[0] < .6: return None                       # same phrase twice: wait for more words
        return found[0]
