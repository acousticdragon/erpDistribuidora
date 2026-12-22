import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { existsSync } from 'fs';
import { join } from 'path';
import { Global } from '@nestjs/common';
import { dbProvider, DB } from './db/db';
import { AuditModule } from './audit/audit.service';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { OrganizationModule } from './organization/organization.module';
import { CatalogModule } from './catalog/catalog.module';
import { InventoryModule } from './inventory/inventory.module';
import { ScaleModule } from './scale/scale.module';
import { CashModule } from './cash/cash.module';
import { AccountsModule } from './accounts/accounts.module';
import { PurchasesModule } from './purchases/purchases.module';
import { SalesModule } from './sales/sales.module';
import { InvoicingModule } from './invoicing/invoicing.module';
import { LogisticsModule } from './logistics/logistics.module';
import { TrackingModule } from './tracking/tracking.module';
import { SyncModule } from './sync/sync.module';
import { TreasuryModule } from './treasury/treasury.module';
import { AccountingModule } from './accounting/accounting.module';
import { BiModule } from './bi/bi.module';
import { AlertsModule } from './alerts/alerts.module';
import { GoalsModule } from './goals/goals.module';
import { DevicesModule } from './devices/devices.module';
import { SystemModule } from './system/system.module';
import { CommsModule } from './comms/comms.module';
import { QualityModule } from './quality/quality.module';
import { PortalModule } from './portal/portal.module';
import { DashboardModule } from './dashboard/dashboard.module';

@Global() @Module({ providers: [dbProvider], exports: [DB] }) class DbModule {}
const webDist = process.env.WEB_DIST ?? join(__dirname, '..', '..', 'web', 'dist');
const statics = existsSync(webDist) ? [ServeStaticModule.forRoot({ rootPath: webDist, exclude: ['/api{/*path}'] })] : [];

@Module({
  imports: [
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT ?? 600) }]),
    DbModule, AuditModule, AuthModule, UsersModule, OrganizationModule, CatalogModule, InventoryModule, ScaleModule, CashModule, AccountsModule, PurchasesModule, SalesModule, InvoicingModule, LogisticsModule, TrackingModule, SyncModule, TreasuryModule, AccountingModule, BiModule, AlertsModule, GoalsModule, DashboardModule, PortalModule, DevicesModule, QualityModule, CommsModule, SystemModule,
    ...statics,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
