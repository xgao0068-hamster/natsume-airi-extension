#!/usr/bin/env python3
"""Compare Swift keyword tokens with the legacy tokenizer on macOS.

The legacy tokenizer is not part of this tree any more. Point --legacy-dir at
hammerspoon/plugins/natsume-listen of a checkout of the tag hammerspoon-last.
"""
import argparse
import contextlib
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

# Single characters cover initials, compound finals, tones and umlauts. The
# words exercise the same patterns across adjacent syllables.
CHARACTERS = (
    "阿啊安岸案按暗昂盎肮奥熬袄傲澳艾哀挨矮碍爱恩摁耳尔儿而二饵饿鹅额恶"
    "欧偶藕呕讴鸥殴哦喔一音因引印阴云运雨玉鱼羊洋央样要影英永用翁嗡忘往温问窝我卧"
    "爸怕妈发大他那拉哥科喝鸡七西日早草扫周抽收懂通农龙波坡摸佛米美猫买舞楼刘"
    "女吕旅绿律驴铝屡滤取区去许徐须虚举句居局寻训军俊雪学绝觉雀却"
)
WORDS = ["安安", "安爱欧", "恩义", "儿女", "绿雨", "玩偶", "埃及", "澳大利亚", "夏目", "natsume", "控制台"]

HARNESS = """import Foundation
let input = try JSONDecoder().decode([[String]].self, from: FileHandle.standardInput.readDataToEndOfFile())
let known = Set(input[0])
let results = input[1].map { keywordTokens($0, lexicon: [:], known: known) }
FileHandle.standardOutput.write(try JSONEncoder().encode(results))
"""


class KeywordTokensTest(unittest.TestCase):
    def test_matches_legacy_for_common_characters_and_words(self):
        spec = kws.KWS["files"]["tokens"]
        raw = (MODEL / spec["name"]).read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), spec["sha256"])
        known = {line.split()[0] for line in raw.decode().splitlines() if line.strip()}
        words = list(dict.fromkeys([*CHARACTERS, *WORDS]))
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            (temp / "main.swift").write_text(HARNESS)
            binary = temp / "keyword-tokens"
            subprocess.run(
                ["swiftc", str(ROOT / "extension/listen/native/KeywordTokens.swift"),
                 str(temp / "main.swift"), "-o", str(binary)], check=True,
            )
            result = subprocess.run(
                [str(binary)], input=json.dumps([sorted(known), words]),
                capture_output=True, text=True, check=True,
            )
        outputs = json.loads(result.stdout)
        self.assertEqual(len(outputs), len(words))
        for word, actual in zip(words, outputs):
            with self.subTest(word=word):
                with contextlib.redirect_stdout(io.StringIO()):
                    expected = kws.to_tokens(str(MODEL), word)
                self.assertTrue(expected)
                self.assertEqual(actual.split() if actual else None, expected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--legacy-dir", type=Path, required=True)
    options = parser.parse_args()
    MODEL = options.model
    sys.path.insert(0, str(options.legacy_dir.resolve()))
    import kws
    unittest.main(argv=[sys.argv[0]])
