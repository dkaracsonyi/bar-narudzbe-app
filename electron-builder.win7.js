'use strict';
/*
 * The installer for Windows 7: the same app on Electron 22, the last one that runs there.
 * 32-bit, because that works on both kinds of Windows 7.
 */
const { build } = require('./package.json');

module.exports = {
  ...build,
  electronVersion: '22.3.27',
  directories: { output: 'dist-win7' },
  win: { target: [{ target: 'nsis', arch: ['ia32'] }] },
  nsis: { ...build.nsis, artifactName: 'Bar-Narudzbe-instalacija-Windows-7.${ext}', include: 'build/win7.nsh' },
};
