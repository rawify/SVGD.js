// Prints the license header for the builds.
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const date = new Date();
const stamp = `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()}`;

process.stdout.write([
  '/**',
  ` * @license SVGD v${version} ${stamp}`,
  ' * https://github.com/rawify/SVGD.js',
  ' *',
  ' * Copyright (c) 2026, Robert Eisele (https://raw.org/)',
  ' * Licensed under the MIT license.',
  ' */',
].join('\n'));
