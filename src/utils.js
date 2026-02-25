'use strict';

const os = require('os');
const { v4: uuidv4 } = require('uuid');
const winston = require('winston');

// ─── Logger ──────────────────────────────────────────────────────────────────

let _logger = null;

function createLogger(debug = false) {
  _logger = winston.createLogger({
    level: debug ? 'debug' : 'info',
    format: winston.format.combine(
      winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
      winston.format.printf(({ timestamp, level, message }) => {
        return `[${timestamp}] ${level.toUpperCase().padEnd(5)} ${message}`;
      })
    ),
    transports: [new winston.transports.Console()],
  });
  return _logger;
}

function getLogger() {
  if (!_logger) createLogger(false);
  return _logger;
}

// ─── Network ─────────────────────────────────────────────────────────────────

/**
 * Resolve an IP address from a MAC address by scanning OS network interfaces.
 * Returns null if not found (interface not up yet).
 */
function getIpFromMac(mac) {
  const normalised = mac.toLowerCase();
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && iface.mac.toLowerCase() === normalised) {
        return iface.address;
      }
    }
  }
  return null;
}

// ─── Identity ─────────────────────────────────────────────────────────────────

function generateUuid() {
  return uuidv4();
}

// ─── Time helpers ────────────────────────────────────────────────────────────

/**
 * Returns true if the local timezone is currently observing DST.
 */
function isDst() {
  const now = new Date();
  const jan = new Date(now.getFullYear(), 0, 1);
  const jul = new Date(now.getFullYear(), 6, 1);
  return now.getTimezoneOffset() < Math.max(jan.getTimezoneOffset(), jul.getTimezoneOffset());
}

/**
 * Returns the UTC offset string in the format required by ONVIF GetSystemDateAndTime,
 * e.g. "UTC+5:30" or "UTC-8".
 */
function getUtcOffset() {
  const offsetMin = -new Date().getTimezoneOffset(); // JS returns inverted sign
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

/**
 * Promise-based sleep.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Exports ──────────────────────────────────────────────────────────────────

module.exports = {
  createLogger,
  getLogger,
  getIpFromMac,
  generateUuid,
  isDst,
  getUtcOffset,
  sleep,
};
