'use strict';

const { ArgumentParser } = require('argparse');
const { version } = require('./package.json');
const { createLogger, getLogger } = require('./src/utils');

const parser = new ArgumentParser({
  description: 'ONVIF Proxy Server — expose NVR channels as virtual ONVIF devices',
});

parser.add_argument('-v', '--version', {
  action: 'store_true',
  help: 'Print version and exit',
});
parser.add_argument('-cc', '--create-config', {
  action: 'store_true',
  help: 'Connect to an NVR and auto-generate a config.yaml',
});
parser.add_argument('-d', '--debug', {
  action: 'store_true',
  help: 'Enable debug logging',
});
parser.add_argument('config', {
  help: 'Path to config.yaml',
  nargs: '?',
  default: null,
});

const args = parser.parse_args();

// Initialise logger first so all modules pick it up
createLogger(args.debug);
const logger = getLogger();

// ── Version ──────────────────────────────────────────────────────────────────
if (args.version) {
  console.log(`onvif-proxy-server v${version}`);
  process.exit(0);
}

// ── Create config mode ───────────────────────────────────────────────────────
if (args.create_config) {
  const { createConfig } = require('./src/config-creator');
  createConfig().catch((err) => {
    logger.error(`Config creation failed: ${err.message}`);
    process.exit(1);
  });
  return;
}

// ── Normal run mode ───────────────────────────────────────────────────────────
if (!args.config) {
  logger.error('No config file specified. Usage: node main.js <config.yaml>');
  logger.error('Run with --create-config to generate a config file.');
  process.exit(1);
}

const { loadConfig } = require('./src/config-loader');
const DeviceManager = require('./src/device-manager');

async function main() {
  let config;
  try {
    config = loadConfig(args.config);
  } catch (err) {
    logger.error(`Failed to load config: ${err.message}`);
    process.exit(1);
  }

  const manager = new DeviceManager(config);

  try {
    await manager.startAll();
  } catch (err) {
    logger.error(`Startup failed: ${err.message}`);
    process.exit(1);
  }

  // Graceful shutdown
  const shutdown = async (signal) => {
    logger.info(`Received ${signal} — shutting down...`);
    await manager.stopAll();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
