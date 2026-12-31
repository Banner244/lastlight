"""UV-space texture baking helpers shared by the art scripts (NumPy + Pillow only)."""

import numpy as np
from PIL import Image


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    if 3 in (np.shape(a)[-1:] + np.shape(b)[-1:]):  # colours
        t = np.asarray(t)[..., None]
    return a + (np.asarray(b) - a) * t


def rasterize(size, uv, triangles, attributes):
    """Interpolate per-corner attributes over the UV layout. uv: (T, 3, 2) with v down; attributes: (T, 3, C)."""
    out = np.zeros((size, size, attributes.shape[-1]), np.float32)
    mask = np.zeros((size, size), bool)
    points = uv * size - 0.5
    for t in range(len(triangles)):
        p = points[t]
        x0, y0 = np.floor(p.min(0)).astype(int) - 1
        x1, y1 = np.ceil(p.max(0)).astype(int) + 1
        x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, size - 1), min(y1, size - 1)
        if x1 < x0 or y1 < y0:
            continue
        a, b, c = p
        det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(det) < 1e-9:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
        w0 = ((b[1] - c[1]) * (gx - c[0]) + (c[0] - b[0]) * (gy - c[1])) / det
        w1 = ((c[1] - a[1]) * (gx - c[0]) + (a[0] - c[0]) * (gy - c[1])) / det
        w2 = 1 - w0 - w1
        # Half a texel of overlap keeps neighbouring triangles free of cracks.
        inside = (w0 > -0.02) & (w1 > -0.02) & (w2 > -0.02)
        if not inside.any():
            continue
        w = np.stack([w0[inside], w1[inside], w2[inside]], -1)
        out[gy[inside], gx[inside]] = w @ attributes[t]
        mask[gy[inside], gx[inside]] = True
    return out, mask


def dilate(image, mask, steps=12):
    """Bleed colours past the island borders so mipmaps stay clean."""
    image, mask = image.astype(np.float32).copy(), mask.copy()
    if image.ndim == 2:
        return dilate(image[..., None], mask, steps)[..., 0]
    for _ in range(steps):
        total, count = np.zeros_like(image), np.zeros(mask.shape, np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            m = np.roll(mask, (dy, dx), (0, 1))
            total += np.roll(image, (dy, dx), (0, 1)) * m[..., None]
            count += m
        fill = ~mask & (count > 0)
        image[fill] = total[fill] / count[fill][:, None]
        mask |= fill
    if (~mask).any() and mask.any():
        image[~mask] = image[mask].mean(0)
    return image


_LATTICE = np.random.default_rng(7).random((64, 64, 64), np.float32)


def noise(p):
    """Tileable 3D value noise in 0..1; p: (..., 3)."""
    i = np.floor(p).astype(np.int64)
    f = (p - i).astype(np.float32)
    f = f * f * (3 - 2 * f)
    i0, i1 = i & 63, (i + 1) & 63
    L = _LATTICE
    x, y, z = f[..., 0], f[..., 1], f[..., 2]
    def row(yy, zz):
        a, b = L[i0[..., 0], yy, zz], L[i1[..., 0], yy, zz]
        return a + (b - a) * x
    y0, y1, z0, z1 = i0[..., 1], i1[..., 1], i0[..., 2], i1[..., 2]
    a, b = row(y0, z0), row(y1, z0)
    c, d = row(y0, z1), row(y1, z1)
    a, c = a + (b - a) * y, c + (d - c) * y
    return a + (c - a) * z


def fbm(p, octaves=4, gain=0.5):
    total, weight, amplitude = 0, 0, 1.0
    for k in range(octaves):
        total = total + noise(p * (2.03 ** k) + 11.7 * k) * amplitude
        weight += amplitude
        amplitude *= gain
    return total / weight


def ridge(p, sharpness=8):
    return (1 - np.abs(noise(p) * 2 - 1)) ** sharpness


def sample(image, u, v):
    """Wrapping bilinear lookup; u, v in tiles."""
    h, w = image.shape[:2]
    x, y = u * w - 0.5, v * h - 0.5
    x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
    fx, fy = (x - x0).astype(np.float32), (y - y0).astype(np.float32)
    if image.ndim == 3:
        fx, fy = fx[..., None], fy[..., None]
    a = image[y0 % h, x0 % w] * (1 - fx) + image[y0 % h, (x0 + 1) % w] * fx
    b = image[(y0 + 1) % h, x0 % w] * (1 - fx) + image[(y0 + 1) % h, (x0 + 1) % w] * fx
    return a * (1 - fy) + b * fy


def triplanar(image, p, n, tile, sharpness=6):
    """Project a tileable image onto positions p (metres) with normals n."""
    w = np.abs(n) ** sharpness + 1e-6
    w /= w.sum(-1, keepdims=True)
    q = p / tile
    planes = [(1, 2), (0, 2), (0, 1)]
    total = 0
    for axis, (a, b) in enumerate(planes):
        weight = w[..., axis] if image.ndim == 2 else w[..., axis, None]
        total = total + sample(image, q[..., a] + 0.37 * axis, q[..., b]) * weight
    return total


def blur(image, radius):
    """Three box passes, close to a Gaussian; edges clamp."""
    image = image.astype(np.float32)
    r = max(1, int(round(radius)))
    for _ in range(3):
        for axis in (0, 1):
            pad = [(0, 0)] * image.ndim
            pad[axis] = (r + 1, r)
            c = np.cumsum(np.pad(image, pad, mode="edge"), axis=axis, dtype=np.float64)
            n = image.shape[axis]
            hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis)
            lo = np.take(c, np.arange(0, n), axis=axis)
            image = ((hi - lo) / (2 * r + 1)).astype(np.float32)
    return image


def height_to_normal(height, position, mask, strength=1.0):
    """Tangent-space (OpenGL) normal map from a height map in metres, using the true size of each texel."""
    def slope(axis):
        a, b = np.roll(height, 1, axis), np.roll(height, -1, axis)
        size = np.linalg.norm(np.roll(position, -1, axis) - np.roll(position, 1, axis), axis=-1)
        ok = np.roll(mask, 1, axis) & np.roll(mask, -1, axis) & mask & (size > 1e-6) & (size < 0.02)
        return np.where(ok, (b - a) / np.maximum(size, 1e-6), 0) * strength
    nx, ny = -slope(1), slope(0)
    n = np.stack([nx, ny, np.ones_like(nx)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def blend_normals(base, detail):
    """Whiteout blend of two decoded normal maps."""
    n = np.concatenate([base[..., :2] + detail[..., :2], base[..., 2:] * detail[..., 2:]], -1)
    return n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)


def load(path, size=None, gray=False):
    image = Image.open(path)
    image = image.convert("L" if gray else "RGB")
    if size:
        image = image.resize((size, size), Image.LANCZOS)
    return np.asarray(image, np.float32) / 255


def load_alpha(path, size=None):
    image = Image.open(path).convert("RGBA")
    if size:
        image = image.resize((size, size), Image.LANCZOS)
    return np.asarray(image, np.float32) / 255


def to_image(array):
    return Image.fromarray((np.clip(array, 0, 1) * 255 + 0.5).astype(np.uint8))


def encode_normal(n):
    return n * 0.5 + 0.5


def orm(occlusion, roughness, metalness):
    return np.stack(np.broadcast_arrays(occlusion, roughness, metalness), -1)
