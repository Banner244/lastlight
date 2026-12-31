"""Motion capture for the characters: BVH reading, clip selection, looping, retargeting and Blender keyframes."""

from pathlib import Path

import numpy as np

MOCAP = Path(__file__).resolve().parent / "sources" / "mocap"
FPS = 30


# ------------------------------------------------------------------ rotations
def axis_matrix(axis, degrees):
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    m = np.zeros(degrees.shape + (3, 3))
    i, j, k = {"X": (0, 1, 2), "Y": (1, 2, 0), "Z": (2, 0, 1)}[axis]
    m[..., i, i] = 1
    m[..., j, j] = c
    m[..., k, k] = c
    m[..., j, k] = -s
    m[..., k, j] = s
    return m


def rotate_y(angle):
    return axis_matrix("Y", np.degrees(np.asarray(angle, float)))


def between(a, b):
    """Smallest rotation taking direction a to direction b."""
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    v, c = np.cross(a, b), a @ b
    k = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + k + k @ k / (1 + c)


def to_quaternion(m):
    m = np.asarray(m)
    w = np.sqrt(np.maximum(0, 1 + m[..., 0, 0] + m[..., 1, 1] + m[..., 2, 2])) / 2
    x = np.sqrt(np.maximum(0, 1 + m[..., 0, 0] - m[..., 1, 1] - m[..., 2, 2])) / 2
    y = np.sqrt(np.maximum(0, 1 - m[..., 0, 0] + m[..., 1, 1] - m[..., 2, 2])) / 2
    z = np.sqrt(np.maximum(0, 1 - m[..., 0, 0] - m[..., 1, 1] + m[..., 2, 2])) / 2
    x = np.copysign(x, m[..., 2, 1] - m[..., 1, 2])
    y = np.copysign(y, m[..., 0, 2] - m[..., 2, 0])
    z = np.copysign(z, m[..., 1, 0] - m[..., 0, 1])
    q = np.stack([w, x, y, z], -1)
    return q / np.linalg.norm(q, axis=-1, keepdims=True)


def to_matrix(q):
    q = q / np.linalg.norm(q, axis=-1, keepdims=True)
    w, x, y, z = np.moveaxis(q, -1, 0)
    return np.stack([
        np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)], -1),
        np.stack([2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)], -1),
        np.stack([2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], -1)], -2)


def nlerp(a, b, t):
    sign = np.where((a * b).sum(-1, keepdims=True) < 0, -1, 1)
    q = a * (1 - t) + b * sign * t
    return q / np.linalg.norm(q, axis=-1, keepdims=True)


# ------------------------------------------------------------------ BVH
_CACHE = {}


class Motion:
    """World-space joint rotations and positions (Y up, metres) at 30 fps."""

    def __init__(self, path):
        lines = open(path).read().split("\n")
        self.names, self.parents, offsets, channels, stack, end = [], [], [], [], [], False
        i = 0
        while not lines[i].startswith("MOTION"):
            part = lines[i].split()
            i += 1
            if not part:
                continue
            if part[0] in ("ROOT", "JOINT"):
                self.parents.append(stack[-1] if stack else -1)
                self.names.append(part[1])
                offsets.append(None); channels.append([])
                stack.append(len(self.names) - 1)
            elif part[0] == "End":
                end = True
                stack.append(None)
            elif part[0] == "OFFSET" and not end:
                offsets[-1] = [float(x) for x in part[1:4]]
            elif part[0] == "CHANNELS":
                channels[-1] = part[2:]
            elif part[0] == "}":
                stack.pop()
                end = False
        frames, step = int(lines[i + 1].split()[1]), float(lines[i + 2].split()[2])
        stride = max(1, round(1 / FPS / step))
        data = np.array([np.fromstring(line, sep=" ") for line in lines[i + 3:i + 3 + frames] if line.strip()])[::stride]
        cmu = "LHipJoint" in self.names
        self.scale = 0.056444 if cmu else 0.01
        self.offsets = np.array(offsets) * self.scale
        self.rotation = np.zeros((len(data), len(self.names), 3, 3))
        self.position = np.zeros((len(data), len(self.names), 3))
        column = 0
        for j, parent in enumerate(self.parents):
            local, place = np.broadcast_to(np.eye(3), (len(data), 3, 3)), np.broadcast_to(self.offsets[j], (len(data), 3)).copy()
            for name in channels[j]:
                values = data[:, column]
                column += 1
                if name.endswith("position"):
                    place[:, "XYZ".index(name[0])] = values * self.scale
                else:
                    local = local @ axis_matrix(name[0], values)
            if parent < 0:
                self.rotation[:, j], self.position[:, j] = local, place
            else:
                self.rotation[:, j] = self.rotation[:, parent] @ local
                self.position[:, j] = self.position[:, parent] + np.einsum("tij,tj->ti", self.rotation[:, parent], place)
        rest = np.zeros((len(self.names), 3))
        for j, parent in enumerate(self.parents):
            if parent >= 0:
                rest[j] = rest[parent] + self.offsets[j]
        self.rest = rest

    def index(self, name):
        return self.names.index(name)

    def heading(self):
        """Facing angle about Y from the hips and shoulders."""
        left, right = ("LeftHip", "RightHip") if "LeftHip" in self.names else ("LeftUpLeg", "RightUpLeg")
        across = self.position[:, self.index(left)] - self.position[:, self.index(right)]
        left, right = ("LeftShoulder", "RightShoulder") if "LeftHip" in self.names else ("LeftArm", "RightArm")
        across = across + self.position[:, self.index(left)] - self.position[:, self.index(right)]
        forward = np.cross(across, [0, 1.0, 0])
        return np.unwrap(np.arctan2(forward[:, 0], forward[:, 2]))


def motion(name):
    if name not in _CACHE:
        _CACHE[name] = Motion(MOCAP / f"{name}.bvh")
    return _CACHE[name]


def contact_sheet(name, frames, path, columns=12):
    """Stick figures (front and side) used to pick clip ranges by eye."""
    from PIL import Image, ImageDraw
    m = motion(name)
    w, h = 130, 170
    rows = int(np.ceil(len(frames) / columns))
    image = Image.new("RGB", (columns * w, rows * h), "#202428")
    draw = ImageDraw.Draw(image)
    heading = m.heading()
    for k, f in enumerate(frames):
        f = min(f, len(m.position) - 1)
        p = (m.position[f] - m.position[f, 0] * [1, 0, 1]) @ rotate_y(heading[frames[0]] - 0.9)
        x0, y0 = (k % columns) * w + w / 2, (k // columns) * h + h - 14
        for j, parent in enumerate(m.parents):
            if parent >= 0:
                color = "#ff8866" if m.names[j].startswith(("L",)) else "#66aaff" if m.names[j].startswith("R") else "#dddddd"
                draw.line([x0 + p[parent, 0] * 75, y0 - p[parent, 1] * 75, x0 + p[j, 0] * 75, y0 - p[j, 1] * 75], fill=color, width=2)
        draw.text((x0 - w / 2 + 3, y0 - h + 16), str(f), fill="white")
    image.save(path)


# ------------------------------------------------------------------ retargeting
STYLE = {
    "pelvis": "Hips", "spine_01": "Chest", "spine_02": "Chest2", "spine_03": "Chest4", "neck_01": "Neck", "head": "Head",
    "clavicle_l": "LeftCollar", "upperarm_l": "LeftShoulder", "lowerarm_l": "LeftElbow", "hand_l": "LeftWrist",
    "clavicle_r": "RightCollar", "upperarm_r": "RightShoulder", "lowerarm_r": "RightElbow", "hand_r": "RightWrist",
    "thigh_l": "LeftHip", "calf_l": "LeftKnee", "foot_l": "LeftAnkle", "ball_l": "LeftToe",
    "thigh_r": "RightHip", "calf_r": "RightKnee", "foot_r": "RightAnkle", "ball_r": "RightToe",
}
CMU = {
    "pelvis": "Hips", "spine_01": "LowerBack", "spine_02": "Spine", "spine_03": "Spine1", "neck_01": "Neck1", "head": "Head",
    "clavicle_l": "LeftShoulder", "upperarm_l": "LeftArm", "lowerarm_l": "LeftForeArm", "hand_l": "LeftHand",
    "clavicle_r": "RightShoulder", "upperarm_r": "RightArm", "lowerarm_r": "RightForeArm", "hand_r": "RightHand",
    "thigh_l": "LeftUpLeg", "calf_l": "LeftLeg", "foot_l": "LeftFoot", "ball_l": "LeftToeBase",
    "thigh_r": "RightUpLeg", "calf_r": "RightLeg", "foot_r": "RightFoot", "ball_r": "RightToeBase",
}
LIMBS = [("upperarm", "lowerarm"), ("lowerarm", "hand"), ("hand", None), ("thigh", "calf"), ("calf", "foot")]


def limb_child(bone):
    for start, end in LIMBS:
        if bone[:-2] == start and bone[-2:] in ("_l", "_r"):
            return (end or "middle_01") + bone[-2:], end is None
    return None, False


class Pose:
    """World rotations per bone and pelvis position over time, on the target skeleton."""

    def __init__(self, rotation, pelvis):
        self.rotation, self.pelvis = rotation, pelvis

    def slice(self, index):
        return Pose({b: r[index] for b, r in self.rotation.items()}, self.pelvis[index])


def retarget(name, rest, frames, mirror=False):
    m = motion(name)
    table = CMU if "LHipJoint" in m.names else STYLE
    frames = np.asarray(frames)
    swap = lambda b: b[:-1] + {"l": "r", "r": "l"}[b[-1]] if mirror and b[-2:] in ("_l", "_r") else b
    flip = np.diag([-1.0, 1, 1])
    heading = m.heading()[frames]
    # Remove the average heading so the character moves along +Z.
    turn = rotate_y(-(np.linspace(heading[0], heading[-1], len(frames))))
    rotation = {}
    for bone in table:
        source = m.index(table[swap(bone)])
        r = turn @ m.rotation[frames, source]
        align = np.eye(3)
        child, is_hand = limb_child(bone)
        if child:
            goal_bone = table.get(swap(child)) or table[swap(bone)]
            goal = m.rest[m.index(goal_bone)] - m.rest[source] if not is_hand else m.rest[source] - m.rest[m.parents[source]]
            if mirror:
                goal = goal @ flip
            align = between(rest[child][:3, 3] - rest[bone][:3, 3], goal)
        if mirror:
            r = flip @ r @ flip
        rotation[bone] = r @ align @ rest[bone][:3, :3]
    hips = m.position[frames, 0].copy()
    leg_source = np.linalg.norm(m.rest[m.index(table["foot_l"])] - m.rest[m.index(table["thigh_l"])])
    leg_target = sum(np.linalg.norm(rest[a][:3, 3] - rest[b][:3, 3]) for a, b in (("thigh_l", "calf_l"), ("calf_l", "foot_l")))
    ratio = leg_target / leg_source
    step = np.diff(hips, axis=0, prepend=hips[:1])
    local = np.einsum("tij,tj->ti", turn, step)
    if mirror:
        local[:, 0] *= -1
    path = np.cumsum(local, axis=0)
    pelvis = np.stack([path[:, 0], hips[:, 1], path[:, 2]], 1) * ratio
    return Pose(rotation, pelvis)


def forward(pose, rest, bones, parents, fingers):
    """World matrices of every bone; bones without capture follow their parent (plus an optional local twist)."""
    count = len(pose.pelvis)
    world = {}
    for bone in bones:
        parent = parents[bone]
        local = rest[bone] if parent is None else np.linalg.inv(rest[parent]) @ rest[bone]
        m = np.broadcast_to(np.eye(4), (count, 4, 4)).copy()
        if parent is None:
            m[:, :3, 3] = pose.pelvis
            m[:, :3, :3] = pose.rotation[bone]
        else:
            m = world[parent] @ local
            if bone in pose.rotation:
                m[:, :3, :3] = pose.rotation[bone]
            elif bone in fingers:
                m[:, :3, :3] = m[:, :3, :3] @ fingers[bone]
        world[bone] = m
    return world


def feature(m, table):
    """Hip-relative joint positions and velocities used to find seamless loops."""
    heading = m.heading()
    turn = rotate_y(-heading)
    keys = [m.index(table[b]) for b in ("hand_l", "hand_r", "foot_l", "foot_r", "calf_l", "calf_r", "head", "lowerarm_l", "lowerarm_r")]
    p = np.einsum("tij,tkj->tki", turn, m.position[:, keys] - m.position[:, :1])
    v = np.gradient(p, axis=0) * 4
    y = m.position[:, :1, 1:2]
    return np.concatenate([p, v], 1).reshape(len(p), -1), heading, y


def find_loop(name, seconds, travel=None, window=(0, None), straight=0.25, around=None):
    """Best matching start/end frames with a cycle length in `seconds` and mean speed in `travel` (m/s)."""
    m = motion(name)
    f, heading, _ = feature(m, CMU if "LHipJoint" in m.names else STYLE)
    start, stop = window[0], window[1] or len(f)
    best = (1e9, 0, 0)
    for length in range(int(seconds[0] * FPS), int(seconds[1] * FPS) + 1):
        a, b = f[start:stop - length], f[start + length:stop]
        cost = np.linalg.norm(a - b, axis=1)
        turn = np.abs(heading[start + length:stop] - heading[start:stop - length])
        cost = cost + np.where(turn > straight, 9, turn * 2)
        distance = np.linalg.norm((m.position[start + length:stop, 0] - m.position[start:stop - length, 0])[:, [0, 2]], axis=1) / (length / FPS)
        if travel:
            cost = cost + np.where((distance < travel[0]) | (distance > travel[1]), 9, 0)
        k = int(cost.argmin())
        if cost[k] < best[0]:
            best = (float(cost[k]), start + k, start + k + length)
    return best


def make_loop(pose, blend=8):
    """Distribute the start/end mismatch over the clip and drop the travel; returns the pose and its speed."""
    count = len(pose.pelvis)
    t = np.linspace(0, 1, count)
    rotation = {}
    for bone, r in pose.rotation.items():
        q = to_quaternion(r)
        first, last = q[0], q[-1]
        # Half of the gap at each end, fading towards the middle.
        middle = nlerp(first[None], last[None], np.array([[0.5]]))[0]
        fade_in, fade_out = np.clip(1 - t * count / blend, 0, 1), np.clip(1 - (1 - t) * count / blend, 0, 1)
        fix_a, fix_b = to_matrix(middle) @ to_matrix(first).T, to_matrix(middle) @ to_matrix(last).T
        identity = np.array([[1.0, 0, 0, 0]])
        qa = nlerp(np.repeat(identity, count, 0), np.repeat(to_quaternion(fix_a)[None], count, 0), (fade_in ** 2 * (3 - 2 * fade_in))[:, None])
        qb = nlerp(np.repeat(identity, count, 0), np.repeat(to_quaternion(fix_b)[None], count, 0), (fade_out ** 2 * (3 - 2 * fade_out))[:, None])
        rotation[bone] = to_matrix(qa) @ to_matrix(qb) @ to_matrix(q)
    p = pose.pelvis.copy()
    travel = p[-1] - p[0]
    p -= travel * t[:, None]
    p[:, 0] -= p[:, 0].mean()
    p[:, 2] -= p[:, 2].mean()
    seconds = (count - 1) / FPS
    return Pose(rotation, p), float(np.hypot(travel[0], travel[2]) / seconds)

# ------------------------------------------------------------------ clip construction
def warp(pose, seconds):
    """Resample a pose sequence to a new duration."""
    count = int(round(seconds * FPS)) + 1
    t = np.linspace(0, len(pose.pelvis) - 1, count)
    i = np.minimum(t.astype(int), len(pose.pelvis) - 2)
    f = (t - i)[:, None]
    rotation = {b: to_matrix(nlerp(to_quaternion(r)[i], to_quaternion(r)[i + 1], f)) for b, r in pose.rotation.items()}
    return Pose(rotation, pose.pelvis[i] * (1 - f) + pose.pelvis[i + 1] * f)


def keyed(keys, seconds):
    """Interpolate single poses placed at normalised times with eased spacing."""
    times = np.array([k[0] for k in keys])
    t = np.linspace(0, 1, int(round(seconds * FPS)) + 1)
    i = np.clip(np.searchsorted(times, t, side="right") - 1, 0, len(keys) - 2)
    f = (t - times[i]) / (times[i + 1] - times[i])
    ease = np.array([k[2] for k in keys])[i + 1]
    f = np.where(ease == "fall", f ** 1.8, f * f * (3 - 2 * f))[:, None]
    stack = lambda get: np.stack([get(k[1]) for k in keys])
    rotation = {b: to_matrix(nlerp(stack(lambda p: to_quaternion(p.rotation[b])[0])[i], stack(lambda p: to_quaternion(p.rotation[b])[0])[i + 1], f)) for b in keys[0][1].rotation}
    pelvis = stack(lambda p: p.pelvis[0])
    return Pose(rotation, pelvis[i] * (1 - f) + pelvis[i + 1] * f)


def bend(pose, bone, axis, degrees):
    """Extra world-space rotation, e.g. to drop an arm of the outstretched capture."""
    axis = np.array(axis, float) / np.linalg.norm(axis)
    a = np.radians(degrees) / 2
    extra = to_matrix(np.concatenate([[np.cos(a)], axis * np.sin(a)]))
    pose.rotation[bone] = extra @ pose.rotation[bone]


RADIUS = {"pelvis": 0.105, "spine_01": 0.11, "spine_02": 0.115, "spine_03": 0.12, "head": 0.075, "neck_01": 0.06, "upperarm_l": 0.06, "upperarm_r": 0.06,
          "thigh_l": 0.09, "thigh_r": 0.09, "calf_l": 0.06, "calf_r": 0.06, "lowerarm_l": 0.045, "lowerarm_r": 0.045, "hand_l": 0.03, "hand_r": 0.03}


def ground(pose, rest, bones, parents, falling=False):
    world = forward(pose, rest, bones, parents, {})
    feet = np.stack([world[b][:, 1, 3] - rest[b][1, 3] for b in ("foot_l", "foot_r", "ball_l", "ball_r")])
    lift = np.full(len(pose.pelvis), -np.percentile(feet.min(0), 12))
    if falling:
        lowest = np.min([world[b][:, 1, 3] - r for b, r in RADIUS.items()] + list(feet), axis=0)
        kernel = np.ones(3) / 3
        lift = np.convolve(np.pad(-lowest, 1, mode="edge"), kernel, mode="valid")
    pose.pelvis[:, 1] += lift


def hand_frame(rest, side):
    """Rest-pose axes of a hand: towards the fingers, out of the palm, and across."""
    p = lambda b: rest[f"{b}_{side}"][:3, 3]
    along = p("middle_01") - p("hand")
    along /= np.linalg.norm(along)
    across = p("pinky_01") - p("index_01")
    palm = np.cross(along, across)
    palm /= np.linalg.norm(palm)
    if palm @ np.array([-1.0 if side == "l" else 1.0, -1.0, 0]) < 0:
        palm = -palm
    return np.stack([along, palm, np.cross(along, palm)], 1)


def curls(rest, side, amounts, thumb=0.0):
    """Local finger rotations that close the hand towards the palm; amounts in degrees per finger and joint."""
    frame = hand_frame(rest, side)
    axis, result = frame[:, 2], {}
    for finger in ("index", "middle", "ring", "pinky"):
        for k in range(3):
            bone = f"{finger}_0{k + 1}_{side}"
            r = rest[bone][:3, :3]
            a = np.radians(amounts[finger][k]) / 2
            local = r.T @ axis
            result[bone] = to_matrix(np.concatenate([[np.cos(a)], local * np.sin(a)]))
    for k in range(3):
        bone = f"thumb_0{k + 1}_{side}"
        r = rest[bone][:3, :3]
        a = np.radians(thumb * (0.6 if k == 0 else 1)) / 2
        local = r.T @ (frame @ np.array([-0.25, -0.35, 0.9]))
        result[bone] = to_matrix(np.concatenate([[np.cos(a)], local / np.linalg.norm(local) * np.sin(a)]))
    return result


def reach(world, rest, side, wrist, hand, pole):
    """Two-bone IK: put a hand at world position/orientation, elbow towards `pole`."""
    upper, lower, end = (f"{b}_{side}" for b in ("upperarm", "lowerarm", "hand"))
    a = world[upper][:, :3, 3]
    l1 = np.linalg.norm(rest[lower][:3, 3] - rest[upper][:3, 3])
    l2 = np.linalg.norm(rest[end][:3, 3] - rest[lower][:3, 3])
    d = wrist - a
    distance = np.linalg.norm(d, axis=1, keepdims=True)
    reachable = np.minimum(distance, (l1 + l2) * 0.985)
    d = d / distance
    wrist = a + d * reachable
    side_vector = pole - d * (pole * d).sum(1, keepdims=True)
    side_vector /= np.linalg.norm(side_vector, axis=1, keepdims=True)
    cosine = (l1 ** 2 + reachable ** 2 - l2 ** 2) / (2 * l1 * reachable)
    elbow = a + d * l1 * cosine + side_vector * l1 * np.sqrt(np.maximum(0, 1 - cosine ** 2))
    def basis(y, x):
        y = y / np.linalg.norm(y, axis=-1, keepdims=True)
        z = np.cross(x, y)
        z = z / np.linalg.norm(z, axis=-1, keepdims=True)
        return np.stack([np.cross(y, z), y, z], -1)
    normal = np.cross(elbow - a, wrist - elbow)
    # The rest pose is nearly straight, so its hinge comes from the hand: elbows fold towards the front.
    rest_a, rest_b, rest_c = (rest[b][:3, 3] for b in (upper, lower, end))
    rest_normal = np.cross(rest_c - rest_a, np.array([0, 0, 1.0]))
    for bone, start, stop, ra, rb in ((upper, a, elbow, rest_a, rest_b), (lower, elbow, wrist, rest_b, rest_c)):
        turn = basis(stop - start, normal) @ basis(rb - ra, rest_normal).T
        world[bone][:, :3, :3] = turn @ rest[bone][:3, :3]
        world[bone][:, :3, 3] = start
    world[end][:, :3, :3] = hand
    world[end][:, :3, 3] = wrist


GRIP = {"index": (18, 35, 25), "middle": (62, 75, 45), "ring": (66, 78, 48), "pinky": (68, 80, 50)}
WRAP = {"index": (42, 48, 30), "middle": (48, 52, 32), "ring": (52, 54, 34), "pinky": (54, 56, 36)}
CLAW = {"index": (12, 38, 34), "middle": (20, 42, 36), "ring": (28, 46, 38), "pinky": (30, 50, 40)}


def hold(pose, rest, bones, parents, weapon, carry=False):
    """Rest both hands on a gun in front of the chest; carry = muzzle down across the body for sprinting. Returns world matrices including the socket."""
    fingers = {**curls(rest, "r", GRIP, 26), **curls(rest, "l", WRAP if weapon == "rifle" else GRIP, 24)}
    world = forward(pose, rest, bones, parents, fingers)
    count = len(pose.pelvis)
    chest = world["spine_03"]
    shoulders = (world["upperarm_l"][:, :3, 3] + world["upperarm_r"][:, :3, 3]) / 2
    # The gun follows the chest but keeps pointing forward, like a trained stance.
    sway = to_matrix(nlerp(np.repeat([[1.0, 0, 0, 0]], count, 0), to_quaternion(chest[:, :3, :3] @ rest["spine_03"][:3, :3].T), np.full((count, 1), 0.16)))
    pitch, yaw = (6, 4) if weapon == "rifle" else (4, 2)
    place = np.array([-0.085, -0.135, 0.265]) if weapon == "rifle" else np.array([-0.03, -0.09, 0.42])
    if carry:
        pitch, yaw, place = (30, 38, np.array([-0.115, -0.225, 0.235])) if weapon == "rifle" else (34, 16, np.array([-0.04, -0.22, 0.33]))
    gun = sway @ rotate_y(np.radians(yaw)) @ axis_matrix("X", np.array(float(pitch)))
    origin = shoulders + np.einsum("tij,j->ti", sway, place)
    def hand(side, along, palm, offset):
        along = np.array(along, float) / np.linalg.norm(along)
        palm = np.array(palm, float) - along * (along @ np.array(palm, float))
        palm /= np.linalg.norm(palm)
        goal = np.stack([along, palm, np.cross(along, palm)], 1)
        turn = goal @ hand_frame(rest, side).T
        return gun @ turn @ rest[f"hand_{side}"][:3, :3], origin + np.einsum("tij,j->ti", gun, np.array(offset))
    right, right_at = hand("r", (0.12, -0.18, 1), (1, 0.1, -0.1), (-0.036, -0.012, -0.075))
    if weapon == "rifle":
        left, left_at = hand("l", (-0.55, 0.22, 0.8), (-0.45, 1, -0.1), (0.058, 0.0, 0.155))
    else:
        left, left_at = hand("l", (-0.35, -0.12, 1), (-1, 0.05, 0.1), (0.042, -0.035, -0.055))
    ones = np.ones((count, 1))
    reach(world, rest, "r", right_at, right, ones * np.array([-0.75, -1, -0.25]))
    reach(world, rest, "l", left_at, left, ones * np.array([0.55, -1, -0.1]))
    for bone in bones:
        parent = parents[bone]
        if bone in fingers or (parent and parent.startswith("hand_")):
            local = np.linalg.inv(rest[parent]) @ rest[bone]
            world[bone] = world[parent] @ local
            if bone in fingers:
                world[bone][:, :3, :3] = world[bone][:, :3, :3] @ fingers[bone]
    socket = np.broadcast_to(np.eye(4), (count, 4, 4)).copy()
    socket[:, :3, :3], socket[:, :3, 3] = gun, origin
    # A real wrist can be a little short of the ideal grip; let the gun follow the hand that holds it.
    socket[:, :3, 3] += world["hand_r"][:, :3, 3] - right_at
    world["weapon"] = socket
    return world


# ------------------------------------------------------------------ procedural layers on top of the captures
def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def turn_between(a, b):
    """Vectorised smallest rotation taking directions a to directions b."""
    a, b = np.broadcast_arrays(unit(a), unit(b))
    v, c = np.cross(a, b), (a * b).sum(-1)[..., None, None]
    k = np.zeros(v.shape[:-1] + (3, 3))
    k[..., 0, 1], k[..., 0, 2], k[..., 1, 2] = -v[..., 2], v[..., 1], -v[..., 0]
    k[..., 1, 0], k[..., 2, 0], k[..., 2, 1] = v[..., 2], -v[..., 1], v[..., 0]
    return np.eye(3) + k + k @ k / np.maximum(1 + c, 1e-6)


def about(axis, degrees):
    """Rotation matrices about a fixed axis for an array of angles."""
    axis = unit(axis)
    a = np.radians(np.asarray(degrees, float))[..., None] / 2
    return to_matrix(np.concatenate([np.cos(a), axis * np.sin(a)], -1))


def curve(keys, t):
    """Smooth interpolation through (time, value) keys without overshoot; values may be vectors."""
    x = np.array([k[0] for k in keys], float)
    y = np.array([np.atleast_1d(k[1]) for k in keys], float)
    slope = np.diff(y, axis=0) / np.diff(x)[:, None]
    m = np.zeros_like(y)
    inner = slope[:-1] * slope[1:] > 0
    m[1:-1] = np.where(inner, 2 * slope[:-1] * slope[1:] / np.where(inner, slope[:-1] + slope[1:], 1), 0)
    i = np.clip(np.searchsorted(x, t, side="right") - 1, 0, len(x) - 2)
    h = (x[i + 1] - x[i])[:, None]
    u = np.clip((t - x[i])[:, None] / h, 0, 1)
    out = (2 * u ** 3 - 3 * u ** 2 + 1) * y[i] + (u ** 3 - 2 * u ** 2 + u) * h * m[i] + (-2 * u ** 3 + 3 * u ** 2) * y[i + 1] + (u ** 3 - u ** 2) * h * m[i + 1]
    return out[:, 0] if out.shape[1] == 1 else out


def aim(pose, rest, bone, direction, weight):
    """Swing a limb segment towards a world direction, keeping (1 - weight) of the captured motion; the rest of the limb follows."""
    child, _ = limb_child(bone)
    offset = rest[bone][:3, :3].T @ (rest[child][:3, 3] - rest[bone][:3, 3])
    now = unit(pose.rotation[bone] @ offset)
    goal = unit(now * (1 - weight) + unit(direction) * weight)
    swing = turn_between(now, goal)
    chain = {"upperarm": ("upperarm", "lowerarm", "hand"), "lowerarm": ("lowerarm", "hand"), "hand": ("hand",)}[bone[:-2]]
    for part in chain:
        pose.rotation[part + bone[-2:]] = swing @ pose.rotation[part + bone[-2:]]


def two_bone(world, rest, chain, target, end, pole, hinge=1.0, ease=0.05):
    """IK for a limb: end joint at `target` with world rotation `end`, middle joint towards `pole`. hinge: +1 folds forwards (arm), -1 backwards (leg)."""
    upper, lower, tip = chain
    a = world[upper][:, :3, 3].copy()
    l1 = np.linalg.norm(rest[lower][:3, 3] - rest[upper][:3, 3])
    l2 = np.linalg.norm(rest[tip][:3, 3] - rest[lower][:3, 3])
    d = target - a
    distance = np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-6)
    # Ease into full extension instead of snapping straight.
    limit, soft = (l1 + l2) * (0.99 if ease > 0.02 else 0.9995), (l1 + l2) * ease
    reachable = np.where(distance > limit - soft, limit - soft * np.exp(-np.maximum(distance - (limit - soft), 0) / soft), distance)
    reachable = np.maximum(reachable, abs(l1 - l2) + 0.02)
    d = d / distance
    target = a + d * reachable
    side = unit(np.broadcast_to(pole, d.shape) - d * (pole * d).sum(1, keepdims=True))
    cosine = np.clip((l1 ** 2 + reachable ** 2 - l2 ** 2) / (2 * l1 * reachable), -1, 1)
    middle = a + d * l1 * cosine + side * l1 * np.sqrt(1 - cosine ** 2)

    def basis(y, x):
        y = unit(y)
        z = unit(np.cross(x, y))
        return np.stack([np.cross(y, z), y, z], -1)
    normal = -np.cross(d, side)
    ra, rb, rc = (rest[b][:3, 3] for b in chain)
    rest_normal = np.cross(rc - ra, np.array([0, 0, hinge]))
    for bone, start, stop, r0, r1 in ((upper, a, middle, ra, rb), (lower, middle, target, rb, rc)):
        turn = basis(stop - start, normal) @ basis(r1 - r0, rest_normal).T
        world[bone][:, :3, :3] = turn @ rest[bone][:3, :3]
        world[bone][:, :3, 3] = start
    world[tip][:, :3, :3] = end
    world[tip][:, :3, 3] = target


def rebuild(world, rest, bones, parents, roots, fingers):
    """Re-derive everything below the given bones after IK moved them."""
    below = set(roots)
    for bone in bones:
        parent = parents[bone]
        if parent in below and bone not in roots:
            world[bone] = world[parent] @ (np.linalg.inv(rest[parent]) @ rest[bone])
            if bone in fingers:
                world[bone][:, :3, :3] = world[bone][:, :3, :3] @ fingers[bone]
            below.add(bone)


def capture(world, index=0):
    """Freeze one frame of world matrices as a pose."""
    names = [b for b in STYLE if b in world]
    return Pose({b: world[b][index:index + 1, :3, :3].copy() for b in names}, world["pelvis"][index:index + 1, :3, 3].copy())


def repeat(pose, count):
    return Pose({b: np.repeat(r[:1], count, 0) for b, r in pose.rotation.items()}, np.repeat(pose.pelvis[:1], count, 0))


def hand_turn(rest, side, along, palm):
    """World rotation of a hand from its finger direction and palm normal (arrays over time)."""
    along = unit(along)
    palm = unit(palm - along * (along * palm).sum(-1, keepdims=True))
    goal = np.stack([along, palm, np.cross(along, palm)], -1)
    return goal @ hand_frame(rest, side).T @ rest[f"hand_{side}"][:3, :3]


def lowest(world, rest):
    feet = [world[b][:, 1, 3] - rest[b][1, 3] for b in ("foot_l", "foot_r", "ball_l", "ball_r")]
    return np.min([world[b][:, 1, 3] - r for b, r in RADIUS.items()] + feet, axis=0)


SIGN = {"l": 1.0, "r": -1.0}  # +X is the character's left
SPINE = (("pelvis", 0.25), ("spine_01", 0.5), ("spine_02", 0.75), ("spine_03", 1.0), ("neck_01", 0.9), ("head", 0.55),
         ("clavicle_l", 1.0), ("clavicle_r", 1.0), ("upperarm_l", 1.0), ("upperarm_r", 1.0), ("lowerarm_l", 1.0), ("lowerarm_r", 1.0), ("hand_l", 1.0), ("hand_r", 1.0))


def lean(pose, pitch=0.0, yaw=0.0, roll=0.0):
    """Bend the trunk progressively: pitch forwards, yaw to the left, roll to the left (degrees over time)."""
    count = len(pose.pelvis)
    pitch, yaw, roll = (np.broadcast_to(np.asarray(v, float), (count,)) for v in (pitch, yaw, roll))
    for bone, share in SPINE:
        turn = about([0, 1, 0], yaw * share) @ about([0, 0, 1], -roll * share) @ about([1, 0, 0], pitch * share)
        pose.rotation[bone] = turn @ pose.rotation[bone]


def window(name, rest, a, b, mirror=False, blend=8, ahead=True):
    """Looped section of a capture; ahead = turn it so that the travel runs exactly along +Z."""
    pose = retarget(name, rest, np.arange(a, b + 1), mirror)
    x, _, z = pose.pelvis[-1] - pose.pelvis[0]
    if ahead and np.hypot(x, z) > 0.3:
        turn = rotate_y(-np.arctan2(x, z))
        pose = Pose({bone: turn @ r for bone, r in pose.rotation.items()}, pose.pelvis @ turn.T)
    return make_loop(pose, blend)


def slide(world, speed):
    """Mean ground speed of planted feet in m/s; 0 means no skating."""
    total, frames = 0.0, 0
    for foot in ("ball_l", "ball_r"):
        p = world[foot][:, :3, 3]
        v = np.gradient(p, axis=0) * FPS + [0, 0, speed]
        planted = p[:, 1] < np.percentile(p[:, 1], 5) + 0.012
        total += np.linalg.norm(v[planted][:, [0, 2]], axis=1).sum()
        frames += planted.sum()
    return total / max(frames, 1)


# ------------------------------------------------------------------ infected
# Every body moves in its own way, taken from people acting out injuries, age and drink: (clip, first frame, last frame).
GAITS = {
    "infected-worker": dict(idle=("LimpRight_ID", 600, 693), walk=("LimpRight_FW", 271, 369), run=("Heavyset_FR", 391, 421), lean=(9, 6), limp="l", reach="r"),
    "infected-clerk": dict(idle=("Old_ID", 945, 1062), walk=("BentForward_FW", 1385, 1452), run=("BentForward_FR", 248, 268), lean=(-7, -10), limp="r", reach="l"),
    "infected-local": dict(idle=("Depressed_ID", 751, 876), walk=("Depressed_FW", 350, 444), run=("Depressed_FR", 266, 295), lean=(8, 7), limp="r", reach="l"),
    "infected-tourist": dict(idle=("LeanLeft_ID", 627, 776), walk=("Drunk_FW", 1409, 1483), run=("Drunk_FR", 412, 435), lean=(10, 5), limp="l", reach="r"),
}


def loose_arms(pose, rest, gait, reaching):
    """One arm hangs dead, the other gropes ahead; both keep a share of the captured swing."""
    t = np.linspace(0, 2 * np.pi, len(pose.pelvis))
    one = np.ones_like(t)
    limp, active = gait["limp"], gait["reach"]
    s, a = SIGN[limp], SIGN[active]
    if reaching:
        aim(pose, rest, f"upperarm_{active}", np.stack([a * 0.22 + 0.05 * np.sin(t), -0.80 + 0.16 * np.sin(t + 1), one], 1), 0.68)
        aim(pose, rest, f"lowerarm_{active}", np.stack([-a * 0.16 + 0.08 * np.sin(t + 0.5), -0.08 + 0.24 * np.sin(2 * t + 0.4), one], 1), 0.7)
        aim(pose, rest, f"hand_{active}", np.stack([-a * 0.1 * one, -0.45 + 0.2 * np.sin(2 * t + 1), one], 1), 0.7)
        aim(pose, rest, f"upperarm_{limp}", np.stack([s * 0.25 * one, -1 + 0.05 * np.sin(t), 0.55 + 0.1 * np.sin(t + 2)], 1), 0.6)
        aim(pose, rest, f"lowerarm_{limp}", np.stack([-s * 0.1 * one, -0.35 + 0.1 * np.sin(t + 1), one], 1), 0.6)
        return
    aim(pose, rest, f"upperarm_{limp}", np.stack([s * 0.16 + 0.03 * np.sin(t), -one, 0.10 + 0.05 * np.sin(t + 0.7)], 1), 0.45)
    aim(pose, rest, f"lowerarm_{limp}", np.stack([s * 0.03 + 0.04 * np.sin(t + 0.4), -one, 0.24 + 0.08 * np.sin(t + 0.2)], 1), 0.5)
    aim(pose, rest, f"hand_{limp}", [0, -1, 0.1], 0.5)
    aim(pose, rest, f"upperarm_{active}", np.stack([a * 0.24 * one, -one, 0.18 + 0.05 * np.sin(t)], 1), 0.3)
    aim(pose, rest, f"lowerarm_{active}", np.stack([-a * 0.05 * one, -0.8 + 0.06 * np.sin(t), 0.75 * one], 1), 0.45)
    aim(pose, rest, f"hand_{active}", [0, -1, 0.35], 0.5)


def look_ahead(pose, rest, amount=0.6):
    """Lift the face out of a slouch so the eyes stay on the prey."""
    forwards = (pose.rotation["head"] @ np.linalg.inv(rest["head"][:3, :3]))[:, :, 2]
    correction = -(np.degrees(np.arctan2(-forwards[:, 1], forwards[:, 2])) - 6) * amount
    pose.rotation["neck_01"] = about([1, 0, 0], correction * 0.45) @ pose.rotation["neck_01"]
    pose.rotation["head"] = about([1, 0, 0], correction) @ pose.rotation["head"]


def act(base, rest, bones, parents, fingers, seconds, body, hands=None, steps=None, scale=1.0):
    """Authored action on top of a standing pose: trunk curves plus IK tracks for hands and feet."""
    count = int(round(seconds * FPS)) + 1
    t = np.linspace(0, seconds, count)
    pose = repeat(base, count)
    start = forward(repeat(base, 1), rest, bones, parents, fingers)
    lean(pose, *(curve(body[k], t) if k in body else 0.0 for k in ("pitch", "yaw", "roll")))
    pose.pelvis = pose.pelvis + curve(body["shift"], t) * scale
    if "head" in body:
        turn = about([1, 0, 0], curve(body["head"], t))
        pose.rotation["head"], pose.rotation["neck_01"] = turn @ pose.rotation["head"], turn @ pose.rotation["neck_01"]
    world = forward(pose, rest, bones, parents, fingers)
    for side, keys in (hands or {}).items():
        ease = curve([(0, 0), (keys[0][0], 1), (keys[-1][0], 1), (seconds, 0)], t)[:, None]
        goal = curve([(k[0], np.array(k[1]) * scale) for k in keys], t)
        free = world[f"hand_{side}"][:, :3, 3].copy()
        turn = hand_turn(rest, side, curve([(k[0], k[2]) for k in keys], t), curve([(k[0], k[3]) for k in keys], t))
        turn = to_matrix(nlerp(to_quaternion(world[f"hand_{side}"][:, :3, :3]), to_quaternion(turn), ease))
        two_bone(world, rest, [f"{b}_{side}" for b in ("upperarm", "lowerarm", "hand")], free * (1 - ease) + goal * ease, turn, np.array([SIGN[side] * 0.9, -0.7, -0.25]))
    for side in "lr":
        foot = start[f"foot_{side}"][0]
        goal = np.repeat(foot[None, :3, 3], count, 0)
        if steps and side in steps:
            goal = goal + curve(steps[side], t) * scale
        two_bone(world, rest, [f"{b}_{side}" for b in ("thigh", "calf", "foot")], goal, np.repeat(foot[None, :3, :3], count, 0), np.array([SIGN[side] * 0.12, 0, 1.0]), -1.0)
    rebuild(world, rest, bones, parents, {"hand_l", "hand_r", "foot_l", "foot_r"}, fingers)
    return world


def step_forward(reach, back, seconds):
    return [(0, (0, 0, 0)), (0.10, (0, 0, 0)), (0.22, (0, 0.07, reach * 0.55)), (0.34, (0, 0, reach)), (back, (0, 0, reach)), (back + 0.17, (0, 0.05, reach * 0.5)), (seconds - 0.06, (0, 0, 0)), (seconds, (0, 0, 0))]


def swipe(side, base, rest, bones, parents, fingers, scale):
    """Step in and claw across with one arm; the blow lands at STRIKE_TIME (0.36 s)."""
    s, other = SIGN[side], "r" if side == "l" else "l"
    body = dict(
        pitch=[(0, 0), (0.17, -7), (0.36, 21), (0.5, 27), (1.05, 0)],
        yaw=[(0, 0), (0.19, 26 * s), (0.36, -24 * s), (0.5, -35 * s), (1.05, 0)],
        roll=[(0, 0), (0.18, -6 * s), (0.4, 7 * s), (1.05, 0)],
        head=[(0, 0), (0.2, 4), (0.4, -16), (0.6, -14), (1.05, 0)],
        shift=[(0, (0, 0, 0)), (0.15, (0, -0.02, -0.05)), (0.36, (0, -0.08, 0.24)), (0.52, (0, -0.10, 0.27)), (0.75, (0, -0.05, 0.16)), (1.05, (0, 0, 0))])
    hands = {
        side: [(0.19, (0.42 * s, 1.60, 0.02), (0.1 * s, 0.75, 0.6), (-0.3 * s, -0.4, 1)),
               (0.30, (0.30 * s, 1.55, 0.52), (-0.1 * s, 0.25, 1), (-0.4 * s, -0.9, 0.2)),
               (0.36, (0.10 * s, 1.36, 0.80), (-0.35 * s, -0.25, 1), (-0.5 * s, -0.8, -0.1)),
               (0.50, (-0.20 * s, 0.98, 0.66), (-0.7 * s, -0.7, 0.5), (-0.3 * s, -0.5, -0.7)),
               (0.70, (0.0, 0.85, 0.46), (-0.3 * s, -0.9, 0.4), (-0.6 * s, -0.2, -0.6))],
        other: [(0.24, (-0.24 * s, 1.18, 0.40), (0.05 * s, 0.15, 1), (0.4 * s, -0.9, 0)),
                (0.42, (-0.26 * s, 1.20, 0.60), (0.1 * s, -0.1, 1), (0.4 * s, -0.9, 0)),
                (0.70, (-0.24 * s, 1.0, 0.44), (0.05 * s, -0.5, 1), (0.5 * s, -0.7, -0.3))]}
    return act(base, rest, bones, parents, fingers, 1.05, body, hands, {side: step_forward(0.34, 0.62, 1.05)}, scale)


TOOL_CONTACT = 0.62  # seconds into AttackTool when the wrench head lands
CHARGE = dict(hits=(0.55, 1.05), start=0.25, end=1.45, distance=2.0)  # AttackCharge: two blows while closing in


def wrench_hand(rest):
    """Right fist closed on the wrench; keys give the forearm direction and the angle of the handle to it."""
    fingers = curls(rest, "r", GRIP, 26)
    # The handle runs out of the thumb side of the fist, see the wrench in src/characters.js.
    frame = hand_frame(rest, "r")
    thumb = rest["index_01_r"][:3, 3] - rest["pinky_01_r"][:3, 3]
    sign = 1.0 if frame[:, 2] @ thumb > 0 else -1.0

    def fist(t, wrist, along, angle, axis=(1.0, 0, 0)):
        # The fist's shape fixes the handle at about 90 degrees to `along`; the angle only says which way it sticks out.
        # Building every key's palm from the same axis keeps the fist from rolling over between keys.
        a, k, phi = unit(along), unit(axis), np.radians(-angle)
        tool = a * np.cos(phi) + np.cross(k, a) * np.sin(phi) + k * (k @ a) * (1 - np.cos(phi))
        return (t, wrist, along, tuple(sign * np.cross(tool, a)))

    def head(world, time, scale):
        k = int(round(time * FPS))
        hand = world["hand_r"][k]
        grip = hand[:3, 3] * 0.42 + world["middle_02_r"][k][:3, 3] * 0.58
        return grip + unit(hand[:3, :3] @ rest["hand_r"][:3, :3].T @ thumb) * 0.47 * scale
    return fingers, fist, head


def tool_swing(base, rest, bones, parents, fingers, scale):
    """One-handed overhead blow with a long wrench in the right fist: cock it over the shoulder, step in with the
    left foot, unwind hips and chest, strike forwards and down at arm's length and follow through to the left hip."""
    grip, fist, head = wrench_hand(rest)
    fingers = {**fingers, **grip}
    c = TOOL_CONTACT
    body = dict(
        pitch=[(0, 0), (0.40, -9), (0.50, -10), (c, 18), (c + 0.14, 26), (1.05, 10), (1.5, 0)],
        yaw=[(0, 0), (0.40, -32), (0.50, -36), (c, 8), (c + 0.16, 30), (1.05, 12), (1.5, 0)],
        roll=[(0, 0), (0.40, 6), (0.50, 7), (c, -5), (c + 0.16, -8), (1.5, 0)],
        head=[(0, 0), (0.40, 7), (0.50, 8), (c, -12), (c + 0.16, -16), (1.05, -6), (1.5, 0)],
        shift=[(0, (0, 0, 0)), (0.40, (0.02, -0.02, -0.08)), (0.50, (0.02, -0.03, -0.10)), (c, (0, -0.09, 0.30)),
               (c + 0.16, (-0.03, -0.12, 0.36)), (1.05, (0, -0.06, 0.18)), (1.5, (0, 0, 0))])
    hands = {
        "r": [fist(0.14, (-0.30, 1.32, 0.18), (0.05, 0.6, 0.8), 90),
              fist(0.40, (-0.28, 1.66, -0.12), (0.05, 0.95, 0.25), 95),
              fist(0.50, (-0.26, 1.70, -0.17), (0.05, 0.95, 0.20), 100),
              fist(0.57, (-0.18, 1.72, 0.35), (0.05, 0.75, 0.65), 85),
              fist(c, (-0.08, 1.24, 0.95), (0.0, -0.95, 0.3), 90),
              fist(c + 0.10, (0.04, 1.0, 0.80), (0.2, -0.85, 0.45), 70),
              fist(0.95, (0.08, 0.95, 0.45), (0.2, -0.9, 0.3), 80)],
        "l": [(0.30, (0.30, 1.24, 0.40), (0.1, -0.15, 1), (0.1, -1, 0)),
              (0.50, (0.32, 1.28, 0.42), (0.1, -0.1, 1), (0.1, -1, 0)),
              (c + 0.04, (0.34, 1.02, -0.02), (0.2, -0.8, -0.3), (-0.9, 0.1, 0)),
              (1.05, (0.26, 1.0, 0.12), (0.1, -0.9, 0.3), (-0.9, 0, 0.2))]}
    steps = {"l": [(0, (0, 0, 0)), (0.46, (0, 0, 0)), (0.54, (0, 0.08, 0.28)), (c, (0, 0, 0.55)), (1.12, (0, 0, 0.55)),
                   (1.30, (0, 0.05, 0.27)), (1.45, (0, 0, 0)), (1.5, (0, 0, 0))]}
    world = act(base, rest, bones, parents, fingers, 1.5, body, hands, steps, scale)
    print("    AttackTool wrench head", np.round(head(world, c, scale), 2))
    return world


def tool_charge(base, rest, bones, parents, fingers, scale):
    """Rush in two long strides and bring the wrench down on each planted foot. Authored travelling forwards, then
    the travel is taken out again: the game moves the body along the same smoothstep (CHARGE start/end/distance)."""
    grip, fist, head = wrench_hand(rest)
    fingers = {**fingers, **grip}
    h1, h2 = CHARGE["hits"]
    body = dict(
        pitch=[(0, 0), (0.28, -6), (h1, 18), (0.70, 14), (0.82, 4), (h2, 20), (1.20, 22), (1.6, 0)],
        yaw=[(0, 0), (0.28, -30), (h1, 10), (0.66, 22), (0.84, -24), (h2, 12), (1.20, 24), (1.6, 0)],
        roll=[(0, 0), (0.28, 5), (h1, -5), (0.84, 4), (h2, -6), (1.6, 0)],
        head=[(0, 0), (0.28, 6), (h1, -12), (0.84, -2), (h2, -14), (1.6, 0)],
        shift=[(0, (0, 0, 0)), (0.28, (0.02, -0.02, -0.06)), (h1, (0, -0.07, 0.40)), (0.80, (-0.02, -0.03, 0.74)),
               (h2, (0, -0.08, 1.02)), (1.20, (0, -0.08, 1.14)), (1.45, (0, -0.02, 1.30)), (1.6, (0, 0, 1.30))])
    # Keys are written for 1.3 m of travel; longer charges stretch every stride and the pelvis with them.
    stretch = CHARGE["distance"] / 1.3
    body["shift"] = [(t, (x, y, z * stretch)) for t, (x, y, z) in body["shift"]]
    shift = lambda t: curve(body["shift"], np.array([t]))[0][2]
    ahead = lambda t, p: (p[0], p[1], p[2] + shift(t))
    hands = {
        "r": [fist(0.05, ahead(0.05, (-0.30, 1.30, 0.15)), (0.05, 0.6, 0.8), 90),
              fist(0.28, ahead(0.28, (-0.28, 1.66, -0.12)), (0.05, 0.95, 0.25), 95),
              fist(0.47, ahead(0.47, (-0.18, 1.72, 0.32)), (0.05, 0.75, 0.65), 85),
              fist(h1, ahead(h1, (-0.08, 1.22, 0.62)), (0.0, -0.95, 0.3), 90),
              fist(0.65, ahead(0.65, (0.02, 0.98, 0.45)), (0.15, -0.9, 0.4), 72),
              fist(0.84, ahead(0.84, (-0.28, 1.62, -0.08)), (0.05, 0.95, 0.25), 95),
              fist(0.97, ahead(0.97, (-0.18, 1.72, 0.30)), (0.05, 0.75, 0.65), 85),
              fist(h2, ahead(h2, (-0.06, 1.20, 0.62)), (0.0, -0.95, 0.3), 90),
              fist(1.18, ahead(1.18, (0.06, 0.96, 0.42)), (0.25, -0.9, 0.35), 72),
              fist(1.38, ahead(1.38, (-0.10, 1.0, 0.25)), (0.1, -0.9, 0.4), 85)],
        "l": [(0.25, ahead(0.25, (0.30, 1.24, 0.40)), (0.1, -0.15, 1), (0.1, -1, 0)),
              (h1 + 0.05, ahead(h1 + 0.05, (0.32, 1.02, -0.02)), (0.2, -0.8, -0.3), (-0.9, 0.1, 0)),
              (0.84, ahead(0.84, (0.30, 1.22, 0.38)), (0.1, -0.15, 1), (0.1, -1, 0)),
              (h2 + 0.05, ahead(h2 + 0.05, (0.32, 1.02, -0.02)), (0.2, -0.8, -0.3), (-0.9, 0.1, 0)),
              (1.38, ahead(1.38, (0.26, 1.0, 0.12)), (0.1, -0.9, 0.3), (-0.9, 0, 0.2))]}
    steps = {"l": [(0, (0, 0, 0)), (0.28, (0, 0, 0)), (0.40, (0, 0.10, 0.35)), (0.52, (0, 0, 0.70)), (1.22, (0, 0, 0.70)),
                   (1.33, (0, 0.07, 1.0)), (1.45, (0, 0, 1.30)), (1.6, (0, 0, 1.30))],
             "r": [(0, (0, 0, 0)), (0.66, (0, 0, 0)), (0.82, (0, 0.12, 0.65)), (1.02, (0, 0, 1.30)), (1.6, (0, 0, 1.30))]}
    steps = {side: [(t, (x, y, z * stretch)) for t, (x, y, z) in keys] for side, keys in steps.items()}
    world = act(base, rest, bones, parents, fingers, 1.6, body, hands, steps, scale)
    t = np.linspace(0, 1.6, len(world["pelvis"]))
    u = np.clip((t - CHARGE["start"]) / (CHARGE["end"] - CHARGE["start"]), 0, 1)
    travel = CHARGE["distance"] * scale * u * u * (3 - 2 * u)
    for bone in world:
        world[bone][:, 2, 3] -= travel
    for hit in (h1, h2):
        k = int(round(hit * FPS))
        print(f"    AttackCharge hit {hit}: wrench head", np.round(head(world, hit, scale), 2), "after travelling", round(travel[k], 2))
    return world


def grab(base, rest, bones, parents, fingers, scale):
    """Both hands clutch at the shoulders and drag the prey towards the teeth."""
    body = dict(
        pitch=[(0, 0), (0.16, -5), (0.36, 22), (0.62, 32), (1.15, 0)], yaw=[(0, 0), (0.3, 7), (0.7, -6), (1.15, 0)],
        head=[(0, 0), (0.3, -20), (0.55, -30), (0.72, -8), (1.15, 0)],
        shift=[(0, (0, 0, 0)), (0.15, (0, -0.02, -0.04)), (0.36, (0, -0.07, 0.24)), (0.62, (0, -0.10, 0.30)), (1.15, (0, 0, 0))])
    hands = {side: [(0.16, (0.27 * s, 1.14, 0.30), (0, 0.5, 1), (-0.2 * s, -1, 0.3)), (0.36, (0.17 * s, 1.40, 0.82), (-0.1 * s, 0.05, 1), (-0.5 * s, -0.9, 0)),
                    (0.60, (0.13 * s, 1.24, 0.58), (-0.4 * s, -0.4, 1), (-0.7 * s, -0.6, -0.3)), (0.85, (0.2 * s, 1.0, 0.42), (-0.1 * s, -0.7, 0.8), (-0.6 * s, -0.5, -0.4))] for side, s in SIGN.items()}
    return act(base, rest, bones, parents, fingers, 1.15, body, hands, {"r": step_forward(0.33, 0.74, 1.15)}, scale)


def bite(base, rest, bones, parents, fingers, scale):
    """No arms left: throw the whole trunk forwards, teeth first."""
    body = dict(
        pitch=[(0, 0), (0.17, -12), (0.36, 36), (0.5, 40), (1.0, 0)], yaw=[(0, 0), (0.2, -10), (0.38, 8), (1.0, 0)],
        head=[(0, 0), (0.2, -14), (0.36, -34), (0.48, -12), (1.0, 0)],
        shift=[(0, (0, 0, 0)), (0.16, (0, -0.03, -0.07)), (0.36, (0, -0.08, 0.30)), (0.52, (0, -0.09, 0.30)), (1.0, (0, 0, 0))])
    return act(base, rest, bones, parents, fingers, 1.0, body, None, {"l": step_forward(0.36, 0.6, 1.0)}, scale)


PRONE = {"pelvis": 84, "spine_01": 77, "spine_02": 65, "spine_03": 50, "neck_01": 34, "head": 10, "clavicle_l": 50, "clavicle_r": 50,
         "upperarm_l": 50, "upperarm_r": 50, "lowerarm_l": 50, "lowerarm_r": 50, "hand_l": 50, "hand_r": 50,
         "thigh_l": 91, "thigh_r": 91, "calf_l": 93, "calf_r": 93, "foot_l": 150, "foot_r": 150, "ball_l": 158, "ball_r": 158}
CHEST = ("spine_03", "clavicle_l", "clavicle_r", "upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "hand_l", "hand_r")


def prone(rest, count, flatten=0.0):
    """Face down with the chest propped up; flatten = 1 lies completely flat."""
    pitch = {b: a + (88 - a) * flatten if a < 88 else a for b, a in PRONE.items()}
    pose = Pose({b: np.repeat((about([1, 0, 0], np.array([a]))[0] @ rest[b][:3, :3])[None], count, 0) for b, a in pitch.items()}, np.zeros((count, 3)))
    pose.pelvis[:, 1] = 0.13
    return pose


def crawl(rest, bones, parents, fingers, scale, arms, seconds, speed):
    """Drag a legless body along: each hand reaches, plants and pulls; the trunk twists and surges with it."""
    count = int(round(seconds * FPS)) + 1
    u = np.linspace(0, 1, count)
    phase = 2 * np.pi * u
    pose = prone(rest, count)
    pulls = 2 if arms == "lr" else 1
    lead = 0.5 if arms == "r" else 0.0
    swing = np.sin(phase - 2 * np.pi * lead)  # +1 while the left hand reaches
    effort = {"lr": 1.0, "l": 1.15, "r": 1.15, "": 0.8}[arms]

    def body(names, yaw, roll, pitch=0.0):
        for b in names:
            pose.rotation[b] = about([0, 1, 0], np.broadcast_to(yaw, (count,))) @ about([0, 0, 1], np.broadcast_to(roll, (count,))) @ about([1, 0, 0], np.broadcast_to(pitch, (count,))) @ pose.rotation[b]
    heave = np.cos(phase * pulls + 0.6)
    body(("pelvis",), 9 * effort * swing, -6 * swing)
    body(("spine_01",), 3 * effort * swing, -2 * swing)
    body(("spine_02",), -6 * effort * swing, 5 * swing, 2 * heave)
    body(CHEST, -13 * effort * swing, 9 * swing, 3 * heave)
    body(("neck_01",), -4 * swing, 4 * swing, 2 * heave)
    body(("head",), 3 * np.sin(phase + 0.9), 5 * np.sin(phase + 0.5), 4 * np.sin(phase * pulls))
    for side, s in SIGN.items():
        # The legs trail like dead weight, half a beat behind the hips.
        drag = np.sin(phase - 2 * np.pi * lead - 0.9)
        kick = np.maximum(0, np.sin(phase + (0 if side == "r" else np.pi))) ** 2
        body((f"thigh_{side}", f"calf_{side}", f"foot_{side}", f"ball_{side}"), 5 * -s + 6 * drag, 0)
        body((f"calf_{side}", f"foot_{side}", f"ball_{side}"), 6 * s * kick, 0, 7 * kick)
    travel = speed * seconds
    pose.pelvis[:, 0] = 0.025 * scale * swing
    pose.pelvis[:, 1] = (0.128 + 0.012 * np.cos(phase * pulls)) * scale
    pose.pelvis[:, 2] = travel / pulls * 0.10 * np.sin(phase * pulls - 2.4) - 0.35 * scale  # the origin sits under the chest
    world = forward(pose, rest, bones, parents, fingers)
    duty = 0.62
    for side, s in SIGN.items():
        centre = world[f"upperarm_{side}"][:, :3, 3].mean(0)
        if side in arms:
            p = (u - (0.5 if side == "r" else 0.0)) % 1  # 0 = the hand leaves the ground
            stroke = travel * duty
            front = centre[2] + 0.30 * scale + stroke * 0.5
            lift = np.clip(p / (1 - duty), 0, 1)
            pull = np.clip((p - (1 - duty)) / duty, 0, 1)
            airborne = p < 1 - duty
            arc = np.sin(np.pi * lift) * airborne
            z = np.where(airborne, front - stroke + stroke * lift * lift * (3 - 2 * lift), front - stroke * pull)
            goal = np.stack([s * (0.24 + 0.05 * arc) * scale, (0.035 + 0.13 * arc) * scale, z], 1)
            along = np.array([-0.12 * s, -0.12, 1.0]) + arc[:, None] * np.array([0, -0.7, 0])
        else:
            goal = np.stack([np.full(count, centre[0] + s * 0.16 * scale), np.full(count, 0.045), centre[2] + (-0.30 + 0.03 * np.sin(phase)) * scale], 1)
            along = np.repeat([[0.1 * s, -0.1, -1.0]], count, 0)
        turn = hand_turn(rest, side, along, np.repeat([[0.0, -1.0, 0.0]], count, 0))
        two_bone(world, rest, [f"{b}_{side}" for b in ("upperarm", "lowerarm", "hand")], goal, turn, np.array([s, 0.55, -0.5]))
    rebuild(world, rest, bones, parents, {"hand_l", "hand_r"}, fingers)
    return world


def crawl_strike(side, rest, bones, parents, fingers, scale):
    """Prop up on one arm and claw at the legs with the other; side None bites instead."""
    seconds, count = 1.0, 31
    t = np.linspace(0, seconds, count)
    pose = prone(rest, count)
    s = SIGN.get(side, 0)
    pose.pelvis[:, 1] = 0.128 * scale
    pose.pelvis[:, 2] = (-0.35 + curve([(0, 0), (0.18, -0.05), (0.36, 0.14), (0.55, 0.13), (1.0, 0)], t)) * scale
    up = curve([(0, 0), (0.2, -14), (0.36, -10), (0.55, 4), (1.0, 0)], t)
    yaw = curve([(0, 0), (0.18, 16 * s), (0.38, -20 * s), (0.55, -22 * s), (1.0, 0)], t)
    for b, share in (("spine_01", 0.3), ("spine_02", 0.7), ("spine_03", 1.0), ("neck_01", 1.0), ("head", 0.6), ("clavicle_l", 1.0), ("clavicle_r", 1.0)):
        pose.rotation[b] = about([0, 1, 0], yaw * share) @ about([1, 0, 0], up * share) @ pose.rotation[b]
    if side is None:
        turn = about([1, 0, 0], curve([(0, 0), (0.2, -16), (0.36, 6), (0.5, 12), (1.0, 0)], t))
        for b in ("neck_01", "head"):
            pose.rotation[b] = turn @ pose.rotation[b]
    world = forward(pose, rest, bones, parents, fingers)
    shoulders = {h: world[f"upperarm_{h}"][0, :3, 3].copy() for h in SIGN}
    flat = ((0, -0.1, 1), (0, -1, 0))
    for hand, h in SIGN.items():
        planted = np.array([h * 0.25 * scale, 0.035 * scale, shoulders[hand][2] + 0.22 * scale])
        keys = [(0, planted, *flat), (1.0, planted, *flat)]
        if hand == side:
            keys[1:1] = [(0.18, np.array([h * 0.40, 0.55, 0.28]) * scale, (0, 0.7, 0.7), (-0.2 * h, -0.5, 0.9)),
                         (0.36, np.array([h * 0.06, 0.46, 0.92]) * scale, (-0.3 * h, -0.2, 1), (-0.4 * h, -0.9, 0)),
                         (0.55, np.array([-h * 0.12, 0.10, 0.70]) * scale, (-0.5 * h, -0.6, 0.7), (-0.2 * h, -0.8, -0.4)),
                         (0.80, planted + np.array([0, 0.05, 0.05]) * scale, (0, -0.4, 1), (0, -1, 0))]
        goal = curve([(k[0], k[1]) for k in keys], t)
        turn = hand_turn(rest, hand, curve([(k[0], k[2]) for k in keys], t), curve([(k[0], k[3]) for k in keys], t))
        two_bone(world, rest, [f"{b}_{hand}" for b in ("upperarm", "lowerarm", "hand")], goal, turn, np.array([h, 0.3, -0.6]))
    rebuild(world, rest, bones, parents, {"hand_l", "hand_r"}, fingers)
    return world


def weigh_down(pose, rest, bones, parents, bob, sway):
    """Take spring and waddle out of a looped gait: keep only a share of the hip bounce and of the sideways swing of hips and head.
    The feet stay exactly where the capture put them; hips move above them and the knees make up the difference."""
    before = forward(pose, rest, bones, parents, {})
    hips = pose.pelvis
    centre = hips.mean(0)
    hips[:, 1] = centre[1] + (hips[:, 1] - centre[1]) * bob
    hips[:, 0] = centre[0] + (hips[:, 0] - centre[0]) * sway
    head = before["head"][:, 0, 3]
    goal = head.mean() + (head - head.mean()) * sway
    nod = before["head"][:, 2, 3] - before["pelvis"][:, 2, 3]
    nod = nod.mean() + (nod - nod.mean()) * 0.5
    for _ in range(5):
        now = forward(pose, rest, bones, parents, {})
        arm = (now["head"][:, 1, 3] - now["pelvis"][:, 1, 3]).mean() * 0.7
        lean(pose, pitch=np.degrees((nod - now["head"][:, 2, 3] + now["pelvis"][:, 2, 3]) / arm), roll=np.degrees((goal - now["head"][:, 0, 3]) / arm))
    # Sink just far enough that every captured foot position stays within reach of the leg.
    for _ in range(12):
        after = forward(pose, rest, bones, parents, {})
        excess = 0.0
        for side in "lr":
            length = sum(np.linalg.norm(rest[b][:3, 3] - rest[a][:3, 3]) for a, b in ((f"thigh_{side}", f"calf_{side}"), (f"calf_{side}", f"foot_{side}")))
            span = np.linalg.norm(before[f"foot_{side}"][:, :3, 3] - after[f"thigh_{side}"][:, :3, 3], axis=1)
            excess = max(excess, (span - length * 0.996).max())
        if excess <= 1e-4:
            break
        hips[:, 1] -= excess
    after = forward(pose, rest, bones, parents, {})
    for side in "lr":
        thigh, calf, foot = (f"{b}_{side}" for b in ("thigh", "calf", "foot"))
        hip, knee, ankle = (before[b][:, :3, 3] for b in (thigh, calf, foot))
        pole = knee - (hip + ankle) / 2 + np.array([0, 0, 0.03])
        solved = {b: after[b].copy() for b in (thigh, calf, foot)}
        two_bone(solved, rest, (thigh, calf, foot), ankle, before[foot][:, :3, :3], pole, -1.0, ease=0.004)
        new_hip, new_knee, new_ankle = (solved[b][:, :3, 3] for b in (thigh, calf, foot))
        # Swing the captured segments instead of taking the solver's, so their twist survives.
        pose.rotation[thigh] = turn_between(knee - hip, new_knee - new_hip) @ pose.rotation[thigh]
        pose.rotation[calf] = turn_between(ankle - knee, new_ankle - new_knee) @ pose.rotation[calf]


def infected_clips(rest, bones, parents, spec):
    gait = GAITS[spec["name"]]
    scale = spec["height"] / 1.8
    fingers = {**curls(rest, "l", CLAW, 14), **curls(rest, "r", CLAW, 10)}
    rig = (rest, bones, parents, fingers)
    clips = {}

    def stand(source, reaching, sway=0.0):
        pose, speed = window(source[0], rest, *source[1:])
        t = np.linspace(0, 2 * np.pi, len(pose.pelvis))
        pitch, roll = gait["lean"]
        lean(pose, pitch + sway * 1.5 * np.sin(2 * t), sway * 2.0 * np.sin(t + 0.6), roll * SIGN[gait["limp"]] + sway * 2.2 * np.sin(t))
        pose.pelvis[:, 0] += sway * 0.018 * np.sin(t)
        look_ahead(pose, rest)
        loose_arms(pose, rest, gait, reaching)
        return pose, speed

    def finish(name, pose, speed=0, falling=False):
        ground(pose, rest, bones, parents, falling)
        clips[name] = (forward(pose, *rig), speed)
    finish("Idle", stand(gait["idle"], False, 1.0)[0])
    for reaching, suffix in ((False, ""), (True, "Reach")):
        for name in ("walk", "run"):
            pose, speed = stand(gait[name], reaching)
            weigh_down(pose, rest, bones, parents, *((0.55, 0.45) if name == "walk" else (0.42, 0.45)))
            finish(name.capitalize() + suffix, pose, speed)
    base = capture(clips["Idle"][0])
    clips["AttackR"] = (swipe("r", base, *rig, scale), 0)
    clips["AttackL"] = (swipe("l", base, *rig, scale), 0)
    clips["AttackTool"] = (tool_swing(base, *rig, scale), 0)
    clips["AttackCharge"] = (tool_charge(base, *rig, scale), 0)
    spec["marks"] = {"AttackTool": [TOOL_CONTACT], "AttackCharge": list(CHARGE["hits"])}
    spec["lunges"] = {"AttackCharge": {"start": CHARGE["start"], "end": CHARGE["end"], "distance": round(CHARGE["distance"] * scale, 3)}}
    clips["Grab"] = (grab(base, *rig, scale), 0)
    clips["Bite"] = (bite(base, *rig, scale), 0)

    for name, arms, seconds, speed in (("Crawl", "lr", 1.6, 0.62), ("CrawlL", "l", 1.5, 0.42), ("CrawlR", "r", 1.5, 0.42), ("CrawlN", "", 1.5, 0.20)):
        clips[name] = (crawl(*rig, scale, arms, seconds, speed * scale), speed * scale)
    for name, side in (("CrawlAttackL", "l"), ("CrawlAttackR", "r"), ("CrawlBite", None)):
        clips[name] = (crawl_strike(side, *rig, scale), 0)

    mirror = bool(spec["seed"] & 1)
    finish("DeathBack", warp(retarget("cmu_90_18", rest, np.arange(15, 60), mirror), 1.35), falling=True)
    crouch, flat, still = (retarget("cmu_90_16", rest, [f], mirror) for f in (79, 117, 138))
    for bone in ("upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r"):
        bend(crouch, bone, (1, 0, 0), -62)  # hands come forward to break the fall
    start = repeat(base, 1)
    for pose, z in ((start, 0), (crouch, 0.1), (flat, 0.75), (still, 0.8)):
        pose.pelvis[:] = [[0, pose.pelvis[0, 1], z]]
    finish("DeathFront", keyed([(0, start, ""), (0.34, crouch, "ease"), (0.72, flat, "fall"), (1, still, "ease")], 1.3), falling=True)

    # A leg is gone: pitch forwards, catch the fall and end in the propped-up crawl pose.
    down, half = capture(clips["CrawlAttackR"][0]), repeat(crouch, 1)
    half.pelvis[:] = [[0, crouch.pelvis[0, 1], -0.05]]
    finish("Fall", keyed([(0, start, ""), (0.36, half, "ease"), (0.80, down, "fall"), (1, down, "ease")], 0.95), falling=True)
    # Killed while crawling: the arms give way and the chest drops.
    dead = prone(rest, 1, 1.0)
    dead.rotation["head"] = about([0, 1, 0], np.array([34.0])) @ dead.rotation["head"]
    for side, s in SIGN.items():
        aim(dead, rest, f"upperarm_{side}", [s * 0.9, 0.02, 0.45], 1.0)
        aim(dead, rest, f"lowerarm_{side}", [s * (0.2 if side == "l" else 0.8), -0.03, 0.9], 1.0)
        aim(dead, rest, f"hand_{side}", [s * 0.1, -0.05, 1], 1.0)
    dead.pelvis[:] = [[0, 0.12, -0.30 * scale]]
    finish("CrawlDeath", keyed([(0, down, ""), (0.55, dead, "fall"), (1, dead, "ease")], 0.8), falling=True)
    for name, (world, speed) in clips.items():
        low = lowest(world, rest)
        print(f"    {name:13s} lowest {low.min():6.3f} .. {low.max():6.3f}" + (f"  {speed:.2f} m/s, foot slide {slide(world, speed):.2f} m/s" if speed else ""))
    return clips


# ------------------------------------------------------------------ survivors
def steady(pose, rest, amount, pitch, face=None):
    """Runners twist and pump; someone carrying a rifle keeps the trunk quiet over the hips."""
    count = len(pose.pelvis)
    for bone, share in (("spine_01", 0.5), ("spine_02", 0.8), ("spine_03", 1.0), ("neck_01", None), ("head", None)):
        weight = amount * share if share else amount if face is None else face
        goal = about([1, 0, 0], np.full(count, pitch * (1.0 if bone.startswith("spine") else 0.3))) @ rest[bone][:3, :3]
        pose.rotation[bone] = to_matrix(nlerp(to_quaternion(pose.rotation[bone]), to_quaternion(goal), np.full((count, 1), weight)))


def survivor_clips(rest, bones, parents, spec):
    def sideways(name, a, b, want):
        """Mirror a sideways capture when it travels the other way."""
        m = motion(name)
        x = (rotate_y(-m.heading()[a:b].mean()) @ (m.position[b, 0] - m.position[a, 0]))[0]
        return window(name, rest, a, b, mirror=bool(np.sign(x) != want), ahead=False)
    base = {
        "Idle": window("Swat_ID", rest, 496, 592),
        "Walk": window("Swat_FW", rest, 356, 389),
        "Back": window("Swat_BW", rest, 2174, 2206, ahead=False),
        "Left": sideways("Swat_SW", 813, 841, 1),
        "Right": sideways("Swat_SW", 813, 841, -1),
        "Jog": window("cmu_35_17", rest, 12, 35, blend=6),
        "Run": window("cmu_09_01", rest, 3, 25, blend=6),
    }
    for name in ("Idle", "Walk", "Back", "Left", "Right"):  # the actor aimed with his cheek on the stock; look over it instead
        steady(base[name][0], rest, 0.45, 8, 0.85)
    steady(base["Jog"][0], rest, 0.75, 9)
    steady(base["Run"][0], rest, 0.72, 15)
    for name in ("Jog", "Run"):
        weigh_down(base[name][0], rest, bones, parents, 0.65, 0.7)
    clips, marks = {}, {}
    for name, (pose, speed) in base.items():
        ground(pose, rest, bones, parents)
        for weapon in ("rifle", "pistol"):
            clips[f"{name}_{weapon}"] = (hold(pose, rest, bones, parents, weapon, carry=name == "Run"), speed)
        print(f"    {name:6s} {speed:.2f} m/s, foot slide {slide(clips[name + '_rifle'][0], speed):.2f}")
    # A real standing jump: squat, take-off, tuck, reach for the ground, absorb, stand. The game drives it with its own physics.
    leap = retarget("cmu_118_20", rest, np.arange(50, 98))
    world = forward(leap, rest, bones, parents, {})
    soles = np.min([world[b][:, 1, 3] - rest[b][1, 3] for b in ("foot_l", "foot_r", "ball_l", "ball_r")], axis=0)
    soles -= np.percentile(soles, 10)
    air = np.nonzero(soles > 0.05)[0]
    height = world["pelvis"][:, 1, 3] - soles
    off, touch = int(air[0]), int(air[-1]) + 1
    squat, deep = int(height[:off].argmin()), touch + int(height[touch:].argmin())
    leap.pelvis[:, 1] -= soles
    # Hips stay over the feet; the forward travel belongs to the physics.
    feet = (world["foot_l"][:, 2, 3] + world["foot_r"][:, 2, 3]) / 2
    leap.pelvis[:, 2] -= feet
    steady(leap, rest, 0.45, 10)
    ground(leap, rest, bones, parents)
    # Exaggerate the crouch before and after the flight a little so it reads at a glance.
    world, k = forward(leap, rest, bones, parents, {}), np.arange(len(soles))
    dip = 0.08 * np.exp(-((k - squat) / 3.2) ** 2) + 0.13 * np.exp(-((k - deep - 1) / 4.0) ** 2)
    dip[off:touch] *= np.clip(1 - np.minimum(k[off:touch] - off, touch - k[off:touch]) / 2, 0, 1)
    for side in "lr":
        foot = world[f"foot_{side}"].copy()
        world[f"thigh_{side}"][:, 1, 3] -= dip
        two_bone(world, rest, [f"{b}_{side}" for b in ("thigh", "calf", "foot")], foot[:, :3, 3], foot[:, :3, :3], np.array([SIGN[side] * 0.15, 0, 1.0]), -1.0)
        for b in ("thigh", "calf"):
            leap.rotation[f"{b}_{side}"] = world[f"{b}_{side}"][:, :3, :3].copy()
    leap.pelvis[:, 1] -= dip
    for weapon in ("rifle", "pistol"):
        clips[f"Jump_{weapon}"] = (hold(leap, rest, bones, parents, weapon), 0)
        marks[f"Jump_{weapon}"] = [round(k / FPS, 3) for k in (squat, off, touch, deep)]
    print("    Jump squat/off/touch/deep", marks["Jump_rifle"], "of", round((len(soles) - 1) / FPS, 2), "hip height", np.round(height[[0, squat, off, touch, deep, -1]], 2))
    down = warp(retarget("cmu_90_18", rest, np.arange(15, 60)), 1.35)
    ground(down, rest, bones, parents, falling=True)
    world = forward(down, rest, bones, parents, {**curls(rest, "l", CLAW, 10), **curls(rest, "r", GRIP, 20)})
    held = clips["Idle_pistol"][0]
    world["weapon"] = world["hand_r"] @ np.linalg.inv(held["hand_r"][0]) @ held["weapon"][0]
    clips["Down"] = (world, 0)
    spec["marks"] = marks
    return clips


def bake_clips(rig, bones, parents, rest, spec):
    """Key every clip on the Blender rig as its own NLA track; returns playback info for the game."""
    survivor = spec["kind"] == "survivor"
    clips = (survivor_clips if survivor else infected_clips)(rest, [b for b in bones if b != "weapon"], parents, spec)
    info = {}
    rig.animation_data_create()
    import bpy
    for bone in rig.pose.bones:
        bone.rotation_mode = "QUATERNION"
    for name, (world, speed) in clips.items():
        action = bpy.data.actions.new(name)
        rig.animation_data.action = action
        count = len(next(iter(world.values())))
        frames = np.arange(count, dtype=float)
        for bone in bones:
            parent = parents[bone]
            if bone == "jaw":
                continue
            local_rest = rest[bone] if parent is None else np.linalg.inv(rest[parent]) @ rest[bone]
            local = world[bone] if parent is None else np.linalg.inv(world[parent]) @ world[bone]
            basis = np.linalg.inv(local_rest) @ local
            q = to_quaternion(basis[:, :3, :3])
            for i in range(1, count):
                if q[i] @ q[i - 1] < 0:
                    q[i] = -q[i]
            tracks = [("rotation_quaternion", k, q[:, k]) for k in range(4)]
            if parent is None or bone == "weapon":
                tracks += [("location", k, basis[:, k, 3]) for k in range(3)]
            still = np.abs(q - q[0]).max() < 1e-4 and len(tracks) == 4
            keys = [0, count - 1] if still else range(count)
            for path, k, values in tracks:
                curve = action.fcurves.new(f'pose.bones["{bone}"].{path}', index=k, action_group=bone)
                curve.keyframe_points.add(len(keys))
                curve.keyframe_points.foreach_set("co", np.stack([frames[list(keys)], values[list(keys)]], 1).ravel())
                curve.keyframe_points.foreach_set("interpolation", [1] * len(keys))
                curve.update()
        slot = action.slots[0]
        rig.animation_data.action = None
        track = rig.animation_data.nla_tracks.new()
        track.name = name
        strip = track.strips.new(name, 0, action)
        strip.action_slot = slot
        info[name] = {"speed": round(speed, 3)}
        if name in spec.get("marks", {}):
            info[name]["marks"] = spec["marks"][name]
        if name in spec.get("lunges", {}):
            info[name]["lunge"] = spec["lunges"][name]
    return info
