import { Module } from '@nestjs/common';
import { SkillPackageModule } from '../skill-package/skill-package.module';
import { AdminStandaloneSkillController, EnterpriseStandaloneSkillController } from './standalone-skill.controller';
import { StandaloneSkillService } from './standalone-skill.service';
import { ClientStandaloneSkillController } from './standalone-skill-client.controller';

@Module({
  imports: [SkillPackageModule],
  controllers: [EnterpriseStandaloneSkillController, AdminStandaloneSkillController, ClientStandaloneSkillController],
  providers: [StandaloneSkillService],
})
export class StandaloneSkillModule {}
