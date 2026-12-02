import { INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
export function configureApp(app: INestApplication) {
  if (process.env.TRUST_PROXY) (app.getHttpAdapter().getInstance() as any).set('trust proxy', Number(process.env.TRUST_PROXY) || 1); // detras de Render/Fly/nginx: toma la IP real del cliente
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false, stopAtFirstError: true }));
  app.use(helmet({ contentSecurityPolicy: false }));
}
