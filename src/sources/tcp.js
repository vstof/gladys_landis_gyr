// -----------------------------------------------------------------------------
// TCP source: a P1 reader that speaks DSMR over a socket (dsmr-reader TCP
// endpoint, ESP bridges exposing the raw telegram...).
//
// The stream is cut into telegrams by extractTelegrams(); a telegram is pushed
// as it completes, and the connection is retried forever with a capped backoff.
// -----------------------------------------------------------------------------

import net from 'node:net';
import { extractTelegrams } from '../dsmr.js';

const INITIAL_RETRY_MS = 1000;
const MAX_RETRY_MS = 30000;
// A P1 port emits a telegram every second at least: silence means the link is
// down (reader unplugged, meter swapped), so the socket is recycled.
const IDLE_TIMEOUT_MS = 60000;

/**
 * @param {object} options
 * @param {string} options.host - Reader address.
 * @param {number} options.port - Reader port.
 * @param {(payload: string) => void} options.onPayload - Complete telegram.
 * @param {(status: { connected: boolean, message?: string }) => void} options.onStatus
 */
export function createTcpSource({ host, port, onPayload, onStatus }) {
  let socket = null;
  let retryTimer = null;
  let retryDelay = INITIAL_RETRY_MS;
  let stopped = true;
  let buffer = '';

  const scheduleReconnect = (message) => {
    if (stopped) {
      return;
    }
    onStatus({ connected: false, message });
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
      connect();
    }, retryDelay);
  };

  const connect = () => {
    if (stopped) {
      return;
    }
    buffer = '';
    socket = net.createConnection({ host, port });
    socket.setEncoding('utf8');
    socket.setTimeout(IDLE_TIMEOUT_MS);

    socket.on('connect', () => {
      retryDelay = INITIAL_RETRY_MS;
      onStatus({ connected: true });
    });
    socket.on('data', (chunk) => {
      buffer += chunk;
      const { telegrams, rest } = extractTelegrams(buffer);
      buffer = rest;
      for (const telegram of telegrams) {
        onPayload(telegram);
      }
    });
    socket.on('timeout', () => socket.destroy(new Error(`no data for ${IDLE_TIMEOUT_MS / 1000}s`)));
    socket.on('error', (error) => scheduleReconnect(error.message));
    socket.on('close', () => scheduleReconnect('connection closed'));
  };

  socket = null;

  return {
    start() {
      stopped = false;
      retryDelay = INITIAL_RETRY_MS;
      connect();
    },
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      socket?.destroy();
      socket = null;
    },
  };
}
