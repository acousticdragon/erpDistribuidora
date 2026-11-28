import { Body, Controller, Get, Global, HttpCode, Inject, Injectable, Module, Post, Req, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { IsString, MinLength } from 'class-validator';
import { randomInt } from 'crypto';
import { CommsModule, CommsService } from '../comms/comms.module';
import { eq } from 'drizzle-orm';
import * as bcrypt from 'bcryptjs';
import { DB, Db } from '../db/db';
import { users } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Public } from '../common/context';
import { AuthGuard } from './auth.guard';

const MAX_FAILS = 5, LOCK_MINUTES = 15;
class LoginDto { @IsString() username!: string; @IsString() @MinLength(1) password!: string }
class ForgotDto { @IsString() username!: string }
class ResetDto { @IsString() username!: string; @IsString() code!: string; @IsString() @MinLength(10, { message: 'La contraseña nueva debe tener al menos 10 caracteres' }) password!: string }
class ChangePasswordDto { @IsString() current!: string; @IsString() @MinLength(10, { message: 'La contraseña nueva debe tener al menos 10 caracteres' }) next!: string }

@Injectable()
export class AuthService {
  constructor(@Inject(DB) private readonly db: Db, private readonly jwt: JwtService, private readonly audit: AuditService, private readonly comms: CommsService) {}
  /** Respuesta idéntica exista o no el usuario (no se puede averiguar qué usuarios hay). El código llega por mail y vale 1 hora. */
  async forgot(username: string) {
    const [u] = await this.db.select().from(users).where(eq(users.username, username.trim().toLowerCase()));
    if (u && u.active && u.email) {
      const code = Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');
      await this.db.update(users).set({ resetHash: await bcrypt.hash(code, 10), resetExpires: new Date(Date.now() + 3600_000) }).where(eq(users.id, u.id));
      await this.comms.queue(this.db, { companyId: u.companyId, channel: 'EMAIL', to: u.email, toName: u.fullName, subject: 'Recuperación de contraseña', body: `Hola ${u.fullName}, tu código para cambiar la contraseña es ${code}. Vale 1 hora. Si no lo pediste, ignorá este mensaje.`, kind: 'RECUPERO', userId: u.id });
      await this.comms.process(u.companyId); await this.audit.log(this.db, null, { action: 'RECUPERO_SOLICITADO', entity: 'user', entityId: u.id });
    }
    return { ok: true, message: 'Si el usuario existe y tiene un email cargado, le enviamos un código.' };
  }
  async reset(b: ResetDto) {
    const [u] = await this.db.select().from(users).where(eq(users.username, b.username.trim().toLowerCase()));
    if (!u || !u.active || !u.resetHash || !u.resetExpires || u.resetExpires < new Date() || !(await bcrypt.compare(b.code.trim().toUpperCase(), u.resetHash))) throw new BadRequestException('El código no es válido o venció');
    await this.db.update(users).set({ passwordHash: await bcrypt.hash(b.password, 12), resetHash: null, resetExpires: null, failedLogins: 0, lockedUntil: null }).where(eq(users.id, u.id));
    await this.audit.log(this.db, null, { action: 'RECUPERO_COMPLETADO', entity: 'user', entityId: u.id }); return { ok: true };
  }
  async login(username: string, password: string, meta: { ip?: string; device?: string }) {
    const [u] = await this.db.select().from(users).where(eq(users.username, username.trim().toLowerCase()));
    const fail = () => new UnauthorizedException('Usuario o contraseña incorrectos');
    if (!u || !u.active) { await this.audit.log(this.db, null, { action: 'LOGIN_FALLIDO', entity: 'user', reason: `usuario=${username}` }); throw fail(); }
    if (u.lockedUntil && u.lockedUntil > new Date()) throw new UnauthorizedException('Cuenta bloqueada temporalmente por intentos fallidos. Probá más tarde.');
    if (!(await bcrypt.compare(password, u.passwordHash))) {
      const fails = u.failedLogins + 1; const lock = fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null;
      await this.db.update(users).set({ failedLogins: lock ? 0 : fails, lockedUntil: lock }).where(eq(users.id, u.id));
      await this.audit.log(this.db, { id: u.id, ...meta }, { action: 'LOGIN_FALLIDO', entity: 'user', entityId: u.id }); throw fail();
    }
    await this.db.update(users).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, u.id));
    await this.audit.log(this.db, { id: u.id, ...meta }, { action: 'LOGIN', entity: 'user', entityId: u.id });
    return { token: await this.jwt.signAsync({ sub: u.id }), user: { id: u.id, username: u.username, fullName: u.fullName } };
  }
  async changePassword(actor: Actor, current: string, next: string) {
    const [u] = await this.db.select().from(users).where(eq(users.id, actor.id));
    if (!(await bcrypt.compare(current, u.passwordHash))) throw new UnauthorizedException('La contraseña actual no es correcta');
    await this.db.update(users).set({ passwordHash: await bcrypt.hash(next, 12) }).where(eq(users.id, u.id));
    await this.audit.log(this.db, actor, { action: 'CAMBIO_PASSWORD', entity: 'user', entityId: u.id });
  }
}

@Controller('auth')
class AuthController {
  constructor(private readonly auth: AuthService) {}
  @Public() @Post('login') @HttpCode(200) @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } })
  login(@Body() b: LoginDto, @Req() req: any) { return this.auth.login(b.username, b.password, { ip: req.ip, device: String(req.headers['user-agent'] ?? '').slice(0, 200) }); }
  @Public() @Post('forgot') @HttpCode(200) @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } }) forgot(@Body() b: ForgotDto) { return this.auth.forgot(b.username); }
  @Public() @Post('reset') @HttpCode(200) @Throttle({ default: { limit: Number(process.env.LOGIN_RATE_LIMIT ?? 10), ttl: 60_000 } }) reset(@Body() b: ResetDto) { return this.auth.reset(b); }
  @Get('me') me(@CurrentActor() a: Actor) { return { id: a.id, username: a.username, fullName: a.fullName, permissions: [...a.permissions].sort(), branchIds: a.branchIds }; }
  @Post('change-password') @HttpCode(204) async change(@CurrentActor() a: Actor, @Body() b: ChangePasswordDto) { await this.auth.changePassword(a, b.current, b.next); }
}

@Global()
@Module({
  imports: [CommsModule, JwtModule.registerAsync({ useFactory: () => {
    const secret = process.env.JWT_SECRET;
    if ((!secret || secret.length < 32) && process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET (mínimo 32 caracteres) es obligatorio en producción');
    return { secret: secret || 'solo-para-desarrollo-no-usar-en-produccion-0000', signOptions: { expiresIn: '10h' } };
  } })],
  providers: [AuthService, { provide: APP_GUARD, useClass: AuthGuard }], controllers: [AuthController], exports: [AuthService, JwtModule],
})
export class AuthModule {}
