'use strict';
/* global orderAlert */
const set = (id, text) => { document.getElementById(id).textContent = text; };

function show(order) {
  if (!order) return;
  set('title', order.count > 1 ? `Na čekanju: ${order.count}` : order.kind === 'order' ? 'Nova narudžba' : 'Poziv sa stola');
  set('table', order.table);
  const pays = order.payment === 'card' ? 'plaća karticom' : 'plaća gotovinom';
  if (order.kind === 'order') {
    set('customer', `${order.customer}, ${pays}`);
    set('items', order.items.map((l) => `${l.quantity}× ${l.name}`).join(', ') + (order.note ? ` (${order.note})` : ''));
  } else {
    set('customer', order.kind === 'bill' ? pays : '');
    set('items', order.kind === 'bill' ? 'Želi platiti' : 'Zove konobara');
  }
}
document.getElementById('open').addEventListener('click', () => orderAlert.open());
orderAlert.onShow(show);
orderAlert.ready().then(show);
