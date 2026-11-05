// -----------------------------------------------------------------------------
// 30-minute production windows.
//
// Gladys derives the consumption curve itself from a published index
// (`addEnergyFeatures` creates `<index>_consumption` and the core computes its
// deltas every 30 minutes). Nothing does that for a PRODUCTION index: the core
// pipeline exists but needs a `thirty-minutes-production` feature linked to the
// index, which an integration cannot link (only the core creates derived links).
//
// So the integration closes the window itself: it remembers the index value at
// the start of the half-hour and, when the window rolls over, publishes the
// delta as the production of the window that just ended.
// -----------------------------------------------------------------------------

const WINDOW_MS = 30 * 60 * 1000;

export const WINDOW_STORAGE_KEY = 'production-windows';

/** In-memory storage (tests, and the fallback when /data is not writable). */
export function createMemoryStorage() {
  const data = new Map();
  return {
    async read() {
      return data.get(WINDOW_STORAGE_KEY) ?? {};
    },
    async write(value) {
      data.set(WINDOW_STORAGE_KEY, value);
    },
  };
}

/**
 * @description File storage under /data (the only writable path of the sandbox).
 * @param {string} path - Absolute path of the JSON file.
 */
export function createFileStorage(path) {
  let fs;
  return {
    async read() {
      try {
        fs ||= await import('node:fs/promises');
        const raw = await fs.readFile(path, 'utf8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch (e) {
        // No file yet, or unreadable: start empty rather than crash at boot.
        return {};
      }
    },
    async write(value) {
      try {
        fs ||= await import('node:fs/promises');
        await fs.writeFile(path, JSON.stringify(value), 'utf8');
      } catch (e) {
        // A read-only /data must not break the stream; the windows restart.
      }
    },
  };
}

const slotStart = (now) => Math.floor(now / WINDOW_MS) * WINDOW_MS;

/**
 * @description Track one 30-minute window per feature and return the production
 * of every window closed since the last call.
 * @param {object} [options] `storage` (async read/write of the state)
 */
export function createProductionTracker({ storage = createMemoryStorage() } = {}) {
  let windows = null; // featureExternalId -> { slotStart, base }

  const tracker = {
    async load() {
      windows = (await storage.read()) || {};
      return tracker;
    },

    /**
     * @param {string} featureExternalId - The production index feature.
     * @param {number} indexValue - The current cumulative index (kWh).
     * @param {number} [now] - Timestamp of the reading (ms).
     * @returns {Promise<number|null>} kWh produced by the window that just closed, null otherwise.
     */
    async record(featureExternalId, indexValue, now = Date.now()) {
      if (!Number.isFinite(indexValue)) {
        return null;
      }
      if (!windows) {
        await tracker.load();
      }
      const slot = slotStart(now);
      const current = windows[featureExternalId];

      if (!current || slot > current.slotStart) {
        // A new window: close the previous one with the value read now.
        const closed = current ? indexValue - current.base : null;
        windows[featureExternalId] = { slotStart: slot, base: indexValue };
        await storage.write(windows);
        // A meter reset (index below the base) would give a negative window.
        return closed !== null && Number.isFinite(closed) && closed > 0 ? closed : null;
      }
      if (slot < current.slotStart) {
        // Clock moved backwards: restart the window on the current value.
        windows[featureExternalId] = { slotStart: slot, base: indexValue };
        await storage.write(windows);
      }
      return null;
    },

    /** Forget everything (config change: another meter). */
    async reset() {
      windows = {};
      await storage.write(windows);
    },

    /** Current windows, for the tests. */
    snapshot() {
      return { ...windows };
    },
  };

  return tracker;
}
