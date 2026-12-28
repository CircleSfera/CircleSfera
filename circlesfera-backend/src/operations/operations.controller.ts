import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  AdminGuard,
  RequireStaffPermissions,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { LiveCapacityService } from '../live/capacity/live-capacity.service.js';
import { CspReportStore } from '../security-reports/csp-report.store.js';
import { OrphanFilesReportService } from './orphan-files-report.service.js';
import { ServerResourcesService } from './server-resources.service.js';
import { ServerTasksService } from './server-tasks.service.js';
import { WarehouseReportService } from './warehouse-report.service.js';

/**
 * The Operations page of the Backoffice: the read-only reports staff would
 * otherwise run by hand. Staff with the system permission only. Each answer
 * holds counts, sizes, ratios and dates: never a person's data, an address
 * or a setting.
 */
@Controller('admin/operations')
@UseGuards(AdminJwtAuthGuard, AdminGuard)
@RequireStaffPermissions('system')
export class OperationsController {
  constructor(
    @Inject(ServerResourcesService)
    private readonly resources: ServerResourcesService,
    @Inject(WarehouseReportService)
    private readonly warehouse: WarehouseReportService,
    @Inject(CspReportStore) private readonly csp: CspReportStore,
    @Inject(OrphanFilesReportService)
    private readonly orphans: OrphanFilesReportService,
    @Inject(LiveCapacityService)
    private readonly lives: LiveCapacityService,
    @Inject(ServerTasksService) private readonly tasks: ServerTasksService,
  ) {}

  @Get('resources')
  @ApiResponse({ status: 200 })
  getResources() {
    return this.resources.collect();
  }

  @Get('warehouse')
  @ApiResponse({ status: 200 })
  getWarehouse() {
    return this.warehouse.report();
  }

  @Get('csp')
  @ApiResponse({ status: 200 })
  getCspSummary() {
    return this.csp.summary();
  }

  @Get('orphan-files')
  @ApiResponse({ status: 200 })
  getOrphanFiles() {
    return this.orphans.report();
  }

  // Lives and recordings running against their limits.
  @Get('lives')
  @ApiResponse({ status: 200 })
  getLives() {
    return this.lives.report();
  }

  // The nightly copies and the weekly check that they can be restored.
  @Get('backups')
  @ApiResponse({ status: 200 })
  getBackups() {
    return this.tasks.report();
  }
}
