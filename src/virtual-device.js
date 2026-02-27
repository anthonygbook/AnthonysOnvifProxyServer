'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const soap = require('soap');
const { buildSoapServices } = require('./soap-services');
const RtspProxy = require('./rtsp-proxy');
const { getLogger } = require('./utils');

const WSDL_DEVICE = path.join(__dirname, '..', 'wsdl', 'device_service.wsdl');
const WSDL_MEDIA = path.join(__dirname, '..', 'wsdl', 'media_service.wsdl');
const RESOURCES_DIR = path.join(__dirname, '..', 'resources');

class VirtualDevice {
  constructor(devConfig, sourceConfig, discovery) {
    this.dev = devConfig;
    this.source = sourceConfig;
    this.discovery = discovery;
    this.logger = getLogger();
    this._httpServer = null;
    this._rtspProxies = [];

    // Per-device snapshot path — keyed by transcodingPath (cam1, cam2, …) when
    // transcoding is enabled, otherwise falls back to a UUID-keyed file.
    // This ensures every virtual camera serves its own distinct thumbnail.
    const key = devConfig.transcodingPath || devConfig.uuid;
    this._snapshotPath = path.join(RESOURCES_DIR, `snapshot_${key}.jpg`);
  }

  async start() {
    const { dev, source } = this;

    if (!dev.hostname) {
      throw new Error(
        `Cannot start device "${dev.name}": hostname could not be resolved from MAC ${dev.mac}. ` +
        'Ensure the MacVLAN interface is up and has an IP address.'
      );
    }

    this.logger.info(`Starting virtual device "${dev.name}" on ${dev.hostname}:${dev.ports.server}`);

    // Ensure resources directory exists
    fs.mkdirSync(RESOURCES_DIR, { recursive: true });

    // ── HTTP server ────────────────────────────────────────────────────────
    // Create WITHOUT a constructor callback so soap.listen() can attach
    // its own 'request' listener cleanly. We add snapshot handling after.
    this._httpServer = http.createServer();

    await new Promise((resolve, reject) => {
      this._httpServer.listen(dev.ports.server, dev.hostname, () => resolve());
      this._httpServer.on('error', reject);
    });

    // ── SOAP services ──────────────────────────────────────────────────────
    const { DeviceService, MediaService } = buildSoapServices(dev, source);

    soap.listen(this._httpServer, {
      path: '/onvif/device_service',
      services: DeviceService,
      xml: fs.readFileSync(WSDL_DEVICE, 'utf8'),
      forceSoap12Headers: true,
    });

    soap.listen(this._httpServer, {
      path: '/onvif/media_service',
      services: MediaService,
      xml: fs.readFileSync(WSDL_MEDIA, 'utf8'),
      forceSoap12Headers: true,
    });

    // ── HTTP logger + snapshot + fallback 404 ─────────────────────────────
    // Added AFTER soap.listen() so soap does not remove this listener.
    // Log every request at info level BEFORE the writableEnded check so we
    // see both SOAP and non-SOAP requests in the log.
    this._httpServer.on('request', (req, res) => {
      this.logger.info(`${dev.name} ← ${req.method} ${req.url} [${req.socket.remoteAddress}]`);

      if (res.writableEnded) return; // soap already handled this request

      const url = req.url.split('?')[0];
      if (url === '/snapshot.jpg' || url === '/snapshot.png') {
        this._serveSnapshot(res);
        return;
      }

      // Anything else soap didn't handle
      res.writeHead(404);
      res.end('Not found');
    });

    // ── RTSP proxies ───────────────────────────────────────────────────────
    // Skip when transcoding is enabled — mediamtx handles RTSP directly.
    if (!dev.rtspUrl) {
      const mainProxy = new RtspProxy({
        localIp: dev.hostname,
        localPort: dev.ports.rtsp,
        targetHost: dev.rtspHost || source.host,
        targetPort: dev.rtspPort || source.rtspPort,
      });
      mainProxy.start();
      this._rtspProxies.push(mainProxy);
    }

    // ── Register with WS-Discovery ─────────────────────────────────────────
    this.discovery.register(dev.uuid, dev);

    this.logger.info(
      `Device "${dev.name}" ready — ONVIF: http://${dev.hostname}:${dev.ports.server}/onvif/device_service`
    );

    // ── Capture per-device snapshot (non-blocking) ─────────────────────────
    // Runs in the background after startup; does not block device readiness.
    this._captureSnapshot();
  }

  stop() {
    return new Promise((resolve) => {
      this.discovery.unregister(this.dev.uuid);

      for (const p of this._rtspProxies) p.stop();
      this._rtspProxies = [];

      if (this._httpServer) {
        this._httpServer.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  // Spawns ffmpeg to grab one frame from this device's RTSP stream and saves it
  // as the per-device snapshot.  Uses the transcoded mediamtx stream when
  // transcoding is enabled (so the JPEG is at the same 1280×720 that Protect
  // will receive from the live stream — no resolution mismatch).
  _captureSnapshot() {
    const { dev } = this;

    // Source for the snapshot: prefer the transcoded mediamtx URL, fall back to
    // the raw RTSP path via the proxy.
    const rtspSrc = dev.rtspUrl
      || (() => {
        const auth = this.source.username
          ? `${encodeURIComponent(this.source.username)}:${encodeURIComponent(this.source.password)}@`
          : '';
        return `rtsp://${auth}${dev.rtspHost || this.source.host}:${this.source.rtspPort}${dev.channel.rtspPath}`;
      })();

    const dest = this._snapshotPath;

    const args = [
      '-hide_banner', '-loglevel', 'error',
      '-rtsp_transport', 'tcp',
      '-i', rtspSrc,
      '-frames:v', '1',
      '-q:v', '3',
      '-update', '1',
      dest,
      '-y',
    ];

    const proc = spawn('ffmpeg', args, { stdio: 'ignore' });

    proc.on('exit', (code) => {
      if (code === 0) {
        this.logger.info(`[snapshot] ${dev.name} → ${path.basename(dest)}`);
      } else {
        this.logger.warn(`[snapshot] ${dev.name} capture failed (exit ${code}) — will retry on next restart`);
      }
    });

    proc.on('error', (err) => {
      this.logger.warn(`[snapshot] ${dev.name} ffmpeg error: ${err.message}`);
    });
  }

  _serveSnapshot(res) {
    // Try per-device snapshot first, then serve a minimal placeholder JPEG.
    const filePath = this._snapshotPath;
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length });
      res.end(data);
    } else {
      // 1×1 grey JPEG — better than nothing while the capture is still running
      const minJpeg = Buffer.from(
        '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AJQAB/9k=',
        'base64'
      );
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': minJpeg.length });
      res.end(minJpeg);
    }
  }
}

module.exports = VirtualDevice;
