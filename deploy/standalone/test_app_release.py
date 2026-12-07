import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('app_release', Path(__file__).with_name('app-release.py'))
app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(app)
bg = app.bg
TAG = 'abcdef123456-123456abcdef'


class AppReleaseChecks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.patches = [patch.object(app, 'ROOT', self.root), patch.object(bg, 'ROOT', self.root)]
        for item in self.patches:
            item.start()
        (self.root / '.deploy').mkdir()
        (self.root / 'deploy').mkdir()
        self.original = ('sep.longdaoec.com {\n reverse_proxy sep-blue-backend:3001\n'
                         ' reverse_proxy sep-blue-web:3000\n request_body { max_size 100MB }\n}\n'
                         '# LONGDAO-AI-BEGIN\nai.example { respond 200 }\n# LONGDAO-AI-END\n')
        (self.root / 'deploy/Caddyfile').write_text(self.original)
        self.release = app.AppRelease(TAG)
        self.source = {'backend': 'sep-blue-backend', 'web': 'sep-blue-web', 'db': 'production-db',
                       'redis': 'production-redis', 'migrator': 'migrator:original'}
        self.containers = {self.source[key]: self.fixture(self.source[key]) for key in ('backend', 'web', 'db', 'redis')}

    def tearDown(self):
        bg.LOG_PATH = None
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def fixture(self, name):
        return {'Id': 'id-' + name, 'Image': 'sha256:' + name,
            'State': {'Running': True, 'Status': 'running', 'Health': {'Status': 'healthy'}},
            'Config': {'Env': ['DATABASE_URL=private-db', 'REDIS_URL=private-redis', 'SECRET=test-$only'],
                       'Labels': {}}, 'HostConfig': {'Memory': 1024 * 1024, 'NanoCpus': 1_500_000_000},
            'Mounts': [{'Type': 'bind', 'Source': str(self.root / 'business-files'), 'Destination': '/app/uploads', 'RW': True}],
            'NetworkSettings': {'Networks': {'production-private': {}, bg.SHARED_NETWORK: {}}}}

    def seed(self, status='awaiting-acceptance'):
        self.release.path.mkdir(parents=True)
        self.release.mark_initial(self.source, None, self.containers)
        self.release.mark(status=status, images={'backend': 'sha256:new-backend', 'web': 'sha256:new-web', 'migrator': 'sha256:new-migrator'})
        (self.release.path / 'Caddyfile.original').write_text(self.original)
        app.write_marker('app-release-pending', TAG)

    def test_rewrites_every_sep_route_without_replacing_other_sites_or_body_limits(self):
        original = self.original.replace(' reverse_proxy sep-blue-web', ' reverse_proxy sep-blue-backend:3001\n reverse_proxy sep-blue-web')
        result = app.render_route(original, 'sep-blue-backend', 'sep-blue-web', self.release.backend, self.release.web)
        self.assertEqual(result.count(self.release.backend + ':3001'), 2)
        self.assertNotIn('sep-blue-', result)
        self.assertIn('max_size 100MB', result)
        self.assertEqual(result.split('# LONGDAO-AI-BEGIN')[1], original.split('# LONGDAO-AI-BEGIN')[1])

    def test_route_disagreement_blocks_instead_of_guessing(self):
        with self.assertRaisesRegex(RuntimeError, 'does not match'):
            app.render_route(self.original, 'wrong-backend', 'sep-blue-web', self.release.backend, self.release.web)

    def test_invalid_tags_cannot_escape_the_release_directory(self):
        for tag in ['../data', '/etc', '', TAG + ';id']:
            with self.assertRaises(ValueError):
                app.AppRelease(tag)

    def test_new_containers_are_named_as_versioned_production_services(self):
        self.assertEqual(self.release.backend, 'sep-prod-' + TAG + '-backend')
        self.assertEqual(self.release.web, 'sep-prod-' + TAG + '-web')

    def test_lifecycle_accepts_production_and_retained_application_names(self):
        with patch.object(bg, 'run') as run:
            for prefix in ('sep-prod-', 'sep-app-'):
                for role in ('backend', 'web'):
                    self.release.lifecycle('signal_and_wait_stopped', prefix + TAG + '-' + role)
            self.assertEqual(run.call_count, 4)
            for target in ('sep-test-backend', 'sep-prod-../data-backend', 'sep-prod-' + TAG + '-postgres'):
                with self.assertRaisesRegex(ValueError, 'Invalid production application target'):
                    self.release.lifecycle('signal_and_wait_stopped', target)
            self.assertEqual(run.call_count, 4)

    def test_pending_candidate_blocks_another_release_before_build_or_stop(self):
        app.write_marker('app-release-pending', TAG)
        with patch.object(app.os, 'geteuid', return_value=0, create=True), patch.object(bg, 'build_images') as build:
            with self.assertRaisesRegex(RuntimeError, 'pending'):
                self.release.stage()
        build.assert_not_called()

    def test_first_app_release_discovers_the_active_isolated_database(self):
        initial = '111111111111'
        path = self.root / 'blue-green' / initial / 'final'
        path.mkdir(parents=True)
        app.write_marker('active-blue-green', initial)
        app.write_marker('isolated-release', initial)
        bg.save(path / 'state.json', {'status': 'active'})
        bg.save(path / 'compose.json', {'services': {
            'postgres': {'container_name': 'actual-production-db'}, 'redis': {'container_name': 'actual-production-redis'},
            'migrator': {'image': 'migrator:actual'},
        }})
        source, previous = app.active_source()
        self.assertEqual(source['db'], 'actual-production-db')
        self.assertEqual(source['redis'], 'actual-production-redis')
        self.assertEqual(source['migrator'], 'migrator:actual')
        self.assertIsNone(previous)

    def test_preflight_verifies_active_resources_without_modifying_them(self):
        with patch.object(app.os, 'geteuid', return_value=0, create=True), \
             patch.object(app, 'active_source', return_value=(self.source, None)), patch.object(app, 'healthy'), \
             patch.object(self.release, 'verify_schema'), patch.object(self.release, 'validate_caddy'), \
             patch.object(bg.shutil, 'disk_usage') as disk, patch.object(bg, 'inspect', side_effect=self.fixture):
            disk.return_value.free = 20 * 1024 ** 3
            source, previous, containers, original = self.release.preflight()
        self.assertEqual(source['db'], 'production-db')
        self.assertEqual(original, self.original)
        self.assertFalse(self.release.path.exists())

    def test_schema_changes_block_before_preparing_or_stopping_apps(self):
        with patch.object(app.os, 'geteuid', return_value=0, create=True), \
             patch.object(app, 'active_source', return_value=(self.source, None)), \
             patch.object(app, 'healthy'), patch.object(bg, 'sql', return_value=''), \
             patch.object(bg, 'verify_migrations', side_effect=RuntimeError('new migration')), \
             patch.object(self.release, 'prepare') as prepare, patch.object(self.release, 'freeze') as freeze:
            with self.assertRaisesRegex(RuntimeError, 'identical completed database migrations'):
                self.release.stage()
        prepare.assert_not_called()
        freeze.assert_not_called()

    def test_prepare_preserves_live_environment_mounts_limits_and_private_network(self):
        with patch.object(bg, 'build_images', return_value={'backend': 'b', 'web': 'w', 'migrator': 'm'}) as build, \
             patch.object(bg, 'inspect', side_effect=lambda name: {'Id': 'sha256:' + name}), patch.object(self.release, 'compose'):
            self.release.prepare(self.source, None, self.containers, self.original)
        config = bg.load(self.release.path / 'compose.json')
        self.assertEqual(set(config['services']), {'backend', 'web'})
        self.assertTrue(all(network['external'] for network in config['networks'].values()))
        backend, web = config['services']['backend'], config['services']['web']
        self.assertEqual(backend['environment']['DATABASE_URL'], 'private-db')
        self.assertEqual(backend['environment']['SECRET'], 'test-$$only')
        self.assertEqual(backend['volumes'][0]['source'], str((self.root / 'business-files').resolve()))
        self.assertFalse(backend['volumes'][0]['bind']['create_host_path'])
        self.assertEqual(backend['mem_limit'], 1024 * 1024)
        self.assertEqual(backend['cpus'], 1.5)
        self.assertNotIn('ports', backend)
        self.assertEqual(web['ports'], ['127.0.0.1::3000'])
        self.assertEqual(web['environment']['API_ORIGIN'], 'http://' + self.release.backend + ':3001')
        self.assertEqual(backend['image'], 'sha256:b')
        self.assertEqual(build.call_args.args[1]['backend'], 'sha256:sep-blue-backend')

    def test_build_uses_named_exact_bases_and_pairs_web_with_the_unique_backend(self):
        runtime = {'backend': 'sha256:actual-backend', 'web': 'sha256:actual-web', 'migrator': 'migrator:old',
                   'targetBackend': self.release.backend}
        with patch.object(bg, 'run', return_value='') as run, \
             patch.object(bg, 'inspect', side_effect=lambda name: {'Id': 'id-' + name}):
            images = bg.build_images(TAG, runtime)
        for kind in ('backend', 'web', 'migrator'):
            self.assertIn(('docker', 'image', 'tag', 'id-' + runtime[kind], f'sep-app-base-{kind}:{TAG}'),
                          [call.args for call in run.call_args_list])
        commands = [call.args for call in run.call_args_list if call.args[:2] == ('docker', 'build')]
        self.assertEqual(len(commands), 3)
        self.assertIn(f'SEP_API_ORIGIN=http://{self.release.backend}:3001', commands[-1])
        self.assertEqual(images['backend'], 'sep-app-backend:' + TAG)

    def test_existing_immutable_base_tag_blocks_all_build_mutations(self):
        with patch.object(bg, 'run', return_value=f'sep-app-base-web:{TAG}') as run:
            with self.assertRaisesRegex(RuntimeError, 'base tag already exists'):
                bg.build_images(TAG, {'backend': 'b', 'web': 'w', 'migrator': 'm', 'targetBackend': self.release.backend})
        self.assertEqual(run.call_count, 1)

    def test_unknown_storage_is_rejected_before_freezing(self):
        container = self.fixture('backend')
        container['Mounts'][0]['Type'] = 'volume'
        with self.assertRaisesRegex(RuntimeError, 'non-bind'):
            app.app_service(container, 'image', 'candidate', ['private'])

    def test_readonly_mounts_are_preserved_and_external_paths_rejected(self):
        container = self.fixture('backend')
        container['Mounts'][0]['RW'] = False
        self.assertTrue(app.app_service(container, 'image', 'candidate', ['private'])['volumes'][0]['read_only'])
        container['Mounts'][0]['Source'] = str(self.root.parent / 'another-project')
        with self.assertRaises(ValueError):
            app.app_service(container, 'image', 'candidate', ['private'])

    def test_active_container_replacement_while_building_blocks_freeze(self):
        self.seed()
        app.write_marker('app-release-pending', None)
        with patch.object(bg, 'inspect', return_value=self.fixture('different')), patch.object(self.release, 'caddy') as caddy:
            with self.assertRaisesRegex(RuntimeError, 'identity changed'):
                self.release.freeze()
        caddy.assert_not_called()
        self.assertIsNone(app.marker('app-release-pending'))

    def test_gateway_edit_while_building_blocks_freeze(self):
        self.seed()
        app.write_marker('app-release-pending', None)
        (self.root / 'deploy/Caddyfile').write_text(self.original + '# concurrently edited\n')
        with patch.object(self.release, 'assert_retained'), patch.object(self.release, 'caddy') as caddy:
            with self.assertRaisesRegex(RuntimeError, 'Gateway configuration changed'):
                self.release.freeze()
        caddy.assert_not_called()

    def test_stage_recovers_after_health_failure_but_never_starts_before_backup(self):
        events = []
        def freeze():
            events.append('freeze')
            app.write_marker('app-release-pending', TAG)
        self.release.path.mkdir(parents=True)
        bg.save(self.release.state_path, {'status': 'prepared'})
        with patch.object(self.release, 'preflight', return_value=()), patch.object(self.release, 'prepare'), \
             patch.object(self.release, 'freeze', side_effect=freeze), patch.object(self.release, 'backup', side_effect=lambda: events.append('backup')), \
             patch.object(self.release, 'assert_retained'), patch.object(self.release, 'assert_previous_stopped'), \
             patch.object(self.release, 'assert_candidate'), patch.object(self.release, 'compose', side_effect=lambda *args: events.append('start')), \
             patch.object(self.release, 'check_app', side_effect=RuntimeError('not healthy')), \
             patch.object(self.release, 'rollback', side_effect=lambda: events.append('rollback')):
            with self.assertRaisesRegex(RuntimeError, 'not healthy'):
                self.release.stage()
        self.assertEqual(events, ['freeze', 'backup', 'start', 'rollback'])

    def test_source_restart_blocks_candidate_workers_before_start(self):
        self.seed()
        with patch.object(bg, 'inspect', return_value={'State': {'Running': True}}):
            with self.assertRaisesRegex(RuntimeError, 'must be stopped'):
                self.release.assert_previous_stopped()

    def test_build_failure_never_freezes_or_rolls_back_live_environment(self):
        with patch.object(self.release, 'preflight', return_value=()), \
             patch.object(self.release, 'prepare', side_effect=RuntimeError('build failed')), \
             patch.object(self.release, 'freeze') as freeze, patch.object(self.release, 'rollback') as rollback:
            with self.assertRaisesRegex(RuntimeError, 'build failed'):
                self.release.stage()
        freeze.assert_not_called()
        rollback.assert_not_called()

    def test_activate_requires_actual_acceptance(self):
        self.seed()
        with patch.object(self.release, 'assert_retained'), patch.object(self.release, 'assert_candidate'), \
             patch.object(bg, 'inspect', return_value={'State': {'Running': False}}), patch.object(self.release, 'caddy') as caddy:
            with self.assertRaises(FileNotFoundError):
                self.release.activate()
        caddy.assert_not_called()

    def test_activation_preserves_concurrent_changes_to_other_sites_and_marks_active(self):
        self.seed()
        bg.save(self.release.path / 'acceptance.json', {'tag': TAG, 'uploads': True, 'client': True})
        current = bg.render_caddy(self.original, '', maintenance=True).replace('ai.example', 'updated-ai.example')
        (self.root / 'deploy/Caddyfile').write_text(current)
        with patch.object(self.release, 'assert_retained'), patch.object(self.release, 'assert_candidate'), \
             patch.object(bg, 'inspect', return_value={'State': {'Running': False}}), \
             patch.object(self.release, 'check_app'), patch.object(bg, 'run'), patch.object(self.release, 'caddy') as caddy:
            self.release.activate()
        self.assertIn('updated-ai.example', caddy.call_args.args[0])
        self.assertIn(self.release.backend + ':3001', caddy.call_args.args[0])
        self.assertEqual(app.marker('active-app-release'), TAG)
        self.assertIsNone(app.marker('app-release-pending'))

    def test_rollback_stops_candidate_workers_before_starting_previous(self):
        self.seed()
        events = []
        def run(*args, **kwargs):
            if args[:3] == ('docker', 'container', 'ls'):
                return self.release.backend + '\n' + self.release.web
            events.append(args)
            return ''
        def inspect(name):
            return {'State': {'Running': name.startswith(self.release.name)}}
        with patch.object(self.release, 'assert_retained'), patch.object(self.release, 'assert_candidate'), \
             patch.object(self.release, 'caddy'), patch.object(bg, 'run', side_effect=run), patch.object(bg, 'inspect', side_effect=inspect), \
             patch.object(self.release, 'wait', side_effect=lambda name: events.append(('wait', name))), \
             patch.object(self.release, 'check_app'), patch.object(self.release, 'lifecycle', side_effect=lambda action, name: events.append((action, name))):
            self.release.rollback()
        self.assertLess(events.index(('signal_and_wait_stopped', self.release.web)), events.index(('docker', 'start', 'sep-blue-backend')))
        self.assertLess(events.index(('wait', 'sep-blue-backend')), events.index(('resume_gateway', 'sep-blue-backend')))
        self.assertIsNone(app.marker('active-app-release'))
        self.assertIsNone(app.marker('app-release-pending'))
        self.assertFalse(any('postgres' in str(event) or 'redis' in str(event) for event in events))

    def test_rollback_stop_failure_leaves_maintenance_and_never_starts_previous(self):
        self.seed()
        def lifecycle(action, name):
            if action == 'signal_and_wait_stopped':
                raise RuntimeError('stop failed')
        with patch.object(self.release, 'assert_retained'), patch.object(self.release, 'assert_candidate'), \
             patch.object(self.release, 'caddy') as caddy, patch.object(bg, 'inspect', return_value={'State': {'Running': True}}), \
             patch.object(bg, 'run', return_value=self.release.backend) as run, patch.object(self.release, 'lifecycle', side_effect=lifecycle):
            with self.assertRaisesRegex(RuntimeError, 'stop failed'):
                self.release.rollback()
        self.assertEqual(caddy.call_count, 1)
        self.assertFalse(any(call.args[:2] == ('docker', 'start') for call in run.call_args_list))
        self.assertEqual(app.marker('app-release-pending'), TAG)

    def test_stale_rollback_cannot_touch_a_newer_release(self):
        self.seed()
        app.write_marker('active-app-release', '111111111111')
        with patch.object(self.release, 'caddy') as caddy:
            with self.assertRaisesRegex(RuntimeError, 'superseded'):
                self.release.rollback()
        caddy.assert_not_called()

    def test_foreign_candidate_cannot_be_stopped(self):
        self.seed()
        with patch.object(bg, 'run', return_value=self.release.backend), \
             patch.object(bg, 'inspect', return_value={'Config': {'Labels': {'com.docker.compose.project': 'another-project'}}, 'Image': 'sha256:new-backend'}):
            with self.assertRaisesRegex(RuntimeError, 'ownership'):
                self.release.assert_candidate()

    def test_next_release_uses_current_app_and_same_database(self):
        self.seed('active')
        app.write_marker('active-app-release', TAG)
        app.write_marker('app-release-pending', None)
        source, previous = app.active_source()
        self.assertEqual(source['backend'], self.release.backend)
        self.assertEqual(source['db'], 'production-db')
        self.assertEqual(source['migrator'], 'sha256:new-migrator')
        self.assertEqual(previous, TAG)

    def test_initial_migration_controls_cannot_bypass_app_release_ownership(self):
        app.write_marker('active-app-release', TAG)
        with patch.object(bg, 'Release') as factory:
            with self.assertRaisesRegex(RuntimeError, 'Application releases own'):
                bg.execute('rollback', '111111111111')
        factory.assert_not_called()


if __name__ == '__main__':
    unittest.main()
