import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { IsBoolean, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { DB, Db } from '../db/db';
import { branches, cashRegisters, companies, pointsOfSale, warehouses } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Requires } from '../common/context';

class CompanyDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string; @IsOptional() @IsString() legalName?: string; @IsOptional() @IsString() cuit?: string; @IsOptional() @IsBoolean() pricesIncludeVat?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(240) offlinePriceHours?: number; @IsOptional() @IsString() depotName?: string; @IsOptional() @IsLatitude() depotLat?: string; @IsOptional() @IsLongitude() depotLng?: string;
}
class BranchDto { @IsString() @Length(1, 10) code!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @IsString() address?: string; @IsOptional() @IsBoolean() isHeadquarters?: boolean }
class WarehouseDto { @IsUUID() branchId!: string; @IsString() @Length(1, 10) code!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @IsString() kind?: string }
class PosDto { @IsUUID() branchId!: string; @IsUUID() warehouseId!: string; @IsString() @Length(1, 10) code!: string; @IsString() @Length(2, 80) name!: string; @IsOptional() @IsInt() fiscalNumber?: number }
class RegisterDto { @IsUUID() pointOfSaleId!: string; @IsString() @Length(1, 10) code!: string; @IsString() @Length(2, 80) name!: string }
class ActiveDto { @IsBoolean() active!: boolean }

@Controller('org')
class OrganizationController {
  constructor(@Inject(DB) private readonly db: Db, private readonly audit: AuditService) {}
  private async branchOf(a: Actor, id: string) { const [b] = await this.db.select().from(branches).where(and(eq(branches.id, id), eq(branches.companyId, a.companyId))); if (!b) throw new BadRequestException('La sucursal no existe'); return b; }

  @Get('company') @Requires('organizacion.ver') async company(@CurrentActor() a: Actor) { const [c] = await this.db.select().from(companies).where(eq(companies.id, a.companyId)); return c; }
  @Patch('company') @Requires('organizacion.gestionar')
  async updateCompany(@CurrentActor() a: Actor, @Body() b: CompanyDto) {
    const set: any = { ...b }; if (!Object.keys(set).length) throw new BadRequestException('No hay nada para cambiar');
    const [c] = await this.db.update(companies).set(set).where(eq(companies.id, a.companyId)).returning();
    await this.audit.log(this.db, a, { action: 'EMPRESA_EDITAR', entity: 'company', entityId: a.companyId, after: b }); return c;
  }
  @Get('branches') @Requires('organizacion.ver') branchList(@CurrentActor() a: Actor) { return this.db.select().from(branches).where(eq(branches.companyId, a.companyId)).orderBy(asc(branches.code)); }
  @Post('branches') @Requires('organizacion.gestionar')
  async createBranch(@CurrentActor() a: Actor, @Body() b: BranchDto) {
    const [ex] = await this.db.select({ id: branches.id }).from(branches).where(and(eq(branches.companyId, a.companyId), eq(branches.code, b.code))); if (ex) throw new ConflictException('Ya existe una sucursal con ese código');
    const [r] = await this.db.insert(branches).values({ companyId: a.companyId, ...b }).returning(); await this.audit.log(this.db, a, { action: 'SUCURSAL_CREAR', entity: 'branch', entityId: r.id, after: b }); return r;
  }
  @Patch('branches/:id') @Requires('organizacion.gestionar')
  async patchBranch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() b: Partial<BranchDto> & ActiveDto) { await this.branchOf(a, id); const [r] = await this.db.update(branches).set({ name: b.name, address: b.address, active: b.active }).where(eq(branches.id, id)).returning(); return r; }

  @Get('warehouses') @Requires('organizacion.ver')
  async warehouseList(@CurrentActor() a: Actor) { return this.db.select({ id: warehouses.id, branchId: warehouses.branchId, code: warehouses.code, name: warehouses.name, kind: warehouses.kind, active: warehouses.active }).from(warehouses).innerJoin(branches, eq(branches.id, warehouses.branchId)).where(eq(branches.companyId, a.companyId)).orderBy(asc(warehouses.code)); }
  @Post('warehouses') @Requires('organizacion.gestionar')
  async createWarehouse(@CurrentActor() a: Actor, @Body() b: WarehouseDto) {
    await this.branchOf(a, b.branchId);
    const [ex] = await this.db.select({ id: warehouses.id }).from(warehouses).where(and(eq(warehouses.branchId, b.branchId), eq(warehouses.code, b.code))); if (ex) throw new ConflictException('Ya existe un depósito con ese código en la sucursal');
    const [r] = await this.db.insert(warehouses).values(b).returning(); await this.audit.log(this.db, a, { action: 'DEPOSITO_CREAR', entity: 'warehouse', entityId: r.id, after: b }); return r;
  }
  @Get('points-of-sale') @Requires('organizacion.ver')
  async posList(@CurrentActor() a: Actor) { return this.db.select({ id: pointsOfSale.id, branchId: pointsOfSale.branchId, warehouseId: pointsOfSale.warehouseId, code: pointsOfSale.code, name: pointsOfSale.name, fiscalNumber: pointsOfSale.fiscalNumber, active: pointsOfSale.active }).from(pointsOfSale).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(eq(branches.companyId, a.companyId)).orderBy(asc(pointsOfSale.code)); }
  @Post('points-of-sale') @Requires('organizacion.gestionar')
  async createPos(@CurrentActor() a: Actor, @Body() b: PosDto) {
    await this.branchOf(a, b.branchId);
    const [w] = await this.db.select().from(warehouses).where(and(eq(warehouses.id, b.warehouseId), eq(warehouses.branchId, b.branchId))); if (!w) throw new BadRequestException('El depósito debe pertenecer a la misma sucursal');
    const [ex] = await this.db.select({ id: pointsOfSale.id }).from(pointsOfSale).where(and(eq(pointsOfSale.branchId, b.branchId), eq(pointsOfSale.code, b.code))); if (ex) throw new ConflictException('Ya existe un punto de venta con ese código');
    const [r] = await this.db.insert(pointsOfSale).values(b).returning(); await this.audit.log(this.db, a, { action: 'PV_CREAR', entity: 'point_of_sale', entityId: r.id, after: b }); return r;
  }
  @Get('cash-registers') @Requires('organizacion.ver')
  async registerList(@CurrentActor() a: Actor) { return this.db.select({ id: cashRegisters.id, pointOfSaleId: cashRegisters.pointOfSaleId, code: cashRegisters.code, name: cashRegisters.name, active: cashRegisters.active }).from(cashRegisters).innerJoin(pointsOfSale, eq(pointsOfSale.id, cashRegisters.pointOfSaleId)).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(eq(branches.companyId, a.companyId)); }
  @Post('cash-registers') @Requires('organizacion.gestionar')
  async createRegister(@CurrentActor() a: Actor, @Body() b: RegisterDto) {
    const [p] = await this.db.select({ id: pointsOfSale.id }).from(pointsOfSale).innerJoin(branches, eq(branches.id, pointsOfSale.branchId)).where(and(eq(pointsOfSale.id, b.pointOfSaleId), eq(branches.companyId, a.companyId))); if (!p) throw new NotFoundException('El punto de venta no existe');
    const [ex] = await this.db.select({ id: cashRegisters.id }).from(cashRegisters).where(and(eq(cashRegisters.pointOfSaleId, b.pointOfSaleId), eq(cashRegisters.code, b.code))); if (ex) throw new ConflictException('Ya existe una caja con ese código');
    const [r] = await this.db.insert(cashRegisters).values(b).returning(); await this.audit.log(this.db, a, { action: 'CAJA_CREAR', entity: 'cash_register', entityId: r.id, after: b }); return r;
  }
}
@Module({ controllers: [OrganizationController] }) export class OrganizationModule {}
