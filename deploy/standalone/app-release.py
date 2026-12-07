#!/usr/bin/env python3
"""Repeatable application releases using the active isolated production data."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import sys

spec = importlib.util.spec_from_file_location('sep_blue_green', Path(__file__).with_name('blue-green.py'))
bg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bg)
ROOT = bg.ROOT
SOURCE = bg.SOURCE


def marker(name):
    path = ROOT / '.deploy' / name
    if not path.exists():
        return None
    value = path.read_text().strip()
    if not re.fullmatch(bg.TAG_PATTERN, value):
        raise RuntimeError('Invalid release marker: ' + name)
    return value


def write_marker(name, value):
    path = ROOT / '.deploy' / name
    if value is None:
        path.unlink(missing_ok=True)
    else:
        temporary = path.with_suffix('.tmp')
        temporary.write_text(value + '\n')
        os.replace(temporary, path)


def healthy(name):
    state = bg.inspect(name)['State']
    if not state.get('Running') or state.get('Health', {}).get('Status') != 'healthy':
        raise RuntimeError('Production service is not healthy: ' + name)


def identity(container):
    return {'id': container['Id'], 'image': container['Image']}


def assert_identity(name, expected):
    if identity(bg.inspect(name)) != expected:
        raise RuntimeError('Retained container identity changed: ' + name)


def active_source():
    current = marker('active-app-release')
    if current:
        state = bg.load(ROOT / 'app-releases' / current / 'state.json')
        if state['status'] != 'active':
            raise RuntimeError('Active application release state is inconsistent')
        return {**state['data'], 'backend': state['backend'], 'web': state['web'],
                'migrator': state['images']['migrator']}, current
    initial = marker('active-blue-green')
    if not initial or marker('isolated-release') != initial:
        raise RuntimeError('An active isolated-data production installation is required')
    path = ROOT / 'blue-green' / initial / 'final'
    if bg.load(path / 'state.json')['status'] != 'active':
        raise RuntimeError('Initial isolated release is not active')
    config = bg.load(path / 'compose.json')['services']
    return {'backend': 'sep-blue-backend', 'web': 'sep-blue-web',
            'db': config['postgres']['container_name'], 'redis': config['redis']['container_name'],
            'migrator': config['migrator']['image']}, None


def render_route(original, source_backend, source_web, backend, web):
    # Replace only the active SEP upstreams; preserve body limits and other sites.
    bg.render_caddy(original, '', maintenance=True)
    head, tail = original.split('# LONGDAO-AI-BEGIN', 1)
    for old, new, port in ((source_backend, backend, 3001), (source_web, web, 3000)):
        pattern = rf'(?<![A-Za-z0-9_.-]){re.escape(old)}:{port}(?![0-9])'
        head, count = re.subn(pattern, f'{new}:{port}', head)
        if not count:
            raise RuntimeError('Current SEP route does not match the active application')
    return head + '# LONGDAO-AI-BEGIN' + tail


def app_service(container, image, name, networks):
    mounts = []
    for mount in container.get('Mounts', []):
        if mount['Type'] != 'bind':
            raise RuntimeError('Application mounts must be reviewed before reusing non-bind storage')
        source = Path(mount['Source']).resolve()
        source.relative_to(ROOT.resolve())
        mounts.append({'type': 'bind', 'source': str(source), 'target': mount['Destination'],
                       'read_only': not mount['RW'], 'bind': {'create_host_path': False}})
    service = {
        'image': image, 'container_name': name, 'restart': 'unless-stopped',
        'environment': dict(item.split('=', 1) for item in container['Config']['Env']),
        'volumes': mounts, 'networks': networks,
        'logging': {'driver': 'json-file', 'options': {'max-size': '20m', 'max-file': '3'}},
    }
    # Preserve configured application resource budgets rather than removing them.
    host = container['HostConfig']
    for field, key in [('Memory', 'mem_limit'), ('MemorySwap', 'memswap_limit'), ('NanoCpus', 'nano_cpus'), ('PidsLimit', 'pids_limit')]:
        if host.get(field):
            if field == 'NanoCpus':
                service['cpus'] = host[field] / 1_000_000_000
            else:
                service[key] = host[field]
    return service


class AppRelease(bg.Release):
    def __init__(self, tag):
        super().__init__(tag, 'final')
        self.path = ROOT / 'app-releases' / tag
        self.state_path = self.path / 'state.json'
        self.name = 'sep-prod-' + tag
        self.backend, self.web = self.name + '-backend', self.name + '-web'

    def lifecycle(self, function, target):
        if function not in ('drain_gateway', 'signal_and_wait_stopped', 'resume_gateway', 'restore_restart_policy'):
            raise ValueError('Unsupported lifecycle action')
        if not re.fullmatch(r'sep-(?:blue|green)-(?:backend|web)|sep-(?:app|prod)-' + bg.TAG_PATTERN + r'-(?:backend|web)', target):
            raise ValueError('Invalid production application target')
        script = 'SEP_DEPLOY_LIBRARY=true source "$1/deploy/production/sep-deploy.sh"; '
        script += 'STATE_DIR=/www/sep/.deploy; ' + function + ' "$2"'
        bg.run('bash', '-Eeuo', 'pipefail', '-c', script, 'lifecycle', SOURCE, target)

    def verify_schema(self, db):
        rows = bg.sql(db, "SELECT json_build_object('name',migration_name,'checksum',checksum,'done',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) FROM _prisma_migrations;")
        try:
            bg.verify_migrations([json.loads(line) for line in rows.splitlines()], SOURCE / 'backend/prisma/migrations')
        except RuntimeError:
            raise RuntimeError('Application-only release requires identical completed database migrations; use a separately reviewed migration plan') from None

    def preflight(self):
        if os.geteuid() != 0:
            raise RuntimeError('Run on the SEP server as root')
        if marker('app-release-pending'):
            raise RuntimeError('A candidate is pending; activate or roll it back first')
        if self.path.exists():
            raise RuntimeError('Immutable release directory exists; use a new release tag')
        source, previous = active_source()
        for name in (source['backend'], source['web'], source['db'], source['redis']):
            healthy(name)
        self.verify_schema(source['db'])
        original = (ROOT / 'deploy/Caddyfile').read_text()
        next_route = render_route(original, source['backend'], source['web'], self.backend, self.web)
        self.validate_caddy(next_route)
        self.validate_caddy(bg.render_caddy(original, '', maintenance=True))
        self.validate_caddy(original)
        if bg.shutil.disk_usage(ROOT).free < 10 * 1024 ** 3:
            raise RuntimeError('Less than 10 GiB free on the data disk')
        containers = {name: bg.inspect(name) for name in (source['backend'], source['web'], source['db'], source['redis'])}
        backend_networks = set(containers[source['backend']]['NetworkSettings']['Networks'])
        db_networks = set(containers[source['db']]['NetworkSettings']['Networks'])
        redis_networks = set(containers[source['redis']]['NetworkSettings']['Networks'])
        if bg.SHARED_NETWORK not in backend_networks or not (backend_networks & db_networks & redis_networks):
            raise RuntimeError('Active production data network is inconsistent')
        return source, previous, containers, original

    def prepare(self, source, previous, containers, original):
        self.path.mkdir(parents=True, mode=0o700)
        bg.LOG_PATH = self.path / 'operations.log'
        self.mark_initial(source, previous, containers)
        (self.path / 'Caddyfile.original').write_text(original)
        networks = sorted(containers[source['backend']]['NetworkSettings']['Networks'])
        aliases = {name: 'network' + str(index) for index, name in enumerate(networks)}
        images = bg.build_images(self.tag, {
            'backend': containers[source['backend']]['Image'], 'web': containers[source['web']]['Image'],
            'migrator': source['migrator'], 'targetBackend': self.backend,
        })
        bg.LOG_PATH = self.path / 'operations.log'
        # Pin the built artifacts to IDs before preparing any live state changes.
        images = {key: bg.inspect(value)['Id'] for key, value in images.items()}
        backend = app_service(containers[source['backend']], images['backend'], self.backend, list(aliases.values()))
        web = app_service(containers[source['web']], images['web'], self.web, [aliases[bg.SHARED_NETWORK]])
        web['environment']['API_ORIGIN'] = f'http://{self.backend}:3001'
        backend['healthcheck'] = {'test': ['CMD', 'node', '-e', "fetch('http://127.0.0.1:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
                                  'interval': '5s', 'timeout': '5s', 'retries': 36}
        web['healthcheck'] = {'test': ['CMD', 'node', '-e', "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
                              'interval': '5s', 'timeout': '5s', 'retries': 36}
        web['depends_on'] = {'backend': {'condition': 'service_healthy'}}
        web['ports'] = ['127.0.0.1::3000']
        bg.save(self.path / 'compose.json', bg.compose_escape({'services': {'backend': backend, 'web': web},
            'networks': {alias: {'external': True, 'name': name} for name, alias in aliases.items()}}))
        self.compose('config', '-q')
        self.mark(images=images, status='prepared')

    def mark_initial(self, source, previous, containers):
        bg.save(self.state_path, {'tag': self.tag, 'source': str(SOURCE), 'status': 'preparing',
            'backend': self.backend, 'web': self.web, 'previousActive': previous,
            'previous': source, 'data': {'db': source['db'], 'redis': source['redis']},
            'identities': {name: identity(container) for name, container in containers.items()},
            'migrationHash': bg.migration_hash(), 'createdAt': bg.datetime.datetime.now(bg.datetime.timezone.utc).isoformat()})

    def assert_retained(self):
        state = self.state()
        for name, expected in state['identities'].items():
            assert_identity(name, expected)

    def assert_previous_stopped(self):
        state = self.state()
        for key in ('backend', 'web'):
            if bg.inspect(state['previous'][key])['State']['Running']:
                raise RuntimeError('Previous application workers must be stopped')

    def freeze(self):
        state = self.state()
        self.assert_retained()
        if marker('active-app-release') != state['previousActive'] or marker('app-release-pending'):
            raise RuntimeError('Active release changed while building')
        if (ROOT / 'deploy/Caddyfile').read_text() != (self.path / 'Caddyfile.original').read_text():
            raise RuntimeError('Gateway configuration changed while building; retry before maintenance')
        self.verify_schema(state['data']['db'])
        write_marker('app-release-pending', self.tag)
        self.mark(status='freezing')
        current = (ROOT / 'deploy/Caddyfile').read_text()
        self.caddy(bg.render_caddy(current, '', maintenance=True))
        status = bg.run('curl', '--noproxy', '*', '--resolve', 'sep.longdaoec.com:443:127.0.0.1', '-sS',
                        '--max-time', '15', '-o', '/dev/null', '-w', '%{http_code}', 'https://sep.longdaoec.com/')
        if status != '503':
            raise RuntimeError('Maintenance route was not applied')
        self.lifecycle('drain_gateway', state['previous']['backend'])
        self.lifecycle('signal_and_wait_stopped', state['previous']['backend'])
        self.lifecycle('signal_and_wait_stopped', state['previous']['web'])

    def backup(self):
        state = self.state()
        self.mark(status='backup')
        with open(self.path / 'database.dump', 'xb') as stream:
            os.chmod(stream.name, 0o600)
            bg.run('docker', 'exec', state['data']['db'], 'pg_dump', '-U', 'sep_admin', '-d', 'sep_prod', '-Fc', output=stream)
        bg.run('docker', 'exec', '-i', state['data']['db'], 'pg_restore', '-l', data=(self.path / 'database.dump').read_bytes())
        redis = state['data']['redis']
        remote = '/tmp/sep-app-' + self.tag + '.rdb'
        bg.run('docker', 'exec', redis, 'redis-cli', '--rdb', remote)
        bg.run('docker', 'cp', redis + ':' + remote, self.path / 'redis-backup.rdb')
        bg.run('docker', 'exec', redis, 'rm', remote)
        bg.save(self.path / 'backup-checksums.json', {name: hashlib.sha256((self.path / name).read_bytes()).hexdigest()
                                                    for name in ('database.dump', 'redis-backup.rdb')})

    def assert_candidate(self, running=False):
        state = self.state()
        names = bg.run('docker', 'container', 'ls', '-a', '--format', '{{.Names}}').splitlines()
        for name, kind in ((self.backend, 'backend'), (self.web, 'web')):
            if name not in names:
                if running:
                    raise RuntimeError('Candidate container is missing')
                continue
            container = bg.inspect(name)
            if container['Config'].get('Labels', {}).get('com.docker.compose.project') != self.name or container['Image'] != state['images'][kind]:
                raise RuntimeError('Candidate container ownership or image mismatch')

    def check_app(self, backend=None, web=None):
        backend, web = backend or self.backend, web or self.web
        for name in (backend, web):
            self.wait(name)
        for name, path, port in ((backend, '/api/health/ready', 3001), (web, '/', 3000), (web, '/api/health', 3000)):
            bg.run('docker', 'exec', name, 'node', '-e',
                "fetch(process.argv[1],{signal:AbortSignal.timeout(130000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
                f'http://127.0.0.1:{port}{path}')

    def stage(self):
        inputs = self.preflight()
        self.prepare(*inputs)
        try:
            self.freeze()
            self.backup()
            self.assert_retained()
            self.assert_previous_stopped()
            self.assert_candidate()
            self.compose('up', '-d', 'backend', 'web')
            self.assert_candidate(running=True)
            self.check_app()
            self.mark(status='awaiting-acceptance')
            print('Candidate ready; public site remains in maintenance. Inspect its loopback port with docker port ' + self.web, flush=True)
        except BaseException:
            self.mark(failed=True)
            if marker('app-release-pending') == self.tag:
                self.rollback()
            raise

    def activate(self):
        state = self.state()
        if state['status'] != 'awaiting-acceptance' or marker('app-release-pending') != self.tag:
            raise RuntimeError('Candidate is not awaiting acceptance')
        self.assert_retained()
        self.assert_candidate(running=True)
        if marker('active-app-release') != state['previousActive']:
            raise RuntimeError('Active release changed before activation')
        self.assert_previous_stopped()
        acceptance = bg.load(self.path / 'acceptance.json')
        if acceptance != {'tag': self.tag, 'uploads': True, 'client': True}:
            raise RuntimeError('Upload and client acceptance is incomplete')
        self.check_app()
        original = (self.path / 'Caddyfile.original').read_text()
        route = render_route(original, state['previous']['backend'], state['previous']['web'], self.backend, self.web)
        route = bg.restore_caddy(route, (ROOT / 'deploy/Caddyfile').read_text())
        try:
            self.caddy(route)
            bg.run('curl', '--noproxy', '*', '--resolve', 'sep.longdaoec.com:443:127.0.0.1', '--fail', '--max-time', '150',
                   '-sS', 'https://sep.longdaoec.com/api/health/ready')
            self.mark(status='active')
            write_marker('active-app-release', self.tag)
            write_marker('app-release-pending', None)
        except BaseException:
            self.rollback()
            raise

    def rollback(self):
        state = self.state()
        current, pending = marker('active-app-release'), marker('app-release-pending')
        if current not in (self.tag, state['previousActive']) or pending not in (None, self.tag):
            raise RuntimeError('Cannot roll back an unrelated or superseded application release')
        if current != self.tag and pending != self.tag:
            raise RuntimeError('Release is neither active nor pending')
        self.assert_retained()
        self.assert_candidate()
        self.caddy(bg.render_caddy((ROOT / 'deploy/Caddyfile').read_text(), '', maintenance=True))
        names = bg.run('docker', 'container', 'ls', '-a', '--format', '{{.Names}}').splitlines()
        for name in (self.backend, self.web):
            if name in names and bg.inspect(name)['State']['Running']:
                if name == self.backend:
                    self.lifecycle('drain_gateway', name)
                self.lifecycle('signal_and_wait_stopped', name)
        # Never start the previous workers until every candidate has stopped.
        for key in ('backend', 'web'):
            name = state['previous'][key]
            if not bg.inspect(name)['State']['Running']:
                bg.run('docker', 'start', name)
            self.wait(name)
        self.lifecycle('resume_gateway', state['previous']['backend'])
        self.check_app(state['previous']['backend'], state['previous']['web'])
        for key in ('backend', 'web'):
            self.lifecycle('restore_restart_policy', state['previous'][key])
        self.caddy(bg.restore_caddy((self.path / 'Caddyfile.original').read_text(), (ROOT / 'deploy/Caddyfile').read_text()))
        self.mark(status='rolled-back')
        write_marker('active-app-release', state['previousActive'])
        write_marker('app-release-pending', None)
        print('Previous application restored; current production data and all release artifacts retained', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['app-stage', 'app-activate', 'app-rollback', 'app-status'])
    parser.add_argument('--tag', required=True)
    args = parser.parse_args()
    release = AppRelease(args.tag)
    os.umask(0o077)
    def interrupted(signum, _frame):
        raise RuntimeError('Application release interrupted by signal ' + str(signum))
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, interrupted)
    import fcntl
    with open(ROOT / '.deploy.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if release.path.is_dir():
            bg.LOG_PATH = release.path / 'operations.log'
        if args.action == 'app-status':
            state = release.state()
            print(json.dumps({key: state.get(key) for key in ('tag', 'status', 'backend', 'web', 'failed')}, indent=2))
        else:
            getattr(release, args.action.removeprefix('app-').replace('-', '_'))()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
