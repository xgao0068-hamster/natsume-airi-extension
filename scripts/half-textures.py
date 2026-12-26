"""Make runtime atlases from a separate tree of 4096 px art. Requires Pillow and NumPy."""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image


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
    args = parser.parse_args()
    source, destination = args.source.resolve(), args.destination.resolve()
    if source == destination or source in destination.parents or destination in source.parents:
        parser.error("Use separate source and destination trees.")
    files = sorted(source.rglob("texture_*.png"))
    if not files:
        parser.error("No texture_*.png files found.")
    for path in files:
        target = destination / path.relative_to(source)
        with Image.open(path) as image:
            if image.size != (4096, 4096):
                parser.error(f"Expected a 4096 x 4096 atlas: {path}")
            result = half(image)
        target.parent.mkdir(parents=True, exist_ok=True)
        result.save(target, compress_level=9)
        print(path.relative_to(source))


if __name__ == "__main__":
    main()
