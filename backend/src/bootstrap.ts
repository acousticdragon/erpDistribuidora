import { INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
export function configureApp(app: INestApplication) {
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false, stopAtFirstError: true }));
  app.use(helmet({ contentSecurityPolicy: false }));
}
