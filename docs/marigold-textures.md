# Generating Wall Relief Textures with Marigold

This guide explains how to generate `normal.jpg`, `height.jpg`, and `ao.jpg` from a single tileable `albedo.jpg` wall photograph using [Marigold](https://github.com/prs-eth/marigold) (`prs-eth/marigold-normals-v1-1`).

## Demo

Before/after comparison (flat mesh vs. Marigold 3D relief + baked AO + live spray painting):

[Watch the demo video (`docs/marigold-relief-demo.mp4`)](marigold-relief-demo.mp4)

## How the three maps work in the engine

- **`normal.jpg`** (OpenGL convention, green up): drives per-pixel lighting on `MeshStandardMaterial` (`SURFACE.NORMAL_SCALE` in `src/config.ts`).
- **`ao.jpg`** (greyscale): multiplied into the panel's 2D canvas base coat in `WallPanel.ts` so mortar joints and grooves stay dark regardless of lamp angle.
- **`height.jpg`** (greyscale, white = proud, black = recessed): drives GPU vertex displacement (`displacementMap`) on a subdivided `PlaneGeometry`, while `WallPanel.aimAtFlatPlane()` keeps crosshair raycasting on a 2-triangle flat proxy.

---

## 1. Set up an isolated Python environment

Keep the ML dependencies outside the repository:

```bash
mkdir -p ~/.cache/marigold-walls && cd ~/.cache/marigold-walls
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python \
  torch diffusers transformers accelerate safetensors pillow numpy scipy
```

> The first run downloads `prs-eth/marigold-normals-v1-1` (~2.6 GB in `fp16`).

---

## 2. Generate seamless normals (`normal.jpg`)

> **Important:** Do **not** wrap-pad a 512 px tile to 768 px before feeding it to Marigold — repeating border strips causes the model to predict a flat plane. Instead, feed the full tile (let the pipeline upscale to 768 px) across four half-tile circular shifts and blend their centres with a $\sin^2$ window.

Save as `~/.cache/marigold-walls/normals.py`:

```python
import sys
import diffusers
import numpy as np
import torch
from PIL import Image

device = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")
dtype = torch.float16 if device != "cpu" else torch.float32

pipe = diffusers.MarigoldNormalsPipeline.from_pretrained(
    "prs-eth/marigold-normals-v1-1", variant="fp16", torch_dtype=dtype
).to(device)

def save_normal_jpg(slopes, path):
    n = np.dstack([slopes, np.ones(slopes.shape[:2], dtype=np.float32)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    rgb = np.rint((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8)
    Image.fromarray(rgb).save(path, quality=92, subsampling=0)

for wall_dir in sys.argv[1:]:
    rgb = np.asarray(Image.open(f"{wall_dir}/albedo.jpg").convert("RGB"))
    h, w = rgb.shape[:2]
    win = np.outer(
        np.sin(np.pi * (np.arange(h) + 0.5) / h) ** 2,
        np.sin(np.pi * (np.arange(w) + 0.5) / w) ** 2,
    )[..., None]

    total = np.zeros((h, w, 2), dtype=np.float32)
    for dy in (0, h // 2):
        for dx in (0, w // 2):
            shifted = Image.fromarray(np.roll(rgb, (dy, dx), (0, 1)))
            out = pipe(
                shifted,
                num_inference_steps=4,
                processing_resolution=768,
                output_type="np",
                generator=torch.Generator("cpu").manual_seed(1),
            )
            n = np.asarray(out.prediction, dtype=np.float32)[0]
            s = n[..., :2] / np.maximum(n[..., 2:], 0.1)
            s -= s.mean(axis=(0, 1))
            total += np.roll(s * win, (-dy, -dx), (0, 1))

    slopes = total - total.mean(axis=(0, 1))
    np.save(f"{wall_dir}/slope.npy", slopes)
    save_normal_jpg(slopes, f"{wall_dir}/normal.jpg")
```

Run it on one or more wall folders:

```bash
.venv/bin/python normals.py \
  /path/to/grafiti-screens/public/wall/stockholm-sodermalm \
  /path/to/grafiti-screens/public/wall/porto-alegre-viaduto-otavio-rocha
```

---

## 3. Integrate normals into `height.jpg` and `ao.jpg`

Direct Poisson integration of predicted normals can introduce broad low-frequency waves across the tile. Subtracting a wrapped Gaussian blur removes those waves while keeping bricks, joints, and grooves crisp.

Save as `~/.cache/marigold-walls/relief.py`:

```python
import sys
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter as blur

def height_from_slopes(s):
    # OpenGL normal (nx right, ny up, nz out); image rows run downward.
    gx, gy = -s[..., 0], s[..., 1]
    h, w = gx.shape
    kx = np.fft.fftfreq(w) * 2 * np.pi
    ky = np.fft.fftfreq(h) * 2 * np.pi
    KX, KY = np.meshgrid(kx, ky)
    denom = KX**2 + KY**2
    denom[0, 0] = 1
    H = -(1j * KX * np.fft.fft2(gx) + 1j * KY * np.fft.fft2(gy)) / denom
    H[0, 0] = 0
    return np.real(np.fft.ifft2(H))

# Tune high-pass sigma (px) per texture scale: ~14 for fine brick, ~48 for large flutes.
WIDE_SIGMA = 14
FINE_SIGMA = 1.5
DARKEST_AO = 0.5

for wall_dir in sys.argv[1:]:
    h = height_from_slopes(np.load(f"{wall_dir}/slope.npy"))
    h = h - blur(h, WIDE_SIGMA, mode="wrap")
    lo, hi = np.percentile(h, [2, 98])
    n = np.clip((h - lo) / (hi - lo + 1e-9), 0, 1)

    ao = DARKEST_AO + (1 - DARKEST_AO) * np.clip(n / 0.6, 0, 1)
    height = blur(n, FINE_SIGMA, mode="wrap")

    Image.fromarray(np.rint(height * 255).astype(np.uint8)).save(f"{wall_dir}/height.jpg", quality=93)
    Image.fromarray(np.rint(ao * 255).astype(np.uint8)).save(f"{wall_dir}/ao.jpg", quality=93)
```

Remove the temporary `slope.npy` files before committing so only `albedo.jpg`, `normal.jpg`, `height.jpg`, and `ao.jpg` remain in `public/wall/<slug>/`.

---

## 4. Register the surface in `src/maps/surfaces.ts`

```ts
export const SODERMALM_BRICK: SurfaceSpec = {
  albedo: "/wall/stockholm-sodermalm/albedo.jpg",
  normal: "/wall/stockholm-sodermalm/normal.jpg",
  ao: "/wall/stockholm-sodermalm/ao.jpg",
  relief: {
    map: "/wall/stockholm-sodermalm/height.jpg",
    depth: 0.012, // metres from deepest recess to proudest face
    verticesPerMeter: 80,
  },
  roughness: "",
  tileMeters: 1.6,
};
```

Note that `SURFACE.RELIEF_MAX_SINK` in `src/config.ts` caps how far a displaced wall can sink behind its plane (1.5 cm) so it never clips into the building mass 2 cm behind it.
