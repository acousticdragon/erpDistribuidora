import { Body, Controller, Get, Global, HttpCode, Inject, Injectable, Module, Post, Req, UnauthorizedException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Throttle } from '@nestjs/throttler';
import { IsString, MinLength } from 'class-validator';
import { eq } from 'drizzle-orm';
import * as bcrypt from 'bcryptjs';
import { DB, Db } from '../db/db';
import { users } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { Actor, CurrentActor, Public } from '../common/context';
import { AuthGuard } from './auth.guard';

const MAX_FAILS = 5, LOCK_MINUTES = 15;
class LoginDto { @IsString() username!: string; @IsString() @MinLength(1) password!: string }
class ChangePasswordDto { @IsString() current!: string; @IsString() @MinLength(10, { message: 'La contraseña nueva debe tener al menos 10 caracteres' }) next!: string }

@Injectable()
export class AuthService {
  constructor(@Inject(DB) private readonly db: Db, private readonly jwt: JwtService, private readonly audit: AuditService) {}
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
  @Get('me') me(@CurrentActor() a: Actor) { return { id: a.id, username: a.username, fullName: a.fullName, permissions: [...a.permissions].sort(), branchIds: a.branchIds }; }
  @Post('change-password') @HttpCode(204) async change(@CurrentActor() a: Actor, @Body() b: ChangePasswordDto) { await this.auth.changePassword(a, b.current, b.next); }
}

@Global()
@Module({
  imports: [JwtModule.registerAsync({ useFactory: () => {
    const secret = process.env.JWT_SECRET;
    if ((!secret || secret.length < 32) && process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET (mínimo 32 caracteres) es obligatorio en producción');
    return { secret: secret || 'solo-para-desarrollo-no-usar-en-produccion-0000', signOptions: { expiresIn: '10h' } };
  } })],
  providers: [AuthService, { provide: APP_GUARD, useClass: AuthGuard }], controllers: [AuthController], exports: [AuthService, JwtModule],
})
export class AuthModule {}
