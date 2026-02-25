'use strict';

const VirtualDevice = require('./virtual-device');
const discovery = require('./discovery'); // singleton
const { sleep, getLogger } = require('./utils');

/**
 * Manages the lifecycle of all virtual ONVIF devices defined in config.
 *
 * Starts devices sequentially (500 ms apart) to avoid UDP socket contention
 * when multiple devices join the WS-Discovery multicast group simultaneously.
 */
class DeviceManager {
  constructor(config) {
    this.config = config;
    this.logger = getLogger();
    this._devices = [];
  }

  async startAll() {
    const { devices, source } = this.config;

    // Register all devices with the discovery singleton before binding the socket.
    // This ensures addMembership() is called for every device IP when start() fires.
    for (const devConfig of devices) {
      if (devConfig.hostname) {
        discovery.register(devConfig.uuid, devConfig);
      } else {
        this.logger.warn(`Skipping discovery registration for "${devConfig.name}" — no hostname resolved`);
      }
    }

    // Start the shared WS-Discovery socket
    await discovery.start();

    // Start each virtual device sequentially
    for (const devConfig of devices) {
      if (!devConfig.hostname) {
        this.logger.warn(`Skipping device "${devConfig.name}" — hostname not resolved (is the MacVLAN interface up?)`);
        continue;
      }

      const dev = new VirtualDevice(devConfig, source, discovery);
      try {
        await dev.start();
        this._devices.push(dev);
      } catch (err) {
        this.logger.error(`Failed to start device "${devConfig.name}": ${err.message}`);
      }

      // Brief pause between devices to avoid multicast join collisions
      await sleep(500);
    }

    this.logger.info(`\n✓ ${this._devices.length}/${devices.length} device(s) running`);
    this._printSummary();
  }

  async stopAll() {
    this.logger.info('Stopping all virtual devices...');
    for (const dev of this._devices) {
      await dev.stop();
    }
    discovery.stop();
    this.logger.info('All devices stopped.');
  }

  _printSummary() {
    const logger = this.logger;
    logger.info('─────────────────────────────────────────────');
    for (const devConfig of this.config.devices) {
      if (!devConfig.hostname) continue;
      logger.info(
        `  ${devConfig.name.padEnd(20)} ${devConfig.hostname}:${devConfig.ports.server}` +
        `  RTSP: rtsp://${devConfig.hostname}:${devConfig.ports.rtsp}${devConfig.channel.rtspPath}`
      );
    }
    logger.info('─────────────────────────────────────────────');
  }
}

module.exports = DeviceManager;
