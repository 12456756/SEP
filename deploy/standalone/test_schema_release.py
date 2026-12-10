import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('schema_release', Path(__file__).with_name('schema-release.py'))
schema = importlib.util.module_from_spec(spec)
spec.loader.exec_module(schema)


class MigrationChecks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.path = self.directory / 'reviewed'
        self.path.mkdir()
        (self.path / 'migration.sql').write_bytes(b'ALTER TABLE example ADD COLUMN optional_value TEXT;\n')
        self.checksum = hashlib.sha256((self.path / 'migration.sql').read_bytes()).hexdigest()
        self.allow = patch.object(schema, 'REVIEWED', {'reviewed': self.checksum})
        self.allow.start()

    def tearDown(self):
        self.allow.stop()
        self.temp.cleanup()

    def test_only_exact_reviewed_sql_can_be_pending(self):
        self.assertEqual(schema.pending_migrations([], self.directory), ['reviewed'])
        (self.path / 'migration.sql').write_bytes(b'DROP TABLE example;\n')
        with self.assertRaisesRegex(RuntimeError, 'not been reviewed'):
            schema.pending_migrations([], self.directory)

    def test_unreviewed_migration_is_rejected(self):
        other = self.directory / 'unreviewed'
        other.mkdir()
        (other / 'migration.sql').write_text('SELECT 1;')
        with self.assertRaisesRegex(RuntimeError, 'not been reviewed'):
            schema.pending_migrations([], self.directory)

    def test_completed_and_failed_migrations_are_distinguished(self):
        row = {'name': 'reviewed', 'checksum': self.checksum, 'done': True, 'rolledBack': False}
        self.assertEqual(schema.pending_migrations([row], self.directory), [])
        row['done'] = False
        with self.assertRaisesRegex(RuntimeError, 'Unfinished'):
            schema.pending_migrations([row], self.directory)

    def test_historical_checksum_drift_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, 'modified historical'):
            schema.pending_migrations([{'name': 'reviewed', 'checksum': 'changed', 'done': True, 'rolledBack': False}], self.directory)

    def test_identical_crlf_sql_is_accepted(self):
        (self.path / 'migration.sql').write_bytes((self.path / 'migration.sql').read_bytes().replace(b'\n', b'\r\n'))
        self.assertEqual(schema.pending_migrations([], self.directory), ['reviewed'])

    def test_migrator_only_accesses_selected_network_and_readonly_schema(self):
        release = schema.SchemaRelease('abcdef123456')
        tool = release.tool('image', 'private-database-url', ['isolated'])
        self.assertEqual(tool['networks'], ['isolated'])
        self.assertNotIn('ports', tool)
        self.assertTrue(tool['volumes'][0].endswith(':ro'))
        self.assertIn('prisma migrate deploy', tool['command'][0])

    def test_apply_cannot_use_failed_or_different_rehearsal(self):
        release = schema.SchemaRelease('abcdef123456')
        for state in ({'status': 'failed'}, {'status': 'verified', 'oldClientCompatible': False}):
            with patch.object(release, 'state', return_value=state), \
                 patch.object(release, 'source', return_value={'db': 'database'}), \
                 patch.object(schema, 'migration_rows', return_value=[]), patch.object(schema, 'pending_migrations', return_value=['reviewed']):
                with self.assertRaisesRegex(RuntimeError, 'matching verified rehearsal'):
                    release.apply()

    def test_apply_requires_the_same_schema_and_original_database(self):
        release = schema.SchemaRelease('abcdef123456')
        state = {'status': 'verified', 'oldClientCompatible': True, 'migrationHash': 'verified-hash',
                 'pending': ['reviewed'], 'database': {'id': 'original-db', 'image': 'db-image'}}
        with patch.object(release, 'state', return_value=state), \
             patch.object(release, 'source', return_value={'db': 'database'}), \
             patch.object(schema, 'migration_rows', return_value=[]), patch.object(schema, 'pending_migrations', return_value=['reviewed']), \
             patch.object(schema.bg, 'migration_hash', return_value='different-hash'), patch.object(schema.app, 'assert_identity') as identity:
            with self.assertRaisesRegex(RuntimeError, 'matching verified rehearsal'):
                release.apply()
        identity.assert_not_called()

    def test_no_pending_migration_is_an_idempotent_noop(self):
        release = schema.SchemaRelease('abcdef123456')
        with patch.object(release, 'state', return_value={'status': 'applied'}), \
             patch.object(release, 'source', return_value={'db': 'database'}), \
             patch.object(schema, 'migration_rows', return_value=[]), patch.object(schema, 'pending_migrations', return_value=[]), \
             patch.object(release, 'caddy') as caddy, patch.object(release, 'dump') as backup:
            release.apply()
        caddy.assert_not_called()
        backup.assert_not_called()


class DecemberReleaseChecks(unittest.TestCase):
    def test_exact_scene_and_standalone_skill_migrations_are_reviewed(self):
        directory = Path(__file__).resolve().parents[2] / 'backend/prisma/migrations'
        pending = {name for name in schema.REVIEWED if name.startswith('20261210')}
        self.assertEqual(len(pending), 4)
        rows = [{'name': path.name, 'checksum': hashlib.sha256((path / 'migration.sql').read_bytes().replace(b'\r\n', b'\n')).hexdigest(),
                 'done': True, 'rolledBack': False} for path in directory.iterdir() if path.is_dir() and path.name not in pending]
        self.assertEqual(schema.pending_migrations(rows, directory), sorted(pending))

    def test_missing_new_table_or_enum_blocks_validation(self):
        with patch.object(schema.bg, 'sql', return_value='YES'):
            with self.assertRaisesRegex(RuntimeError, 'standalone_skills.id'):
                schema.validate_columns('database')
        def result(_db, query):
            if 'pg_enum' in query:
                return 'SAVED_NOT_SUBMITTED'
            return 'YES' if any(f"column_name='{field}'" in query and f"table_name='{table}'" in query
                                for table, fields in schema.EXPECTED_COLUMNS.items() for field in fields) else 'NO'
        with patch.object(schema.bg, 'sql', side_effect=result):
            with self.assertRaisesRegex(RuntimeError, 'StandaloneSkillStatus'):
                schema.validate_columns('database')


if __name__ == '__main__':
    unittest.main()
