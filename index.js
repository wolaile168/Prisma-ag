#!/usr/bin/env node

const http = require("http");
const net = require("net");
const axios = require("axios");
const os = require("os");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");
const { pipeline } = require("stream/promises");

// ---------- .env 加载(可选, 不依赖第三方库) ----------
function loadDotEnv() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  try {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (!m) continue;
      const key = m[1];
      let val = (m[2] || "").trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch (e) {
    // 忽略 .env 读取错误
  }
}
loadDotEnv();

const UPLOAD_URL = process.env.UPLOAD_URL || '';      // 节点或订阅自动上传地址,需填写部署Merge-sub项目后的首页地址,例如：https://merge.xxx.com
const PROJECT_URL = process.env.PROJECT_URL || '';    // 需要上传订阅或保活时需填写项目分配的url,例如：https://google.com
const AUTO_ACCESS = ['true', '1', 'yes'].includes((process.env.AUTO_ACCESS || 'false').toLowerCase()); // false关闭自动保活，true开启,需同时填写PROJECT_URL变量
const FILE_PATH_RAW = process.env.FILE_PATH || '.npm';    // 运行目录,sub节点文件保存目录
const SUB_PATH = (process.env.SUB_PATH || 'sub').replace(/^\/+|\/+$/g, '') || 'sub'; // 订阅路径
const PORT = parseInt(process.env.SERVER_PORT || process.env.PORT || '3000', 10) || 3000; // http服务订阅端口
const UUID = process.env.UUID || 'b9a6ac87-22b9-4a37-a09e-f30ea6f5b103'; // 使用哪吒v1,在不同的平台运行需修改UUID,否则会覆盖
const NEZHA_SERVER = process.env.NEZHA_SERVER || '';  // 哪吒v1填写形式: nz.abc.com:8008  哪吒v0填写形式：nz.abc.com
const NEZHA_PORT = process.env.NEZHA_PORT || '';      // 使用哪吒v1请留空，哪吒v0需填写
const NEZHA_KEY = process.env.NEZHA_KEY || '';        // 哪吒v1的NZ_CLIENT_SECRET或哪吒v0的agent密钥
let ARGO_AUTH = process.env.ARGO_AUTH || 'eyJhIjoiMDg3ZDQ1OGEyY2FlNDlmMzNlNDdlOTZlYzgyMGVkNTYiLCJ0IjoiZDEzYzNlOTUtNTc5OC00OTk3LWEzNGEtNDBiYzU5ZDJlNWMxIiwicyI6Ik9wNHFMMzh4ZmpXcSsyYUNpcy9LbFZYc3J3ejZSU1pMSkdZOVBWSTlKK009In0=';          // 固定隧道密钥json或token,留空即启用临时隧道
let ARGO_DOMAIN = process.env.ARGO_DOMAIN || 'Prisma.gxlz.xwx.me';      // 固定隧道域名,留空即启用临时隧道
const ARGO_PORT = process.env.ARGO_PORT || 8001;      // 固定隧道端口,使用token需在cloudflare后台设置和这里一致
const S5_PORT = process.env.S5_PORT || '';            // socks5端口，支持多端口的可以填写，否则留空
const HY2_PORT = process.env.HY2_PORT || '';          // hy2端口，支持多端口的可以填写，否则留空
const REALITY_PORT = process.env.REALITY_PORT || '';  // reality端口，支持多端口的可以填写，否则留空
const CFIP = process.env.CFIP || 'saas.sin.fan';      // 节点优选域名或优选ip
const CFPORT = process.env.CFPORT || 443;             // 节点优选域名或优选ip对应的端口
const NAME = process.env.NAME || 'Prisma-ag';                  // 节点名称
const CHAT_ID = process.env.CHAT_ID || '';            // Telegram chat_id  两个变量不全不推送节点到TG
const BOT_TOKEN = process.env.BOT_TOKEN || '';        // Telegram bot_token 两个变量不全不推送节点到TG
const SHOW_LOG = !['false', 'disable', 'no'].includes((process.env.SHOW_LOG || 'true').toLowerCase()); // 是否显示日志输出

// 控制日志输出
if (!SHOW_LOG) {
  console.log = () => {};
  console.error = () => {};
}
function alwaysLog(msg) {
  process.stdout.write(msg + '\n');
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DEFAULT_UUID = '9afd1229-b893-40c1-84dd-51e7ce204913';
const DOMAIN_RE = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function isValidDomain(domain) {
  return typeof domain === 'string' && DOMAIN_RE.test(domain);
}

// 运行目录安全校验：禁止指向根目录/家目录/当前目录/项目目录，避免清理逻辑误删项目文件
function resolveSafeFilePath(raw) {
  const fallback = path.resolve(__dirname, '.npm');
  try {
    const resolved = path.resolve(raw);
    const dangerous = new Set([
      path.parse(resolved).root,
      path.resolve(os.homedir()),
      process.cwd(),
      path.resolve(__dirname),
    ]);
    if (dangerous.has(resolved)) {
      alwaysLog(`⚠️ FILE_PATH=${resolved} 不安全，已改用 ${fallback}`);
      return fallback;
    }
    return resolved;
  } catch (e) {
    return fallback;
  }
}

const FILE_PATH = resolveSafeFilePath(FILE_PATH_RAW);

// 固定隧道必须同时提供域名和密钥，只填其一时统一按临时隧道处理，避免行为不一致
if (!!ARGO_AUTH !== !!ARGO_DOMAIN) {
  alwaysLog('⚠️ ARGO_AUTH 与 ARGO_DOMAIN 需同时填写，已回退为临时隧道');
  ARGO_AUTH = '';
  ARGO_DOMAIN = '';
} else if (ARGO_DOMAIN && !isValidDomain(ARGO_DOMAIN)) {
  alwaysLog('⚠️ ARGO_DOMAIN 格式不正确，已回退为临时隧道');
  ARGO_AUTH = '';
  ARGO_DOMAIN = '';
}

// 安全提醒：默认 UUID 可被他人猜到，默认订阅路径易被扫描
if (UUID === DEFAULT_UUID) {
  alwaysLog('⚠️ 正在使用默认 UUID，建议在环境变量中设置自定义 UUID');
}
if (!UUID_RE.test(UUID)) {
  alwaysLog('⚠️ UUID 格式不正确，可能导致 xray 无法启动');
}
if (SUB_PATH === 'sub') {
  alwaysLog('⚠️ 订阅路径使用默认值 /sub，建议设置随机 SUB_PATH 降低被扫描风险');
}

// 进程级异常兜底，避免未捕获的 Promise 拒绝直接让服务退出
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

// 创建运行文件夹
fs.mkdirSync(FILE_PATH, { recursive: true });

// 端口检查
function isValidPort(port) {
  try {
    if (port === null || port === undefined || port === '') return false;
    if (typeof port === 'string' && port.trim() === '') return false;
    const portNum = parseInt(port, 10);
    if (isNaN(portNum)) return false;
    if (portNum < 1 || portNum > 65535) return false;
    return true;
  } catch (error) {
    return false;
  }
}

// 生成随机6位字符(使用加密安全随机数，避免可预测的临时文件名)
function generateRandomName() {
  const characters = 'abcdefghijklmnopqrstuvwxyz';
  const bytes = crypto.randomBytes(6);
  let result = '';
  for (let i = 0; i < 6; i++) {
    result += characters.charAt(bytes[i] % characters.length);
  }
  return result;
}

// 写入敏感文件并限制权限为 0600
function writePrivateFile(filePath, data) {
  fs.writeFileSync(filePath, data, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (e) {
    // Windows 等平台忽略
  }
}

// 全局常量
let subContent = null;
let privateKey = '';
let publicKey = '';
const npmName = generateRandomName();
const webName = generateRandomName();
const botName = generateRandomName();
const phpName = generateRandomName();
const npmPath = path.resolve(FILE_PATH, npmName);
const phpPath = path.resolve(FILE_PATH, phpName);
const webPath = path.resolve(FILE_PATH, webName);
const botPath = path.resolve(FILE_PATH, botName);
const subPath = path.resolve(FILE_PATH, 'sub.txt');
const listPath = path.resolve(FILE_PATH, 'list.txt');
const bootLogPath = path.resolve(FILE_PATH, 'boot.log');
const configPath = path.resolve(FILE_PATH, 'config.json');
const certPath = path.resolve(FILE_PATH, 'cert.pem');
const keyPath = path.resolve(FILE_PATH, 'private.key');

// 后台进程句柄(用于重启/停止 cloudflared)
const children = {};

function spawnBackground(name, command, args) {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', (err) => {
    console.error(`${name} spawn error: ${err.message}`);
  });
  child.unref();
  children[name] = child;
  return child;
}

function killChild(name) {
  const child = children[name];
  if (!child || child.exitCode !== null) return;
  try {
    child.kill('SIGKILL');
  } catch (e) {
    // 忽略
  }
}

// 如果订阅器上存在历史运行节点则先删除
async function deleteNodes() {
  try {
    if (!UPLOAD_URL) return;
    if (!fs.existsSync(subPath)) return;

    const fileContent = fs.readFileSync(subPath, 'utf-8');
    const decoded = Buffer.from(fileContent, 'base64').toString('utf-8');
    const nodes = decoded.split('\n').filter(line =>
      /(vless|vmess|trojan|hysteria2|socks):\/\//.test(line)
    );

    if (nodes.length === 0) return;

    await axios.post(`${UPLOAD_URL}/api/delete-nodes`,
      JSON.stringify({ nodes }),
      { headers: { 'Content-Type': 'application/json' }, timeout: 10000 }
    );
  } catch (err) {
    // 删除失败不影响后续流程
  }
}

// 清理历史文件(保留 key.txt，使 REALITY 密钥在重启后保持一致)
function cleanupOldFiles() {
  try {
    const files = fs.readdirSync(FILE_PATH);
    files.forEach(file => {
      if (file === 'key.txt') return;
      const filePath = path.join(FILE_PATH, file);
      try {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) {
          fs.unlinkSync(filePath);
        }
      } catch (err) {
        // 忽略所有错误，不记录日志
      }
    });
  } catch (err) {
    // 忽略所有错误，不记录日志
  }
}

// crypto 生成 X25519 密钥对
function generateX25519Keypair() {
  const { publicKey: pubKey, privateKey: privKey } = crypto.generateKeyPairSync('x25519');
  const privateKeyRaw = privKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  const publicKeyRaw = pubKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return {
    privateKey: privateKeyRaw.toString('base64url'),
    publicKey: publicKeyRaw.toString('base64url')
  };
}

// X25519 密钥对生成或加载
function generateOrLoadKeyPair() {
  const keyFilePath = path.resolve(FILE_PATH, 'key.txt');
  if (fs.existsSync(keyFilePath)) {
    try {
      const content = fs.readFileSync(keyFilePath, 'utf8');
      const privateKeyMatch = content.match(/PrivateKey:\s*(.*)/);
      const publicKeyMatch = content.match(/PublicKey:\s*(.*)/);
      if (privateKeyMatch && publicKeyMatch && privateKeyMatch[1].trim() && publicKeyMatch[1].trim()) {
        privateKey = privateKeyMatch[1].trim();
        publicKey = publicKeyMatch[1].trim();
        // 只输出公钥，私钥不写入日志
        console.log('Public Key:', publicKey);
        return;
      }
    } catch (e) {
      // 文件损坏则重新生成
    }
  }
  const keypair = generateX25519Keypair();
  privateKey = keypair.privateKey;
  publicKey = keypair.publicKey;
  writePrivateFile(keyFilePath, `PrivateKey: ${privateKey}\nPublicKey: ${publicKey}\n`);
  console.log('Public Key:', publicKey);
}

// TLS 证书生成(openssl 不可用时使用内置证书兜底)
const FALLBACK_EC_KEY =
  '-----BEGIN EC PARAMETERS-----\n' +
  'BggqhkjOPQMBBw==\n' +
  '-----END EC PARAMETERS-----\n' +
  '-----BEGIN EC PRIVATE KEY-----\n' +
  'MHcCAQEEIM4792SEtPqIt1ywqTd/0bYidBqpYV/++siNnfBYsdUYoAoGCCqGSM49\n' +
  'AwEHoUQDQgAE1kHafPj07rJG+HboH2ekAI4r+e6TL38GWASANnngZreoQDF16ARa\n' +
  '/TsyLyFoPkhLxSbehH/NBEjHtSZGaDhMqQ==\n' +
  '-----END EC PRIVATE KEY-----\n';

const FALLBACK_CERT =
  '-----BEGIN CERTIFICATE-----\n' +
  'MIIBejCCASGgAwIBAgIUfWeQL3556PNJLp/veCFxGNj9crkwCgYIKoZIzj0EAwIw\n' +
  'EzERMA8GA1UEAwwIYmluZy5jb20wHhcNMjUwOTE4MTgyMDIyWhcNMzUwOTE2MTgy\n' +
  'MDIyWjATMREwDwYDVQQDDAhiaW5nLmNvbTBZMBMGByqGSM49AgEGCCqGSM49AwEH\n' +
  'A0IABNZB2nz49O6yRvh26B9npACOK/nuky9/BlgEgDZ54Ga3qEAxdegEWv07Mi8h\n' +
  'aD5IS8Um3oR/zQRIx7UmRmg4TKmjUzBRMB0GA1UdDgQWBBTV1cFID7UISE7PLTBR\n' +
  'BfGbgkrMNzAfBgNVHSMEGDAWgBTV1cFID7UISE7PLTBRBfGbgkrMNzAPBgNVHRMB\n' +
  'Af8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIAIDAJvg0vd/ytrQVvEcSm6XTlB+\n' +
  'eQ6OFb9LbLYL9f+sAiAffoMbi4y/0YUSlTtz7as9S8/lciBF5VCUoVIKS+vX2g==\n' +
  '-----END CERTIFICATE-----\n';

function ensureTlsCertificates(certFile, keyFile) {
  if (fs.existsSync(certFile) && fs.existsSync(keyFile)) return;
  fs.mkdirSync(path.dirname(certFile), { recursive: true });
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    execFileSync('openssl', ['ecparam', '-genkey', '-name', 'prime256v1', '-out', keyFile], { stdio: 'ignore' });
    execFileSync('openssl', ['req', '-new', '-x509', '-days', '3650', '-key', keyFile, '-out', certFile, '-subj', '/CN=bing.com'], { stdio: 'ignore' });
    try {
      fs.chmodSync(keyFile, 0o600);
      fs.chmodSync(certFile, 0o644);
    } catch (chmodErr) { /* 忽略 */ }
    return;
  } catch (e) {
    // openssl 不可用，使用内置证书兜底
    try {
      fs.rmSync(keyFile, { force: true });
      fs.rmSync(certFile, { force: true });
    } catch (rmErr) { /* 忽略 */ }
  }
  writePrivateFile(keyFile, FALLBACK_EC_KEY);
  fs.writeFileSync(certFile, FALLBACK_CERT, { mode: 0o644 });
}

// 计算证书的 SHA-256 指纹：优先 Node 原生 X509Certificate，其次 openssl，最后手动计算
function getCertificateFingerprint(certFile) {
  try {
    const pem = fs.readFileSync(certFile, 'utf8');
    if (crypto.X509Certificate) {
      return new crypto.X509Certificate(pem).fingerprint256.toUpperCase();
    }
  } catch (e) {
    // 继续尝试其它方式
  }

  try {
    const result = execFileSync(
      'openssl', ['x509', '-noout', '-fingerprint', '-sha256', '-in', certFile],
      { encoding: 'utf8', timeout: 3000 }
    ).trim();
    const match = result.match(/=(.+)$/);
    if (match && match[1]) {
      return match[1].toUpperCase();
    }
  } catch (e) {
    // openssl 不可用，继续用 Node.js crypto
  }

  try {
    const certData = fs.readFileSync(certFile, 'utf8');
    const derMatch = certData.match(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/);
    if (!derMatch) return '';
    const derBase64 = derMatch[1].replace(/\s/g, '');
    const derBuffer = Buffer.from(derBase64, 'base64');
    const hash = crypto.createHash('sha256').update(derBuffer).digest('hex');
    return hash.match(/.{2}/g).join(':').toUpperCase();
  } catch (error) {
    console.error('Failed to calculate certificate fingerprint:', error);
    return '';
  }
}

// 生成xray配置文件
async function generateConfig() {
  const config = {
    log: { access: '/dev/null', error: '/dev/null', loglevel: 'none' },
    inbounds: [
      { tag: 'vless-fallback-in', port: ARGO_PORT, listen: '::', protocol: 'vless', settings: { clients: [{ id: UUID, flow: 'xtls-rprx-vision' }], decryption: 'none', fallbacks: [{ dest: 3001 }, { path: "/vless-argo", dest: 3002 }, { path: "/vmess-argo", dest: 3003 }, { path: "/trojan-argo", dest: 3004 }] }, streamSettings: { network: 'tcp' } },
      { tag: 'vless-tcp-in', port: 3001, listen: "127.0.0.1", protocol: "vless", settings: { clients: [{ id: UUID }], decryption: "none" }, streamSettings: { network: "tcp", security: "none" } },
      { tag: 'vless-ws-in', port: 3002, listen: "127.0.0.1", protocol: "vless", settings: { clients: [{ id: UUID, level: 0 }], decryption: "none" }, streamSettings: { network: "ws", security: "none", wsSettings: { path: "/vless-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
      { tag: 'vmess-ws-in', port: 3003, listen: "127.0.0.1", protocol: "vmess", settings: { clients: [{ id: UUID, alterId: 0 }] }, streamSettings: { network: "ws", wsSettings: { path: "/vmess-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
      { tag: 'trojan-ws-in', port: 3004, listen: "127.0.0.1", protocol: "trojan", settings: { clients: [{ password: UUID }] }, streamSettings: { network: "ws", security: "none", wsSettings: { path: "/trojan-argo" } }, sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], metadataOnly: false } },
    ],
    dns: { servers: ["https+local://8.8.8.8/dns-query"] },
    outbounds: [{ protocol: "freedom", tag: "direct" }, { protocol: "blackhole", tag: "block" }]
  };

  // VLESS Reality 配置
  if (isValidPort(REALITY_PORT)) {
    config.inbounds.push({
      tag: "vless-in",
      listen: "::",
      port: parseInt(REALITY_PORT, 10),
      protocol: "vless",
      settings: {
        clients: [{ id: UUID, flow: "xtls-rprx-vision" }],
        decryption: "none"
      },
      streamSettings: {
        network: "raw",
        security: "reality",
        realitySettings: {
          show: false,
          dest: "www.iij.ad.jp:443",
          xver: 0,
          serverNames: ["www.iij.ad.jp"],
          privateKey: privateKey,
          shortIds: [""]
        }
      }
    });
  }

  // Hysteria2 配置
  if (isValidPort(HY2_PORT)) {
    config.inbounds.push({
      tag: "hysteria-in",
      listen: "::",
      port: parseInt(HY2_PORT, 10),
      protocol: "hysteria",
      settings: {
        version: 2,
        clients: [{ auth: UUID }]
      },
      streamSettings: {
        network: "hysteria",
        hysteriaSettings: {
          version: 2,
          masquerade: {
            type: "proxy",
            url: "https://bing.com"
          }
        },
        security: "tls",
        tlsSettings: {
          alpn: ["h3"],
          certificates: [
            {
              certificateFile: certPath,
              keyFile: keyPath
            }
          ]
        }
      }
    });
  }

  // S5 配置
  if (isValidPort(S5_PORT)) {
    config.inbounds.push({
      tag: "s5-in",
      listen: "::",
      port: parseInt(S5_PORT, 10),
      protocol: "socks",
      settings: {
        auth: "password",
        accounts: [
          {
            user: UUID.substring(0, 8),
            pass: UUID.slice(-12)
          }
        ],
        udp: true
      }
    });
  }

  writePrivateFile(configPath, JSON.stringify(config, null, 2));
}

// 判断系统架构
function getSystemArchitecture() {
  const arch = os.arch();
  if (arch === 'arm' || arch === 'arm64' || arch === 'aarch64') {
    return 'arm';
  }
  return 'amd';
}

// 校验下载结果：非空，Linux 下必须是 ELF 可执行文件(避免把镜像站错误页面当程序执行)
function verifyDownloadedFile(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    throw new Error('empty file');
  }
  if (process.platform === 'linux') {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(4);
      fs.readSync(fd, buf, 0, 4, 0);
      if (!buf.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
        throw new Error('invalid executable (not ELF)');
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}

// 下载单个文件(流式写入 + 失败清理)
async function downloadFile(fileName, fileUrl) {
  const tempFilePath = `${fileName}.download`;
  const writer = fs.createWriteStream(tempFilePath);
  try {
    const response = await axios({
      method: 'get',
      url: fileUrl,
      responseType: 'stream',
      timeout: 60000,
      maxRedirects: 5,
    });
    await pipeline(response.data, writer);
    verifyDownloadedFile(tempFilePath);
    await fs.promises.rename(tempFilePath, fileName);
    console.log(`Download ${path.basename(fileName)} successfully`);
    return fileName;
  } catch (err) {
    try { writer.destroy(); } catch (e) { /* 忽略 */ }
    await fs.promises.rm(tempFilePath, { force: true }).catch(() => {});
    throw new Error(`Download ${path.basename(fileName)} failed: ${err.message}`);
  }
}

// 按顺序尝试多个镜像源下载
async function downloadWithFallback(fileInfo) {
  let lastError;
  for (let i = 0; i < fileInfo.fileUrls.length; i++) {
    try {
      return await downloadFile(fileInfo.fileName, fileInfo.fileUrls[i]);
    } catch (err) {
      lastError = err;
      if (i + 1 < fileInfo.fileUrls.length) {
        console.log(`Retrying ${path.basename(fileInfo.fileName)} from backup source`);
      }
    }
  }
  throw lastError;
}

// cloudflared 启动参数
function getCloudflaredArgs() {
  if (/^[A-Z0-9a-z=]{120,250}$/.test(ARGO_AUTH)) {
    return ['tunnel', '--edge-ip-version', 'auto', '--no-autoupdate', '--protocol', 'http2', 'run', '--token', ARGO_AUTH];
  }
  if (ARGO_AUTH.includes('TunnelSecret')) {
    return ['tunnel', '--edge-ip-version', 'auto', '--config', path.resolve(FILE_PATH, 'tunnel.yml'), 'run'];
  }
  return ['tunnel', '--edge-ip-version', 'auto', '--no-autoupdate', '--protocol', 'http2',
    '--logfile', bootLogPath, '--loglevel', 'info', '--url', `http://localhost:${ARGO_PORT}`];
}

// 下载并运行依赖文件
async function downloadFilesAndRun() {
  const architecture = getSystemArchitecture();
  const filesToDownload = getFilesForArchitecture(architecture);

  if (filesToDownload.length === 0) {
    console.log(`Can't find a file for the current architecture`);
    return;
  }

  // 并行下载，单个文件失败不影响其它文件；核心组件(web/bot)缺失才终止
  const results = await Promise.allSettled(
    filesToDownload.map(fileInfo => downloadWithFallback(fileInfo))
  );
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      const reason = result.reason && result.reason.message ? result.reason.message : result.reason;
      console.error(`Error downloading files: ${reason}`);
    }
  });

  if (!fs.existsSync(webPath) || !fs.existsSync(botPath)) {
    throw new Error('核心组件(xray/cloudflared)下载失败，无法继续启动');
  }

  function authorizeFiles(filePaths) {
    const newPermissions = 0o775;
    filePaths.forEach(absoluteFilePath => {
      if (fs.existsSync(absoluteFilePath)) {
        try {
          fs.chmodSync(absoluteFilePath, newPermissions);
          console.log(`Empowerment success for ${absoluteFilePath}: ${newPermissions.toString(8)}`);
        } catch (err) {
          console.error(`Empowerment failed for ${absoluteFilePath}: ${err}`);
        }
      }
    });
  }
  authorizeFiles([npmPath, phpPath, webPath, botPath]);

  // 运行哪吒
  if (NEZHA_SERVER && NEZHA_KEY) {
    const nezhaBin = NEZHA_PORT ? npmPath : phpPath;
    if (!fs.existsSync(nezhaBin)) {
      console.log('NEZHA binary not available, skip running');
    } else if (!NEZHA_PORT) {
      const port = NEZHA_SERVER.includes(':') ? NEZHA_SERVER.split(':').pop() : '';
      const tlsPorts = new Set(['443', '8443', '2096', '2087', '2083', '2053']);
      const nezhatls = tlsPorts.has(port) ? 'true' : 'false';
      // 字符串使用 JSON 双引号格式(合法 YAML)，避免密钥中的特殊字符破坏配置
      const configYaml = `
client_secret: ${JSON.stringify(NEZHA_KEY)}
debug: false
disable_auto_update: true
disable_command_execute: false
disable_force_update: true
disable_nat: false
disable_send_query: false
gpu: false
insecure_tls: true
ip_report_period: 1800
report_delay: 4
server: ${JSON.stringify(NEZHA_SERVER)}
skip_connection_count: true
skip_procs_count: true
temperature: false
tls: ${nezhatls}
use_gitee_to_upgrade: false
use_ipv6_country_code: false
uuid: ${JSON.stringify(UUID)}`;

      const yamlPath = path.resolve(FILE_PATH, 'config.yaml');
      writePrivateFile(yamlPath, configYaml);
      try {
        spawnBackground('nezha', nezhaBin, ['-c', yamlPath]);
        console.log(`${phpName} is running`);
        await sleep(1000);
      } catch (error) {
        console.error(`php running error: ${error}`);
      }
    } else {
      const tlsPorts = ['443', '8443', '2096', '2087', '2083', '2053'];
      const args = ['-s', `${NEZHA_SERVER}:${NEZHA_PORT}`, '-p', NEZHA_KEY];
      if (tlsPorts.includes(String(NEZHA_PORT))) {
        args.push('--tls');
      }
      args.push('--disable-auto-update', '--report-delay', '4', '--skip-conn', '--skip-procs');
      try {
        spawnBackground('nezha', nezhaBin, args);
        console.log(`${npmName} is running`);
        await sleep(1000);
      } catch (error) {
        console.error(`npm running error: ${error}`);
      }
    }
  } else {
    console.log('NEZHA variable is empty,skip running');
  }

  // 运行xray
  try {
    spawnBackground('xray', webPath, ['-c', configPath]);
    console.log(`${webName} is running`);
    await sleep(1000);
  } catch (error) {
    console.error(`web running error: ${error}`);
  }

  // 运行cloudflared
  if (fs.existsSync(botPath)) {
    try {
      spawnBackground('bot', botPath, getCloudflaredArgs());
      console.log(`${botName} is running`);
      await sleep(1000);
    } catch (error) {
      console.error(`Error executing command: ${error}`);
    }
  }
}

// 根据系统架构返回对应的url
function getFilesForArchitecture(architecture) {
  const baseUrl = architecture === 'arm' ? 'https://arm64.oooen.com' : 'https://amd64.oooen.com';
  const backupUrl = architecture === 'arm' ? 'https://arm64.ssss.nyc.mn' : 'https://amd64.ssss.nyc.mn';
  const baseFiles = [
    { fileName: webPath, fileUrls: [`${baseUrl}/web`, `${backupUrl}/web`] },
    { fileName: botPath, fileUrls: [`${baseUrl}/bot`, `${backupUrl}/bot`] }
  ];

  if (NEZHA_SERVER && NEZHA_KEY) {
    if (NEZHA_PORT) {
      baseFiles.unshift({
        fileName: npmPath,
        fileUrls: [`${baseUrl}/agent`, `${backupUrl}/agent`]
      });
    } else {
      baseFiles.unshift({
        fileName: phpPath,
        fileUrls: [`${baseUrl}/v1`, `${backupUrl}/v1`]
      });
    }
  }

  return baseFiles;
}

// 获取固定隧道json
function argoType() {
  if (!ARGO_AUTH || !ARGO_DOMAIN) {
    console.log("ARGO_DOMAIN or ARGO_AUTH is empty, use quick tunnels");
    return;
  }

  if (ARGO_AUTH.includes('TunnelSecret')) {
    writePrivateFile(path.join(FILE_PATH, 'tunnel.json'), ARGO_AUTH);
    let tunnelId = '';
    try {
      tunnelId = JSON.parse(ARGO_AUTH).TunnelID || '';
    } catch (e) {
      tunnelId = ARGO_AUTH.split('"')[11] || '';
    }
    if (!/^[A-Za-z0-9-]{1,64}$/.test(tunnelId)) {
      console.error('Invalid tunnel id in ARGO_AUTH');
      tunnelId = '';
    }
    const credentialsFile = path.resolve(FILE_PATH, 'tunnel.json').replace(/\\/g, '/');
    // YAML 字符串统一用 JSON 转义，避免路径/域名中的特殊字符破坏配置结构
    const tunnelYaml = `tunnel: ${JSON.stringify(tunnelId)}
credentials-file: ${JSON.stringify(credentialsFile)}
protocol: http2

ingress:
  - hostname: ${JSON.stringify(ARGO_DOMAIN)}
    service: http://localhost:${ARGO_PORT}
    originRequest:
      noTLSVerify: true
  - service: http_status:404
`;
    writePrivateFile(path.join(FILE_PATH, 'tunnel.yml'), tunnelYaml);
  } else {
    console.log(`Using token connect to tunnel, please set ${ARGO_PORT} in clouudflare`);
  }
}

async function waitForQuickTunnelLog(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(bootLogPath)) {
        const content = fs.readFileSync(bootLogPath, 'utf-8');
        if (/trycloudflare\.com/.test(content)) return content;
      }
    } catch (error) {
      // 日志文件可能仍在创建中
    }
    await sleep(500);
  }
  return '';
}

// 获取临时隧道domain
const MAX_TUNNEL_RETRIES = 3;
async function extractDomains(attempt = 0) {
  let argoDomain;

  if (ARGO_AUTH && ARGO_DOMAIN) {
    argoDomain = ARGO_DOMAIN;
    console.log('ARGO_DOMAIN:', argoDomain);
    await generateLinks(argoDomain);
    return;
  }

  try {
    const fileContent = await waitForQuickTunnelLog();
    const argoDomains = [];
    fileContent.split('\n').forEach((line) => {
      const domainMatch = line.match(/https?:\/\/([^ ]*trycloudflare\.com)\/?/);
      if (domainMatch) {
        argoDomains.push(domainMatch[1]);
      }
    });

    if (argoDomains.length > 0) {
      argoDomain = argoDomains[0];
      console.log('ArgoDomain:', argoDomain);
      await generateLinks(argoDomain);
      return;
    }

    if (attempt >= MAX_TUNNEL_RETRIES) {
      console.log('ArgoDomain not found after retries, giving up');
      return;
    }

    console.log('ArgoDomain not found, re-running bot to obtain ArgoDomain');
    await fs.promises.rm(bootLogPath, { force: true }).catch(() => {});
    killChild('bot');
    await sleep(1500);
    try {
      spawnBackground('bot', botPath, getCloudflaredArgs());
      console.log(`${botName} is running`);
      await sleep(1500);
      await extractDomains(attempt + 1);
    } catch (error) {
      console.error(`Error executing command: ${error}`);
    }
  } catch (error) {
    console.error('Error reading boot.log:', error);
  }
}

// 过滤节点名中的特殊字符，避免外部接口返回值破坏订阅格式或注入额外行
function sanitizeNodeName(value) {
  return String(value || '').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '') || 'Unknown';
}

// 获取isp信息
async function getMetaInfo() {
  try {
    const response1 = await axios.get('https://api.ip.sb/geoip', {
      headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 4000
    });
    if (response1.data && response1.data.country_code && response1.data.isp) {
      return sanitizeNodeName(`${response1.data.country_code}-${response1.data.isp}`);
    }
  } catch (error) {
    // 尝试备用接口
  }
  try {
    const response2 = await axios.get('http://ip-api.com/json', {
      headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 4000
    });
    if (response2.data && response2.data.status === 'success' && response2.data.countryCode && response2.data.org) {
      return sanitizeNodeName(`${response2.data.countryCode}-${response2.data.org}`);
    }
  } catch (error) {
    // 尝试备用接口
  }
  try {
    const response3 = await axios.get('https://ipwho.is/', { timeout: 4000 });
    const data = response3.data;
    if (data && data.success && data.country_code && data.connection && data.connection.isp) {
      return sanitizeNodeName(`${data.country_code}-${data.connection.isp}`);
    }
  } catch (error) {
    // 全部失败返回 Unknown
  }
  return 'Unknown';
}

async function fetchPlainText(url, timeout = 4000) {
  const response = await axios.get(url, {
    timeout,
    responseType: 'text',
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  return String(response.data).trim();
}

// 获取服务器公网IP
async function getServerIP() {
  for (const url of ['http://ipv4.ip.sb', 'https://api.ipify.org', 'https://ipv4.icanhazip.com']) {
    try {
      const ip = await fetchPlainText(url);
      if (net.isIPv4(ip)) return ip;
    } catch (err) {
      // 尝试下一个接口
    }
  }
  for (const url of ['http://ipv6.ip.sb', 'https://api6.ipify.org', 'https://ipv6.icanhazip.com']) {
    try {
      const ip = await fetchPlainText(url);
      if (net.isIPv6(ip)) return `[${ip}]`;
    } catch (err) {
      // 尝试下一个接口
    }
  }
  console.error('Failed to get IP address');
  return '';
}

// 生成 list 和 sub 信息
async function generateLinks(argoDomain) {
  const [ISP, SERVER_IP] = await Promise.all([getMetaInfo(), getServerIP()]);
  const nodeName = NAME ? `${NAME}-${ISP}` : ISP;

  const VMESS = { v: '2', ps: `${nodeName}`, add: CFIP, port: CFPORT, id: UUID, aid: '0', scy: 'auto', net: 'ws', type: 'none', host: argoDomain, path: '/vmess-argo?ed=2560', tls: 'tls', sni: argoDomain, alpn: '', fp: 'firefox' };
  let subTxt = `
vless://${UUID}@${CFIP}:${CFPORT}?encryption=none&security=tls&sni=${argoDomain}&fp=firefox&type=ws&host=${argoDomain}&path=%2Fvless-argo%3Fed%3D2560#${nodeName}

vmess://${Buffer.from(JSON.stringify(VMESS)).toString('base64')}

trojan://${UUID}@${CFIP}:${CFPORT}?security=tls&sni=${argoDomain}&fp=firefox&type=ws&host=${argoDomain}&path=%2Ftrojan-argo%3Fed%3D2560#${nodeName}
    `;

  // HY2_PORT是有效端口号时生成hysteria2节点
  if (isValidPort(HY2_PORT)) {
    const fingerprint = getCertificateFingerprint(certPath);
    const fingerprintParam = fingerprint ? `&pinSHA256=${encodeURIComponent(fingerprint)}` : '';
    subTxt += `\nhysteria2://${UUID}@${SERVER_IP}:${HY2_PORT}/?sni=www.bing.com&insecure=0&alpn=h3&obfs=none${fingerprintParam}#${nodeName}`;
  }

  // REALITY_PORT是有效端口号时生成reality节点
  if (isValidPort(REALITY_PORT)) {
    subTxt += `\nvless://${UUID}@${SERVER_IP}:${REALITY_PORT}?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.iij.ad.jp&fp=firefox&pbk=${publicKey}&type=tcp&headerType=none#${nodeName}`;
  }

  // S5_PORT是有效端口号时生成socks5节点
  if (isValidPort(S5_PORT)) {
    const S5_AUTH = Buffer.from(`${UUID.substring(0, 8)}:${UUID.slice(-12)}`).toString('base64');
    subTxt += `\nsocks://${S5_AUTH}@${SERVER_IP}:${S5_PORT}#${nodeName}`;
  }

  subContent = Buffer.from(subTxt).toString('base64');
  console.log(subContent);
  writePrivateFile(subPath, subContent);
  writePrivateFile(listPath, subTxt);
  console.log(`${FILE_PATH}/sub.txt saved successfully`);
  // 上传节点(失败不影响主流程)
  await uploadNodes();
  return subTxt;
}

// 自动上传节点或订阅
async function uploadNodes() {
  if (UPLOAD_URL && PROJECT_URL) {
    const subscriptionUrl = `${PROJECT_URL}/${SUB_PATH}`;
    const jsonData = { subscription: [subscriptionUrl] };
    try {
      const response = await axios.post(`${UPLOAD_URL}/api/add-subscriptions`, jsonData, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 10000,
      });
      if (response && response.status === 200) {
        console.log('Subscription uploaded successfully');
        return response;
      }
      return null;
    } catch (error) {
      if (error.response && error.response.status === 400) {
        // 订阅已存在
      } else {
        console.error('Subscription upload failed:', error.message);
      }
      return null;
    }
  }

  if (UPLOAD_URL) {
    if (!fs.existsSync(listPath)) return;
    const content = fs.readFileSync(listPath, 'utf-8');
    const nodes = content.split('\n').filter(line => /(vless|vmess|trojan|hysteria2|socks):\/\//.test(line));
    if (nodes.length === 0) return;

    try {
      const response = await axios.post(`${UPLOAD_URL}/api/add-nodes`, JSON.stringify({ nodes }), {
        headers: { 'Content-Type': 'application/json' },
        timeout: 10000,
      });
      if (response && response.status === 200) {
        console.log('Nodes uploaded successfully');
        return response;
      }
      return null;
    } catch (error) {
      console.error('Nodes upload failed:', error.message);
      return null;
    }
  }
  return;
}

// 启动完成后延迟清理敏感文件
function scheduleCleanup(delayMs = 90000) {
  setTimeout(async () => {
    const filesToDelete = [
      bootLogPath, configPath, webPath, botPath, listPath, certPath, keyPath,
      path.resolve(FILE_PATH, 'tunnel.json'),
      path.resolve(FILE_PATH, 'tunnel.yml'),
      path.resolve(FILE_PATH, 'config.yaml'),
    ];

    if (NEZHA_PORT) {
      filesToDelete.push(npmPath);
    } else if (NEZHA_SERVER && NEZHA_KEY) {
      filesToDelete.push(phpPath);
    }

    for (const file of filesToDelete) {
      try {
        await fs.promises.rm(file, { force: true });
      } catch (err) {
        // 忽略(如 Windows 下正在运行的 exe 无法删除)
      }
    }
    if (process.stdout.isTTY) {
      try { console.clear(); } catch (e) { /* 忽略 */ }
    }
    alwaysLog('App is running');
    console.log('Thank you for using this script, enjoy!');
  }, delayMs);
}

// Telegram 推送节点
async function sendTelegram() {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log('TG variables is empty, Skipping push nodes to TG');
    return;
  }
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  let message = '';
  try {
    message = subContent || await fs.promises.readFile(subPath, 'utf8');
  } catch (error) {
    console.error('Failed to read subscription for Telegram:', error.message);
    return;
  }
  const escapedName = (NAME || 'Node').replace(/[_*\[\]()~`>#+=|{}.!-]/g, '\\$&');
  try {
    await axios.post(url, null, {
      params: {
        chat_id: CHAT_ID,
        text: `**${escapedName}节点推送**\n\`\`\`${message}\`\`\``,
        parse_mode: 'MarkdownV2',
      },
      timeout: 15000,
    });
    console.log('Telegram message sent successfully');
  } catch (error) {
    console.error('Failed to send Telegram message:', error.message);
    // MarkdownV2 解析失败时降级为纯文本重试一次
    if (error.response && error.response.status === 400) {
      try {
        await axios.post(url, null, {
          params: { chat_id: CHAT_ID, text: `${NAME || 'Node'} 节点推送\n${message}` },
          timeout: 15000,
        });
        console.log('Telegram message sent successfully (plain text)');
      } catch (retryError) {
        console.error('Failed to send Telegram message:', retryError.message);
      }
    }
  }
}

// 自动访问项目URL
async function AddVisitTask() {
  if (!AUTO_ACCESS || !PROJECT_URL) {
    console.log("Skipping adding automatic access task");
    return;
  }

  try {
    const response = await axios.post('https://oooo.serv00.net/add-url', {
      url: PROJECT_URL
    }, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 10000,
    });
    console.log(`automatic access task added successfully`);
    return response;
  } catch (error) {
    console.error(`Add automatic access task faild: ${error.message}`);
    return null;
  }
}

// 主运行逻辑
async function startserver() {
  try {
    // 先读取旧订阅并通知订阅器删除旧节点，再清理历史文件
    await deleteNodes();
    cleanupOldFiles();
    argoType();

    // 生成 Reality 密钥对 (仅当 REALITY_PORT 开启才生成)
    if (isValidPort(REALITY_PORT)) {
      generateOrLoadKeyPair();
    }

    // 生成 TLS 证书 (用于 Hysteria2)
    if (isValidPort(HY2_PORT)) {
      ensureTlsCertificates(certPath, keyPath);
    }

    await generateConfig();
    await downloadFilesAndRun();
    await extractDomains();
    await sendTelegram();
    await AddVisitTask();
  } catch (error) {
    console.error('Error in startserver:', error);
  } finally {
    // 启动流程结束后再开始清理倒计时，避免下载耗时较长时误删运行中文件
    scheduleCleanup(90000);
  }
}
startserver().catch(error => {
  console.error('Unhandled error in startserver:', error);
});

// 创建 http 服务器
const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  // 订阅路由
  if (urlPath === `/${SUB_PATH}`) {
    const headers = {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    };
    let body = subContent;
    if (!body) {
      try {
        body = fs.readFileSync(subPath, 'utf-8');
      } catch (err) {
        res.writeHead(503, headers);
        res.end(req.method === 'HEAD' ? undefined : 'Subscription content not yet available, please try again later.');
        return;
      }
    }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  // 根路由: /
  if (urlPath === '/') {
    const htmlHeaders = { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
    try {
      const filePath = path.join(__dirname, 'index.html');
      const data = await fs.promises.readFile(filePath, 'utf8');
      res.writeHead(200, htmlHeaders);
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (err) {
      res.writeHead(200, htmlHeaders);
      res.end(req.method === 'HEAD' ? undefined : "Hello world!<br><br>You can access /{SUB_PATH}(Default: /sub) to get your nodes!");
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : 'Not Found');
});

server.on('error', (err) => {
  alwaysLog(`http server error: ${err.message}`);
});

// 请求超时与慢速攻击防护
server.headersTimeout = 15000;
server.requestTimeout = 30000;
server.keepAliveTimeout = 5000;

// 收到退出信号时先清理子进程，避免容器/进程重启后旧进程占用端口
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { server.close(); } catch (e) { /* 忽略 */ }
  Object.keys(children).forEach((name) => killChild(name));
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, () => alwaysLog(`http server is running on ${PORT}!`));

// 支持作为模块 require 后调用 start()
module.exports = { start: startserver };
