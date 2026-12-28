"""Builds the school in Blender: the corridor, the classroom, the courtyard, and everything in them that moves.

    blender -b -P tools/school.py -- [draft]

Writes assets/school.glb and src/plan.json (what is solid, and where things are). The moon itself is drawn by the
game, so that doors and the figure cut it. What is baked here, into the vertices, is the light that has bounced:
draft bakes it roughly, in a few seconds.

Everything below is in the game's coordinates: metres, x to the east, y up, z to the south.
"""
import json, math, os, sys, time
import bpy
import numpy as np

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
DRAFT = 'draft' in ARGS
T0 = time.time()

# ---- the plan
H = 4.2                       # ceilings
DADO = 1.45                   # where the green paint stops
CX = (-1.6, 1.6)              # the corridor
CZ = (-30., 0.)
OUT = -2.05                   # its outer face, on the courtyard
WINDOWS = [-2.4, -5.7, -12.2, -14.9, -17.7, -20.6, -23.5, -26.4]
WIN = dict(w=1.4, sill=.9, top=3.5)
YARD_DOOR = dict(z=-9., w=1.6, h=2.5, top=3.35)
CLASS_DOOR = dict(z=-14.9, w=1.05, h=2.3, top=3.15)
STORE_DOOR = dict(z=-4.6, w=1.05, h=2.3, top=3.15)
SHUT_DOORS = [-8.4, -11.4, -20.6, -25.2]        # never open, and nothing says that they might
NORTH_DOOR = dict(w=1.6, h=2.5, top=3.35)
ROOM_X = (1.9, 8.4)           # the classroom
ROOM_Z = (-22., -13.6)
ROOM_WIN = [-17.0, -19.0, -21.0]
STORE = dict(x=(1.9, 6.2), z=(-7.4, -2.4))
WARDROBE = dict(x=8.08, z=-14.9)                # against the east wall, looking at the door
YARD_X = (-20., OUT)
YARD_Z = (-22., -1.)
PILLAR = (-12.5, -9.)
MOON = np.array((-.735, .60, .315))              # towards it
MOON = MOON / np.linalg.norm(MOON)

# metres that one repeat of the texture covers
SIZE = dict(cream=2.4, green=2.4, ceiling=3.1, tiles=1.6, border=1.6, wood=1.0, desk=.9, stone=1.7, paint=1.1, slats=1.1, roof=1.7,
            yard=2.1, brass=1, iron=1, glass=1, globe=1, black=1, board=1, paper=1, cloth=.4, leaf=1, bulb=1)

quads = {}      # (object, material) -> list of (4 points, 4 uvs)
solids = []     # what the player cannot walk through: x0, x1, z0, z1
marks = {}      # named places for the game
origins = {}    # where a moving part turns


def P(p): return (p[0], -p[2], p[1])


def quad(ob, mat, pts, uvs):
    quads.setdefault((ob, mat), []).append((pts, uvs))


def grid(ob, mat, o, du, dv, us, vs, holes=(), step=.24, uv=None):
    """A flat patch seen from the side du x dv points to. holes: (u0, u1, v0, v1)."""
    s = SIZE[mat]
    def lines(a, b, cuts):
        p = sorted({round(a, 4), round(b, 4), *[round(c, 4) for c in cuts if a < c < b]})
        out = []
        for i in range(len(p) - 1):
            n = max(1, math.ceil((p[i + 1] - p[i]) / step - .01))
            out += [p[i] + (p[i + 1] - p[i]) * k / n for k in range(n)]
        return out + [p[-1]]
    # finer near the edges, where the light changes fastest
    e = [us[0] + .07, us[1] - .07] + [h[k] for h in holes for k in (0, 1)]
    f = [vs[0] + .07, vs[1] - .07] + [h[k] for h in holes for k in (2, 3)]
    U, V = lines(*us, e if step < 1 else ()), lines(*vs, f if step < 1 else ())
    o, du, dv = (np.array(q, float) for q in (o, du, dv))
    for i in range(len(U) - 1):
        for j in range(len(V) - 1):
            cu, cv = (U[i] + U[i + 1]) / 2, (V[j] + V[j + 1]) / 2
            if any(h[0] < cu < h[1] and h[2] < cv < h[3] for h in holes): continue
            c = [(U[i], V[j]), (U[i + 1], V[j]), (U[i + 1], V[j + 1]), (U[i], V[j + 1])]
            quad(ob, mat, [tuple(o + du * a + dv * b) for a, b in c], [uv(a, b) if uv else (a / s, b / s) for a, b in c])


def box(ob, mat, lo, hi, skip='', step=9, grain=None, solid=False):
    """An axis-aligned box. The grain of the texture (v) runs along its longest side."""
    (a, b, c), (d, e, f) = lo, hi
    size = (d - a, e - b, f - c)
    g = grain if grain is not None else int(np.argmax(size))
    F = {'x': ((a, 0, 0), 2, 1, 1, -1), 'X': ((d, 0, 0), 2, 1, -1, 1), 'y': ((0, b, 0), 0, 2, 1, 1), 'Y': ((0, e, 0), 0, 2, -1, -1),
         'z': ((0, 0, c), 0, 1, -1, -1), 'Z': ((0, 0, f), 0, 1, 1, 1)}
    s, off = SIZE[mat], (a * .37 + c * .71 + b * .13)
    for k, (o, ui, vi, sg, _) in F.items():
        if k in skip: continue
        du, dv = [0, 0, 0], [0, 0, 0]
        if k == 'x': du[2] = 1; dv[1] = 1; ur = (c, f); vr = (b, e)
        if k == 'X': du[2] = -1; dv[1] = 1; ur = (-f, -c); vr = (b, e)
        if k == 'y': du[0] = 1; dv[2] = 1; ur = (a, d); vr = (c, f)
        if k == 'Y': du[0] = 1; dv[2] = -1; ur = (a, d); vr = (-f, -c)
        if k == 'z': du[0] = -1; dv[1] = 1; ur = (-d, -a); vr = (b, e)
        if k == 'Z': du[0] = 1; dv[1] = 1; ur = (a, d); vr = (b, e)
        turn = g == ui
        grid(ob, mat, o, du, dv, ur, vr, step=step, uv=(lambda u, v: (v / s + off, u / s + off)) if turn else (lambda u, v: (u / s + off, v / s + off)))
    if solid: solids.append([a, d, c, f])


def tube(ob, mat, pts, r, n=8):
    """A round bar through the points."""
    pts = [np.array(p, float) for p in pts]
    rings = []
    for i, p in enumerate(pts):
        t = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
        t /= np.linalg.norm(t)
        a = np.cross(t, (0, 1, 0) if abs(t[1]) < .9 else (1, 0, 0)); a /= np.linalg.norm(a)
        b = np.cross(t, a)
        rr = r[i] if isinstance(r, (list, tuple)) else r
        rings.append([tuple(p + (a * math.cos(q) + b * math.sin(q)) * rr) for q in (2 * math.pi * k / n for k in range(n))])
    for i in range(len(rings) - 1):
        for k in range(n):
            quad(ob, mat, [rings[i][k], rings[i][(k + 1) % n], rings[i + 1][(k + 1) % n], rings[i + 1][k]][::-1], [(k / n, i), ((k + 1) / n, i), ((k + 1) / n, i + 1), (k / n, i + 1)][::-1])


def lathe(ob, mat, at, prof, n=20):
    """prof: (radius, height), from the bottom up."""
    for i in range(len(prof) - 1):
        (r0, y0), (r1, y1) = prof[i], prof[i + 1]
        for k in range(n):
            a, b = 2 * math.pi * k / n, 2 * math.pi * (k + 1) / n
            q = lambda r, y, t: (at[0] + r * math.cos(t), at[1] + y, at[2] + r * math.sin(t))
            quad(ob, mat, [q(r0, y0, b), q(r0, y0, a), q(r1, y1, a), q(r1, y1, b)], [((k + 1) / n, y0), (k / n, y0), (k / n, y1), ((k + 1) / n, y1)])


# ---- walls
def wall(ob, axis, c, facing, span, holes=(), top=H, low='green', high='cream', step=.24):
    """A wall in the plane x=c or z=c, looking towards facing (+1 or -1). holes: (from, to, bottom, top)."""
    if axis == 'x': o = (c, 0, 0); du = (0, 0, -1) if facing > 0 else (0, 0, 1)
    else: o = (0, 0, c); du = (1, 0, 0) if facing > 0 else (-1, 0, 0)
    s = du[0] + du[2]
    us = tuple(sorted((s * span[0], s * span[1])))
    hs = [(min(s * h[0], s * h[1]), max(s * h[0], s * h[1]), h[2], h[3]) for h in holes]
    grid(ob, low, o, du, (0, 1, 0), us, (0, DADO), hs, step)
    grid(ob, high, o, du, (0, 1, 0), us, (DADO, top), hs, step)


def skirting(ob, axis, c, facing, span, gaps=()):
    cuts = [span[0]] + [q for g in sorted(gaps) for q in g] + [span[1]]
    for a, b in zip(cuts[::2], cuts[1::2]):
        if b - a < .02: continue
        t = .022 * facing
        lo, hi = sorted((c, c + t))
        if axis == 'x': box(ob, 'paint', (lo, 0, a), (hi, .17, b), skip='y', step=1.2)
        else: box(ob, 'paint', (a, 0, lo), (b, .17, hi), skip='y', step=1.2)


def cornice(ob, axis, c, facing, span):
    for d, y0, y1 in ((.05, H - .16, H - .09), (.11, H - .09, H)):
        lo, hi = sorted((c, c + d * facing))
        if axis == 'x': box(ob, 'cream', (lo, y0, span[0]), (hi, y1, span[1]), skip='Y', step=1.2)
        else: box(ob, 'cream', (span[0], y0, lo), (span[1], y1, hi), skip='Y', step=1.2)


def floor(ob, x, z, border=True, holes=()):
    b = .4 if border else 0
    grid(ob, 'tiles', (0, 0, 0), (1, 0, 0), (0, 0, -1), (x[0] + b, x[1] - b), (-z[1] + b, -z[0] - b), holes)
    if not border: return
    k = SIZE['border']
    grid(ob, 'border', (x[0], 0, 0), (1, 0, 0), (0, 0, -1), (0, b), (-z[1], -z[0]), uv=lambda u, v: (v / k, u / b))
    grid(ob, 'border', (x[1] - b, 0, 0), (1, 0, 0), (0, 0, -1), (0, b), (-z[1], -z[0]), uv=lambda u, v: (v / k, 1 - u / b))
    grid(ob, 'border', (0, 0, z[1]), (1, 0, 0), (0, 0, -1), (x[0] + b, x[1] - b), (0, b), uv=lambda u, v: (u / k, v / b))
    grid(ob, 'border', (0, 0, z[0] + b), (1, 0, 0), (0, 0, -1), (x[0] + b, x[1] - b), (0, b), uv=lambda u, v: (u / k, 1 - v / b))


def ceiling(ob, x, z):
    grid(ob, 'ceiling', (0, H, 0), (1, 0, 0), (0, 0, 1), x, z, step=.4)


# ---- windows and doors
def window(ob, x_in, x_out, z, w, sill, top, inside):
    """A deep opening in a wall between two x planes, with louvred shutters at the outer face. inside: +1 when the room is to the east."""
    a, b = z - w / 2, z + w / 2
    lo, hi = sorted((x_in, x_out))
    grid(ob, 'cream', (0, 0, a), (1, 0, 0), (0, 1, 0), (lo, hi), (sill, top), step=.2)
    grid(ob, 'cream', (0, 0, b), (-1, 0, 0), (0, 1, 0), (-hi, -lo), (sill, top), step=.2)
    grid(ob, 'cream', (0, top, 0), (1, 0, 0), (0, 0, 1), (lo, hi), (a, b), step=.2)
    s0, s1 = sorted((x_in + .07 * inside, x_out - .03 * inside))
    box(ob, 'stone', (s0, sill - .05, a - .06), (s1, sill, b + .06), step=.2, grain=2)
    # a frame, and three leaves of slats one above the other in each half
    x = x_out + .10 * inside
    t = .022
    name = 'slats_' + ob
    def bar(y0, y1, z0, z1, d=t): box(name, 'slats', (x - d, y0, z0), (x + d, y1, z1))
    f = .055
    bar(sill, top, a, a + f, .035), bar(sill, top, b - f, b, .035), bar(sill, sill + f, a + f, b - f, .035), bar(top - f, top, a + f, b - f, .035)
    leaves = 3
    lw = (b - a - 2 * f) / leaves
    rails = [sill + f, sill + f + (top - sill) * .36, top - f]
    rng = np.random.default_rng(int(abs(z) * 100) + int(ob == 'room'))
    for i in range(leaves):
        z0, z1 = a + f + i * lw, a + f + (i + 1) * lw
        bar(rails[0], rails[2], z0 + .004, z0 + .05), bar(rails[0], rails[2], z1 - .05, z1 - .004)
        for r0, r1 in zip(rails, rails[1:]):
            bar(r0, r0 + .05, z0 + .05, z1 - .05), bar(r1 - .04, r1, z0 + .05, z1 - .05)
            n = round((r1 - r0 - .10) / .088)
            for k in range(n):
                y = r0 + .05 + (k + .5) * (r1 - r0 - .09) / n
                tilt = .002 + rng.normal(0, .003)
                if rng.random() < .035: tilt = rng.choice((-.022, .038))     # a slat that has slipped
                d, h = .023, .005
                o = x_out - x_in > 0 and 1 or -1        # the outer edge is the lower one
                q = lambda dx, up, zz: (x + dx, y - dx * o / d * tilt + up, zz)
                p = [q(-d, -h, z0 + .05), q(d, -h, z0 + .05), q(d, h, z0 + .05), q(-d, h, z0 + .05)]
                r = [(px, py, z1 - .05) for px, py, _ in p]
                L = (z1 - z0) / SIZE['slats']
                for j in range(4):
                    m = (j + 1) % 4
                    quad(name, 'slats', [p[j], r[j], r[m], p[m]], [(j * .06 + y, 0), (j * .06 + y, L), (j * .06 + .05 + y, L), (j * .06 + .05 + y, 0)])


def panels(ob, w, h, t, rows, mat='wood', cols=2, x0=0.):
    """A panelled leaf in the plane z=0, from the hinge at x=0 to x=w."""
    st = .11
    zf = t / 2
    ys = [.0] + [r for r in rows] + [h]
    box(ob, mat, (x0, 0, -zf), (x0 + st, h, zf)), box(ob, mat, (x0 + w - st, 0, -zf), (x0 + w, h, zf))
    mids = [st + (w - 2 * st) * k / cols for k in range(cols + 1)]
    for y in ys: box(ob, mat, (x0 + st, max(0, y - .06), -zf), (x0 + w - st, min(h, y + .06 + (.08 if y == 0 else 0)), zf), grain=0)
    for m in mids[1:-1]: box(ob, mat, (x0 + m - .045, 0, -zf), (x0 + m + .045, h, zf))
    for i in range(cols):
        for y0, y1 in zip(ys, ys[1:]):
            a, b = x0 + mids[i] + (.045 if i else 0), x0 + mids[i + 1] - (.045 if i < cols - 1 else 0)
            c, d = y0 + (.14 if y0 == 0 else .06), y1 - .06
            box(ob, mat, (a, c, -.010), (b, d, .010), grain=1)
            box(ob, mat, (a + .045, c + .045, -.017), (b - .045, d - .045, .017), grain=1)


def handle(ob, x, y, t, flip=1):
    for s in (1, -1):
        z = s * t / 2
        box(ob, 'brass', (x - .022, y - .11, min(z, z + s * .006)), (x + .022, y + .09, max(z, z + s * .006)))
        tube(ob, 'brass', [(x, y, z), (x, y, z + s * .05)], .009)
        tube(ob, 'brass', [(x, y, z + s * .05), (x - .05 * flip, y + .004, z + s * .055), (x - .115 * flip, y - .004, z + s * .05)], [.010, .011, .008])


def casing(ob, axis, c0, c1, z, w, h, top, glass=True):
    """The wooden lining of a doorway through a wall between the planes c0 and c1, with a row of panes above the leaf."""
    a, b = z - w / 2, z + w / 2
    lo, hi = min(c0, c1) - .02, max(c0, c1) + .02
    def B(mat, u0, u1, y0, y1, d0, d1, **k):
        if axis == 'x': box(ob, mat, (d0, y0, u0), (d1, y1, u1), **k)
        else: box(ob, mat, (u0, y0, d0), (u1, y1, d1), **k)
    j = .05
    B('wood', a - j, a, 0, top, lo, hi), B('wood', b, b + j, 0, top, lo, hi), B('wood', a - j, b + j, top, top + j, lo, hi), B('wood', a, b, h, h + .07, lo, hi)
    for d0, d1 in ((lo - .012, lo + .012), (hi - .012, hi + .012)):
        B('wood', a - .15, a - .01, 0, top + .13, d0, d1), B('wood', b + .01, b + .15, 0, top + .13, d0, d1), B('wood', a - .01, b + .01, top + .01, top + .15, d0, d1)
    m = (lo + hi) / 2
    n = 4 if w < 1.3 else 6
    for k in range(1, n): u = a + (b - a) * k / n; B('wood', u - .012, u + .012, h + .07, top, m - .015, m + .015)
    B('wood', a, b, (h + .07 + top) / 2 - .012, (h + .07 + top) / 2 + .012, m - .015, m + .015)
    if glass: B('glass', a, b, h + .07, top, m - .002, m + .002)


def leaf(name, w, h, hinge, turn, cols=2, rows=(.95, 1.25), mat='wood', knob=True, flip=1):
    """A door leaf that the game swings. turn: how it hangs when shut, in radians about y."""
    panels(name, w, h, .045, rows, mat, cols)
    if knob: handle(name, w - .06, 1.05, .045, flip)
    origins[name] = dict(at=[hinge[0], 0.005, hinge[1]], turn=turn, w=w)


def globe(ob, x, z):
    tube(ob, 'iron', [(x, H, z), (x, H - .72, z)], .008)
    lathe(ob, 'iron', (x, H - .04, z), [(.055, 0), (.055, .04)])
    lathe(ob, 'iron', (x, H - .80, z), [(.075, 0), (.075, .02), (.035, .05), (.02, .10)])
    lathe(ob, 'globe', (x, H - 1.03, z), [(.001, 0), (.06, .012), (.11, .05), (.13, .11), (.12, .17), (.075, .23)], 24)


def hooks(ob, z, n=8):
    x = CX[1]
    box(ob, 'wood', (x - .025, 1.50, z - .11 * n / 2 - .06), (x, 1.62, z + .11 * n / 2 + .06))
    for i in range(n):
        q = z + (i - (n - 1) / 2) * .11
        tube(ob, 'iron', [(x - .025, 1.60, q), (x - .065, 1.61, q), (x - .085, 1.66, q)], .006, 6)
        tube(ob, 'iron', [(x - .025, 1.54, q), (x - .05, 1.515, q), (x - .078, 1.52, q), (x - .085, 1.55, q)], .006, 6)


# ==== the corridor
def corridor():
    ob = 'hall'
    west = [(z - WIN['w'] / 2, z + WIN['w'] / 2, WIN['sill'], WIN['top']) for z in WINDOWS]
    y = YARD_DOOR
    west.append((y['z'] - y['w'] / 2, y['z'] + y['w'] / 2, 0, y['top']))
    east = [(d['z'] - d['w'] / 2, d['z'] + d['w'] / 2, 0, d['top']) for d in (CLASS_DOOR, STORE_DOOR)]
    n = NORTH_DOOR
    wall(ob, 'x', CX[0], 1, CZ, west)
    wall(ob, 'x', CX[1], -1, CZ, east)
    wall(ob, 'z', CZ[0], 1, CX, [(-n['w'] / 2, n['w'] / 2, 0, n['top'])])
    wall(ob, 'z', CZ[1], -1, CX)
    floor(ob, CX, CZ)
    ceiling(ob, CX, CZ)
    g = lambda d: (d['z'] - d['w'] / 2 - .14, d['z'] + d['w'] / 2 + .14)
    skirting(ob, 'x', CX[0], 1, CZ, [g(y)])
    skirting(ob, 'x', CX[1], -1, CZ, [g(CLASS_DOOR), g(STORE_DOOR)] + [(z - .67, z + .67) for z in SHUT_DOORS])
    skirting(ob, 'z', CZ[0], 1, CX, [(-n['w'] / 2 - .14, n['w'] / 2 + .14)])
    skirting(ob, 'z', CZ[1], -1, CX, [(-.95, .95)])
    cornice(ob, 'x', CX[0], 1, CZ), cornice(ob, 'x', CX[1], -1, CZ)
    for z in WINDOWS: window(ob, CX[0], OUT, z, inside=1, **WIN)
    # the way out to the courtyard
    casing(ob, 'x', CX[0], OUT, y['z'], y['w'], y['h'], y['top'])
    leaf('yard_a', y['w'] / 2 - .003, y['h'], (CX[0] - .06, y['z'] - y['w'] / 2), -math.pi / 2, cols=1, knob=False)
    leaf('yard_b', y['w'] / 2 - .003, y['h'], (CX[0] - .06, y['z'] + y['w'] / 2), math.pi / 2, cols=1, flip=1)
    grid(ob, 'stone', (0, .004, 0), (1, 0, 0), (0, 0, -1), (OUT - .1, CX[0]), (-y['z'] - y['w'] / 2, -y['z'] + y['w'] / 2))
    # the doors on the other side
    casing(ob, 'x', CX[1], ROOM_X[0], CLASS_DOOR['z'], CLASS_DOOR['w'], CLASS_DOOR['h'], CLASS_DOOR['top'])
    leaf('class', CLASS_DOOR['w'] - .006, CLASS_DOOR['h'], (ROOM_X[0] - .06, CLASS_DOOR['z'] - CLASS_DOOR['w'] / 2), -math.pi / 2)
    casing(ob, 'x', CX[1], STORE['x'][0], STORE_DOOR['z'], STORE_DOOR['w'], STORE_DOOR['h'], STORE_DOOR['top'])
    leaf('store', STORE_DOOR['w'] - .006, STORE_DOOR['h'], (STORE['x'][0] - .06, STORE_DOOR['z'] - STORE_DOOR['w'] / 2), -math.pi / 2)
    for d in (CLASS_DOOR, STORE_DOOR):
        grid(ob, 'tiles', (0, 0, 0), (1, 0, 0), (0, 0, -1), (CX[1], ROOM_X[0]), (-d['z'] - d['w'] / 2, -d['z'] + d['w'] / 2))
    for z in SHUT_DOORS:
        x = CX[1]
        for q0, q1, y0, y1 in ((-.67, -.52, 0, 3.28), (.52, .67, 0, 3.28), (-.52, .52, 3.14, 3.28), (-.52, .52, 2.30, 2.38)):
            box(ob, 'wood', (x - .03, y0, z + q0), (x, y1, z + q1))
        box(ob, 'black', (x - .008, 2.38, z - .52), (x, 3.14, z + .52))
        for k in range(1, 4): box(ob, 'wood', (x - .022, 2.38, z - .52 + k * .26 - .012), (x, 3.14, z - .52 + k * .26 + .012))
        box(ob, 'wood', (x - .012, 0, z - .52), (x, 2.3, z + .52))
        for y0, y1 in ((.0, .16), (.89, 1.01), (1.19, 1.31), (2.18, 2.30)): box(ob, 'wood', (x - .024, y0, z - .52), (x - .012, y1, z + .52), grain=2)
        for q in (-.52, -.045, .42): box(ob, 'wood', (x - .024, 0, z + q), (x - .012, 2.3, z + q + .10))
        tube(ob, 'brass', [(x - .024, 1.05, z + .46), (x - .075, 1.05, z + .46), (x - .078, 1.046, z + .35)], .010)
    # both ends
    casing(ob, 'z', CZ[0], CZ[0] - .4, 0, n['w'], n['h'], n['top'])
    leaf('north_a', n['w'] / 2 - .003, n['h'], (-n['w'] / 2, CZ[0] - .06), 0, cols=1, knob=False)
    leaf('north_b', n['w'] / 2 - .003, n['h'], (n['w'] / 2, CZ[0] - .06), math.pi, cols=1, flip=1)
    for s in (-1, 1): box(ob, 'wood', (min(s * .95, s * .80), 0, -.05), (max(s * .95, s * .80), 3.3, 0))
    box(ob, 'wood', (-.8, 3.15, -.05), (.8, 3.3, 0)), box(ob, 'wood', (-.8, 2.5, -.04), (.8, 2.58, 0)), box(ob, 'black', (-.8, 2.58, -.01), (.8, 3.15, 0))
    for s in (-1, 1):
        box(ob, 'wood', (min(0, s * .8), 0, -.014), (max(0, s * .8), 2.5, 0))
        for y0, y1 in ((0, .16), (.89, 1.01), (1.19, 1.31), (2.38, 2.5)): box(ob, 'wood', (min(s * .01, s * .8), y0, -.03), (max(s * .01, s * .8), y1, -.014), grain=0)
        for q in (.01, .69): box(ob, 'wood', (min(s * q, s * (q + .10)), 0, -.03), (max(s * q, s * (q + .10)), 2.5, -.014))
    box(ob, 'iron', (-.62, 1.08, -.075), (.62, 1.15, -.05))         # barred
    # what is behind the far doors and in the other room: nothing that can be made out
    for x, z in (((-1.6, 1.6), (-34., -30.4)), (STORE['x'], STORE['z'])):
        o2 = 'dark'
        st = 1.2
        holes = [(-n['w'] / 2, n['w'] / 2, 0, n['top'])] if z[0] < -30 else []
        wall(o2, 'z', z[1], -1, x, holes, step=st), wall(o2, 'z', z[0], 1, x, step=st), wall(o2, 'x', x[1], -1, z, step=st)
        d = STORE_DOOR
        wall(o2, 'x', x[0], 1, z, [] if z[0] < -30 else [(d['z'] - d['w'] / 2, d['z'] + d['w'] / 2, 0, d['top'])], step=st)
        grid(o2, 'tiles', (0, 0, 0), (1, 0, 0), (0, 0, -1), x, (-z[1], -z[0]), step=st), grid(o2, 'ceiling', (0, H, 0), (1, 0, 0), (0, 0, 1), x, z, step=st)
    grid('dark', 'tiles', (0, 0, 0), (1, 0, 0), (0, 0, -1), (-n['w'] / 2, n['w'] / 2), (30, 30.4), step=1.2)
    for z in (-1.8, -7.2, -12.6, -18.0, -23.4, -28.0): globe(ob, 0, z)
    for z in (-6.7, -13.1, -17.6, -18.7, -22.8, -27.2): hooks(ob, z)
    # a pupil's cloth bag, forgotten on its hook
    x, z = CX[1] - .10, -17.6 + .055
    tube(ob, 'cloth', [(x + .02, 1.54, z), (x, 1.42, z + .01), (x, 1.24, z)], .006, 6)
    lathe(ob, 'cloth', (x, .86, z), [(.02, 0), (.075, .02), (.10, .09), (.098, .17), (.07, .27), (.03, .34), (.034, .36), (.05, .40)], 16)


# ==== the classroom
def desk(i, x, z):
    """A pupil's desk and its bench, looking north. The lid is its own part."""
    ob = 'room'
    r = np.random.default_rng(i + 50)
    x += r.normal(0, .02); z += r.normal(0, .025)
    w, d, y0, y1 = .66, .46, .70, .60                   # the top slopes down to the pupil, who sits to the south
    for sx in (-1, 1):
        a, b = sorted((x + sx * w / 2, x + sx * (w / 2 - .035)))
        box(ob, 'desk', (a, 0, z - d / 2 + .02), (b, y1, z - d / 2 + .07)), box(ob, 'desk', (a, 0, z + d / 2 - .07), (b, y1, z + d / 2 - .02))
        box(ob, 'desk', (a, .06, z - d / 2 + .07), (b, .11, z + d / 2 + .42)), box(ob, 'desk', (a, y1 - .16, z - d / 2), (b, y1, z + d / 2))
        box(ob, 'desk', (a, .11, z + d / 2 + .16), (b, .42, z + d / 2 + .21)), box(ob, 'desk', (a, .42, z + d / 2 + .38), (b, .80, z + d / 2 + .415))
        # the wedge that carries the slope
        q = [(z + d / 2, y1), (z - d / 2, y1), (z - d / 2, y0 - .02)]
        for xx, order in ((a, (0, 1, 2)), (b, (0, 2, 1))):
            t = [(xx, q[k][1], q[k][0]) for k in order]
            quad(ob, 'desk', [t[0], t[1], t[2], t[0]], [(p[2], p[1]) for p in (t[0], t[1], t[2], t[0])])
    a, b = x - w / 2 + .035, x + w / 2 - .035
    box(ob, 'desk', (a, y1 - .16, z - d / 2), (b, y0 - .02, z - d / 2 + .018)), box(ob, 'desk', (a, y1 - .16, z + d / 2 - .018), (b, y1, z + d / 2))
    box(ob, 'desk', (a, y1 - .16, z - d / 2 + .018), (b, y1 - .145, z + d / 2 - .018), step=.15)
    box(ob, 'desk', (x - w / 2 - .01, y0 - .02, z - d / 2 - .015), (x + w / 2 + .01, y0, z - d / 2 + .075), grain=0)    # the strip with the inkwell
    lathe(ob, 'black', (x + .22, y0 - .001, z - d / 2 + .03), [(.024, 0), (.024, .003), (.018, .004), (.001, .002)], 14)
    box(ob, 'desk', (x - w / 2, .42, z + d / 2 + .12), (x + w / 2, .445, z + d / 2 + .40), step=.2)
    box(ob, 'desk', (x - w / 2, .62, z + d / 2 + .385), (x + w / 2, .80, z + d / 2 + .405), step=.2)
    n = f'lid_{i}'
    L = math.hypot(d - .075, y0 - y1)
    box(n, 'desk', (-w / 2 - .01, 0, 0), (w / 2 + .01, .018, L + .02), grain=0)
    origins[n] = dict(at=[x, y0 - .018, z - d / 2 + .075], turn=0, slope=math.atan2(y0 - y1, d - .075), w=w)
    solids.append([x - w / 2 - .01, x + w / 2 + .01, z - d / 2, z + d / 2 + .41])
    marks.setdefault('desks', []).append([round(x, 3), round(z, 3)])


def classroom():
    ob = 'room'
    x, z = ROOM_X, ROOM_Z
    d = CLASS_DOOR
    T = .4
    wall(ob, 'x', x[0], 1, z, [(d['z'] - d['w'] / 2, d['z'] + d['w'] / 2, 0, d['top'])])
    wall(ob, 'x', x[1], -1, z, [(q - .65, q + .65, .9, 3.5) for q in ROOM_WIN])
    wall(ob, 'z', z[0], 1, x), wall(ob, 'z', z[1], -1, x)
    floor(ob, x, z), ceiling(ob, x, z)
    skirting(ob, 'x', x[0], 1, z, [(d['z'] - d['w'] / 2 - .14, d['z'] + d['w'] / 2 + .14)]), skirting(ob, 'x', x[1], -1, z)
    skirting(ob, 'z', z[0], 1, x), skirting(ob, 'z', z[1], -1, x)
    for c, f in ((x[0], 1), (x[1], -1)): cornice(ob, 'x', c, f, z)
    for c, f in ((z[0], 1), (z[1], -1)): cornice(ob, 'z', c, f, x)
    for q in ROOM_WIN: window(ob, x[1], x[1] + T, q, 1.3, .9, 3.5, inside=-1)
    for q in ((3.6, -18.), (6.6, -18.)): globe(ob, *q)
    k = 0
    for row in range(3):
        for col in range(4):
            desk(k, 3.15 + col * 1.22, -18.75 + row * 1.12)
            k += 1
    # the platform, the teacher's desk and the board
    bx = 4.9
    box(ob, 'desk', (2.9, 0, z[0]), (7.3, .16, z[0] + 1.9), skip='yz', step=.24, grain=0)
    marks['platform'] = [2.9, 7.3, z[0], z[0] + 1.9, .16]
    ty, tz = .16, z[0] + 1.22
    tx = 6.0
    box(ob, 'desk', (tx - .72, ty + .74, tz - .38), (tx + .72, ty + .78, tz + .38), step=.2, grain=0)
    for s in (-1, 1):
        a, b = sorted((tx + s * .68, tx + s * .30))
        box(ob, 'desk', (a, ty + .04, tz - .34), (b, ty + .74, tz + .34), step=.3)
        for q in range(3):
            box(ob, 'desk', (a + .02, ty + .10 + q * .21, tz - .352), (b - .02, ty + .29 + q * .21, tz - .34), grain=0)
            tube(ob, 'brass', [((a + b) / 2 - .035, ty + .20 + q * .21, tz - .352), ((a + b) / 2 - .03, ty + .19 + q * .21, tz - .37), ((a + b) / 2 + .03, ty + .19 + q * .21, tz - .37), ((a + b) / 2 + .035, ty + .20 + q * .21, tz - .352)], .005, 6)
    box(ob, 'desk', (tx - .30, ty + .18, tz + .30), (tx + .30, ty + .74, tz + .32), step=.3)
    solids.append([tx - .72, tx + .72, tz - .38, tz + .38])
    marks['plan'] = [tx - .18, ty + .786, tz + .10]
    y0, y1 = 1.12, 2.62
    marks['board'] = [bx, (y0 + y1) / 2, z[0] + .032, 3.6, y1 - y0]
    box(ob, 'black', (bx - 1.8, y0, z[0]), (bx + 1.8, y1, z[0] + .03))
    for a, b, c, e in ((bx - 1.88, bx - 1.8, y0 - .08, y1 + .08), (bx + 1.8, bx + 1.88, y0 - .08, y1 + .08), (bx - 1.8, bx + 1.8, y1, y1 + .08), (bx - 1.8, bx + 1.8, y0 - .08, y0)):
        box(ob, 'wood', (a, c, z[0]), (b, e, z[0] + .05))
    box(ob, 'wood', (bx - 1.7, y0 - .10, z[0] + .05), (bx + 1.7, y0 - .08, z[0] + .13))
    box(ob, 'cloth', (bx + .9, y0 - .08, z[0] + .06), (bx + 1.05, y0 - .04, z[0] + .11))
    # a bookcase with nothing left on its shelves but a few books
    a, b, zz = 2.0, 2.0, 0
    bz0, bz1 = -20.6, -19.3
    box(ob, 'wood', (x[0], 0, bz0), (x[0] + .36, .09, bz1)), box(ob, 'wood', (x[0], 2.2, bz0 - .04), (x[0] + .40, 2.28, bz1 + .04), grain=2)
    for q in (bz0, bz1 - .03): box(ob, 'wood', (x[0], .09, q), (x[0] + .36, 2.2, q + .03))
    box(ob, 'wood', (x[0], .09, bz0 + .03), (x[0] + .012, 2.2, bz1 - .03))
    for h in (.09, .52, .95, 1.38, 1.81): box(ob, 'wood', (x[0] + .012, h, bz0 + .03), (x[0] + .34, h + .025, bz1 - .03), grain=2, step=.3)
    r = np.random.default_rng(5)
    for h in (.115, .975, 1.405):
        q = bz0 + .06 + r.uniform(0, .3)
        while q < bz1 - .5 + r.uniform(-.3, .3):
            t, hh = r.uniform(.02, .045), r.uniform(.20, .29)
            box(ob, ('cloth', 'desk', 'paint', 'wood')[r.integers(4)], (x[0] + .10, h, q), (x[0] + .30, h + hh, q + t))
            q += t + .002
    solids.append([x[0], x[0] + .40, bz0 - .04, bz1 + .04])


def wardrobe():
    """Where the player hides. Its doors have slats at the height of the eyes."""
    ob = 'room'
    X, Z = WARDROBE['x'], WARDROBE['z']
    x0, x1 = ROOM_X[1] - .66, ROOM_X[1] - .012
    w = 1.30
    a, b = Z - w / 2, Z + w / 2
    top = 2.25
    box(ob, 'wood', (x0, 0, a), (x1, .10, b), grain=2), box(ob, 'wood', (x0 - .04, top, a - .05), (x1, top + .07, b + .05), grain=2)
    box(ob, 'wood', (x0 - .02, top - .06, a - .02), (x0 + .02, top, b + .02), grain=2)
    box(ob, 'wood', (x0, .10, a), (x1, top, a + .03), step=.4), box(ob, 'wood', (x0, .10, b - .03), (x1, top, b), step=.4), box(ob, 'wood', (x1 - .015, .10, a + .03), (x1, top, b - .03), step=.4)
    box(ob, 'wood', (x0 + .02, 1.98, a + .03), (x1 - .015, 2.0, b - .03), grain=2)
    tube(ob, 'iron', [((x0 + x1) / 2 + .1, 1.90, a + .03), ((x0 + x1) / 2 + .1, 1.90, b - .03)], .012)
    lw, lh = (w - .06) / 2, top - .06 - .10
    for name, hz, turn in (('ward_a', a + .03, -math.pi / 2), ('ward_b', b - .03, math.pi / 2)):
        t = .028
        s0, s1 = 1.06, 1.78          # the slats
        W = lw - .003
        for u0, u1 in ((0, .07), (W - .07, W)): box(name, 'wood', (u0, 0, -t / 2), (u1, lh, t / 2))
        for y0, y1 in ((0, .10), (s0 - .08, s0), (s1, s1 + .08), (lh - .07, lh)): box(name, 'wood', (.07, y0, -t / 2), (W - .07, y1, t / 2), grain=0)
        box(name, 'wood', (.07, .10, -.007), (W - .07, s0 - .08, .007), grain=1), box(name, 'wood', (.07, s1 + .08, -.007), (W - .07, lh - .07, .007), grain=1)
        n = 17
        for k in range(n):
            y = s0 + (k + .5) * (s1 - s0) / n
            # level, so that whoever is inside sees out between them
            box(name, 'wood', (.065, y - .0085, -.010), (W - .065, y + .0085, .010), grain=0)
        for sg in (-1, 1): tube(name, 'brass', [(W - .035, .93, sg * t / 2), (W - .035, .93, sg * (t / 2 + .022)), (W - .035, .93, sg * (t / 2 + .036))], [.006, .012, .009], 10)
        origins[name] = dict(at=[x0 + .012, .10, hz], turn=turn, w=W)
    solids.append([x0, x1, a, b])
    marks['hide'] = dict(eye=[x0 + .30, 1.555, Z - .29], out=[x0 - .55, Z], look=math.pi / 2)


# ==== the courtyard
def arcade(ob, axis, c, facing, span, n, depth):
    """A row of arches in the plane x=c or z=c, with a gallery behind it."""
    L = (span[1] - span[0]) / n
    half, spring, wide = .52, 2.35, L / 2 - .52
    top = 4.7
    t = .5
    def pt(u, y, k):
        return (c + k * -facing, y, u) if axis == 'x' else (u, y, c + k * -facing)
    def face(us, k, front):
        """the wall with its arches, in vertical strips"""
        for i in range(n):
            m = span[0] + (i + .5) * L
            xs = [span[0] + i * L] + [m + wide * math.cos(math.pi * (1 - q / 14)) for q in range(15)] + [span[0] + (i + 1) * L]
            for q in range(len(xs) - 1):
                u0, u1 = xs[q], xs[q + 1]
                if q in (0, len(xs) - 2): lows = (0, 0)
                else: lows = tuple(spring + math.sqrt(max(0, wide ** 2 - (u - m) ** 2)) for u in (u0, u1))
                bands = [(max(0, 0), DADO, 'green'), (DADO, 3.6, 'cream'), (3.6, top, 'cream')] if lows == (0, 0) else [(None, top, 'cream')]
                for y0, y1, mat in bands:
                    l0, l1 = (y0, y0) if y0 is not None else lows
                    p = [pt(u0, l0, k), pt(u1, l1, k), pt(u1, y1, k), pt(u0, y1, k)]
                    flip = (facing > 0) == (axis == 'x')
                    if not front: flip = not flip
                    uv = [(u0 / 2.4, l0 / 2.4), (u1 / 2.4, l1 / 2.4), (u1 / 2.4, y1 / 2.4), (u0 / 2.4, y1 / 2.4)]
                    quad(ob, mat, p[::-1] if flip else p, uv[::-1] if flip else uv)
    face(None, 0, True), face(None, t, False)
    for i in range(n):          # the inside of each arch
        m = span[0] + (i + .5) * L
        prof = [(m - wide, 0), (m - wide, DADO), (m - wide, spring)] + [(m + wide * math.cos(math.pi * (1 - q / 14)), spring + wide * math.sin(math.pi * q / 14)) for q in range(1, 14)] + [(m + wide, spring), (m + wide, DADO), (m + wide, 0)]
        run = 0
        for (u0, y0), (u1, y1) in zip(prof, prof[1:]):
            d = math.hypot(u1 - u0, y1 - y0)
            p = [pt(u0, y0, 0), pt(u1, y1, 0), pt(u1, y1, t), pt(u0, y0, t)]
            uv = [(0, run / 2.4), (0, (run + d) / 2.4), (t / 2.4, (run + d) / 2.4), (t / 2.4, run / 2.4)]
            flip = (facing > 0) != (axis == 'x')
            quad(ob, 'green' if max(y0, y1) <= DADO + .01 else 'cream', p[::-1] if flip else p, uv[::-1] if flip else uv)
            run += d
    for i in range(n + 1):      # the piers, with a stone where the arch springs and one at the foot
        u = span[0] + i * L
        for y0, y1, g in ((spring - .10, spring + .02, .05), (0, .38, .045)):
            lo, hi = pt(u - half - g, y0, -g), pt(u + half + g, y1, t + g)
            a, b = tuple(map(min, zip(lo, hi))), tuple(map(max, zip(lo, hi)))
            box(ob, 'stone', a, b, step=.5)
        lo, hi = pt(u - half, 0, 0), pt(u + half, 0, t)
        solids.append([min(lo[0], hi[0]), max(lo[0], hi[0]), min(lo[2], hi[2]), max(lo[2], hi[2])])


def courtyard():
    ob = 'yard'
    (x0, x1), (z0, z1), D = YARD_X, YARD_Z, 3.
    top = 4.7
    # the ground, and the galleries around it
    grid(ob, 'yard', (0, 0, 0), (1, 0, 0), (0, 0, -1), (x0 - D, x1), (-z1 - D, -z0 + D), step=.5)
    # the wall of the corridor, seen from outside
    holes = [(z - WIN['w'] / 2, z + WIN['w'] / 2, WIN['sill'], WIN['top']) for z in WINDOWS] + [(YARD_DOOR['z'] - YARD_DOOR['w'] / 2, YARD_DOOR['z'] + YARD_DOOR['w'] / 2, 0, YARD_DOOR['top'])]
    wall(ob, 'x', x1, -1, (-31., 3.), holes, top=top, step=.6)
    for z in WINDOWS: box(ob, 'stone', (x1 - .06, WIN['sill'] - .09, z - .8), (x1 + .02, WIN['sill'], z + .8), grain=2)
    arcade(ob, 'x', x0, 1, (z0, z1), 7, D)
    arcade(ob, 'z', z0, 1, (x0, x1), 6, D)
    arcade(ob, 'z', z1, -1, (x0, x1), 6, D)
    wall(ob, 'x', x0 - D, 1, (z0 - D, z1 + D), top=3.9, step=1.), wall(ob, 'z', z0 - D, 1, (x0 - D, x1), top=3.9, step=1.), wall(ob, 'z', z1 + D, -1, (x0 - D, x1), top=3.9, step=1.)
    for x, z in (((x0 - D, x0 - .5), (z0 - D, z1 + D)), ((x0 - .5, x1), (z0 - D, z0 - .5)), ((x0 - .5, x1), (z1 + .5, z1 + D))):
        grid(ob, 'ceiling', (0, 3.9, 0), (1, 0, 0), (0, 0, 1), x, z, step=1.)
    # the roofs: rows of half-round tiles running down to the gutter
    def roof(axis, c, facing, span, run=3.6, rise=1.35):
        n = round((span[1] - span[0]) / .24)
        w = (span[1] - span[0]) / n
        seg = 6
        for i in range(n):
            for q in range(seg):
                a0, a1 = i + q / seg, i + (q + 1) / seg
                h = lambda a: .06 * abs(math.sin(math.pi * a))
                u0, u1 = span[0] + a0 * w, span[0] + a1 * w
                pts = []
                for u, a in ((u0, a0), (u1, a1)):
                    pts.append([(u, top + .10 + h(a), -.42), (u, top + .10 + rise + h(a), run)])
                f = lambda p: (c - facing * p[2], p[1], p[0]) if axis == 'x' else (p[0], p[1], c - facing * p[2])
                p = [f(pts[0][0]), f(pts[1][0]), f(pts[1][1]), f(pts[0][1])]
                uv = [(a0 / 6, 0), (a1 / 6, 0), (a1 / 6, 2.4), (a0 / 6, 2.4)]
                flip = (facing > 0) == (axis == 'x')
                quad(ob, 'roof', p[::-1] if flip else p, uv[::-1] if flip else uv)
        # eaves and gutter
        lo, hi = (c, c + facing * .42)
        a, b = sorted((lo, hi))
        if axis == 'x': box(ob, 'wood', (a, top, span[0]), (b, top + .08, span[1]), step=3)
        else: box(ob, 'wood', (span[0], top, a), (span[1], top + .08, b), step=3)
        g = c + facing * .46
        ends = [(g, top + .05, span[0]), (g, top + .05, span[1])] if axis == 'x' else [(span[0], top + .05, g), (span[1], top + .05, g)]
        tube(ob, 'iron', ends, .055, 8)
    roof('x', x1, -1, (-32, 4), run=5.2, rise=1.9), roof('x', x0, 1, (z0 - 3.4, z1 + 3.4)), roof('z', z0, 1, (x0 - .4, x1 + .4)), roof('z', z1, -1, (x0 - .4, x1 + .4))
    for x, z in ((x1 - .09, -10.55), (x1 - .09, -24.9), (x0 + .09, -10.0), (x0 + .09, -16.0)): tube(ob, 'iron', [(x, top, z), (x, .15, z)], .045)
    # the pillar: home
    px, pz = PILLAR
    for r, y0, y1 in ((.95, 0, .20), (.80, .20, .38), (.66, .38, .46)): box(ob, 'stone', (px - r, y0, pz - r), (px + r, y1, pz + r), step=.2)
    box(ob, 'stone', (px - .55, .46, pz - .55), (px + .55, 3.55, pz + .55), skip='yY', step=.14, grain=1)
    for r, y0, y1 in ((.60, 3.55, 3.63), (.72, 3.63, 3.80), (.64, 3.80, 3.88)): box(ob, 'stone', (px - r, y0, pz - r), (px + r, y1, pz + r), step=.2)
    solids.append([px - .80, px + .80, pz - .80, pz + .80])
    marks['pillar'] = [px, pz]
    # its bulb, on a wire strung across the yard
    bx, by = px + .92, 3.12
    sag = lambda t: 4.62 - .62 * (1 - (2 * t - 1) ** 2)
    tube(ob, 'iron', [(bx, sag(k / 24), z0 + (z1 - z0) * k / 24) for k in range(25)], .007, 5)
    t = (pz - z0) / (z1 - z0)
    tube(ob, 'iron', [(bx, sag(t), pz), (bx, by + .16, pz)], .006, 6)
    lathe(ob, 'black', (bx, by + .06, pz), [(.022, 0), (.026, .02), (.024, .09), (.008, .11)], 14)
    lathe('bulb', 'bulb', (0, 0, 0), [(.001, -.075), (.022, -.068), (.034, -.042), (.036, -.02), (.028, .015), (.018, .05), (.018, .065)], 18)
    origins['bulb'] = dict(at=[bx, by, pz], turn=0)
    marks['bulb'] = [bx, by, pz]
    # dead leaves, gathered by the wind along the foot of things
    r = np.random.default_rng(12)
    for i in range(520):
        if i < 90: a = r.uniform(0, 2 * math.pi); q = r.uniform(1.05, 2.4); x, z = px + q * math.cos(a) * 1.1, pz + q * math.sin(a)
        elif i < 260: x, z = (x1 - abs(r.normal(0, .5)) - .06, r.uniform(z0, z1))
        elif i < 340: x, z = (r.uniform(x0, x1), z0 + abs(r.normal(0, .6)) + .1)
        else: x, z = r.uniform(x0 + .5, x1), r.uniform(z0 + .3, z1 - .3)
        if abs(x - px) < 1 and abs(z - pz) < 1: continue
        s, a = r.uniform(.045, .085), r.uniform(0, 2 * math.pi)
        lift = r.uniform(.006, .03)
        c, d = math.cos(a) * s, math.sin(a) * s
        p = [(x - c, .005, z - d), (x + d * .6, lift, z - c * .6), (x + c, .005 + lift * r.uniform(0, 1), z + d), (x - d * .6, lift * .8, z + c * .6)]
        quad(ob, 'leaf', p[::-1], [(0, 0), (1, 0), (1, 1), (0, 1)])
    marks['yard'] = [x0 - D + .3, x1, z0 - D + .3, z1 + D - .3]


def key():
    """The key of the courtyard door, on a loop of string."""
    n = 'key'
    tube(n, 'iron', [(0, .006, -.02), (0, .006, .055)], .0042, 8)
    ring = [(.017 * math.cos(t), .006, -.036 + .017 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 17)]
    tube(n, 'iron', ring, .0035, 6)
    box(n, 'iron', (0, .004, .036), (.018, .008, .044)), box(n, 'iron', (0, .004, .048), (.014, .008, .054))
    tube(n, 'cloth', [(0, .004, -.05), (.02, .003, -.075), (.05, .003, -.07), (.062, .003, -.05)], .0014, 5)
    box(n, 'paper', (.045, .002, -.052), (.085, .0035, -.002))
    origins[n] = dict(at=[0, 0, 0], turn=0)


def masonry():
    """The inside of the walls: never seen, but without it the moon finds its way in along every edge."""
    ob = 'mass'
    B = lambda x0, x1, z0, z1, y0, y1: box(ob, 'black', (x0, y0, z0), (x1, y1, z1))
    def pierced(x0, x1, z0, z1, holes, top):
        """holes: (from, to, bottom, top)"""
        z = z0
        for a, b, lo, hi in sorted(holes):
            B(x0, x1, z, a - .01, -.3, top)
            if lo > 0: B(x0, x1, a - .01, b + .01, -.3, lo - .055)
            B(x0, x1, a - .01, b + .01, hi + .06, top)
            z = b + .01
        B(x0, x1, z, z1, -.3, top)
    y, c, s = YARD_DOOR, CLASS_DOOR, STORE_DOOR
    hole = lambda d: (d['z'] - d['w'] / 2 - .06, d['z'] + d['w'] / 2 + .06, 0, d['top'])
    win = lambda zs, w: [(z - w / 2, z + w / 2, WIN['sill'], WIN['top']) for z in zs]
    pierced(OUT + .012, CX[0] - .012, -34.4, 3., win(WINDOWS, WIN['w']) + [hole(y)], 4.7)
    pierced(CX[1] + .012, ROOM_X[0] - .012, -34.4, .5, [hole(c), hole(s)], 4.7)
    pierced(ROOM_X[1] + .012, ROOM_X[1] + .40, -22.6, -13., win(ROOM_WIN, 1.3), 4.7)
    B(ROOM_X[0], 8.8, -22.6, -22.012, -.3, 4.7), B(ROOM_X[0], 8.8, -13.588, -13., -.3, 4.7)
    B(-2.04, 1.9, .012, .5, -.3, 4.7), B(-2.04, 1.9, -34.6, -34.012, -.3, 4.7)
    B(-1.6, -.86, -30.39, -30.012, -.3, 4.7), B(.86, 1.6, -30.39, -30.012, -.3, 4.7), B(-.86, .86, -30.39, -30.012, 3.42, 4.7)
    B(STORE['x'][1] + .012, 6.6, -8, -2, -.3, 4.7), B(1.9, 6.6, -8, -7.412, -.3, 4.7), B(1.9, 6.6, -2.388, -2, -.3, 4.7)
    (ax, bx), (az, bz), g = YARD_X, YARD_Z, 3.012             # behind the galleries, and under the whole courtyard
    B(ax - g - .5, ax - g, az - g - .5, bz + g + .5, -.4, 4.2), B(ax - g, bx - .4, az - g - .5, az - g, -.4, 4.2), B(ax - g, bx - .4, bz + g, bz + g + .5, -.4, 4.2)
    B(ax - g - .5, bx, az - g - .5, bz + g + .5, -.5, -.02)
    B(-2.04, 8.8, -34.6, .5, H + .012, 4.72), B(-2.04, 8.8, -34.6, .5, -.4, -.02)


corridor(), classroom(), wardrobe(), courtyard(), key(), masonry()

# ---- the walls, as things to bump into. Doors are added by the game, which knows whether they are shut
t = .3
def cut(axis, c0, c1, span, gaps):
    e = [span[0]] + [q for g in sorted(gaps) for q in g] + [span[1]]
    for a, b in zip(e[::2], e[1::2]): solids.append([c0, c1, a, b] if axis == 'x' else [a, b, c0, c1])
door = lambda d: (d['z'] - d['w'] / 2, d['z'] + d['w'] / 2)
cut('x', OUT, CX[0], (-31, 3), [door(YARD_DOOR)])
cut('x', CX[1], ROOM_X[0], (-34, 1), [door(CLASS_DOOR), door(STORE_DOOR)])
cut('z', CZ[0] - .4, CZ[0], (-2, 2), [(-NORTH_DOOR['w'] / 2, NORTH_DOOR['w'] / 2)])
cut('z', CZ[1], CZ[1] + t, (-2, 2), [])
cut('x', ROOM_X[1], ROOM_X[1] + t, (-22.5, -13), []), cut('z', ROOM_Z[0] - t, ROOM_Z[0], (1.7, 8.7), []), cut('z', ROOM_Z[1], ROOM_Z[1] + t, (1.7, 8.7), [])
cut('x', STORE['x'][1], STORE['x'][1] + t, (-8, -2), []), cut('z', STORE['z'][0] - t, STORE['z'][0], (1.7, 6.5), []), cut('z', STORE['z'][1], STORE['z'][1] + t, (1.7, 6.5), [])
y = marks['yard']
cut('x', y[0] - t, y[0], (y[2] - 1, y[3] + 1), []), cut('z', y[2] - t, y[2], (y[0] - 1, OUT), []), cut('z', y[3], y[3] + t, (y[0] - 1, OUT), [])

# ==== into Blender
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
mats = {}
ALBEDO = dict(cream=(.42, .38, .28), green=(.075, .16, .11), ceiling=(.34, .31, .24), tiles=(.16, .165, .14), border=(.15, .16, .13), wood=(.05, .035, .025), desk=(.13, .075, .045),
              stone=(.36, .35, .31), paint=(.03, .045, .04), slats=(.03, .045, .04), roof=(.12, .08, .06), yard=(.10, .10, .088), globe=(.6, .6, .55), leaf=(.12, .08, .045), paper=(.6, .56, .45))
for (ob, m) in quads:
    if m in mats: continue
    mt = mats[m] = bpy.data.materials.new(m)
    mt.use_nodes = True
    b = mt.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*ALBEDO.get(m, (.04, .04, .04)), 1)
    b.inputs['Roughness'].default_value = 1
    b.inputs['Specular IOR Level'].default_value = 0
    if m == 'glass':
        mt.node_tree.nodes.remove(b)
        tr = mt.node_tree.nodes.new('ShaderNodeBsdfTransparent')
        tr.inputs[0].default_value = (.5, .55, .55, 1)
        mt.node_tree.links.new(tr.outputs[0], mt.node_tree.nodes['Material Output'].inputs[0])

objs = {}
for ob in dict.fromkeys(k[0] for k in quads):
    verts, faces, uvs, mi, names = [], [], [], [], []
    for (o, m), L in quads.items():
        if o != ob: continue
        names.append(m)
        for pts, uv in L:
            tri = pts[0] == pts[3]
            n = 3 if tri else 4
            faces.append(tuple(range(len(verts), len(verts) + n)))
            verts += [P(p) for p in pts[:n]]
            uvs += uv[:n]
            mi.append(len(names) - 1)
    me = bpy.data.meshes.new(ob)
    me.from_pydata(verts, [], faces)
    for m in names: me.materials.append(mats[m])
    me.polygons.foreach_set('material_index', mi)
    me.uv_layers.new(name='uv').data.foreach_set('uv', np.array(uvs, np.float32).ravel())
    o = objs[ob] = bpy.data.objects.new(ob, me)
    sc.collection.objects.link(o)
    if ob in origins:
        q = origins[ob]
        o.location = P(q['at'])
        o.rotation_euler = (0, 0, q['turn'])
        if 'slope' in q: o.rotation_euler = (-q['slope'], 0, 0)
    # one vertex where faces of the same material meet flat, so that the baked light is smooth across them
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=.0004)
    bm.to_mesh(me)
    bm.free()
print('@@ built', sum(len(o.data.polygons) for o in objs.values()), 'faces', round(time.time() - T0, 1), 's')

# ---- light: the moon and the night sky, then only what has bounced or comes from the sky is kept
STATIC = ['hall', 'room', 'yard', 'dark', 'slats_hall', 'slats_room']
sc.render.engine = 'CYCLES'
sc.cycles.samples = 48 if DRAFT else 1024
sc.cycles.max_bounces = 8
sc.cycles.diffuse_bounces = 8
sc.cycles.transparent_max_bounces = 16
sc.cycles.use_denoising = False
try:
    pr = bpy.context.preferences.addons['cycles'].preferences
    pr.compute_device_type = 'OPTIX'
    pr.get_devices()
    for d in pr.devices: d.use = d.type == 'OPTIX'
    sc.cycles.device = 'GPU'
except Exception as e: print('@@ on the processor:', e)
from mathutils import Vector
def lamp(name, kind, energy, colour, at, to=None, **kw):
    l = bpy.data.lights.new(name, kind)
    l.energy, l.color = energy, colour
    for k, v in kw.items(): setattr(l, k, v)
    o = bpy.data.objects.new(name, l)
    sc.collection.objects.link(o)
    o.location = P(at)
    if to is not None: o.rotation_euler = (Vector(P(to)) - Vector(P(at))).to_track_quat('-Z', 'Y').to_euler()
    return o
BLUE = (.50, .72, 1.)
moon = lamp('moon', 'SUN', math.pi, BLUE, tuple(MOON * 40), (0, 0, 0), angle=.01)
# the classroom looks the other way, and has a moon of its own
C2 = (17.5, 8.2, -13.2)
moon2 = lamp('moon2', 'SUN', math.pi * .8, BLUE, C2, (5.2, 0, -17.6), angle=.01)
marks['moon'] = [round(float(v), 4) for v in MOON]
marks['moon2'] = dict(at=C2, to=[5.2, 0, -17.6])
bulb = lamp('bulb_l', 'POINT', 60, (1., .62, .28), marks['bulb'], shadow_soft_size=.03)
world = bpy.data.worlds.new('w')
sc.world = world
world.use_nodes = True
bg = world.node_tree.nodes['Background']
bg.inputs[0].default_value = (.20, .34, .62, 1)
for n, o in objs.items():       # moving parts block light, but the doors that will be open must not darken what they uncover
    if n in ('bulb', 'key'): o.hide_render = True


def bake(which, direct, indirect, lights, sky):
    for l in (moon, moon2, bulb): l.hide_render = l not in lights
    bg.inputs[1].default_value = sky
    out = {}
    for n in which:
        o = objs[n]
        for a in list(o.data.color_attributes): o.data.color_attributes.remove(a)
        o.data.color_attributes.active_color = o.data.color_attributes.new('bake', 'FLOAT_COLOR', 'CORNER')
        for q in bpy.data.objects: q.select_set(q == o)
        bpy.context.view_layer.objects.active = o
        f = set()
        if direct: f.add('DIRECT')
        if indirect: f.add('INDIRECT')
        bpy.ops.object.bake(type='DIFFUSE', pass_filter=f, target='VERTEX_COLORS')
        c = np.zeros(len(o.data.loops) * 4, np.float32)
        o.data.color_attributes['bake'].data.foreach_get('color', c)
        out[n] = c.reshape(-1, 4)[:, :3].copy()
    return out


total = {}
for which, args in ((['hall', 'slats_hall', 'yard'], (0, 1, [moon], 0)), (['room', 'slats_room', 'hall'], (0, 1, [moon2], 0)), (STATIC, (1, 1, [], .085)), (['yard', 'hall', 'slats_hall'], (0, 1, [bulb], 0))):
    for n, c in bake(which, *args).items(): total[n] = total.get(n, 0) + c
    print('@@ baked', which, round(time.time() - T0, 1), 's')

# the second moon belongs to the classroom only; and light is averaged over the corners that share a point and a direction
for n, c in total.items():
    me = objs[n].data
    vi = np.zeros(len(me.loops), np.int64)
    me.loops.foreach_get('vertex_index', vi)
    co = np.zeros(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    pn = np.zeros(len(me.polygons) * 3, np.float32)
    me.polygons.foreach_get('normal', pn)
    tot = np.zeros(len(me.polygons), np.int64)
    me.polygons.foreach_get('loop_total', tot)
    ln = np.repeat(pn.reshape(-1, 3), tot, axis=0)
    k = np.c_[np.round(co.reshape(-1, 3)[vi] * 500), np.round(ln * 3)].astype(np.int64)
    _, inv = np.unique(k, axis=0, return_inverse=True)
    inv = inv.ravel()
    cnt = np.bincount(inv)
    c = np.dstack([np.bincount(inv, c[:, i]) / cnt for i in range(3)])[0]
    # one pass of smoothing along the faces, against the grain of the sampling
    for _ in range(3 if DRAFT else 1):
        pi = np.repeat(np.arange(len(tot)), tot)
        fm = np.dstack([np.bincount(pi, c[inv][:, i]) / tot for i in range(3)])[0]
        acc = np.dstack([np.bincount(inv, fm[pi][:, i]) / cnt for i in range(3)])[0]
        c = c * .4 + acc * .6
    c = c[inv]
    print('@@ light', n, 'mean', np.round(c.mean(0), 4), 'top', np.round(np.percentile(c, 99.5), 3))
    a = me.color_attributes['bake'] if 'bake' in me.color_attributes else me.color_attributes.new('bake', 'FLOAT_COLOR', 'CORNER')
    e = np.sqrt(np.clip(c / .5, 0, 1))          # the game squares it again: more steps in the dark
    a.data.foreach_set('color', np.c_[e, np.ones(len(e))].astype(np.float32).ravel())
for n, o in objs.items():
    if n not in total:
        for a in list(o.data.color_attributes): o.data.color_attributes.remove(a)

for o in list(bpy.data.objects):
    o.select_set(o.name in objs)
for n, o in objs.items():        # the game hangs the moving parts itself
    o.hide_render = False
    if n in origins: o.location = (0, 0, 0); o.rotation_euler = (0, 0, 0)
for m in mats.values():         # the exporter writes only the colours that a material uses
    b = m.node_tree.nodes.get('Principled BSDF')
    if not b: continue
    c = m.node_tree.nodes.new('ShaderNodeVertexColor')
    c.layer_name = 'bake'
    m.node_tree.links.new(c.outputs[0], b.inputs['Base Color'])
f = f'{ROOT}/assets/school.glb'
bpy.ops.export_scene.gltf(filepath=f, export_format='GLB', use_selection=True, export_yup=True, export_materials='EXPORT', export_vertex_color='MATERIAL', export_all_vertex_colors=False,
                          export_normals=True, export_tangents=False, export_animations=False)
R = lambda v: round(float(v), 4)
plan = dict(solids=[[R(v) for v in s] for s in solids], marks=marks, parts=origins,
            rooms=dict(hall=[*CX, *CZ], room=[*ROOM_X, *ROOM_Z], store=[*STORE['x'], *STORE['z']], north=[-1.6, 1.6, -34, -30.4], yard=marks['yard']),
            doors=dict(yard=[(OUT + CX[0]) / 2, YARD_DOOR['z']], room=[(CX[1] + ROOM_X[0]) / 2, CLASS_DOOR['z']], store=[(CX[1] + STORE['x'][0]) / 2, STORE_DOOR['z']], north=[0, CZ[0] - .2]),
            windows=[[OUT, 2.2, z] for z in WINDOWS])
json.dump(plan, open(f'{ROOT}/src/plan.json', 'w'), separators=(',', ':'))
print('@@ wrote', os.path.getsize(f) // 1024, 'KB', round(time.time() - T0, 1), 's')
