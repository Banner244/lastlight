from pathlib import Path
f = Path(r"C:\Users\waraw\Documents\projects\project shoot\art\build_viewmodels.py")
s = f.read_text(encoding="utf-8")
def rep(a, b, count=1):
    global s
    assert s.count(a) == count, (a, s.count(a))
    s = s.replace(a, b)
rep("""        Yt = Vector(direction).normalized()
        Zt = Vector(back)
        Zt = (Zt - Yt * Zt.dot(Yt)).normalized()
        Xt = Yt.cross(Zt)
        R_hand = Matrix((Xt, Yt, Zt)).transposed() @ Matrix((self.Xr, self.Yr, self.Zr))
""", """        R_hand = self.hand_rotation(direction, back)
        Zt = R_hand @ self.Zr
""")
rep("""    # --- posing ----------------------------------------------------------------------------
""", """    # --- posing ----------------------------------------------------------------------------
    def hand_rotation(self, direction, back):
        Yt = Vector(direction).normalized()
        Zt = Vector(back)
        Zt = (Zt - Yt * Zt.dot(Yt)).normalized()
        return Matrix((Yt.cross(Zt), Yt, Zt)).transposed() @ Matrix((self.Xr, self.Yr, self.Zr))

""")
rep("""        for j in range(3):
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
            flex[j] = best""", """        def hits(trial, jsel):
            X = dict(self.X)
            X.update(self._finger_chain(f, base, trial, self.splay[f]))
            posed = self.skin(sp[jsel], sw[jsel], X)
            return any(_inside(bvh, Vector(p), clearance) for p in posed)

        for j in range(3):
            jsel = np.where(sw[:, cols[j:]].sum(1) > 0.3)[0]
            ang = flex[j]
            # back off if the starting pose already penetrates, then close until contact
            while ang > -25 and hits(flex[:j] + [ang] + flex[j + 1:], jsel):
                ang -= step
            best = ang
            while ang <= limits[j]:
                if hits(flex[:j] + [ang] + flex[j + 1:], jsel):
                    break
                best = ang
                ang += step
            flex[j] = best""")
rep("""    arm.pose(spec["shoulder"], spec["wrist"], spec["direction"], spec["back"], spec["pole"])
""", """    wrist = spec.get("wrist")
    if "mcp" in spec:  # place the hand by its middle-finger knuckle
        R = arm.hand_rotation(spec["direction"], spec["back"])
        wrist = Vector(spec["mcp"]) - R @ (arm.head["finger3-1"] - arm.Wr)
    arm.pose(spec["shoulder"], wrist, spec["direction"], spec["back"], spec["pole"])
""")
rep("""    print(label_side(side), "flex", arm.flex)
""", """    print(label_side(side), "flex", arm.flex, "wrist", tuple(round(c, 3) for c in arm.X["wrist"] @ arm.Wr))
    for name in ("finger2-1", "finger2-3", "finger3-1", "finger3-3", "finger5-1", "finger1-3"):
        hd, tl = arm.joints_posed(name)
        print("   ", name, tuple(round(c, 3) for c in hd), "->", tuple(round(c, 3) for c in tl))
""")
f.write_text(s, encoding="utf-8")
