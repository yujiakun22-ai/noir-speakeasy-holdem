import { buildServer } from './app.js';

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 3001);
  const host = '0.0.0.0';

  const server = await buildServer({
    dbPath: process.env.DB_PATH ?? 'data/speakeasy.db',
    logger: true,
  });

  const shutdown = async (signal: string) => {
    server.log.info(`Received ${signal}, shutting down server cleanly...`);
    try {
      await server.close();
      process.exit(0);
    } catch (err) {
      server.log.error(err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await server.listen({ port, host });
  server.log.info(`Noir Speakeasy Hold'em server listening on http://${host}:${port}`);
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
