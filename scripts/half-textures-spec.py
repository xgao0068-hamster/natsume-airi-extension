"""Run with Python, Pillow and NumPy. No art files or Cubism Core required."""

import runpy
import unittest
from pathlib import Path

from PIL import Image


converter = runpy.run_path(str(Path(__file__).with_name("half-textures.py")))


def rectangle(x, y, right, bottom):
    corners = [(x, y), (right, y), (right, bottom), (x, bottom)]
    return [a + b for a, b in zip(corners, corners[1:] + corners[:1])]


class AtlasTest(unittest.TestCase):
    def test_narrow_gutter_stops_at_midpoint(self):
        im = Image.new("RGBA", (16, 8))
        im.paste("red", (0, 0, 6, 8))
        im.paste("blue", (10, 0, 16, 8))
        edges = [rectangle(0, 0, 6 / 16, 1), rectangle(10 / 16, 0, 1, 1)]
        padded = converter["pad_edges"](im, edges)
        self.assertEqual(padded.getpixel((7, 4)), (255, 0, 0, 255))
        self.assertEqual(padded.getpixel((8, 4)), (0, 0, 255, 255))

    def test_transparent_margin_stays_transparent(self):
        im = Image.new("RGBA", (16, 8))
        im.paste("red", (0, 0, 6, 8))
        padded = converter["pad_edges"](im, [rectangle(0, 0, 0.5, 1)])
        self.assertEqual(padded.getpixel((8, 4))[3], 0)

    def test_overlap_backs_only_the_lower_piece_at_the_matching_cut(self):
        front = Image.new("RGBA", (24, 16))
        back = Image.new("RGBA", front.size)
        front.paste("red", (4, 0, 20, 8))
        back.paste("blue", (0, 8, 24, 16))
        meshes = [dict(texture=i, order=1 - i, edges=rectangle(0, 0, 1, 1), offset=[0, 0])
                  for i in range(2)]
        before = front.tobytes()
        converter["join_cuts"]([front, back], meshes)
        self.assertEqual(front.tobytes(), before)
        self.assertEqual(back.getpixel((10, 7)), (255, 0, 0, 255))
        self.assertEqual(back.getpixel((10, 8)), (0, 0, 255, 255))
        self.assertEqual(back.getpixel((2, 7))[3], 0)
        self.assertEqual(back.getpixel((10, 3))[3], 0)


if __name__ == "__main__":
    unittest.main()
