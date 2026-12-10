import { Body, Controller, Put, UseGuards } from '@nestjs/common';
import { ResearchMaterialsService } from './research-materials.service.js';
import { JwtAuthGuard, type JwtUser } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.js';
import { CurrentUser } from '../../common/decorators/current-user.js';

/** 共享材料（外置文章文档）修改：仅 researcher；校验与审计在 service。 */
@Controller('api/research/materials')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('researcher')
export class ResearchMaterialsController {
  constructor(private readonly service: ResearchMaterialsService) {}

  @Put()
  update(@Body() body: unknown, @CurrentUser() u: JwtUser) {
    return this.service.update(body, u);
  }
}
