const { writeFileSync } = require('node:fs');
const { isAbsolute } = require('node:path');
const { PrismaClient } = require('@prisma/client');

const needsUpdate = { OR: [{ annualPriceCNY: null }, { annualPriceCNY: { not: 0 } }] };

async function setEmployeePricesFree(prisma, database, backupPath) {
  return prisma.$transaction(async tx => {
    if (!backupPath) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const [connection] = await tx.$queryRaw`SELECT current_database() AS name`;
    if (connection.name !== database) throw new Error('Connected database does not match --database');

    if (backupPath) {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await tx.$executeRaw`LOCK TABLE digital_employees IN SHARE ROW EXCLUSIVE MODE`;
    }

    const total = await tx.digitalEmployee.count();
    const rows = await tx.digitalEmployee.findMany({
      where: needsUpdate,
      select: { id: true, name: true, status: true, annualPriceCNY: true },
      orderBy: { id: 'asc' },
    });
    const planned = rows.length;
    const report = { mode: backupPath ? 'apply' : 'preview', database, total,
      alreadyFree: total - planned, planned, publishedToChange: rows.filter(row => row.status === 'APPROVED').length,
      changed: 0 };
    if (!backupPath || !planned) return report;

    writeFileSync(backupPath, JSON.stringify({ database, capturedAt: new Date().toISOString(), rows }, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 });
    const { count } = await tx.digitalEmployee.updateMany({ where: needsUpdate, data: { annualPriceCNY: 0 } });
    if (count !== planned || await tx.digitalEmployee.count({ where: needsUpdate }) !== 0) {
      throw new Error('Price update verification failed; changes were rolled back');
    }
    return { ...report, changed: count, backupPath };
  }, { isolationLevel: backupPath ? 'ReadCommitted' : 'RepeatableRead', timeout: 20_000 });
}

async function main() {
  const [databaseFlag, database, applyFlag, backupPath, ...extra] = process.argv.slice(2);
  if (databaseFlag !== '--database' || !database || database.startsWith('-') || extra.length
    || (applyFlag !== undefined && (applyFlag !== '--apply' || !backupPath || !isAbsolute(backupPath)))) {
    throw new Error('Usage: node set-employee-prices-free.cjs --database <name> [--apply <absolute-backup-path>]');
  }
  const prisma = new PrismaClient();
  try { console.log(JSON.stringify(await setEmployeePricesFree(prisma, database, backupPath))); }
  finally { await prisma.$disconnect(); }
}

if (require.main === module) void main().catch(error => {
  console.error(error.name === 'PrismaClientInitializationError'
    ? 'Could not connect using the configured database connection.' : error.message);
  process.exitCode = 1;
});
