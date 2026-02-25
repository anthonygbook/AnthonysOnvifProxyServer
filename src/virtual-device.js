'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const soap = require('soap');
const { buildSoapServices } = require('./soap-services');
const RtspProxy = require('./rtsp-proxy');
const { getLogger } = require('./utils');

const WSDL_DEVICE = path.join(__dirname, '..', 'wsdl', 'device_service.wsdl');
const WSDL_MEDIA = path.join(__dirname, '..', 'wsdl', 'media_service.wsdl');
const SNAPSHOT_PATH = path.join(__dirname, '..', 'resources', 'snapshot.jpg');

class VirtualDevice {
  constructor(devConfig, sourceConfig, discovery) {
    this.dev = devConfig;
    this.source = sourceConfig;
    this.discovery = discovery;
    this.logger = getLogger();
    this._httpServer = null;
    this._rtspProxies = [];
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
    const mainProxy = new RtspProxy({
      localIp: dev.hostname,
      localPort: dev.ports.rtsp,
      targetHost: source.host,
      targetPort: source.rtspPort,
    });
    mainProxy.start();
    this._rtspProxies.push(mainProxy);

    // ── Register with WS-Discovery ─────────────────────────────────────────
    this.discovery.register(dev.uuid, dev);

    this.logger.info(
      `Device "${dev.name}" ready — ONVIF: http://${dev.hostname}:${dev.ports.server}/onvif/device_service`
    );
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

  _serveSnapshot(res) {
    if (fs.existsSync(SNAPSHOT_PATH)) {
      const data = fs.readFileSync(SNAPSHOT_PATH);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length });
      res.end(data);
    } else {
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
