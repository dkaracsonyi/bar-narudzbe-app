'use strict';
/*
 * Gives this computer a permanent, trusted https address using Tailscale Funnel.
 * The user only installs Tailscale and signs in; every command is run from here.
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const dns = require('node:dns');
const { spawn } = require('node:child_process');
const { UserError } = require('./validate');

const DOWNLOAD_PAGE = 'https://tailscale.com/download';
// Tailscale 1.44 is the last series for Windows 7. This installer holds both the 32-bit and 64-bit program.
const DOWNLOAD_WINDOWS_7 = 'https://pkgs.tailscale.com/stable/tailscale-setup-1.44.3.exe';
const LOGIN_URL = /https:\/\/login\.tailscale\.com\/[\w\-./?=&%]+/;
const PATIENCE_MS = 10 * 60_000; // time for the person to sign in or approve

function findTailscale() {
  // Fixed locations only, so another program can't slip its own “tailscale” in.
  const places = {
    // A 32-bit program on 64-bit Windows is told the wrong ProgramFiles; ProgramW6432 is the real one.
    win32: [process.env.ProgramW6432, process.env.ProgramFiles, 'C:\\Program Files'].filter(Boolean).map((p) => path.join(p, 'Tailscale', 'tailscale.exe')),
    darwin: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale'],
  }[process.platform] || ['/usr/bin/tailscale', '/usr/local/bin/tailscale'];
  return places.find((p) => fs.existsSync(p)) || null;
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new UserError('Uključivanje je prekinuto.', 'cancelled')); }, { once: true });
});

class Tunnel {
  constructor({ locate = findTailscale, openUrl, retryMs = 4000, before = [] }) {
    Object.assign(this, { locate, openUrl, retryMs, before });
  }

  installed() { return Boolean(this.locate()); }

  // Runs one command. A sign-in or approval link in its output is passed to `onLink`.
  run(args, { signal, onLink, timeout = 20_000 } = {}) {
    const exe = this.locate();
    if (!exe) return Promise.reject(new UserError('Najprije instalirajte Tailscale.', 'not_installed'));
    return new Promise((resolve, reject) => {
      const child = spawn(exe, [...this.before, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal, timeout });
      let stdout = '';
      let all = '';
      const read = (chunk, isOut) => {
        if (isOut) stdout += chunk;
        all += chunk;
        // Wait for the end of the line, so half a link is never opened.
        const link = LOGIN_URL.exec(all.slice(0, all.lastIndexOf('\n') + 1));
        if (link && onLink) { onLink(link[0]); onLink = null; }
      };
      child.stdout.setEncoding('utf8').on('data', (c) => read(c, true));
      child.stderr.setEncoding('utf8').on('data', (c) => read(c, false));
      child.on('error', (err) => reject(err.name === 'AbortError' ? new UserError('Uključivanje je prekinuto.', 'cancelled') : err));
      child.on('close', (code) => resolve({ code, stdout, all }));
    });
  }

  async status(options) {
    const { stdout, all } = await this.run(['status', '--json', '--peers=false'], options);
    let info;
    try { info = JSON.parse(stdout); } catch {
      console.error('tailscale status:', all);
      return { state: 'NotRunning', host: '', expires: null };
    }
    const [major, minor] = (info.Version || '').split('.').map(Number);
    this.old = major === 1 && minor < 52; // before 1.52, publishing took two commands and gave no approval link
    return {
      id: info.Self?.ID || '',
      state: info.BackendState,
      host: (info.Self?.DNSName || '').replace(/\.$/, '').toLowerCase(),
      expires: info.Self?.KeyExpiry ? Date.parse(info.Self.KeyExpiry) : null,
    };
  }

  target(port) { return `https+insecure://127.0.0.1:${port}`; }

  async isPublished(host, port, options) {
    const { stdout } = await this.run(['funnel', 'status', '--json'], options);
    try {
      const config = JSON.parse(stdout);
      const at = `${host}:443`;
      return config.AllowFunnel?.[at] === true && config.Web?.[at]?.Handlers?.['/']?.Proxy === this.target(port);
    } catch { return false; }
  }

  // Expects status() to have run before, which finds out how old Tailscale is.
  async publish(port, options) {
    if (!this.old) return this.run(['funnel', '--bg', this.target(port)], options);
    const served = await this.run(['serve', 'https:443', '/', this.target(port)], options);
    return served.code === 0 ? this.run(['funnel', '443', 'on'], options) : served;
  }

  async turnOn(port, { signal, onStep = () => {} } = {}) {
    const deadline = Date.now() + PATIENCE_MS;
    const opened = new Set();
    const onLink = (url) => { if (!opened.has(url)) { opened.add(url); this.openUrl(url); } };
    const long = () => ({ signal, onLink, timeout: Math.max(1, deadline - Date.now()) });
    const tooSlow = () => new UserError('Potvrda u pregledniku nije dovršena na vrijeme. Pokušajte ponovno.');

    onStep('start');
    let info = await this.status({ signal });
    for (let i = 0; ['NoState', 'Starting', 'NotRunning'].includes(info.state) && i < 5; i++) {
      await wait(this.retryMs, signal);
      info = await this.status({ signal });
    }
    if (info.state === 'NotRunning') throw new UserError('Tailscale ne radi. Pokrenite ga iz izbornika Start pa pokušajte ponovno.');
    if (info.state !== 'Running') {
      onStep('login');
      const { all } = await this.run(['up'], long());
      info = await this.status({ signal });
      if (info.state === 'NeedsMachineAuth') throw new UserError('Vlasnik Tailscale računa mora odobriti ovo računalo. Zatim pokušajte ponovno.');
      if (info.state !== 'Running') {
        console.error('tailscale up:', all);
        throw Date.now() >= deadline ? tooSlow() : new UserError('Prijava u Tailscale nije uspjela. Prijavite se u programu Tailscale pa pokušajte ponovno.');
      }
    }
    if (!info.host.endsWith('.ts.net')) throw new UserError('Tailscale nije dodijelio adresu ovom računalu. Pokušajte ponovno za minutu.');

    let refused = 0;
    while (!(await this.isPublished(info.host, port, { signal }))) {
      if (Date.now() >= deadline) throw tooSlow();
      onStep(opened.size ? 'approve' : 'publish');
      const before = opened.size;
      const approve = (url) => { onLink(url); onStep('approve'); };
      const { code, all } = await this.publish(port, { ...long(), onLink: approve });
      // The page newer versions link to; an old one only says that Funnel is not enabled yet.
      const awaiting = this.old && info.id && /Funnel not (enabled|available)/.test(all);
      if (awaiting) approve(`https://login.tailscale.com/f/funnel?node=${encodeURIComponent(info.id)}`);
      if (await this.isPublished(info.host, port, { signal })) break;
      // Without a link there is nothing the person could still be approving.
      if (code !== 0 && !awaiting && opened.size === before && ++refused >= 3) {
        console.error('tailscale funnel:', all);
        throw new UserError(`Tailscale nije dopustio internetsku adresu: ${all.trim().split('\n').pop().slice(0, 200)}`);
      }
      await wait(this.retryMs, signal);
    }
    return { url: `https://${info.host}`, expires: info.expires };
  }

  async turnOff() {
    if (!this.installed()) return;
    await this.status();
    await this.run(this.old ? ['funnel', '443', 'off'] : ['funnel', '--https=443', 'off']);
  }
}

/*
 * Opens the public address the way a guest's phone would. Public name servers are asked,
 * because Tailscale answers for its own names on this computer and would hide a problem.
 */
function reaches(url, instanceId, { ca, resolve = publicLookup, port = 443 } = {}) {
  return new Promise((done) => {
    const req = https.get({
      host: new URL(url).hostname, port, path: '/ping', agent: false, timeout: 10_000, ca,
      lookup: (host, options, cb) => resolve(host).then(
        (address) => (options.all ? cb(null, [{ address, family: 4 }]) : cb(null, address, 4)), cb),
    }, (res) => {
      let text = '';
      res.on('data', (c) => { if (text.length < 1000) text += c; });
      res.on('end', () => { try { done(JSON.parse(text).instanceId === instanceId); } catch { done(false); } });
      res.on('error', () => done(false));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => done(false));
  });
}

async function publicLookup(host) {
  const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  try {
    return (await resolver.resolve4(host))[0];
  } catch (err) {
    if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') throw err;
    return (await dns.promises.lookup(host, { family: 4 })).address; // this network blocks other name servers
  }
}

module.exports = { Tunnel, reaches, DOWNLOAD_PAGE, DOWNLOAD_WINDOWS_7 };
