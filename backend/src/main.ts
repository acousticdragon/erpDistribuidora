import './env';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
async function main() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('cambiame') || process.env.JWT_SECRET.length < 24) { console.error('JWT_SECRET falta o es débil (menos de 24 caracteres o el valor de ejemplo). Corré instalar.bat o editá backend/.env.'); process.exit(1); }
  const app = await NestFactory.create(AppModule); configureApp(app); app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3000); await app.listen(port, '0.0.0.0'); console.log(`ERP escuchando en http://localhost:${port}`);
}
main();
