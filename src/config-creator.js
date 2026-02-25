'use strict';

const readline = require('readline');
const YAML = require('yaml');
const { v4: uuidv4 } = require('uuid');
const NvrClient = require('./nvr-client');
const { getLogger } = require('./utils');

/**
 * Prompt the user for a value, with an optional default shown in brackets.
 */
function prompt(rl, question, defaultValue = '') {
  return new Promise((resolve) => {
    const hint = defaultValue ? ` [${defaultValue}]` : '';
    rl.question(`${question}${hint}: `, (answer) => {
      resolve(answer.trim() || defaultValue);
    });
  });
}

/**
 * Extract just the path portion from an RTSP URL.
 * e.g. "rtsp://192.168.1.100:554/Streaming/Channels/101" → "/Streaming/Channels/101"
 */
function extractRtspPath(uri) {
  try {
    const u = new URL(uri);
    return u.pathname + (u.search || '');
  } catch {
    // Fallback: strip protocol and host manually
    const match = uri.match(/^rtsp:\/\/[^/]+(\/.*)?$/i);
    return match ? (match[1] || '/') : uri;
  }
}

/**
 * Determine which of two profiles is the higher quality one by comparing
 * total pixel count, then bitrate.
 */
function pickHighLow(a, b) {
  const pixA = a.width * a.height;
  const pixB = b.width * b.height;
  if (pixA !== pixB) return pixA > pixB ? [a, b] : [b, a];
  return a.bitrate >= b.bitrate ? [a, b] : [b, a];
}

/**
 * Interactive wizard: connects to an NVR, discovers profiles, and outputs
 * a config.yaml to stdout (or a file if --output is given).
 */
async function createConfig() {
  const logger = getLogger();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  console.log('\n=== ONVIF Proxy — Config Creator ===\n');

  const host = await prompt(rl, 'NVR hostname or IP');
  const port = parseInt(await prompt(rl, 'ONVIF HTTP port', '80'), 10);
  const rtspPort = parseInt(await prompt(rl, 'RTSP port', '554'), 10);
  const username = await prompt(rl, 'Username', 'admin');
  const password = await prompt(rl, 'Password');
  const onvifPath = await prompt(rl, 'ONVIF path', '/onvif/device_service');

  rl.close();

  const sourceConfig = { host, port, rtspPort, username, password, onvifPath };
  const client = new NvrClient(sourceConfig);

  logger.info(`Connecting to NVR at ${host}:${port}...`);
  await client.connect();

  logger.info('Fetching profiles...');
  const profiles = await client.getProfiles();
  logger.info(`Found ${profiles.length} profile(s)`);

  if (profiles.length === 0) {
    throw new Error('No profiles found on NVR. Check credentials and ONVIF path.');
  }

  // Fetch RTSP URIs for each profile
  const profilesWithUris = [];
  for (const p of profiles) {
    try {
      const uri = await client.getStreamUri(p.token);
      profilesWithUris.push({ ...p, uri });
      logger.debug(`  ${p.token} (${p.name}): ${uri}`);
    } catch (err) {
      logger.warn(`  Could not get stream URI for ${p.token}: ${err.message}`);
    }
  }

  client.disconnect();

  // ── Build device entries ─────────────────────────────────────────────────
  // Heuristic: group profiles that share the same channel number (detected from
  // path patterns like /Channels/101 vs /Channels/102, or just treat each as
  // its own single-stream device if no grouping is apparent).
  //
  // Simple approach for now: detect pairs by sorting and pairing adjacent profiles.
  // For NVRs with clear sub-stream paths, the config-creator auto-assigns highQuality/lowQuality.

  const devices = [];

  // Group by channel: assume profiles come in pairs (main + sub) sorted by token
  for (let i = 0; i < profilesWithUris.length; i++) {
    const p = profilesWithUris[i];
    const macSuffix = String(devices.length + 1).padStart(2, '0');
    const mac = `a2:a2:a2:a2:a2:${macSuffix}`;

    // Check if next profile looks like a sub-stream of same channel
    const next = profilesWithUris[i + 1];
    const isPair = next &&
      Math.abs((next.width * next.height) - (p.width * p.height)) > 0 &&
      (p.framerate === next.framerate || true); // loose pairing heuristic

    let highQ, lowQ, rtspPathSub;

    if (isPair && next) {
      const [high, low] = pickHighLow(p, next);
      highQ = { width: high.width, height: high.height, framerate: high.framerate, bitrate: high.bitrate, quality: high.quality };
      lowQ = { width: low.width, height: low.height, framerate: low.framerate, bitrate: low.bitrate, quality: low.quality };
      rtspPathSub = extractRtspPath(low.uri);
      i++; // skip next profile — consumed as sub-stream
    } else {
      highQ = { width: p.width, height: p.height, framerate: p.framerate, bitrate: p.bitrate, quality: p.quality };
    }

    devices.push({
      name: p.name || `Camera ${devices.length + 1}`,
      uuid: uuidv4(),
      mac,
      ports: { server: 8080, rtsp: 554, snapshot: 8080 },
      channel: {
        profileToken: p.token,
        rtspPath: extractRtspPath(p.uri),
        ...(rtspPathSub ? { rtspPathSub } : {}),
      },
      highQuality: highQ,
      ...(lowQ ? { lowQuality: lowQ } : {}),
    });
  }

  // ── Build final config object ────────────────────────────────────────────
  const configObj = {
    source: {
      host,
      port,
      rtspPort,
      username,
      password,
      onvifPath,
    },
    devices,
  };

  const yamlStr = YAML.stringify(configObj, { indent: 2 });

  console.log('\n# ─── Generated config.yaml ───────────────────────────────────────────────\n');
  console.log(yamlStr);
  console.log('# ──────────────────────────────────────────────────────────────────────────');
  console.log('#');
  console.log('# Next steps:');
  console.log('#   1. Review/edit the generated config above');
  console.log('#   2. Set up MacVLAN interfaces on the Ubuntu server with the MAC addresses above');
  console.log('#   3. Save this output to config/config.yaml');
  console.log('#   4. Run: node main.js config/config.yaml');
  console.log('#');

  logger.info(`Generated config for ${devices.length} device(s).`);
}

module.exports = { createConfig };
