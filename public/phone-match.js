// Shared by the WhatsApp log and the Node attendance processor.
const whatsappPhones = (() => {
  function key(value, jid) {
    if (jid && jid === String(value) + '@lid') return '';
    const [number, domain] = String(value || '').split('@');
    if (domain && !['c.us','s.whatsapp.net'].includes(domain)) return '';
    const digits = number.replace(/:\d+$/, '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
  }

  function matches(sender, employees, jid = '') {
    const phone = key(sender, jid);
    const lid = [sender, jid].find(v => String(v || '').endsWith('@lid'))?.split('@')[0];
    return employees.filter(e => e && (
      (lid && String(e.whatsappLid) === lid) ||
      (phone && (key(e.phone) === phone ||
        (Array.isArray(e.secondaryPhones) && e.secondaryPhones.some(p => key(p) === phone))))
    ));
  }

  function unique(sender, employees, jid) {
    const found = matches(sender, employees, jid).filter(e => e.status === 'active');
    return found.length === 1 ? found[0] : null;
  }

  function same(a,b) {
    return a === b || (!!key(a) && key(a) === key(b));
  }
  return {key, matches, unique, same};
})();
if (typeof module !== 'undefined') module.exports = whatsappPhones;
