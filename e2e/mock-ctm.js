/* global window, document, CustomEvent, HTMLElement, setTimeout, customElements */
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
      this.user = { account: 1 };
      this.accessToken = { token: 'fake', sessionId: 'session' };
      this.attachShadow({ mode: 'open' }).innerHTML = '<p style="height:650px">Fake CTM phone</p>';
      // CTM adds this beside its phone; the station check's button is inside it.
      const device = document.createElement('ctm-device-embed');
      device.innerHTML = '<button style="height:60px">Check Station to Get Started</button>';
      setTimeout(() => this.after(device));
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
