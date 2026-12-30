'use strict';
/*
 * The Windows 7 app without an installer, for a computer whose system disk is full: unzip it on any disk.
 * The “Podaci” folder makes the app keep its data there. It must never get into the installers,
 * because updating or removing an installed app deletes the program's folder.
 */
const win7 = require('./electron-builder.win7.js');

module.exports = {
  ...win7,
  directories: { output: 'dist-unzip' },
  win: { target: [{ target: 'zip', arch: ['ia32'] }], artifactName: 'Bar-Narudzbe-Windows-7-bez-instalacije.${ext}' },
  extraFiles: [{ from: 'build/podaci', to: 'Podaci' }],
};
