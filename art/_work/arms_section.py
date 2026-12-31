MH = ROOT / "art" / "sources" / "makehuman"
_MH = {}
FINGER_BONES = {f: [f"finger{f}-{j}" for j in (1, 2, 3)] for f in range(1, 6)}
ARM_BONES = (["clavicle", "shoulder01", "upperarm01", "upperarm02", "lowerarm01", "lowerarm02", "wrist"] +
             [f"metacarpal{i}" for i in range(1, 5)] + [b for f in range(1, 6) for b in FINGER_BONES[f]])
LIMB = set(ARM_BONES[2:])


def mh_source():
    """MakeHuman 1.1 CC0 base mesh + default skeleton (fetched by art/fetch_character_sources.py)."""
    if _MH:
        return _MH
    if not (MH / "base.obj").exists():
        raise SystemExit("MakeHuman sources missing: run  py -3.11 art/fetch_character_sources.py")
    verts, faces, group = [], [], None
    for line in (MH / "base.obj").read_text().splitlines():
        if line.startswith("v "):
            verts.append(tuple(map(float, line.split()[1:4])))
        elif line.startswith("g "):
            group = line.split()[1]
        elif line.startswith("f ") and group == "body":
            faces.append([int(t.split("/")[0]) - 1 for t in line.split()[1:]])
    V = np.array(verts)
    used = sorted({i for f in faces for i in f})
    bottom = V[used, 1].min()
    scale = 1.80 / (V[used, 1].max() - bottom)
    P = np.stack([-V[:, 0] * scale, -V[:, 2] * scale, (V[:, 1] - bottom) * scale], 1)
    sk = json.loads((MH / "default.mhskel").read_text())
    weights = json.loads((MH / "default_weights.mhw").read_text())["weights"]
    _MH.update(P=P, faces=faces, bones=sk["bones"], joints=sk["joints"], weights=weights)
    return _MH


def about(point, R):
    return Matrix.Translation(point) @ R.to_4x4() @ Matrix.Translation(-point)


def frame3(a, b):
    a = a.normalized()
    b = (b - a * b.dot(a)).normalized()
    return Matrix((a, b, a.cross(b))).transposed()


def rot(axis, deg):
    return Matrix.Rotation(math.radians(deg), 3, axis.normalized())


def signed_angle(a, b, axis):
    a = (a - axis * a.dot(axis)).normalized()
    b = (b - axis * b.dot(axis)).normalized()
    return math.atan2(axis.dot(a.cross(b)), a.dot(b))


class MHArm:
    """One MakeHuman arm (side +1 right / -1 left) skinned with our own linear blend skinning."""

    def __init__(self, side):
        src = mh_source()
        self.side = side
        sfx = ".R" if side > 0 else ".L"
        self.names = ARM_BONES
        bones = src["bones"]
        P = src["P"]

        def joint(name):
            return Vector(P[src["joints"][name]].mean(0))
        self.head = {n: joint(bones[n + sfx]["head"]) for n in ARM_BONES}
        self.tail = {n: joint(bones[n + sfx]["tail"]) for n in ARM_BONES}
        self.parent = {}
        for n in ARM_BONES:
            p = bones[n + sfx]["parent"]
            self.parent[n] = p[:-2] if p and p.endswith(sfx) and p[:-2] in ARM_BONES else None
        col = {n: i for i, n in enumerate(ARM_BONES)}
        W = np.zeros((len(P), len(ARM_BONES)))
        other = np.zeros(len(P))
        for bone, entries in src["weights"].items():
            c = col.get(bone[:-2]) if bone.endswith(sfx) else None
            for vi, val in entries:
                if c is None:
                    other[vi] += val
                else:
                    W[vi, c] += val
        limb = W[:, [col[n] for n in LIMB]].sum(1)
        keep_faces = [f for f in src["faces"] if all(limb[i] > 0.55 for i in f)]
        used = sorted({i for f in keep_faces for i in f})
        lookup = {v: k for k, v in enumerate(used)}
        self.rest = P[used].copy()
        self.faces = [tuple(lookup[i] for i in reversed(f)) for f in keep_faces]
        W = W[used]
        W[:, col["shoulder01"]] += other[used]
        # keep the 4 strongest influences
        order = np.argsort(-W, 1)
        mask = np.zeros_like(W, bool)
        np.put_along_axis(mask, order[:, :4], True, 1)
        W = np.where(mask, W, 0.0)
        self.W = W / W.sum(1, keepdims=True)
        # rest frames
        self.Wr = self.head["wrist"].copy()
        self.Yr = (self.head["finger3-1"] - self.Wr).normalized()
        lateral = self.head["finger2-1"] - self.head["finger5-1"]
        Z = lateral.cross(self.Yr).normalized()
        mcp = sum((self.head[f"finger{f}-1"] for f in (2, 3, 4, 5)), Vector()) / 4
        if (self.tail["finger1-3"] - mcp).dot(Z) > 0:
            Z = -Z
        self.Zr = (Z - self.Yr * Z.dot(self.Yr)).normalized()
        self.Xr = self.Yr.cross(self.Zr)
        self.normals = self._normals(self.rest)
        self.flex = {f: [0.0, 0.0, 0.0] for f in range(2, 6)}
        self.splay = {2: 0.0, 3: 0.0, 4: 0.0, 5: 0.0}
        self.cup = 0.0
        self.thumb = dict(roll=0.0, flex0=0.0, swing=0.0, flex=[0.0, 0.0])
        self.X = {n: Matrix.Identity(4) for n in ARM_BONES}

    def _normals(self, pts):
        me = bpy.data.meshes.new("tmp")
        me.from_pydata(pts.tolist(), [], self.faces)
        me.update()
        n = np.array([v.normal[:] for v in me.vertices])
        bpy.data.meshes.remove(me)
        return n

    # --- posing ----------------------------------------------------------------------------
    def pose(self, shoulder, wrist, direction, back, pole):
        h, t = self.head, self.tail
        Sr, Er, Wr = h["upperarm01"], h["lowerarm01"], self.Wr
        a, b = (Er - Sr).length, (Wr - Er).length
        S, Wt = Vector(shoulder), Vector(wrist)
        d = Wt - S
        if d.length > (a + b) * 0.985:
            S = Wt - d.normalized() * (a + b) * 0.985
            d = Wt - S
        dist = d.length
        u = d.normalized()
        x = (a * a - b * b + dist * dist) / (2 * dist)
        hh = math.sqrt(max(a * a - x * x, 0.0))
        p = Vector(pole) - u * Vector(pole).dot(u)
        p.normalize()
        E = S + u * x + p * hh
        ut, ft = (E - S).normalized(), (Wt - E).normalized()
        nt = ut.cross(ft).normalized()
        ur, fr = (Er - Sr).normalized(), (Wr - Er).normalized()
        anterior = Vector((0, -1, 0))
        nr = ur.cross(anterior - ur * anterior.dot(ur)).normalized()
        R_up = frame3(ut, nt) @ frame3(ur, nr).transposed()
        R_f0 = frame3(ft, nt) @ frame3(fr, nr).transposed()
        Yt = Vector(direction).normalized()
        Zt = Vector(back)
        Zt = (Zt - Yt * Zt.dot(Yt)).normalized()
        Xt = Yt.cross(Zt)
        R_hand = Matrix((Xt, Yt, Zt)).transposed() @ Matrix((self.Xr, self.Yr, self.Zr))
        phi = signed_angle(R_f0 @ self.Zr, Zt, ft)
        X = {}
        up = Matrix.Translation(S) @ R_up.to_4x4() @ Matrix.Translation(-Sr)
        for n in ("clavicle", "shoulder01", "upperarm01", "upperarm02"):
            X[n] = up
        X["lowerarm01"] = Matrix.Translation(E) @ (Matrix.Rotation(phi * 0.3, 3, ft) @ R_f0).to_4x4() @ \
            Matrix.Translation(-Er)
        X["lowerarm02"] = Matrix.Translation(E) @ (Matrix.Rotation(phi * 0.75, 3, ft) @ R_f0).to_4x4() @ \
            Matrix.Translation(-Er)
        X["wrist"] = Matrix.Translation(Wt) @ R_hand.to_4x4() @ Matrix.Translation(-Wr)
        for i, cup in ((1, 0.0), (2, 0.0), (3, 0.45), (4, 1.0)):
            m = f"metacarpal{i}"
            dm = (t[m] - h[m]).normalized()
            X[m] = X["wrist"] @ about(h[m], rot(self.Zr.cross(dm), self.cup * cup * 12))
        for f in range(2, 6):
            X.update(self._finger_chain(f, X[f"metacarpal{f - 1}"], self.flex[f], self.splay[f]))
        X.update(self._thumb_chain(X["wrist"]))
        self.X = X
        self.elbow = E
        return X

    def _finger_chain(self, f, parent, flex, splay):
        out = {}
        for j, name in enumerate(FINGER_BONES[f]):
            hd = self.head[name]
            d = (self.tail[name] - hd).normalized()
            R = rot(self.Zr.cross(d), flex[j])
            if j == 0 and splay:
                R = R @ rot(self.Zr, splay * self.side)
            parent = parent @ about(hd, R)
            out[name] = parent
        return out

    def _thumb_chain(self, parent):
        t = self.thumb
        out = {}
        palm = (self.Xr * 0.55 - self.Zr * 0.85).normalized()
        for j, name in enumerate(FINGER_BONES[1]):
            hd = self.head[name]
            d = (self.tail[name] - hd).normalized()
            if j == 0:
                R = rot(d.cross(palm), t["flex0"]) @ rot(self.Zr, t["swing"] * self.side) @ rot(d, t["roll"] * self.side)
            else:
                R = rot(d.cross(palm), t["flex"][j - 1])
            parent = parent @ about(hd, R)
            out[name] = parent
        return out

    def joints_posed(self, name):
        X = self.X[name]
        return X @ self.head[name], X @ self.tail[name]

    def skin(self, pts, W, X=None):
        X = X or self.X
        M = np.array([np.array(X[n]) for n in ARM_BONES])  # (B,4,4)
        hom = np.concatenate([pts, np.ones((len(pts), 1))], 1)
        per = np.einsum("bij,vj->vbi", M[:, :3, :], hom)  # (V,B,3)
        return np.einsum("vb,vbi->vi", W, per)

    # --- grasping ----------------------------------------------------------------------------
    def curl(self, f, bvh, pts, W, limits=(95, 100, 80), clearance=0.0006, step=2):
        """Flex each joint of finger f until its (gloved) vertices touch the BVH surface."""
        cols = [ARM_BONES.index(n) for n in FINGER_BONES[f]]
        sel = np.where(W[:, cols].sum(1) > 0.35)[0]
        sp, sw = pts[sel], W[sel]
        flex = list(self.flex[f])
        base = self.X[f"metacarpal{f - 1}"]
        for j in range(3):
            jsel = np.where(sw[:, cols[j:]].sum(1) > 0.3)[0]
            best = flex[j]
            ang = flex[j]
            while ang <= limits[j]:
                trial = list(flex)
                trial[j] = ang
                X = dict(self.X)
                X.update(self._finger_chain(f, base, trial, self.splay[f]))
                posed = self.skin(sp[jsel], sw[jsel], X)
                if any(_inside(bvh, Vector(p), clearance) for p in posed):
                    break
                best = ang
                ang += step
            flex[j] = best
        self.flex[f] = flex
        self.X.update(self._finger_chain(f, base, flex, self.splay[f]))


def _inside(bvh, p, clearance):
    loc, normal, _, dist = bvh.find_nearest(p)
    if loc is None:
        return False
    return (p - loc).dot(normal) < clearance


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def seg_dist(P, a, b):
    a, b = np.array(a), np.array(b)
    ab = b - a
    u = np.clip(((P - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(P - (a + u[:, None] * ab), axis=1)


GLOVE_MATS = ("glove", "rubber_g", "nylon")


def glove_and_sleeve(arm, seed=1):
    """Splits the rest-pose arm into a padded glove and a loose field-jacket sleeve (rest-pose geometry)."""
    rest, N, faces = arm.rest, arm.normals, arm.faces
    Wr, Yr, Zr = (np.array(v) for v in (arm.Wr, arm.Yr, arm.Zr))
    fr = np.array((arm.Wr - arm.head["lowerarm01"]).normalized())
    tw = (rest - Wr) @ fr  # signed distance along the forearm from the wrist joint
    back = N @ Zr
    # --- glove ---
    gf = [f for f in faces if np.mean(tw[list(f)]) > -0.075]
    gv = sorted({i for f in gf for i in f})
    gl = {v: k for k, v in enumerate(gv)}
    P, n, t, bk = rest[gv], N[gv], tw[gv], back[gv]
    mcp_a = np.array(arm.head["finger2-1"]) + Zr * 0.004
    mcp_b = np.array(arm.head["finger5-1"]) + Zr * 0.004
    knuckle = np.exp(-(seg_dist(P, mcp_a, mcp_b) / 0.011) ** 4) * smoothstep(0.25, 0.6, bk)
    prox = np.zeros(len(P))
    for f in range(2, 6):
        a, b = np.array(arm.head[f"finger{f}-1"]), np.array(arm.tail[f"finger{f}-1"])
        a2 = a + (b - a) * 0.35 + Zr * 0.003
        b2 = a + (b - a) * 0.75 + Zr * 0.003
        prox = np.maximum(prox, np.exp(-(seg_dist(P, a2, b2) / 0.0075) ** 4) * smoothstep(0.35, 0.7, bk))
    strap = smoothstep(-0.052, -0.048, t) * (1 - smoothstep(-0.026, -0.022, t))
    gauntlet = 1 - smoothstep(-0.03, 0.0, t)
    disp = 0.0011 + 0.0032 * gauntlet + 0.0019 * strap + 0.0032 * knuckle + 0.0021 * prox
    rng = np.random.default_rng(seed)
    disp += (rng.random(len(P)) - 0.5) * 0.00015
    GP = P + n * disp[:, None]
    palm = np.clip(smoothstep(-0.25, 0.1, -bk) * smoothstep(-0.015, 0.0, t), 0, 1)
    # fingertip caps are leather all round
    for f in range(1, 6):
        tip_a = np.array(arm.head[f"finger{f}-3"])
        tip_b = np.array(arm.tail[f"finger{f}-3"])
        d = ((P - tip_a) @ (tip_b - tip_a)) / np.dot(tip_b - tip_a, tip_b - tip_a)
        near = seg_dist(P, tip_a, tip_b) < 0.02
        palm = np.where(near & (d > 0.55), 1.0, palm)
    mats = []
    for f in gf:
        idx = [gl[i] for i in f]
        if np.mean(strap[idx]) > 0.5:
            mats.append(2)
        elif np.mean(knuckle[idx] + prox[idx]) > 0.45:
            mats.append(1)
        else:
            mats.append(0)
    glove = dict(P=GP, W=arm.W[gv], faces=[tuple(gl[i] for i in f) for f in gf], mats=mats, palm=palm)
    # --- sleeve ---
    sf = [f for f in faces if np.mean(tw[list(f)]) < -0.058]
    sv = sorted({i for f in sf for i in f})
    sl = {v: k for k, v in enumerate(sv)}
    P, n, t = rest[sv], N[sv], tw[sv]
    seed_v = Vector((seed * 3.7, seed * 1.3, 0.5))
    folds = np.array([noise.noise(Vector(p) * 38 + seed_v) for p in P])
    folds2 = np.array([noise.noise(Vector(p) * 95 + seed_v * 2) for p in P])
    s = -t  # distance up the arm from the wrist
    ang = np.arctan2(n @ np.cross(fr, Zr), n @ Zr)
    bunch = np.sin(s / 0.024 * 2 * np.pi + np.sin(ang) * 1.4 + folds * 2.5)
    bunch *= 0.5 + 0.5 * np.exp(-((s - 0.10) / 0.06) ** 2)
    loose = 0.010 + 0.006 * smoothstep(0.06, 0.16, s) + 0.004 * smoothstep(0.25, 0.4, s)
    disp = loose + 0.0042 * folds + 0.0016 * folds2 + 0.0024 * bunch
    disp *= 1 + 0.25 * np.clip(-(n @ Zr), 0, 1)  # cloth hangs away under the forearm
    SP = P + n * disp[:, None]
    sleeve_d = dict(P=SP, W=arm.W[sv], faces=[tuple(sl[i] for i in f) for f in sf], t=t)
    return glove, sleeve_d


def boundary_loop(faces, pick):
    """Ordered boundary loop whose vertices satisfy pick(index)."""
    edges = {}
    for f in faces:
        for a, b in zip(f, f[1:] + f[:1]):
            k = (min(a, b), max(a, b))
            edges[k] = edges.get(k, 0) + 1
    adj = {}
    for (a, b), c in edges.items():
        if c == 1 and pick(a) and pick(b):
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)
    start = next(iter(adj))
    loop, prev, cur = [start], None, start
    while True:
        nxt = [v for v in adj[cur] if v != prev]
        if not nxt or nxt[0] == start:
            break
        prev, cur = cur, nxt[0]
        loop.append(cur)
    return loop


def rolled_cuff(points, center_axis, seed, name):
    """Rolled-up cuff tube following a closed loop of points."""
    n = len(points)
    pts = [Vector(p) for p in points]
    rings = []
    rnd = random.Random(seed)
    phase = rnd.random() * 6
    axis = center_axis.normalized()
    centre = sum(pts, Vector()) / n
    for i in range(n):
        p = pts[i]
        tangent = (pts[(i + 1) % n] - pts[i - 1]).normalized()
        out = (p - centre)
        out = (out - axis * out.dot(axis)).normalized()
        r = 0.0056 * (1 + 0.15 * math.sin(i / n * 2 * math.pi * 3 + phase))
        c = p + out * (r * 0.75) + axis * 0.0035
        ring = []
        for m in range(10):
            b = 2 * math.pi * m / 10
            ring.append(c + (out * math.cos(b) + axis * math.sin(b) * 1.2) * r)
        rings.append(ring)
    rings.append(rings[0])
    ob = loft(name, rings, cap=False)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bm.to_mesh(ob.data)
    bm.free()
    return ob


def build_arm(arm, mats, label, seed):
    """Poses (already posed via arm.pose / curls) glove + sleeve and returns finished objects."""
    glove, slv = arm.gs
    gp = arm.skin(glove["P"], glove["W"])
    g = mesh_object(f"{label}_glove", gp, glove["faces"], recalc=False)
    for k in GLOVE_MATS:
        g.data.materials.append(mats[k])
    for poly, m in zip(g.data.polygons, glove["mats"]):
        poly.material_index = m
    attr = g.data.attributes.new("palm", "FLOAT", "POINT")
    attr.data.foreach_set("value", glove["palm"].astype(np.float32))
    sub = g.modifiers.new("sub", "SUBSURF")
    sub.levels = 1 if FAST else 2
    sub.quality = 3
    apply_modifiers(g)
    sp = arm.skin(slv["P"], slv["W"])
    s = mesh_object(f"{label}_sleeve", sp, slv["faces"], mats["jacket"], recalc=False)
    loop = boundary_loop(slv["faces"], lambda i: slv["t"][i] > -0.085)
    fore_axis = (arm.X["wrist"] @ arm.Wr) - arm.elbow
    cuff = rolled_cuff([sp[i] for i in loop], -fore_axis, seed, f"{label}_cuff")
    sol = s.modifiers.new("solid", "SOLIDIFY")
    sol.thickness = 0.0022
    sol.offset = -1
    sub = s.modifiers.new("sub", "SUBSURF")
    sub.levels = 1
    apply_modifiers(s)
    subdivide(cuff, 1)
    join_into(s, [cuff])
    s.data.materials.clear()
    s.data.materials.append(mats["jacket"])
    for o in (g, s):
        for p in o.data.polygons:
            p.use_smooth = True
    sattr = s.data.attributes.new("palm", "FLOAT", "POINT")
    join_into(g, [s])
    return g
