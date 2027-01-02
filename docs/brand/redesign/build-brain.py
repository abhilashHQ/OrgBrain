"""Grows the brain: nine cords per hemisphere fold themselves over a brain-shaped surface (differential growth).
Writes brain-data.js. Run: python build-brain.py"""
import base64, json, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from scipy.spatial import cKDTree

D = 0.112          # cord diameter
STEP = 0.045       # node spacing
# front to back, x is outward, y up, z forward
SEEDS = {'slack': (.45, .02, .98), 'linear': (.42, .55, .72), 'gmail': (.62, .28, .45), 'hubspot': (.45, -.36, .45), 'github': (.4, .8, .08),
         'jira': (.68, .3, -.12), 'fireflies': (.62, -.32, -.12), 'confluence': (.42, .62, -.62), 'google_drive': (.45, .1, -.92)}

def smin(a, b, k):
    h = np.clip(.5 + .5 * (b - a) / k, 0, 1)
    return b * (1 - h) + a * h - k * h * (1 - h)

def ell(p, c, r):
    q = (p - c) / r
    n = np.linalg.norm(q, axis=1)
    return (n - 1) * min(r) * 1.15

def sdf(p):
    main = ell(p, np.array([.06, .1, -.02]), np.array([.72, .76, 1.08]))
    front = ell(p, np.array([.22, .06, .56]), np.array([.46, .58, .56]))
    main = smin(main, front, .12)
    main = -smin(-main, p[:, 1] + .3, .16)                         # flat underside
    temporal = ell(p, np.array([.4, -.32, .12]), np.array([.27, .25, .6]))
    b = smin(main, temporal, .05)
    return -smin(-b, p[:, 0] - .035, .07)                          # medial wall

def grad(p, e=1e-3):
    g = np.empty_like(p)
    for i in range(3):
        o = np.zeros(3); o[i] = e
        g[:, i] = sdf(p + o) - sdf(p - o)
    return g / (np.linalg.norm(g, axis=1, keepdims=True) + 1e-9)

def project(p, n=2):
    for _ in range(n):
        g = grad(p); p = p - np.clip(sdf(p), -.08, .08)[:, None] * g
    return p

def grow(side):
    rs = np.random.default_rng(11 + side)
    cords = []
    for s in SEEDS.values():
        t = np.linspace(-.12, .12, 9)[:, None]
        d = rs.normal(size=3); d /= np.linalg.norm(d)
        cords.append(project(np.array(s) + t * d, 12))
    prev = 0
    for it in range(1500):
        ids = np.concatenate([np.full(len(c), i) for i, c in enumerate(cords)])
        idx = np.concatenate([np.arange(len(c)) for c in cords])
        P = np.concatenate(cords)
        F = np.zeros_like(P)
        pairs = cKDTree(P).query_pairs(D * 1.12, output_type='ndarray')
        a, b = pairs.T
        ok = (ids[a] != ids[b]) | (np.abs(idx[a] - idx[b]) > 3)
        a, b = a[ok], b[ok]
        v = P[a] - P[b]; L = np.linalg.norm(v, axis=1, keepdims=True) + 1e-6
        push = v / L * (D * 1.12 - L) * .32
        np.add.at(F, a, push); np.add.at(F, b, -push)
        n = np.bincount(np.concatenate([a, b]), minlength=len(P))
        o, out = 0, []
        for c in cords:
            f = F[o:o + len(c)]; k = n[o:o + len(c)]; o += len(c)
            f = f / np.maximum(1, k / 4)[:, None]
            m = np.zeros_like(c); m[1:-1] = (c[:-2] + c[2:]) / 2 - c[1:-1]
            m2 = np.zeros_like(c); m2[2:-2] = (c[:-4] + c[4:]) / 2 - c[2:-2]
            e = np.zeros_like(c); d = np.diff(c, axis=0); l = np.linalg.norm(d, axis=1, keepdims=True)
            s = d / l * (l - STEP) * .3; e[:-1] += s; e[1:] -= s
            c = c + f + m * .22 + m2 * .05 + e
            if it < 1250:                                           # grow: split random and long edges
                l = np.linalg.norm(np.diff(c, axis=0), axis=1)
                kk = k[:-1] + k[1:]
                cut = (l > STEP * 1.5) | ((rs.random(len(l)) < .012) & (kk < 9))
                w = np.where(cut)[0]
                if len(w): c = np.insert(c, w + 1, (c[w] + c[w + 1]) / 2, axis=0)
            out.append(c)
        P = project(np.concatenate(out), 1)
        cords = np.split(P, np.cumsum([len(c) for c in out])[:-1])
    P = np.concatenate(cords); ids = np.concatenate([np.full(len(c), i) for i, c in enumerate(cords)])
    print('side', side, 'nodes', [len(c) for c in cords], file=sys.stderr)
    return [project(c, 3) for c in cords]

if __name__ == '__main__':
    with ProcessPoolExecutor(2) as ex: L, R = ex.map(grow, [0, 1])
    out = {}
    for k, l, r in zip(SEEDS, L, R):
        r = r * [-1, 1, 1]
        out[k] = [base64.b64encode(np.round(c * 20000).astype('<i2').tobytes()).decode() for c in (l, r)]
    open('brain-data.js', 'w').write('// Built by build-brain.py: cord paths, int16 xyz / 20000, [near, far] hemisphere\nexport const D = %s;\nexport const CORDS = %s;\n' % (D, json.dumps(out)))
