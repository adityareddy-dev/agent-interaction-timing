import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const EXTRA_GAME_PATH = process.env.EXTRA_GAME_PATH || '';

export function createDemoServer() {
  return http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if ((urlPath === '/game' || urlPath === '/rpg') && EXTRA_GAME_PATH) {
      if (!fs.existsSync(EXTRA_GAME_PATH)) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(EXTRA_GAME_PATH).pipe(res);
      return;
    }
    let relPath = urlPath === '/' ? 'harness/demo-app/index.html' : urlPath.replace(/^\/+/, '');
    const absPath = path.resolve(ROOT, relPath);
    if (!absPath.startsWith(ROOT) || !fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(absPath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(absPath).pipe(res);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4158);
  const srv = createDemoServer();
  srv.listen(port, '127.0.0.1', () => {
    console.log(`agentic-web-vitals Workbench running at http://127.0.0.1:${port}/`);
    console.log('Launch Chrome 158 with: --enable-features=WebMCPTesting --enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP');
  });
}
