import { INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
export function configureApp(app: INestApplication) {
  if (process.env.TRUST_PROXY) (app.getHttpAdapter().getInstance() as any).set('trust proxy', Number(process.env.TRUST_PROXY) || 1); // detras de Render/Fly/nginx: toma la IP real del cliente
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false, stopAtFirstError: true }));
  // referrerPolicy: los mapas (OpenStreetMap) rechazan las imagenes si el navegador no manda de que sitio vienen; con "no-referrer" (lo que trae helmet) el mapa queda gris.
  app.use(helmet({ contentSecurityPolicy: false, referrerPolicy: { policy: 'strict-origin-when-cross-origin' } }));
}
