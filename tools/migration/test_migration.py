import json
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch

import check_migration
import migrate


class MemoryPlanTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.module = self.root / "modules.json"
        self.mapping = self.root / "mapping.json"
        self.module.write_text(json.dumps({
            "format": "airi-module-settings",
            "version": 1,
            "data": {
                "memory": {"entries": [
                    {"id": "entry-one", "description": "Example", "body": "First example", "persona": "old-card"},
                    {"id": "entry-two", "description": "", "body": "Second example"},
                ], "enabled": True},
                "recipes": {"recipes": [{"name": "Example recipe", "instructions": "Example only"}]},
                "otherSettings": {"example": True},
            },
        }))
        self.mapping.write_text('{"old-card":"new-card"}')

    def test_requires_warning_confirmation_before_reading(self):
        with self.assertRaisesRegex(migrate.MigrationError, "unconfirmed_export"):
            migrate.read_memory_plan(self.root / "absent", self.root / "absent", False)

    def test_only_prepares_memories_and_recipe_names(self):
        entries, names = migrate.read_memory_plan(self.module, self.mapping, True)
        self.assertEqual(entries, [
            {"description": "Example", "body": "First example", "persona": "new-card"},
            {"description": "", "body": "Second example"},
        ])
        self.assertEqual(names, ["Example recipe"])

    def test_unmapped_persona_stops_preparation(self):
        self.mapping.write_text("{}")
        with self.assertRaises(KeyError):
            migrate.read_memory_plan(self.module, self.mapping, True)

    def test_memory_reexport_matches_by_content_and_new_card_without_entry_ids(self):
        after = self.root / "after.json"
        state = json.loads(self.module.read_text())
        entries = state["data"]["memory"]["entries"]
        entries[0].update(id="new-one", persona="new-card")
        entries[1].update(id="new-two")
        after.write_text(json.dumps(state))
        result = check_migration.compare_memory(self.module, after, {"old-card": "new-card"})
        self.assertEqual(result["contents_and_card_equal"], 2)
        self.assertEqual(result["unknown_target_personas"], 0)
        self.assertEqual(result["contents_equal"], 0)


class AppGuardTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()

    def test_wrong_version_or_application_is_refused_before_launch(self):
        contents = self.root / "Example.app" / "Contents"
        contents.mkdir(parents=True)
        info = contents / "Info.plist"
        for bundle, version in [(migrate.OFFICIAL, "0.17.0"), (migrate.FORK, "0.16.2")]:
            info.write_bytes(plistlib.dumps({
                "CFBundleIdentifier": bundle,
                "CFBundleShortVersionString": version,
            }))
            with self.assertRaisesRegex(migrate.MigrationError, "version"):
                migrate.app_identity(contents.parent, migrate.OFFICIAL)

    def test_default_requires_confirmation_and_symlink_is_refused(self):
        profile = self.root / "default"
        profile.mkdir(mode=0o700)
        alias = self.root / "alias"
        alias.symlink_to(profile)
        with patch.object(migrate, "default_profiles", return_value=[profile]):
            with self.assertRaisesRegex(migrate.MigrationError, "default_profile"):
                migrate.target_profile(profile, False)
            with self.assertRaisesRegex(migrate.MigrationError, "^profile$"):
                migrate.target_profile(alias, True)
            self.assertEqual(migrate.target_profile(profile, True), profile)

    def test_helper_restores_original_extension_config(self):
        profile = self.root / "profile"
        profile.mkdir(mode=0o700)
        state, config, extension = migrate.state_paths(profile)
        state.mkdir(mode=0o700)
        previous = b'{"enabled":["example"],"autoReload":[], "known":{}}\n'
        config.write_bytes(previous)
        migrate.stage(profile, state, config, extension, {"action": "memory"})
        self.assertEqual(json.loads(config.read_text())["enabled"], [migrate.HELPER])
        with migrate.state_lock(state):
            migrate.restore(profile, state, config, extension)
        self.assertEqual(config.read_bytes(), previous)
        self.assertFalse(extension.exists())
        self.assertFalse(state.exists())

    def test_active_profile_blocks_before_installing_helper(self):
        profile = self.root / "active"
        profile.mkdir(mode=0o700)
        (profile / "SingletonLock").symlink_to("example-lock")
        with self.assertRaisesRegex(migrate.MigrationError, "busy"):
            migrate.run_app(self.root, profile, {"action": "memory"})
        self.assertFalse((profile / migrate.STATE_NAME).exists())

    def test_recover_ignores_only_a_stale_singleton_link_from_this_host(self):
        profile = self.root / "profile"
        profile.mkdir(mode=0o700)
        lock = profile / "SingletonLock"
        lock.symlink_to("example-local-123")
        with patch.object(migrate.socket, "gethostname", return_value="example-local"):
            with patch.object(migrate.os, "kill", side_effect=ProcessLookupError):
                self.assertFalse(migrate.singleton_active(profile))
        with patch.object(migrate.socket, "gethostname", return_value="example-other"):
            self.assertTrue(migrate.singleton_active(profile))

    def test_git_worktree_is_not_a_private_output_directory(self):
        output = self.root / "checkout"
        output.mkdir(mode=0o700)
        (output / ".git").touch()
        with self.assertRaisesRegex(migrate.MigrationError, "output"):
            migrate.require_output(output / "example.zip")
