import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
async function main() {
  const app = await NestFactory.create(AppModule); configureApp(app); app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3000); await app.listen(port, '0.0.0.0'); console.log(`ERP escuchando en http://localhost:${port}`);
}
main();
