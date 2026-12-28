"""Makes the voices that count, assets/voice/<voice>-<language>.mp3 and .json. No real person's voice is in them: they start from synthetic ones.

  1. python tools/voices.py ref   <kokoro folder>            with kokoro-onnx, pyworld, soundfile   a made-up child to imitate, and the "many children" words
  2. python tools/voices.py takes <es|en>                    with chatterbox-tts                    that child saying everything, each take checked by ear (nemo-speech)
  3. python tools/voices.py make                             with pyworld, soundfile, scipy         the voice of the game (it can also make four others, named after "make")

The takes stay in raw/voice, which is not in the repository. Licences: Kokoro Apache 2.0, Chatterbox MIT.
"""
import json, os, re, subprocess, sys, unicodedata
import numpy as np
import soundfile as sf

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
RAW, OUT = f'{ROOT}/raw/voice', f'{ROOT}/assets/voice'
COUNT = 50
ES = 'uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve treinta'.split()
ES += [f'{t} y {u}' if u else t for t in ('treinta', 'cuarenta') for u in [''] + ES[:9]][1:] + ['cincuenta']
EN = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split()
EN += [f'{t} {u}'.strip() for t in ('twenty', 'thirty', 'forty') for u in [''] + EN[:9]] + ['fifty']
LINES = {
    'es': dict(ready='El que no se haya escondido, tiempo ha tenido.', where='¿Dónde estás?', nothere='Aquí no.', heard='Te he oído.', gone='Qué bien te escondes.', seen='Te veo.', again='Otra vez.', laugh='Ji, ji, ji, ji.', laugh2='Je, je, je.', hum='Na, na, na, na, na, na.'),
    'en': dict(ready='Ready or not, here I come.', where='Where are you?', nothere='Not here.', heard='I heard you.', gone='You hide so well.', seen='I see you.', again='Again.', laugh='Hee, hee, hee, hee.', laugh2='Heh, heh, heh.', hum='Na, na, na, na, na, na.')}
SAY = {'es': {**{str(i + 1): w.capitalize() + '.' for i, w in enumerate(ES)}, **LINES['es']}, 'en': {**{str(i + 1): w.capitalize() + '.' for i, w in enumerate(EN)}, **LINES['en']}}
assert len(ES) == len(EN) == COUNT
FREE = ('laugh', 'laugh2', 'hum')       # nothing to transcribe


def world(x, sr, f0=1., formant=1., stretch=1., shape=None, breath=0.):
    """Takes a voice apart (pitch, throat, breath) and puts it together changed."""
    import pyworld as pw
    x = np.ascontiguousarray(x, np.float64)
    f, t = pw.harvest(x, sr, f0_floor=70, f0_ceil=650)
    sp, ap = pw.cheaptrick(x, f, t, sr), pw.d4c(x, f, t, sr)
    n = sp.shape[1]
    i = np.clip(np.arange(n) / formant, 0, n - 1)
    warp = lambda m: np.stack([np.interp(i, np.arange(n), r) for r in m])
    sp, ap = warp(sp), np.clip(warp(ap) + breath, 0, 1)
    if shape is not None: f = shape(f)
    if np.ndim(stretch) or stretch != 1:
        m = len(f)
        speed = np.broadcast_to(1 / np.asarray(stretch, float), (m,)) if np.ndim(stretch) == 0 else 1 / np.interp(np.linspace(0, 1, m), np.linspace(0, 1, len(stretch)), stretch)
        pos = np.concatenate([[0], np.cumsum(1 / speed)[:-1]])
        q = np.interp(np.arange(int(pos[-1])), pos, np.arange(m))
        lo = np.minimum(q.astype(int), m - 1)
        f, sp, ap = f[lo], sp[lo], ap[lo]
        sp, ap = np.ascontiguousarray(sp), np.ascontiguousarray(ap)
    return pw.synthesize(np.ascontiguousarray(f * f0), sp, ap, sr)


def trim(x, sr, floor=.02, pad=.05):
    e = np.convolve(np.abs(x), np.ones(int(sr * .012)) / int(sr * .012), 'same')
    i = np.where(e > floor * e.max())[0]
    return x[max(0, i[0] - int(sr * pad * .4)):i[-1] + int(sr * pad)]


def plain(s):
    s = unicodedata.normalize('NFD', s.lower())
    return re.sub(r'[^a-z0-9 ]', ' ', ''.join(c for c in s if not unicodedata.combining(c))).split()


def heard(files, lang):
    """What a transcriber hears in each file."""
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        for i, f in enumerate(files):           # a word alone is too short for it, without some quiet around it
            x, sr = sf.read(f)
            sf.write(f'{d}/{i:03}.wav', np.pad(x / np.abs(x).max() * .7, (sr, int(sr * 1.5))), sr)
        subprocess.run(['nemo-speech', 'transcribe', d, '-l', lang, '-c', '8', '--output-dir', f'{d}/out'], capture_output=True, check=True)
        read = lambda i: next((open(p, encoding='utf-8').read().strip() for p in (f'{d}/out/{i:03}.txt', f'{d}/out/{i:03}.wav.txt') if os.path.exists(p)), '')
        return [read(i) for i in range(len(files))]


def right(text, want, n, lang):
    a, b = ''.join(plain(text)), ''.join(plain(want))
    if a == b: return True
    if n.isdigit(): return a == n or (lang == 'en' and a.replace('fourty', 'forty') == b)
    return a.replace('h', '') == b.replace('h', '')


def ref(kokoro):
    from kokoro_onnx import Kokoro
    k = Kokoro(f'{kokoro}/kokoro.onnx', f'{kokoro}/voices.bin')
    os.makedirs(RAW, exist_ok=True)
    talk = {'es': ('ef_dora', 'es', 'Vamos a jugar al escondite. Yo cuento y vosotros os escondéis, ¿vale? No vale mirar. Uno, dos, tres, cuatro, cinco.', 1.62),
            'en': ('af_bella', 'en-us', "Let's play hide and seek. I count and you all go and hide, okay? No peeking. One, two, three, four, five.", 1.34)}
    cast = {'es': ['ef_dora', 'em_alex', 'if_sara', 'pf_dora', 'em_santa', 'ff_siwis', 'im_nicola'], 'en': ['af_bella', 'af_heart', 'am_puck', 'bf_emma', 'af_nicole', 'am_fenrir', 'bf_lily', 'af_sky']}
    pitch = {}
    for lang, (v, code, text, up) in talk.items():
        x, sr = k.create(text, voice=v, speed=.90, lang=code)
        sf.write(f'{RAW}/ref-{lang}.wav', world(x, sr, up, 1.20), sr)
        os.makedirs(f'{RAW}/many-{lang}', exist_ok=True)
        r = np.random.default_rng(6)
        last = None
        for n, what in SAY[lang].items():
            words = [what] if n.isdigit() or n in FREE else what.split()
            out = []
            for w in words:
                who = r.choice([c for c in cast[lang] if c != last])
                last = who
                x, sr = k.create(w, voice=who, speed=float(r.uniform(.72, .92)), lang=code)
                if who not in pitch:
                    import pyworld as pw
                    f, _ = pw.harvest(np.float64(x), sr, f0_floor=70, f0_ceil=600)
                    pitch[who] = float(np.median(f[f > 0]))
                y = trim(world(x, sr, r.uniform(245, 345) / pitch[who], r.uniform(1.12, 1.34) * (1.08 if who[1] == 'm' else 1)), sr)
                # each child was recorded somewhere else: nearer, farther, on a worse day
                out.append(y / np.abs(y).max() * r.uniform(.6, 1))
                out.append(np.zeros(int(sr * r.uniform(.02, .09))))
            sf.write(f'{RAW}/many-{lang}/{n}.wav', np.concatenate(out), sr)
    print('ref ok')


def takes(lang):
    import torch
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS as T
    d = f'{RAW}/child-{lang}'
    os.makedirs(d, exist_ok=True)
    m = T.from_pretrained(device='cuda')
    left = {n: w for n, w in SAY[lang].items() if not os.path.exists(f'{d}/{n}.wav')}
    first = 0 if len(left) > 12 else 7      # called again for the last few: other seeds than before
    for turn in range(first, first + 8):
        if not left: break
        made = []
        for n, what in left.items():
            f = f'{d}/{n}.try.wav'
            if turn == 0 and os.path.exists(f):
                made.append((n, f, sf.info(f).duration))
                continue
            torch.manual_seed(100 * turn + 7)
            bare = what.strip('.¡!¿?')           # said another way, a short word that fails may come out
            if turn >= 7: what = (('¡' if lang == 'es' else '') + bare + '!', bare.lower(), what)[turn % 3]
            try: w = m.generate(what, language_id=lang, audio_prompt_path=f'{RAW}/ref-{lang}.wav', exaggeration=.40 + .03 * (turn % 7), cfg_weight=.45, temperature=.62 + .03 * (turn % 7))[0].cpu().numpy()
            except IndexError: continue         # very short words sometimes break it; another seed does not
            f = f'{d}/{n}.try.wav'
            sf.write(f, trim(w, m.sr), m.sr)
            made.append((n, f, len(trim(w, m.sr)) / m.sr))
        for (n, f, s), h in zip(made, heard([q[1] for q in made], lang)):
            longest = 3.0 if n in FREE else .9 + .11 * len(left[n])
            if (n in FREE or right(h, left[n], n, lang)) and .2 < s < longest:
                os.replace(f, f'{d}/{n}.wav')
                left.pop(n)
        print(lang, 'turn', turn, 'left', {n: '' for n in left} and list(left), flush=True)
    for n in left: print('NOT RIGHT', lang, n)


def alone(x, sr):
    """A number and nothing after it: past the first long pause there is only a stray sound, or the number again."""
    h = int(.02 * sr)
    e = np.array([np.sqrt((x[i:i + h] ** 2).mean()) for i in range(0, len(x) - h, h)])
    low = e < .07 * e.max()
    for i in range(12, len(low) - 11):
        if low[i:i + 11].all():
            y, k = x[:(i + 7) * h].copy(), 5 * h
            y[-k:] *= np.linspace(1, 0, k)
            return y
    return x


# ---- the voice of the game, and four others that were tried
def make():
    from scipy import signal as S
    os.makedirs(OUT, exist_ok=True)
    def filt(x, sr, lo=None, hi=None):
        if lo: x = S.sosfilt(S.butter(2, lo, 'high', fs=sr, output='sos'), x)
        if hi: x = S.sosfilt(S.butter(2, hi, 'low', fs=sr, output='sos'), x)
        return x
    def add(*parts):
        y = np.zeros(max(len(p) + int(t) for p, g, t in parts))
        for p, g, t in parts: y[int(t):int(t) + len(p)] += p / (np.abs(p).max() + 1e-9) * g
        return y
    def tune(f):
        """What children sing at each other the world over: sol sol mi la sol mi."""
        notes = np.array([0, 0, -3, 2, 0, -3])
        on = f > 0
        i = np.minimum((np.arange(len(f)) / len(f) * 6).astype(int), 5)
        g = 330 * 2 ** (notes[i] / 12)
        g = np.convolve(np.pad(g, 6, 'edge'), np.ones(13) / 13, 'valid')
        return np.where(on, g * (1 + .008 * np.sin(np.arange(len(f)) * .17)), 0)
    def child(x, sr, n): return world(x, sr, 1.04, 1.03, 1.35 if n == 'hum' else 1.10, tune if n == 'hum' else None)
    def big(x, sr, n):
        k = tune if n == 'hum' else None
        st = 1.45 if n == 'hum' else 1.22
        small = world(x, sr, 1.0, 1.0, st, k)
        low = world(x, sr, .5, .66, st, k)              # the chest it comes out of
        far = world(x, sr, .25, .55, st, k)
        return add((filt(small, sr, 140), .62, 0), (filt(low, sr, 45, 2600), .85, sr * .012), (filt(far, sr, 30, 420), .42, sr * .02))
    def whisper(x, sr, n):
        w = world(x, sr, 1, .93, 1.25, lambda f: f * 0)
        w = filt(w, sr, 260, 9000)
        e = np.convolve(np.abs(w), np.ones(int(sr * .02)) / int(sr * .02), 'same')
        return w / (e + .12 * e.max()) ** .45           # as close at the end of the word as at the start
    def wrong(x, sr, n):
        r = np.random.default_rng(int(n) if n.isdigit() else sum(map(ord, n)))
        def upside_down(f):
            on = f > 0
            if on.sum() < 5: return f
            m = np.exp(np.log(f[on]).mean())
            g = np.where(on, m * (m / np.maximum(f, 1)) ** 1.7, 0)
            k = np.linspace(-1, 1, len(f)) * r.choice([-1, 1])
            return np.where(on, np.clip(g * 2 ** (k * .22), 120, 520), 0)
        st = r.uniform(.85, 1.9, 5)
        y = world(x, sr, .84, .90, st, None if n == 'hum' else upside_down, .06)
        # it breathes in where a child would breathe out
        tail = y[::-1][:int(sr * .45)] * np.linspace(0, 1, min(len(y), int(sr * .45))) ** 2
        return add((filt(world(tail, sr, 1, .9, 1, lambda f: f * 0), sr, 500, 5000), .22, 0), (y, 1, len(tail) * .82))
    HOW = dict(child=child, big=big, whisper=whisper, wrong=wrong)
    def one(job):
        voice, lang = job
        parts, out, at = {}, [], 0.
        SR = 44100
        for n in SAY[lang]:
            src = f'{RAW}/{"many" if voice == "many" else "child"}-{lang}/{n}.wav'
            x, sr = sf.read(src)
            if n.isdigit() and voice != 'many': x = alone(x, sr)
            if voice == 'many': y = world(x, sr, 1, 1, 1.3, tune) if n == 'hum' else x
            else: y = HOW[voice](x, sr, n)
            y = trim(y, sr, .012, .09)
            y = S.resample_poly(y, SR // 300, sr // 300)
            k = min(len(y) // 4, 400)
            y[:k] *= np.linspace(0, 1, k); y[-k * 3:] *= np.linspace(1, 0, len(y[-k * 3:]))
            # as loud as each other, by ear and not by peak
            y = y / np.sqrt(np.mean(np.sort(y ** 2)[-len(y) // 2:])) * .16
            y = np.tanh(y * 1.15) / 1.15
            parts[n] = [round(at + .03, 3), round(len(y) / SR, 3)]
            out += [np.zeros(int(.03 * SR)), y, np.zeros(int(.12 * SR))]
            at += sum(map(len, out[-3:])) / SR
        f = f'{OUT}/{voice}-{lang}'
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-c:a', 'libmp3lame', '-b:a', '80k', f + '.mp3'], input=np.concatenate(out).astype(np.float32).tobytes(), check=True)
        json.dump(parts, open(f + '.json', 'w'), separators=(',', ':'))
        return f'{voice}-{lang} {at:.0f} s, {os.path.getsize(f + ".mp3") // 1024} KB'
    from concurrent.futures import ThreadPoolExecutor
    jobs = [(v, l) for v in (sys.argv[2:] or ['child']) for l in ('es', 'en')]
    with ThreadPoolExecutor(6) as ex:
        for r in ex.map(one, jobs): print(r)


if __name__ == '__main__': dict(ref=lambda: ref(sys.argv[2]), takes=lambda: takes(sys.argv[2]), make=make)[sys.argv[1]]()
