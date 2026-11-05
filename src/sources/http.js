// -----------------------------------------------------------------------------
// HTTP source: a reader that exposes the telegram (or a JSON payload) behind a
// URL. Polled at `poll_frequency`, the same cadence Gladys uses to check the
// liveness of the push sources.
// -----------------------------------------------------------------------------

import http from 'node:http';
import https from 'node:https';

const REQUEST_TIMEOUT_MS = 8000;

function getText(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'http:' ? http : https;
    const request = transport.request(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'http:' ? 80 : 443),
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: { Accept: 'text/plain, application/json' },
        // A reader on the LAN usually serves a self-signed certificate.
        ...(target.protocol === 'https:' ? { rejectUnauthorized: false } : {}),
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (response.statusCode >= 200 && response.statusCode < 300) {
            resolve(body);
          } else {
            reject(new Error(`HTTP ${response.statusCode}`));
          }
        });
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`timed out after ${timeoutMs} ms`)));
    request.on('error', reject);
    request.end();
  });
}

/**
 * @param {object} options
 * @param {string} options.url - Endpoint returning the telegram or JSON.
 * @param {number} options.pollMs - Interval between two reads.
 * @param {(payload: string) => void} options.onPayload
 * @param {(status: { connected: boolean, message?: string }) => void} options.onStatus
 */
export function createHttpSource({ url, pollMs, onPayload, onStatus }) {
  let timer = null;
  let stopped = true;

  const tick = async () => {
    if (stopped) {
      return;
    }
    try {
      const body = await getText(url, REQUEST_TIMEOUT_MS);
      onStatus({ connected: true });
      onPayload(body);
    } catch (error) {
      onStatus({ connected: false, message: error.message });
    } finally {
      if (!stopped) {
        timer = setTimeout(tick, Math.max(pollMs, 1000));
      }
    }
  };

  return {
    start() {
      stopped = false;
      tick();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

export { getText };
