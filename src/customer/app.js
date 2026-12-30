'use strict';
/* global formatMoney */
(() => {
  const $ = (id) => document.getElementById(id);
  const token = location.pathname.split('/')[2] || '';
  const api = `/api/t/${encodeURIComponent(token)}`;
  const MAX = 20;
  const MAX_LINES = 30;
  const KEY = `basket:${token}`;

  // The last order stays on this phone only, so a guest who scans again, even at another table, can repeat it.
  const LAST = 'last-order';
  const DAY = 12 * 3600_000;
  const LAST_SHOWN = 4;
  let last = loadLast();
  let allOfLast = false;

  let menu = null;
  let filter = 'all';
  let sending = false;
  // items: id -> { quantity, name, price }, as this person last saw them
  let basket = load();

  function loadLast() {
    try {
      const saved = JSON.parse(localStorage.getItem(LAST));
      if (Date.now() - saved.at < DAY && Array.isArray(saved.items)) return saved;
      localStorage.removeItem(LAST);
    } catch { /* nothing usable was saved */ }
    return null;
  }

  function load() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY));
      if (saved && typeof saved.items === 'object') return { requestId: newId(), name: '', payment: '', note: '', ...saved };
    } catch { /* private mode or damaged: start empty */ }
    return { requestId: newId(), items: {}, name: typeof last?.name === 'string' ? last.name : '', payment: '', note: '' };
  }
  function save() {
    try { sessionStorage.setItem(KEY, JSON.stringify(basket)); } catch { /* works without it */ }
  }
  function newId() {
    return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'onclick') el.addEventListener('click', value);
      else if (key in el) el[key] = value;
      else el.setAttribute(key, value);
    }
    el.append(...children.flat().filter((c) => c || c === 0));
    return el;
  }
  const money = (amount) => formatMoney(amount, menu.currency);
  const plural = new Intl.PluralRules('hr');
  const lines = () => Object.entries(basket.items).map(([id, line]) => ({ id, ...line }));
  const total = () => lines().reduce((sum, l) => sum + l.price * l.quantity, 0);

  // ---------- Basket ----------

  function setQuantity(item, quantity) {
    if (quantity > 0 && !basket.items[item.id] && lines().length >= MAX_LINES) {
      return showBanner(`Narudžba može imati najviše ${MAX_LINES} različitih artikala.`);
    }
    if (quantity <= 0) delete basket.items[item.id];
    else basket.items[item.id] = { quantity: Math.min(quantity, MAX), name: item.name, price: item.price };
    save();
    render();
    if (!lines().length && $('review').open) $('review').close();
  }

  // Match the basket to the latest menu. Returns what changed, in words.
  function reconcile() {
    const notes = [];
    for (const [id, line] of Object.entries(basket.items)) {
      const item = menu.items.find((i) => i.id === id);
      if (!item || !item.available) {
        delete basket.items[id];
        notes.push(`${line.name} više nije u ponudi i uklonjeno je iz narudžbe.`);
      } else {
        if (item.price !== line.price) notes.push(`${item.name}: nova cijena je ${money(item.price)}.`);
        line.name = item.name;
        line.price = item.price;
      }
    }
    save();
    return notes;
  }

  let bannerTimer;
  function showBanner(text) {
    clearTimeout(bannerTimer);
    $('banner').textContent = text;
    $('banner').hidden = false;
    bannerTimer = setTimeout(renderBanner, 8000);
  }
  function renderBanner() {
    const closed = menu && !menu.accepting;
    $('banner').textContent = closed ? 'Bar trenutačno ne prima narudžbe. Cjenik i dalje možete pregledati.' : '';
    $('banner').hidden = !closed;
  }

  // ---------- Drawing ----------

  function counter(item, quantity) {
    const step = (by, label, sign) => h('button', {
      type: 'button', 'aria-label': `${label}: ${item.name}`, 'data-focus': `${label}:${item.id}`,
      disabled: by > 0 && quantity >= MAX, onclick: () => setQuantity(item, quantity + by),
    }, sign);
    return h('div', { className: 'count' }, step(-1, 'Oduzmi jedan', '−'), h('output', {}, String(quantity)), step(1, 'Dodaj jedan', '+'));
  }

  function keepFocus(root, draw) {
    const had = root.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    draw();
    if (!had) return;
    const [, id] = had.split(':');
    (root.querySelector(`[data-focus="${CSS.escape(had)}"]:enabled`) || root.querySelector(`[data-focus$=":${CSS.escape(id)}"]:enabled`))?.focus();
  }

  const addButton = (item, label) => h('button', {
    type: 'button', className: 'add', 'aria-label': `${label}: ${item.name}`, 'data-focus': `Add:${item.id}`, disabled: !menu.accepting, onclick: () => setQuantity(item, 1),
  }, 'Dodaj');

  // Names, prices and availability come from today's menu; what is no longer on it is left out.
  function renderLast() {
    const items = (last?.items || []).map((l) => ({ ordered: l?.quantity, item: menu.items.find((i) => i.id === l?.id) })).filter((l) => l.item);
    $('last').hidden = !items.length;
    if (!items.length) return;
    $('last-time').textContent = `u ${new Date(last.at).toLocaleTimeString('hr-HR', { hour: '2-digit', minute: '2-digit' })}`;
    keepFocus($('last-list'), () => $('last-list').replaceChildren(...items.slice(0, allOfLast ? undefined : LAST_SHOWN).map(({ ordered, item }) => {
      const quantity = basket.items[item.id]?.quantity || 0;
      return h('li', {}, h('span', {}, `${ordered}× ${item.name}`, h('span', { className: 'price' }, money(item.price))),
        !item.available ? h('span', { className: 'sold' }, 'Rasprodano') : quantity ? counter(item, quantity) : addButton(item, 'Dodaj ponovno'));
    })));
    $('last-more').hidden = allOfLast || items.length <= LAST_SHOWN;
    $('last-more').textContent = `Prikaži sve (${items.length})`;
  }
  $('last-more').addEventListener('click', () => { allOfLast = true; renderLast(); });

  function render() {
    if (!menu) return;
    renderLast();
    document.title = `${menu.barName} – cjenik`;
    $('bar').textContent = menu.barName;
    $('table').textContent = menu.table;

    const types = menu.categories.filter((c) => menu.items.some((i) => i.categoryId === c.id));
    if (filter !== 'all' && !types.some((c) => c.id === filter)) filter = 'all';
    $('calls').hidden = false;
    $('types').hidden = types.length < 2;
    keepFocus($('types'), () => $('types').replaceChildren(...[{ id: 'all', name: 'Sve' }, ...types].map((c) => h('button', {
      type: 'button', 'aria-pressed': String(filter === c.id), 'data-focus': `type:${c.id}`,
      onclick: (e) => {
        filter = c.id;
        const x = $('types').scrollLeft;
        render();
        $('types').scrollLeft = x;
        [...$('types').children].find((b) => b.getAttribute('aria-pressed') === 'true')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (scrollY > $('menu').offsetTop) scrollTo(0, $('menu').offsetTop - $('types').offsetHeight);
        e.preventDefault();
      },
    }, c.name))));

    keepFocus($('menu'), () => $('menu').replaceChildren(...(types.length ? types.filter((c) => filter === 'all' || c.id === filter).map((c) =>
      h('section', {}, h('h2', {}, c.name), menu.items.filter((i) => i.categoryId === c.id).map((item) => {
        const quantity = basket.items[item.id]?.quantity || 0;
        return h('article', { className: `item${item.available ? '' : ' off'}${quantity ? ' chosen' : ''}` },
          h('div', {}, h('h3', {}, item.name), item.description && h('p', {}, item.description), h('p', { className: 'price' }, money(item.price))),
          !item.available ? h('span', { className: 'sold' }, 'Rasprodano')
            : quantity ? counter(item, quantity)
              : addButton(item, 'Dodaj'));
      }))) : [h('p', { className: 'message' }, 'Cjenik je trenutačno prazan. Pitajte konobara što je u ponudi.')])));

    const count = lines().reduce((n, l) => n + l.quantity, 0);
    $('basket').hidden = !count;
    $('basket-count').textContent = `${count} ${{ one: 'artikl', few: 'artikla' }[plural.select(count)] || 'artikala'}`;
    $('basket-total').textContent = money(total());
    renderReview();
  }

  function renderReview() {
    keepFocus($('lines'), () => $('lines').replaceChildren(...lines().map((l) => h('li', {},
      h('h3', {}, l.name), h('span', { className: 'sum' }, money(l.price * l.quantity)),
      h('button', { type: 'button', className: 'plain', 'aria-label': `Ukloni iz narudžbe: ${l.name}`, onclick: () => setQuantity(l, 0) }, 'Ukloni'),
      counter(l, l.quantity)))));
    $('total').textContent = money(total());
    $('send').textContent = sending ? 'Šaljem…' : 'Naruči';
    $('send').disabled = sending || !menu.accepting;
  }

  function show(id, text) { $(id).textContent = text; $(id).hidden = !text; }

  function applyMenu(next) {
    menu = next;
    const notes = sending ? [] : reconcile();
    renderBanner();
    render();
    if (notes.length) {
      if ($('review').open) { show('changed', notes.join(' ')); $('changed').scrollIntoView({ block: 'center' }); } else showBanner(notes.join(' '));
      if (!lines().length && $('review').open) { $('review').close(); showBanner(notes.join(' ')); }
    }
  }

  function gone(text) {
    menu = null;
    $('calls').hidden = $('mine').hidden = $('last').hidden = true;
    events?.close();
    for (const d of [$('review'), $('sent'), $('call')]) if (d.open) d.close();
    $('types').hidden = $('basket').hidden = $('banner').hidden = true;
    $('menu').replaceChildren(h('p', { className: 'message' }, text));
  }

  // ---------- Ordering ----------

  $('open-review').addEventListener('click', () => {
    show('changed', '');
    show('error', '');
    $('name').value = basket.name;
    $('note').value = basket.note;
    for (const r of document.getElementsByName('payment')) r.checked = r.value === basket.payment;
    $('review').showModal();
    $('review').scrollTop = 0;
  });
  $('back').addEventListener('click', () => $('review').close());
  $('review').addEventListener('cancel', (e) => { if (sending) e.preventDefault(); });
  $('again').addEventListener('click', () => { $('sent').close(); scrollTo(0, 0); });
  $('name').addEventListener('input', () => { basket.name = $('name').value; show('error', ''); save(); });
  $('note').addEventListener('input', () => { basket.note = $('note').value; save(); });
  $('form').addEventListener('change', (e) => { if (e.target.name === 'payment') { basket.payment = e.target.value; show('error', ''); save(); } });

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (sending || !lines().length) return;
    if (!$('name').value.trim()) { show('error', 'Upišite ime da vas konobar može pronaći.'); $('name').focus(); return; }
    if (!basket.payment) { show('error', 'Odaberite gotovinu ili karticu.'); document.getElementsByName('payment')[0].focus(); return; }
    show('error', '');
    show('changed', '');
    sending = true;
    renderReview();
    $('form').inert = true;
    const ordered = lines();
    try {
      const { status, data } = await request('/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: basket.requestId, name: basket.name, payment: basket.payment, note: basket.note,
          items: ordered.map(({ id, quantity, price }) => ({ id, quantity, price })),
        }),
      });
      if (status === 200 || status === 201) {
        remember(basket.requestId);
        last = { at: Date.now(), name: basket.name, items: ordered.map(({ id, quantity }) => ({ id, quantity })) };
        allOfLast = false;
        try { localStorage.setItem(LAST, JSON.stringify(last)); } catch { /* lasts until the page closes */ }
        basket = { requestId: newId(), items: {}, name: basket.name, payment: basket.payment, note: '' };
        save();
        $('sent-text').textContent = `Konobar ju je primio (${data.table}).`;
        $('sent-lines').replaceChildren(...ordered.map((l) => h('li', {}, `${l.quantity}× ${l.name}`)));
        $('review').close();
        $('sent').showModal();
      } else {
        if (data.code === 'already_sent') { basket.requestId = newId(); save(); }
        if (data.code === 'bad_code') return gone(data.error);
        show('error', data.error);
      }
    } catch {
      // The request id stays the same, so trying again can't create a second order.
      show('error', 'Narudžba možda nije stigla. Provjerite vezu i ponovno pritisnite Naruči. Neće se poslati dvaput.');
    } finally {
      sending = false;
      $('form').inert = false;
      if (menu) await refresh();
      if (!$('error').hidden) $('error').scrollIntoView({ block: 'center' });
    }
  });

  // ---------- Progress of this phone's own requests ----------

  const SENT = `sent:${token}`;
  let sent = [];
  try { sent = (JSON.parse(localStorage.getItem(SENT)) || []).filter((s) => Date.now() - s.at < DAY); } catch { /* start empty */ }

  function remember(requestId) {
    sent = [...sent, { id: requestId, at: Date.now() }].slice(-20);
    try { localStorage.setItem(SENT, JSON.stringify(sent)); } catch { /* lasts until the page closes */ }
    loadProgress();
  }

  const STATUS = { received: 'Primljeno', coming: 'Konobar stiže', done: 'Gotovo', cancelled: 'Otkazano' };
  let shown = '';
  async function loadProgress() {
    if (!sent.length) return;
    let entries;
    try {
      const { status, data } = await request('/status', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestIds: sent.map((s) => s.id) }),
      });
      if (status !== 200) return;
      entries = data.entries;
    } catch { return; }
    const key = JSON.stringify(entries);
    if (key === shown) return;
    shown = key;
    $('mine').hidden = !entries.length;
    $('mine-list').replaceChildren(...entries.map((e) => h('li', { className: e.status },
      h('span', {}, e.kind === 'help' ? 'Poziv konobaru' : e.kind === 'bill' ? `Račun, ${e.payment === 'card' ? 'kartica' : 'gotovina'}`
        : e.items.map((l) => `${l.quantity}× ${l.name}`).join(', ')),
      h('strong', {}, STATUS[e.status]))));
  }

  // ---------- Calling the waiter ----------

  let calling = null;
  function openCall(kind) {
    calling = { kind, requestId: newId() };
    const bill = kind === 'bill';
    $('call-title').textContent = bill ? 'Želite platiti?' : 'Pozvati konobara?';
    $('call-text').textContent = bill ? 'Konobar će donijeti račun za vaš stol.' : 'Konobar će vidjeti da ga trebate za ovim stolom.';
    $('call-payment').hidden = !bill;
    $('call-send').textContent = bill ? 'Zatraži račun' : 'Pozovi konobara';
    for (const r of document.getElementsByName('bill')) r.checked = false;
    show('call-error', '');
    $('call').showModal();
  }
  $('call-help').addEventListener('click', () => openCall('help'));
  $('call-bill').addEventListener('click', () => openCall('bill'));
  $('call-close').addEventListener('click', () => $('call').close());
  $('call-form').addEventListener('change', () => show('call-error', ''));
  $('call-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { kind, requestId } = calling;
    const payment = [...document.getElementsByName('bill')].find((r) => r.checked)?.value;
    if (kind === 'bill' && !payment) { show('call-error', 'Odaberite gotovinu ili karticu.'); return; }
    $('call-send').disabled = true;
    try {
      const { status, data } = await request('/calls', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, kind, ...(kind === 'bill' ? { payment } : {}) }),
      });
      if (status === 201) remember(requestId);
      else if (status !== 200) { show('call-error', data.error); return; }
      $('call').close();
      showBanner(status === 201 ? 'Poslano. Konobar vidi vaš poziv.' : 'Konobar je već pozvan za ovaj stol.');
    } catch {
      show('call-error', 'Poziv možda nije stigao. Provjerite vezu i pokušajte ponovno.');
    } finally {
      $('call-send').disabled = false;
    }
  });

  // ---------- Connection ----------

  async function request(path, options = {}) {
    const res = await fetch(api + path, { ...options, cache: 'no-store', signal: AbortSignal.timeout(12_000) });
    return { status: res.status, data: await res.json() };
  }

  async function refresh() {
    try {
      const { status, data } = await request('/menu');
      if (status === 200) applyMenu(data);
      else if (data.code === 'bad_code' || data.code === 'not_found') gone('Ovaj QR kod više ne vrijedi. Zatražite novi od konobara.');
      else if (!menu) throw new Error(data.error);
    } catch {
      if (!menu) {
        $('menu').replaceChildren(h('p', { className: 'message' }, 'Veza s barom nije uspjela. Provjerite internet na mobitelu. Stranica i dalje pokušava.'));
      }
    }
  }

  let events = null;
  function listen() {
    events?.close();
    events = new EventSource(`${api}/events`);
    events.addEventListener('menu', (e) => applyMenu(JSON.parse(e.data)));
    events.addEventListener('progress', loadProgress);
    events.addEventListener('open', loadProgress);
    events.addEventListener('gone', () => gone('Ovaj QR kod više ne vrijedi. Zatražite novi od konobara.'));
  }
  // Phones cut live connections in the background; catch up on return, and poll as a fallback.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !token) return;
    refresh();
    loadProgress();
    if (!events || events.readyState === EventSource.CLOSED) listen();
  });
  setInterval(() => {
    if (document.visibilityState !== 'visible' || (events && events.readyState === EventSource.OPEN)) return;
    refresh();
    loadProgress();
    if (!events || events.readyState === EventSource.CLOSED) listen();
  }, 8000);
  // Finished requests disappear after a while even if nothing else happens.
  setInterval(() => { if (document.visibilityState === 'visible') loadProgress(); }, 60_000);

  refresh();
  listen();
})();
