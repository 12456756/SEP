#!/usr/bin/env python3
"""Rehearse and apply explicitly reviewed, backwards-compatible migrations."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
from urllib.parse import quote

spec = importlib.util.spec_from_file_location('sep_app_release', Path(__file__).with_name('app-release.py'))
app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(app)
bg = app.bg
ROOT, SOURCE = app.ROOT, app.SOURCE
REVIEWED = {
    '20261201011948_enterprise_employee_discount': 'a9b8f5bc17117768c41fd56d0a106db8a2d418f95d42d31550ecf915ed58dcbf',
    '20261210024002_add_scene_cases': 'd44cc7dbf9eb1a8db2c6c06cd049bd6315b64e30a2f1facb48164ecf40d459a8',
    '20261210120000_standalone_skill_saved_drafts': 'e55f91de64f40b42f7b0edcd426f47deb5d386a630b9c6d41e5c7f44479b20f8',
    '20261210120100_standalone_skill_submission': 'ff96cf78bbff007c895ae183e4bea362f6560656c182b658264148f9d60def6b',
    '20261210120200_standalone_skill_enterprise_adoption': 'e6d65210470402a97fdb526c28dfe2513f241d6eb5f640107b512fd61bd94ccb',
}
EXPECTED_COLUMNS = {
    'enterprises': ['employeeDiscountPercent', 'employeeDiscountStartsAt', 'employeeDiscountEndsAt'],
    'order_items': ['employeeDiscountPercent', 'originalAnnualPriceCNY'],
    'orders': ['employeePriceExpiresAt'],
    'standalone_skills': ['enterpriseId', 'ownerId', 'ownerName', 'submittedAt', 'submittedById',
                          'submittedByName', 'submittedRevision', 'adoptedAt', 'adoptedById', 'adoptedByName', 'adoptedRevision'],
}
EXPECTED_REQUIRED_COLUMNS = {
    'standalone_skills': ['id', 'enterpriseName', 'name', 'description', 'status', 'currentRevision', 'createdAt', 'updatedAt'],
    'standalone_skill_revisions': ['id', 'skillId', 'revision', 'idempotencyKey', 'requestHash', 'packageKey',
                                   'packageSha256', 'packageFilename', 'packageBytes', 'packageFileCount', 'content', 'createdAt'],
    'scene_case_categories': ['id', 'name', 'createdAt', 'updatedAt'],
    'scene_case_assets': ['id', 'kind', 'status', 'bytes', 'createdById', 'createdAt', 'updatedAt'],
    'scene_cases': ['id', 'title', 'category', 'description', 'sortOrder', 'createdById', 'updatedById', 'revision', 'createdAt', 'updatedAt'],
}
EXPECTED_ENUMS = {
    'StandaloneSkillStatus': ['SAVED_NOT_SUBMITTED', 'SUBMITTED'],
    'SceneCaseAssetStatus': ['PROCESSING', 'READY', 'FAILED', 'DELETING'],
}


def migration_rows(db):
    query = "SELECT json_build_object('name',migration_name,'checksum',checksum,'done',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) FROM _prisma_migrations;"
    return [json.loads(line) for line in bg.sql(db, query).splitlines()]


def pending_migrations(rows, directory):
    expected = {path.name: (path / 'migration.sql').read_bytes().replace(b'\r\n', b'\n')
                for path in directory.iterdir() if path.is_dir()}
    completed = set()
    for row in rows:
        if row['rolledBack']:
            continue
        raw = expected.get(row['name'])
        if not row['done'] or raw is None or row['checksum'] not in {
                hashlib.sha256(raw).hexdigest(), hashlib.sha256(raw.replace(b'\n', b'\r\n')).hexdigest()}:
            raise RuntimeError('Unfinished, unknown or modified historical migration')
        completed.add(row['name'])
    pending = sorted(set(expected) - completed)
    if any(hashlib.sha256(expected[name]).hexdigest() != REVIEWED.get(name) for name in pending):
        raise RuntimeError('Pending migration has not been reviewed for this release')
    return pending


def validate_columns(db):
    for columns, nullable in ((EXPECTED_COLUMNS, 'YES'), (EXPECTED_REQUIRED_COLUMNS, 'NO')):
        for table, fields in columns.items():
            for field in fields:
                value = bg.sql(db, f"SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='{table}' AND column_name='{field}';")
                if value.strip() != nullable:
                    raise RuntimeError(f'Expected migration column is missing or has wrong nullability: {table}.{field}')
    for name, labels in EXPECTED_ENUMS.items():
        value = bg.sql(db, f"SELECT enumlabel FROM pg_enum JOIN pg_type ON enumtypid=pg_type.oid WHERE typname='{name}' ORDER BY enumsortorder;")
        if value.splitlines() != labels:
            raise RuntimeError('Expected migration enum is missing or changed: ' + name)


def old_client_smoke(image, network, database_url, directory):
    env = directory / 'old-client.env'
    env.write_text('DATABASE_URL=' + database_url + '\n')
    os.chmod(env, 0o600)
    script = """const {PrismaClient}=require('@prisma/client');
const p=new PrismaClient();
p.$transaction(async t=>{await t.$executeRawUnsafe('SET TRANSACTION READ ONLY');
for(const name of ['enterprise','order','orderItem','user','subscription']){await t[name].findFirst();}
}).then(()=>console.log('Old Prisma read-only compatibility passed')).finally(()=>p.$disconnect()).catch(()=>process.exitCode=1);"""
    bg.run('docker', 'run', '--rm', '--network', network, '--cpus', '0.5', '--memory', '512m',
           '--env-file', env, '--entrypoint', 'node', image, '-e', script)


class SchemaRelease(bg.Release):
    def __init__(self, tag):
        super().__init__(tag, 'rehearsal')
        self.path = ROOT / 'schema-releases' / tag
        self.state_path = self.path / 'state.json'
        self.name = 'sep-schema-' + tag
        self.db = self.name + '-postgres'

    def source(self):
        if app.marker('app-release-pending'):
            raise RuntimeError('Finish the pending application release first')
        source, _ = app.active_source()
        for name in (source['backend'], source['web'], source['db'], source['redis']):
            app.healthy(name)
        return source

    def dump(self, db, directory):
        path = directory / 'database.dump'
        with open(path, 'xb') as stream:
            os.chmod(path, 0o600)
            bg.run('docker', 'exec', db, 'pg_dump', '-U', 'sep_admin', '-d', 'sep_prod', '-Fc', output=stream)
        bg.save(directory / 'backup-sha256.json', {'database.dump': hashlib.sha256(path.read_bytes()).hexdigest()})

    def tool(self, image, url, networks):
        return {'image': image, 'profiles': ['tools'], 'restart': 'no', 'environment': {'DATABASE_URL': url},
                'volumes': [f'{SOURCE}/backend/prisma:/release-prisma:ro'], 'networks': networks,
                'working_dir': '/app/backend', 'entrypoint': ['sh', '-ec'],
                'command': ['pnpm exec prisma migrate deploy --schema /release-prisma/schema.prisma'],
                'cpus': 0.5, 'mem_limit': '1g', 'pids_limit': 128,
                'logging': {'driver': 'json-file', 'options': {'max-size': '10m', 'max-file': '3'}}}

    def rehearse(self):
        if self.path.exists():
            raise RuntimeError('Rehearsal directory exists; use a new tag')
        source = self.source()
        pending = pending_migrations(migration_rows(source['db']), SOURCE / 'backend/prisma/migrations')
        if not pending:
            raise RuntimeError('No pending reviewed migration to rehearse')
        self.path.mkdir(parents=True, mode=0o700)
        bg.LOG_PATH = self.path / 'operations.log'
        bg.save(self.state_path, {'status': 'preparing', 'pending': pending, 'source': str(SOURCE),
            'migrationHash': bg.migration_hash(), 'database': app.identity(bg.inspect(source['db'])),
            'oldBackendImage': bg.inspect(source['backend'])['Image']})
        pg = bg.inspect(source['db'])
        pg_env = dict(value.split('=', 1) for value in pg['Config']['Env'])
        password = secrets.token_hex(32)
        url = f'postgresql://sep_admin:{password}@{self.db}:5432/sep_prod?schema=public'
        config = {'services': {
            'postgres': {'image': pg['Image'], 'container_name': self.db, 'restart': 'no',
                'environment': {'POSTGRES_USER': 'sep_admin', 'POSTGRES_PASSWORD': password, 'POSTGRES_DB': 'sep_prod', 'PGDATA': pg_env['PGDATA']},
                'volumes': [f'{self.path}/postgres:{pg_env["PGDATA"]}'], 'networks': ['private'],
                'cpus': 0.5, 'mem_limit': '768m', 'pids_limit': 128,
                'healthcheck': {'test': ['CMD-SHELL', 'pg_isready -U sep_admin -d sep_prod'], 'interval': '2s', 'retries': 60}},
            'migrator': self.tool(source['migrator'], url, ['private']),
        }, 'networks': {'private': {'internal': True}}}
        bg.save(self.path / 'compose.json', bg.compose_escape(config))
        self.dump(source['db'], self.path)
        try:
            self.compose('up', '-d', 'postgres')
            self.wait(self.db)
            with open(self.path / 'database.dump', 'rb') as stream:
                result = subprocess.run(['docker', 'exec', '-i', self.db, 'pg_restore', '-U', 'sep_admin', '-d', 'sep_prod',
                    '--exit-on-error', '--single-transaction', '--no-owner', '--no-acl'], stdin=stream, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if result.returncode:
                (self.path / 'restore-error.log').write_bytes(result.stderr)
                raise RuntimeError('Clone restore failed; inspect private restore log')
            columns = bg.schema_columns(self.db)
            bg.save(self.path / 'original-columns.json', columns)
            before = bg.audit(self.db, columns)
            bg.save(self.path / 'before-audit.json', before)
            self.compose('--profile', 'tools', 'run', '--rm', '--no-deps', '-T', 'migrator')
            after = bg.audit(self.db, columns)
            bg.compare_audits(before, after, migrated=True)
            bg.save(self.path / 'after-audit.json', after)
            bg.verify_migrations(migration_rows(self.db), SOURCE / 'backend/prisma/migrations')
            validate_columns(self.db)
            old_client_smoke(bg.inspect(source['backend'])['Image'], self.name + '_private', url, self.path)
            self.mark(status='verified', originalTableCount=len(columns), oldClientCompatible=True)
            print(json.dumps({'tag': self.tag, 'status': 'verified', 'originalTables': len(columns), 'pending': pending, 'oldClientCompatible': True}), flush=True)
        except BaseException:
            self.mark(status='failed')
            raise
        finally:
            self.compose('stop', 'postgres')

    def apply(self):
        state = self.state()
        source = self.source()
        pending = pending_migrations(migration_rows(source['db']), SOURCE / 'backend/prisma/migrations')
        if not pending:
            print('Reviewed migrations already applied; no database writes made', flush=True)
            return
        if state['status'] != 'verified' or not state.get('oldClientCompatible') or state['migrationHash'] != bg.migration_hash() or state['pending'] != pending:
            raise RuntimeError('A matching verified rehearsal is required')
        app.assert_identity(source['db'], state['database'])
        if bg.inspect(source['backend'])['Image'] != state['oldBackendImage']:
            raise RuntimeError('The old application changed since compatibility rehearsal')
        directory = self.path / 'apply'
        directory.mkdir(mode=0o700)
        bg.LOG_PATH = directory / 'operations.log'
        original = (ROOT / 'deploy/Caddyfile').read_text()
        (directory / 'Caddyfile.original').write_text(original)
        lifecycle = app.AppRelease(self.tag)
        maintenance = bg.render_caddy(original, '', maintenance=True)
        self.validate_caddy(maintenance)
        self.validate_caddy(original)
        frozen = False
        try:
            frozen = True
            self.caddy(maintenance)
            lifecycle.lifecycle('drain_gateway', source['backend'])
            for key in ('backend', 'web'):
                lifecycle.lifecycle('signal_and_wait_stopped', source[key])
            self.dump(source['db'], directory)
            columns = bg.schema_columns(source['db'])
            before = bg.audit(source['db'], columns)
            bg.save(directory / 'before-audit.json', before)
            pg = bg.inspect(source['db'])
            env = dict(value.split('=', 1) for value in pg['Config']['Env'])
            url = f'postgresql://sep_admin:{quote(env["POSTGRES_PASSWORD"], safe="")}@{source["db"]}:5432/sep_prod?schema=public'
            networks = set(pg['NetworkSettings']['Networks']) & set(bg.inspect(source['backend'])['NetworkSettings']['Networks'])
            if len(networks) != 1:
                raise RuntimeError('Ambiguous production database network')
            network = next(iter(networks))
            config = {'services': {'migrator': self.tool(source['migrator'], url, ['data'])},
                      'networks': {'data': {'external': True, 'name': network}}}
            bg.save(directory / 'compose.json', bg.compose_escape(config))
            bg.run('docker', 'compose', '-p', self.name + '-apply', '-f', directory / 'compose.json',
                   '--profile', 'tools', 'run', '--rm', '--no-deps', '-T', 'migrator')
            after = bg.audit(source['db'], columns)
            bg.compare_audits(before, after, migrated=True)
            bg.save(directory / 'after-audit.json', after)
            bg.verify_migrations(migration_rows(source['db']), SOURCE / 'backend/prisma/migrations')
            validate_columns(source['db'])
            self.mark(status='applied', productionDataPreserved=True)
            print('Reviewed additive migration applied; all original business data verified', flush=True)
        finally:
            # This allowlisted migration only adds nullable columns and was tested with the old client.
            if frozen:
                for key in ('backend', 'web'):
                    if not bg.inspect(source[key])['State']['Running']:
                        bg.run('docker', 'start', source[key])
                    self.wait(source[key])
                lifecycle.lifecycle('resume_gateway', source['backend'])
                lifecycle.check_app(source['backend'], source['web'])
                for key in ('backend', 'web'):
                    lifecycle.lifecycle('restore_restart_policy', source[key])
                self.caddy(bg.restore_caddy(original, (ROOT / 'deploy/Caddyfile').read_text()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['schema-rehearse', 'schema-apply'])
    parser.add_argument('--tag', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    def interrupted(signum, _frame):
        raise RuntimeError('Schema operation interrupted by signal ' + str(signum))
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, interrupted)
    import fcntl
    with open(ROOT / '.deploy.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        release = SchemaRelease(args.tag)
        (release.rehearse if args.action == 'schema-rehearse' else release.apply)()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
