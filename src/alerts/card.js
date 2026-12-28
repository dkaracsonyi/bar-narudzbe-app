'use strict';
/* global orderAlert */
const set = (id, text) => { document.getElementById(id).textContent = text; };

function show(order) {
  if (!order) return;
  set('title', order.count === 1 ? 'Nova narudžba' : `Nove narudžbe: ${order.count}`);
  set('table', order.table);
  set('customer', `${order.customer}, ${order.payment === 'card' ? 'plaća karticom' : 'plaća gotovinom'}`);
  set('items', order.items.map((l) => `${l.quantity}× ${l.name}`).join(', '));
}
document.getElementById('open').addEventListener('click', () => orderAlert.open());
orderAlert.onShow(show);
orderAlert.ready().then(show);
