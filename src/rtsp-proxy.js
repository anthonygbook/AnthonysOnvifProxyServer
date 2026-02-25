'use strict';

const proxy = require('node-tcp-proxy');
const { getLogger } = require('./utils');

/**
 * TCP proxy that forwards RTSP traffic from a MacVLAN IP:port
 * to the source NVR's RTSP port.
 *
 * One instance per stream profile (main stream + optional sub-stream).
 */
class RtspProxy {
  constructor({ localIp, localPort, targetHost, targetPort }) {
    this.localIp = localIp;
    this.localPort = localPort;
    this.targetHost = targetHost;
    this.targetPort = targetPort;
    this.logger = getLogger();
    this._proxy = null;
  }

  start() {
    this._proxy = proxy.createProxy(
      this.localPort,
      this.targetHost,
      this.targetPort,
      {
        hostname: this.localIp,
        // quiet: true suppresses the verbose per-connection logs from node-tcp-proxy
        quiet: true,
      }
    );
    this.logger.info(
      `RTSP proxy: ${this.localIp}:${this.localPort} → ${this.targetHost}:${this.targetPort}`
    );
  }

  stop() {
    if (this._proxy) {
      try { this._proxy.end(); } catch (_) {}
      this._proxy = null;
    }
  }
}

module.exports = RtspProxy;
