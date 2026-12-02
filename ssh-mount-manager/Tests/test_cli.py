import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

BIN = sys.argv.pop(1)


class TargetsCLI(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ssh-mount-targets-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def cli(self, *args, success=True):
        result = subprocess.run(
            [BIN, "--cli", "--dir", str(self.root), *args],
            capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result.stdout

    def add_target(self):
        self.cli("targets", "add", "--name", "shared", "--target", "user@host", "--port", "12880")

    def add_mount(self, name):
        self.cli("add", "--name", name, "--target-ref", "shared",
                 "--remote", "/data", "--mountpoint", str(self.root / name))

    def test_reuse_update_and_reference_protection(self):
        self.add_target()
        self.add_mount("one")
        self.add_mount("two")
        before = (self.root / "mounts.json").read_bytes()
        self.cli("targets", "edit", "--name", "shared", "--target", "user@new-host")
        self.assertEqual((self.root / "mounts.json").read_bytes(), before)
        self.assertEqual(self.cli("list").count("user@new-host:12880"), 2)
        self.assertIn("one、two", self.cli("targets", "remove", "shared", success=False))
        self.cli("edit", "--name", "one", "--target", "custom-host")
        self.cli("edit", "--name", "two", "--target", "custom-host")
        self.cli("targets", "remove", "shared")
        self.assertEqual(self.cli("targets", "list"), "")

    def test_missing_reference_never_mounts_or_rewrites(self):
        self.add_target()
        self.add_mount("one")
        config = self.root / "mounts.json"
        before = config.read_bytes()
        (self.root / "targets.json").write_text("[]")
        self.assertIn("SSH 目标不存在", self.cli("mount", "one", success=False))
        self.cli("edit", "--name", "one", "--remote", "/changed", success=False)
        self.assertEqual(config.read_bytes(), before)
        self.assertFalse((self.root / "one").exists())
        self.assertFalse((self.root / "logs" / "one.log").exists())

    def test_invalid_arguments_preserve_targets(self):
        self.add_target()
        before = (self.root / "targets.json").read_bytes()
        for port in ["abc", "0", "65536"]:
            self.cli("targets", "edit", "--name", "shared", "--port", port, success=False)
        self.cli("targets", "add", "--name", "shared", "--target", "other", success=False)
        self.cli("targets", "edit", "--name", "shared", "--target", success=False)
        self.cli("add", "--name", "bad", "--target-ref", "shared", "--target", "other",
                 "--remote", "/data", "--mountpoint", str(self.root / "bad"), success=False)
        self.assertEqual((self.root / "targets.json").read_bytes(), before)
        self.assertFalse((self.root / "mounts.json").exists())

    def test_legacy_config_and_corruption_protection(self):
        self.cli("add", "--name", "legacy", "--target", "host",
                 "--remote", "/data", "--mountpoint", str(self.root / "legacy"))
        config = self.root / "mounts.json"
        legacy = json.loads(config.read_text())
        self.assertNotIn("targetRef", legacy[0])
        self.add_target()
        before = config.read_bytes()
        self.assertIn("legacy", self.cli("list"))
        self.assertEqual(config.read_bytes(), before)
        config.write_text("broken config")
        self.cli("add", "--name", "new", "--target-ref", "shared", "--remote", "/data",
                 "--mountpoint", str(self.root / "new"), success=False)
        self.assertEqual(config.read_text(), "broken config")


if __name__ == "__main__":
    unittest.main()
