"""Make runtime atlases from a separate tree of 4096 px art. Requires Pillow and NumPy."""

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter


def coverage(size, outlines):
    """Fill each mesh at texel centers with the even-odd scanline rule."""
    width, height = size
    mask = np.zeros((height, width), dtype=bool)
    for outline in outlines:
        if not outline:
            continue
        edges = np.array(outline).reshape(-1, 2, 2) * [width, height]
        low, high = edges[:, :, 1].min(1), edges[:, :, 1].max(1)
        first = np.ceil(low - 0.5).astype(int).clip(0, height)
        count = np.ceil(high - 0.5).astype(int).clip(0, height) - first
        # One intersection per scanline crossed by each non-horizontal edge.
        rows = np.arange(count.sum()) + np.repeat(first + count - count.cumsum(), count)
        a, b = np.repeat(edges, count, axis=0).transpose(1, 0, 2)
        x = a[:, 0] + (rows + 0.5 - a[:, 1]) * (b[:, 0] - a[:, 0]) / (b[:, 1] - a[:, 1])
        crossings = np.sort(rows * width + np.ceil(x - 0.5).astype(int).clip(0, width))
        for start, end in crossings.reshape(-1, 2):
            mask.flat[start:end] = True
    return mask


def pad_edges(image, outlines, radius=4):
    """Copy straight RGBA from the nearest covered texel, even when transparent."""
    mask = coverage(image.size, outlines)
    rgba = np.array(image.convert("RGBA"))
    # Search only outside the union. Sorting by squared distance divides narrow
    # gutters at the midpoint. Sources never include pixels written by this pass.
    border = np.asarray(Image.fromarray(mask.astype(np.uint8)).filter(
        ImageFilter.MaxFilter(2 * radius + 1)))
    y, x = np.nonzero((border > 0) & ~mask)
    steps = range(-radius, radius + 1)
    for distance, dy, dx in sorted((i*i + j*j, i, j) for i in steps for j in steps):
        if distance > radius * radius:
            break
        sy = (y + dy).clip(0, image.height - 1)
        sx = (x + dx).clip(0, image.width - 1)
        take = mask[sy, sx]
        rgba[y[take], x[take]] = rgba[sy[take], sx[take]]
        x, y = x[~take], y[~take]
    return Image.fromarray(rgba)


def join_cuts(images, meshes):
    """Back a straight cut with the matching art when meshes overlap at the cut."""
    # The exporter sometimes leaves a transparent strip *inside* the lower mesh.
    # Match opposing hard alpha steps at the same canvas position on two pieces.
    cuts = {}
    for mesh in meshes:
        if not mesh["offset"] or not mesh["edges"]:
            continue
        ox, oy = mesh["offset"]
        image = images[mesh["texture"]]
        scale = np.array([image.width, image.height])
        points = np.array(mesh["edges"]).reshape(-1, 2) * scale
        lo = np.maximum(0, np.floor(points.min(0)).astype(int) - 4)
        hi = np.minimum(scale, np.ceil(points.max(0)).astype(int) + 4)
        edges = (points - lo) / (hi - lo)
        inside = coverage(hi - lo, [edges.tolist()])
        tile = np.asarray(image.crop((*lo, *hi)))
        alpha = np.where(inside, tile[:, :, 3], 0)
        for axis, a in enumerate((alpha, alpha.T)):
            # A two-pixel step also catches a single antialiased row.
            for sign, hit in ((1, (a[:-2] > 220) & (a[2:] < 90)),
                              (-1, (a[2:] > 220) & (a[:-2] < 90))):
                for row in np.flatnonzero(hit.sum(1) >= 6):
                    x, y = lo - [ox, oy]
                    if axis:
                        x, y = y, x
                    key = (axis, y + row + 1)
                    cuts.setdefault(key, {}).setdefault(sign, []).append(
                        (mesh, np.flatnonzero(hit[row]) + x, lo, inside))

    for (axis, row), sides in cuts.items():
        for first in sides.get(1, []):
            for second in sides.get(-1, []):
                if first[0] is second[0]:
                    continue
                columns = np.intersect1d(first[1], second[1])
                if len(columns) < 6:
                    continue
                lower, upper = sorted((first, second), key=lambda part: part[0]["order"])
                mesh, _, lo, inside = lower
                dst = images[mesh["texture"]]
                src = images[upper[0]["texture"]]
                step = 1 if lower is first else -1
                for col in columns:
                    for k in range(4):
                        xy = (col, row + k * step)
                        if axis:
                            xy = xy[::-1]
                        x, y = np.add(xy, mesh["offset"])
                        u, v = np.add(xy, upper[0]["offset"])
                        if not (0 <= x - lo[0] < inside.shape[1] and 0 <= y - lo[1] < inside.shape[0]
                                and inside[y - lo[1], x - lo[0]]):
                            break
                        su, sv = (u, v) - upper[2]
                        owner = upper[3]
                        if not (0 <= su < owner.shape[1] and 0 <= sv < owner.shape[0] and owner[sv, su]):
                            continue
                        color = src.getpixel((u, v))
                        if color[3] > 220 and dst.getpixel((x, y))[3] < 128:
                            dst.putpixel((x, y), color)


def half(image):
    # Filter in premultiplied float space to keep faint strokes free of RGB rounding errors.
    size = (image.width // 2, image.height // 2)

    def shrink(channel):
        return np.asarray(Image.fromarray(channel).resize(size, Image.Resampling.LANCZOS))

    rgba = np.asarray(image.convert("RGBA"))
    alpha = rgba[:, :, 3].astype(np.float32)
    coverage = shrink(alpha)
    out = np.zeros((*coverage.shape, 4), dtype=np.uint8)
    out[:, :, 3] = np.clip(coverage.round(), 0, 255)
    for c in range(3):
        color = shrink(rgba[:, :, c] * alpha) / np.maximum(coverage, 0.5)
        out[:, :, c] = np.clip(color.round(), 0, 255)

    # Extend edge colors two texels into the transparent gutter without changing alpha.
    filled = out[:, :, 3] > 0
    rgb = out[:, :, :3]
    rgb[~filled] = 0
    for _ in range(2):
        neighbors = np.pad(filled, 1)
        colors = np.pad(rgb, ((1, 1), (1, 1), (0, 0)))
        for y, x in ((0, 1), (2, 1), (1, 0), (1, 2)):
            region = np.s_[y:y + size[1], x:x + size[0]]
            take = neighbors[region] & ~filled
            np.copyto(rgb, colors[region], where=take[:, :, None])
            filled |= take
    return Image.fromarray(out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("core", type=Path, help="External Cubism Core JavaScript file")
    args = parser.parse_args()
    source, destination = args.source.resolve(), args.destination.resolve()
    if source == destination or source in destination.parents or destination in source.parents:
        parser.error("Use separate source and destination trees.")
    models = sorted(source.rglob("*.model3.json"))
    if not models:
        parser.error("No model3.json files found.")
    helper = Path(__file__).with_name("texture-edges.cjs")
    command = ["node", helper, args.core, *models]
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as process:
        for line in process.stdout:
            model = json.loads(line)
            paths = [Path(name) for name in model["files"]]
            images = []
            for path in paths:
                with Image.open(path) as image:
                    if image.size != (4096, 4096):
                        parser.error(f"Expected a 4096 x 4096 atlas: {path}")
                    images.append(image.convert("RGBA"))
            join_cuts(images, model["meshes"])
            for index, path in enumerate(paths):
                target = destination / path.relative_to(source)
                outlines = [m["edges"] for m in model["meshes"] if m["texture"] == index]
                result = half(pad_edges(images[index], outlines))
                target.parent.mkdir(parents=True, exist_ok=True)
                result.save(target, compress_level=9)
                print(path.relative_to(source))
        if process.wait():
            raise SystemExit("Failed to read model UVs.")


if __name__ == "__main__":
    main()
