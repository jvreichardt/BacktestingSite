import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { initDb, query } from './db.js';
import { authRouter } from './auth.js';
import { apiRouter } from './routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../public');
const PORT = Number(process.env.PORT) || 3000;

export const app = express();

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(express.static(publicDir));

app.get('/api/health', async (_req, res, next) => {
  try {
    const result = await query(
      `SELECT
        (SELECT COUNT(*)::int FROM assets) AS assets,
        (SELECT COUNT(*)::int FROM candles) AS candles,
        (SELECT COUNT(*)::int FROM users) AS users`
    );

    res.status(200).json({
      status: 'ok',
      database: 'connected',
      counts: result.rows[0],
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.use('/api/auth', authRouter);
app.use('/api', apiRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Rota não encontrada' });
});

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON inválido no corpo da requisição' });
  }
  console.error(err);
  return res.status(500).json({ error: 'Erro interno do servidor' });
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  initDb()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`Servidor rodando em http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Falha ao inicializar o banco de dados:', err);
      process.exit(1);
    });
}
