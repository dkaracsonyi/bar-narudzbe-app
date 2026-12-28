'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const selfsigned = require('selfsigned');

const DAY = 24 * 60 * 60 * 1000;

function usable(pem, key, addresses) {
  const cert = new crypto.X509Certificate(pem);
  return new Date(cert.validTo).getTime() - Date.now() > 30 * DAY
    && addresses.every((ip) => cert.checkIP(ip))
    && cert.checkPrivateKey(crypto.createPrivateKey(key));
}

/**
 * Reuse the saved certificate while it is valid for our addresses, otherwise make a new one.
 * `vault` encrypts the private key with the operating system's own key store.
 */
async function getCertificate(file, addresses, vault) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = saved.sealed ? vault.open(saved.key) : saved.key;
    if (usable(saved.cert, key, addresses)) return { cert: saved.cert, key };
  } catch { /* missing, unreadable or from another computer: make a new one */ }

  const made = await selfsigned.generate([{ name: 'commonName', value: 'Bar Orders' }], {
    keyType: 'ec', curve: 'P-256', algorithm: 'sha256',
    notBeforeDate: new Date(Date.now() - DAY),
    notAfterDate: new Date(Date.now() + 396 * DAY),
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [
        { type: 2, value: 'localhost' },
        ...['127.0.0.1', ...addresses].map((ip) => ({ type: 7, ip })),
      ] },
    ],
  });
  const sealed = Boolean(vault && vault.available());
  const body = { sealed, cert: made.cert, key: sealed ? vault.seal(made.private) : made.private };
  fs.writeFileSync(file, JSON.stringify(body), { mode: 0o600 });
  return { cert: made.cert, key: made.private };
}

module.exports = { getCertificate };
