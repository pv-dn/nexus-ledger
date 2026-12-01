/**
 * 台帳・紙読み取り試験用 HTTPS サーバ（本番と分離）
 * 起動: node scripts/start-paper-trial.mjs
 * 終了: Ctrl+C
 */
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PAPER_TRIAL_PORT || 8443);
const CERT_DIR = path.join(os.tmpdir(), "ledger-paper-warp-trial-certs");

function lanIPv4List() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family !== "IPv4" && n.family !== 4) continue;
      if (n.internal) continue;
      out.push(n.address);
    }
  }
  return out;
}

function ensureCerts() {
  const keyPath = path.join(CERT_DIR, "key.pem");
  const certPath = path.join(CERT_DIR, "cert.pem");
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return { keyPath, certPath };
  }
  fs.mkdirSync(CERT_DIR, { recursive: true });
  const py = path.join(__dirname, "gen-trial-cert.py");
  const r = spawnSync("python", [py, CERT_DIR], { encoding: "utf8" });
  if (r.status !== 0) {
    console.error(r.stdout || "");
    console.error(r.stderr || "");
    throw new Error("試験用証明書の作成に失敗しました（python cryptography が必要）");
  }
  return { keyPath, certPath };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon"
};

function send(res, status, body, type) {
  res.writeHead(status, {
    "Content-Type": type || "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Paper-Warp-Trial": "1"
  });
  res.end(body);
}

function handler(req, res) {
  try {
    const url = new URL(req.url || "/", "https://localhost");
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    // 試験以外の余計なパスは拒否
    if (pathname.includes("..")) return send(res, 403, "forbidden");
    const filePath = path.resolve(ROOT, pathname.replace(/^\//, ""));
    const rootResolved = path.resolve(ROOT);
    if (!filePath.startsWith(rootResolved + path.sep) && filePath !== rootResolved) {
      return send(res, 403, "forbidden");
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      return send(res, 404, "not found");
    }
    const ext = path.extname(filePath).toLowerCase();
    const data = fs.readFileSync(filePath);
    send(res, 200, data, MIME[ext] || "application/octet-stream");
  } catch (e) {
    console.error(e);
    send(res, 500, "error");
  }
}

const { keyPath, certPath } = ensureCerts();
const options = {
  key: fs.readFileSync(keyPath),
  cert: fs.readFileSync(certPath)
};

const server = https.createServer(options, handler);
server.listen(PORT, "0.0.0.0", () => {
  const lans = lanIPv4List();
  console.log("");
  console.log("========================================");
  console.log(" 入出荷台帳 紙読み取り・試験サーバ");
  console.log(" （本番・門番とは別。Ctrl+C で終了）");
  console.log("========================================");
  console.log(` PC:    https://localhost:${PORT}/`);
  for (const ip of lans) {
    console.log(` スマホ: https://${ip}:${PORT}/`);
  }
  console.log("");
  console.log(" 使い方:");
  console.log(" 1. スマホを同じ Wi-Fi にする");
  console.log(" 2. 上の https://192.168.... を開く");
  console.log(" 3. 証明書警告が出たら「詳細」→「続行」（試験用）");
  console.log(" 4. 画面が「試用モード」であることを確認");
  console.log(" 5. 手書き台帳を撮る → 従来 / おまかせ補正 を切替");
  console.log("");
  console.log(` 証明書置き場（一時）: ${CERT_DIR}`);
  console.log("");
});

server.on("error", err => {
  console.error(err);
  process.exit(1);
});

// HTTP で https へ誘導（カメラ不可の案内）
http.createServer((req, res) => {
  const host = (req.headers.host || `localhost:${PORT}`).replace(/:\\d+$/, `:${PORT}`);
  res.writeHead(302, { Location: `https://${host}/` });
  res.end();
}).listen(PORT + 1, "0.0.0.0", () => {
  console.log(` HTTP案内: http://localhost:${PORT + 1}/ → HTTPSへリダイレクト`);
});
