'use strict';
const os = require('node:os');

const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const VIRTUAL = /(docker|veth|vmware|virtualbox|vbox|vethernet|hyper-v|wsl|tailscale|zerotier|utun|br-)/i;

// This computer's local network addresses, the most likely Wi-Fi/cable one first.
function lanAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const entry of list || []) {
      // 169.254.x.x means the network gave this computer no address.
      if (entry.family !== 'IPv4' || entry.internal || entry.address.startsWith('169.254.')) continue;
      found.push({ name, address: entry.address, unlikely: VIRTUAL.test(name) || !isPrivate(entry.address) });
    }
  }
  return found.sort((a, b) => a.unlikely - b.unlikely || a.name.localeCompare(b.name));
}

module.exports = { lanAddresses };
