"""Check the exit codes reported by the case runner."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class SkipListSpec(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.stage = root / "hammerspoon"
        self.runner = self.stage / "test" / "parallel_cases.py"
        self.runner.parent.mkdir(parents=True)
        shutil.copyfile(Path(__file__).with_name(self.runner.name), self.runner)
        (root / "mac-only-tests.txt").write_text("mac_spec.lua\n", encoding="utf-8")

    def run_cases(self, regular_code, mac_code, *, whitebox=True, known=None, select=()):
        files = [("regular_spec.lua", regular_code), ("mac_spec.lua", mac_code)]
        if mac_code is None:
            files.pop()
        for name, code in files:
            (self.stage / name).write_text(f"raise SystemExit({code})\n", encoding="utf-8")
        listing = self.runner.with_name("known-failures.txt")
        if known is not None:
            listing.write_text(known, encoding="utf-8")
        env = {**os.environ, "LUA": sys.executable, "HS_SPEC_JOBS": "1"}
        env.pop("GITHUB_ACTIONS", None)
        env.pop("ZHIMO_WHITEBOX", None)
        if whitebox:
            env["ZHIMO_WHITEBOX"] = "1"
        return subprocess.run(
            [sys.executable, "-I", "-u", str(self.runner), *select],
            cwd=self.stage,
            env=env,
            input="".join(f"./{name}\n" for name, _ in files),
            text=True,
            capture_output=True,
            check=False,
        )

    def test_listed_case_exits_77(self):
        result = self.run_cases(0, 77)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("跳过 ./mac_spec.lua", result.stdout)

    @unittest.skipUnless(sys.platform == "linux", "The release runner uses Linux")
    def test_listed_case_cannot_pass_instead_of_skipping(self):
        self.assertEqual(self.run_cases(0, 0).returncode, 1)

    @unittest.skipUnless(sys.platform == "linux", "The release runner uses Linux")
    def test_unlisted_case_cannot_skip(self):
        self.assertEqual(self.run_cases(77, 77).returncode, 1)

    @unittest.skipUnless(sys.platform == "linux", "The release runner uses Linux")
    def test_listed_case_must_exist(self):
        self.assertEqual(self.run_cases(0, None).returncode, 2)

    def test_listed_native_skip_is_not_a_pass(self):
        result = self.run_cases(0, 77, whitebox=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("跳过 ./mac_spec.lua", result.stdout)
        self.assertIn("1 个全过，1 个跳过，0 个有失败", result.stdout)

    def test_listed_native_pass_counts_as_pass(self):
        result = self.run_cases(0, 0, whitebox=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("2 个全过，0 个跳过，0 个有失败", result.stdout)

    def test_unlisted_native_skip_is_a_failure(self):
        self.assertEqual(self.run_cases(77, 0, whitebox=False).returncode, 1)

    def test_listed_failure_is_reported_and_allowed(self):
        result = self.run_cases(1, 0, whitebox=False, known="regular_spec.lua  needs a Mac session\n")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("名单内没过：./regular_spec.lua：needs a Mac session", result.stdout)
        self.assertIn("1 个全过，0 个跳过，0 个有失败，另有 1 个在名单里没过", result.stdout)

    def test_unlisted_failure_still_fails(self):
        result = self.run_cases(1, 1, whitebox=False, known="regular_spec.lua  needs a Mac session\n")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("!!!! ./mac_spec.lua 没过", result.stdout)

    def test_listed_pass_asks_for_removal(self):
        result = self.run_cases(0, 0, whitebox=False, known="regular_spec.lua  needs a Mac session\n")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("regular_spec.lua 已经过了，请从 test/known-failures.txt 删掉", result.stdout)

    def test_listed_name_must_exist(self):
        result = self.run_cases(0, 0, whitebox=False, known="gone_spec.lua  needs a Mac session\n")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("名单里的用例不存在：gone_spec.lua", result.stderr)

    def test_listed_name_needs_a_reason(self):
        result = self.run_cases(1, 0, whitebox=False, known="regular_spec.lua\n")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("名单里没写原因：regular_spec.lua", result.stderr)

    def test_subset_run_ignores_unselected_entries(self):
        result = self.run_cases(1, 0, whitebox=False, known="regular_spec.lua  needs a Mac session\n", select=("mac_spec",))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("一共 1 个测试文件", result.stdout)


if __name__ == "__main__":
    unittest.main()
