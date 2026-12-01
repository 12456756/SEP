import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/prisma/prisma.service';
import { VIDEO_REFERENCE_MAX_BYTES } from '../src/shared/media-runtime-parameters';

export async function raiseVideoImageInputLimit(prisma: Pick<PrismaService, '$transaction'>, apply = false) {
  return prisma.$transaction(async tx => {
    const rows = await tx.mediaModelProfile.findMany({ where: { kind: 'video' },
      select: { profileId: true, configVersion: true, capabilities: true } });
    const changed: string[] = [];
    for (const row of rows) {
      const capabilities = row.capabilities;
      if (!capabilities || Array.isArray(capabilities) || typeof capabilities !== 'object'
        || capabilities.maxInputBytes !== 10 * 1024 * 1024) continue;
      changed.push(row.profileId);
      if (!apply) continue;
      const result = await tx.mediaModelProfile.updateMany({
        where: { profileId: row.profileId, configVersion: row.configVersion,
          capabilities: { equals: capabilities as Prisma.InputJsonValue } },
        data: { capabilities: { ...capabilities, maxInputBytes: VIDEO_REFERENCE_MAX_BYTES },
          configVersion: `cfg_${randomUUID()}` },
      });
      if (result.count !== 1) throw new ConflictException('视频配置已并发变更，请重新运行更新');
    }
    return { mode: apply ? 'apply' : 'dry-run', profileIds: changed, maxInputBytes: VIDEO_REFERENCE_MAX_BYTES };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply')) throw new Error('Usage: raise-video-image-input-limit.ts [--apply]');
  const prisma = new PrismaService();
  try { console.log(JSON.stringify(await raiseVideoImageInputLimit(prisma, args.includes('--apply')))); }
  finally { await prisma.$disconnect(); }
}

if (require.main === module) void main().catch(error => { console.error(error); process.exitCode = 1; });
