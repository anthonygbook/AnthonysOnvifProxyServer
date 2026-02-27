'use strict';

const fs = require('fs');
const YAML = require('yaml');
const { getIpFromMac, getLogger } = require('./utils');

/**
 * Load and validate the YAML config file.
 * Resolves each device's hostname from its MAC address if not explicitly set.
 * Throws on missing required fields.
 */
function loadConfig(filePath) {
  const logger = getLogger();

  if (!fs.existsSync(filePath)) {
    throw new Error(`Config file not found: ${filePath}`);
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const config = YAML.parse(raw);

  // ── Validate source block ────────────────────────────────────────────────
  const src = config.source;
  if (!src) throw new Error('Config missing required "source" block');
  if (!src.host) throw new Error('Config source missing "host"');
  if (!src.username) throw new Error('Config source missing "username"');
  if (!src.password) throw new Error('Config source missing "password"');

  // Apply source defaults
  src.port = src.port ?? 80;
  src.rtspPort = src.rtspPort ?? 554;
  src.onvifPath = src.onvifPath ?? '/onvif/device_service';

  // ── Validate and resolve devices ─────────────────────────────────────────
  if (!Array.isArray(config.devices) || config.devices.length === 0) {
    throw new Error('Config must have at least one entry in "devices"');
  }

  for (let i = 0; i < config.devices.length; i++) {
    const dev = config.devices[i];
    const label = `devices[${i}] (${dev.name || 'unnamed'})`;

    if (!dev.mac && !dev.hostname) {
      throw new Error(`${label} must have either "mac" or "hostname"`);
    }
    if (!dev.uuid) throw new Error(`${label} missing "uuid"`);
    if (!dev.channel) throw new Error(`${label} missing "channel" block`);
    if (!dev.channel.rtspPath) throw new Error(`${label} missing "channel.rtspPath"`);

    // Resolve IP from MAC if hostname not explicit
    if (!dev.hostname) {
      const ip = getIpFromMac(dev.mac);
      if (!ip) {
        logger.warn(`Could not resolve IP for MAC ${dev.mac} (${label}) — interface may not be up yet`);
        dev.hostname = null;
      } else {
        dev.hostname = ip;
        logger.debug(`Resolved ${dev.mac} → ${ip} (${dev.name})`);
      }
    }

    // Apply port defaults
    dev.ports = dev.ports ?? {};
    dev.ports.server = dev.ports.server ?? 8080;
    dev.ports.rtsp = dev.ports.rtsp ?? 554;
    dev.ports.snapshot = dev.ports.snapshot ?? dev.ports.server;

    // Apply quality defaults
    dev.highQuality = dev.highQuality ?? {
      width: 1920, height: 1080, framerate: 15, bitrate: 2048, quality: 4,
    };
    // lowQuality is optional — omit to present as single-stream device
  }

  // ── Apply transcoding overrides ──────────────────────────────────────────
  // If a "transcoding" block is present and enabled, compute each device's
  // rtspUrl (pointing at mediamtx) and transcodingQuality (reported in SOAP).
  // mediamtx binds to 0.0.0.0 so the MacVLAN IPs resolve to it correctly.
  const t = config.transcoding;
  if (t && t.enabled) {
    const rtspPort = t.rtspPort || 8554;
    config.devices.forEach((dev, i) => {
      if (!dev.hostname) return; // skip unresolved devices
      dev.transcodingPath = `cam${i + 1}`;
      dev.rtspUrl = `rtsp://${dev.hostname}:${rtspPort}/${dev.transcodingPath}`;
      dev.transcodingQuality = {
        width:     t.width     || 1280,
        height:    t.height    || 720,
        framerate: t.framerate || 10,
        bitrate:   t.bitrate   || 1200,
        quality:   4,
      };
    });
    logger.info(`Transcoding enabled — mediamtx RTSP port ${rtspPort}, ${t.width || 1280}x${t.height || 720}@${t.framerate || 10}fps ${t.bitrate || 1200}kbps`);
  }

  logger.info(`Loaded config: ${config.devices.length} device(s) from ${filePath}`);
  return config;
}

module.exports = { loadConfig };
