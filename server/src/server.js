import app from './app.js';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { kmcProjects } from './services/kmcProjects.js';
// import chainageRoutes from "./routes/chainage.js";//chainage

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({
  path: path.resolve(__dirname, '../.env'),
});

const PORT = Number(process.env.PORT) || 8060;
const HOST = process.env.HOST || '0.0.0.0';

app.listen(PORT, HOST, () => {
  console.log(`✅ Server running on ${HOST}:${PORT}`);
  // KMC's project list takes about 30 s to download: load it now and keep it fresh in the
  // background so an officer opening Project Info never waits for it.
  kmcProjects.warm();
  setInterval(() => kmcProjects.warm(), 5 * 60 * 1000).unref();
});
