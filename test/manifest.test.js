// -----------------------------------------------------------------------------
// Consistency checks between `gladys-assistant-integration.json` and the code.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEVICE_BLUEPRINTS } from '../src/devices/index.js';
import { DEFAULT_CONFIG, SOURCE_PORTS } from '../src/config.js';

const manifest = JSON.parse(
  await readFile(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

// Minimum version of a manifest field, first Gladys release accepting it.
const VERSION_FLOORS = { categories: [4, 86, 0], keywords: [5, 3, 0] };
const KNOWN_CATEGORIES = [
  'climate',
  'lighting',
  'energy',
  'security',
  'multimedia',
  'appliances',
  'environment',
  'protocols',
  'network',
  'notifications',
  'assistants',
  'services',
  'transport',
  'vehicles',
  'servers',
  'leisure',
];

function minGladysVersion() {
  const match = manifest.gladys_version.match(/>=\s*(\d+)\.(\d+)\.(\d+)/);
  assert.ok(match, 'gladys_version must declare a minimum version');
  return match.slice(1).map(Number);
}

function atLeast(version, required) {
  for (let i = 0; i < required.length; i += 1) {
    if (version[i] !== required[i]) {
      return version[i] > required[i];
    }
  }
  return true;
}

test('the manifest declares what the server requires', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.ok(manifest.name.length >= 3 && manifest.name.length <= 30);
  assert.ok(manifest.gladys_version, 'gladys_version is mandatory');
  assert.deepEqual(manifest.transports, ['local']);
});

test('every manifest action has a registered handler', () => {
  const handled = new Set(DEVICE_BLUEPRINTS.flatMap((bp) => Object.keys(bp.actions ?? {})));
  for (const action of manifest.actions ?? []) {
    assert.ok(handled.has(action.key), `manifest action "${action.key}" has no handler`);
  }
});

test('config_schema keys are unique and never store a section', () => {
  const keys = manifest.config_schema.map((field) => field.key);
  assert.equal(new Set(keys).size, keys.length, 'duplicate config key');
  for (const section of manifest.config_schema.filter((field) => field.type === 'section')) {
    assert.equal(section.required, undefined, `section "${section.key}" must not be required`);
    assert.equal(section.default, undefined, `section "${section.key}" must not have a default`);
    assert.equal(section.placeholder, undefined, `section "${section.key}" must not have a placeholder`);
    assert.ok(section.label?.en, `section "${section.key}" needs an English label`);
    assert.ok(
      !(section.key in DEFAULT_CONFIG),
      `section "${section.key}" stores no value and must not appear in DEFAULT_CONFIG`,
    );
    for (const link of section.links ?? []) {
      assert.match(link.url, /^https:\/\//, 'section links must be https');
    }
  }
});

test('config_schema defaults stay consistent with DEFAULT_CONFIG', () => {
  for (const field of manifest.config_schema) {
    if (field.default !== undefined) {
      assert.equal(
        DEFAULT_CONFIG[field.key],
        field.default,
        `DEFAULT_CONFIG.${field.key} must match the manifest default`,
      );
    }
    if (field.type === 'number') {
      assert.ok(field.min <= field.default, `${field.key}: min must not exceed the default`);
      assert.ok(field.max >= field.default, `${field.key}: max must not be below the default`);
    }
    if (field.type === 'select') {
      assert.ok(Array.isArray(field.options) && field.options.length > 1, `${field.key}: options`);
      assert.ok(
        field.options.some((option) => option.value === field.default),
        `${field.key}: the default must be one of the options`,
      );
      assert.ok(
        field.options.every((option) => option.label?.en && option.label?.fr),
        `${field.key}: bilingual option labels`,
      );
    }
  }
});

test('the default port of every source exists', () => {
  assert.ok(SOURCE_PORTS[DEFAULT_CONFIG.source_type], 'the default source has a default port');
  for (const source of ['tcp', 'mqtt']) {
    assert.ok(SOURCE_PORTS[source] > 0, `${source} needs a default port`);
  }
});

test('every required field stores a value type', () => {
  const storable = ['string', 'number', 'boolean', 'select', 'multi_select', 'secret'];
  for (const field of manifest.config_schema.filter((entry) => entry.required)) {
    assert.ok(storable.includes(field.type), `${field.key}: required fields cannot be "${field.type}"`);
    assert.ok(field.label?.en, `${field.key}: English label`);
    assert.ok(field.label?.fr, `${field.key}: French label`);
  }
});

test('texts are multi-language objects, never plain strings', () => {
  const texts = manifest.config_schema.flatMap((field) => [
    ['label', field.label],
    ['description', field.description],
    ['placeholder', field.placeholder],
  ]);
  for (const [name, value] of texts) {
    if (value === undefined) continue;
    assert.equal(typeof value, 'object', `${name} must be a multi-language object`);
    assert.ok(value.en, `${name} needs an English text`);
  }
  for (const [language, text] of Object.entries(manifest.description)) {
    assert.ok(text.length >= 10 && text.length <= 100, `description.${language}: 10 to 100 characters`);
  }
});

test('the manifest version is the package version, and the image is tagged with it', () => {
  assert.equal(manifest.version, pkg.version, 'manifest version must match package.json');
  assert.ok(
    manifest.docker_image.endsWith(`:${manifest.version}`),
    `docker_image must be tagged :${manifest.version}, got "${manifest.docker_image}"`,
  );
});

test('a manifest field carries its version floor', () => {
  const version = minGladysVersion();
  for (const [field, floor] of Object.entries(VERSION_FLOORS)) {
    if (manifest[field] === undefined) continue;
    assert.ok(
      atLeast(version, floor),
      `"${field}" requires gladys_version >= ${floor.join('.')}, got "${manifest.gladys_version}"`,
    );
  }
  if (manifest.categories) {
    assert.ok(manifest.categories.length >= 1 && manifest.categories.length <= 3);
    for (const category of manifest.categories) {
      assert.ok(KNOWN_CATEGORIES.includes(category), `unknown catalog category "${category}"`);
    }
  }
  if (manifest.keywords) {
    assert.ok(manifest.keywords.length <= 10);
    for (const keyword of manifest.keywords) {
      assert.ok(keyword.length >= 2 && keyword.length <= 30, `keyword "${keyword}"`);
    }
  }
});
