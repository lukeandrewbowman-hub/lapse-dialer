/* global window, CustomEvent, HTMLElement, setTimeout, customElements */
// Stands in for CTM's <ctm-phone-embed>. Records every method call in window.__ctm.calls and lets
// tests fire CTM's events with window.__ctm.emit(name, detail).
(() => {
  const ctm = (window.__ctm = { calls: [], el: null });
  ctm.emit = (name, detail = {}) => ctm.el.dispatchEvent(new CustomEvent(name, { detail }));
  const record = (method) =>
    function (...args) {
      ctm.calls.push([method, ...args]);
    };
  class FakePhone extends HTMLElement {
    connectedCallback() {
      ctm.el = this;
      this.attachShadow({ mode: 'open' }).innerHTML = '<p>Fake CTM phone</p>';
      setTimeout(() => {
        ctm.emit('ctm:ready');
        ctm.emit('ctm:status', { status: 'online' });
      }, 50);
    }
    get statusList() {
      return ['Online', 'Away', 'Lunch'];
    }
    set dialFrom(id) {
      ctm.calls.push(['dialFrom', id]);
    }
    hangup() {
      ctm.calls.push(['hangup']);
      setTimeout(() => ctm.emit('ctm:end-activity'), 20);
    }
  }
  for (const m of ['call', 'hold', 'mute', 'transfer', 'add', 'answer', 'setStatus', 'getUserAccess']) FakePhone.prototype[m] = record(m);
  customElements.define('ctm-phone-embed', FakePhone);
})();
