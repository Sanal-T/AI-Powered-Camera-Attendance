// Shared by the WhatsApp log and the Node attendance processor.
const whatsappPhones = (() => {
  function lidOf(sender, jid) {
    for (const value of [jid,sender]) {
      const match = /^(\d+)(?::\d+)?@lid$/.exec(value || '');
      if (match) return match[1];
    }
    return '';
  }

  function key(value, jid) {
    if (jid && lidOf('', jid) === String(value)) return '';
    const [number, domain] = String(value || '').split('@');
    if (domain && !['c.us','s.whatsapp.net'].includes(domain)) return '';
    const digits = number.replace(/:\d+$/, '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
  }

  function matches(sender, employees, jid = '') {
    const phone = key(sender, jid);
    const lid = lidOf(sender, jid);
    return employees.filter(e => e && (
      (lid && String(e.whatsappLid) === lid) ||
      (phone && (key(e.phone) === phone ||
        (Array.isArray(e.secondaryPhones) && e.secondaryPhones.some(p => key(p) === phone))))
    ));
  }

  function linkContact({sender, senderJid}, employee, employees) {
    const phone = key(sender, senderJid);
    const lid = lidOf(sender, senderJid);
    if (!phone && !lid) return {error:'Sender phone or WhatsApp ID required.'};
    if (matches(sender, employees, senderJid).some(owner => owner.id !== employee.id))
      return {error:'Sender already linked to another employee.'};
    if (lid && employee.whatsappLid && String(employee.whatsappLid) !== lid)
      return {error:'Employee already has a different WhatsApp ID. Review their profile.'};
    const patch = lid ? {whatsappLid:lid} : {};
    if (phone && !matches(phone,[employee]).length) {
      if (!employee.phone) patch.phone = phone;
      else patch.secondaryPhones = [...(employee.secondaryPhones || []),phone];
    }
    return patch;
  }

  function unique(sender, employees, jid) {
    const found = matches(sender, employees, jid).filter(e => e.status === 'active');
    return found.length === 1 ? found[0] : null;
  }

  function same(a,b) {
    return a === b || (!!key(a) && key(a) === key(b));
  }
  function messageId(value) {
    if (typeof value === 'string') return value;
    return [value?._serialized, value?.$1].find(v=>typeof v==='string' && v) ||
      (value?._serialized && messageId(value._serialized)) || '';
  }
  return {key, lidOf, matches, unique, same, linkContact, messageId};
})();
if (typeof module !== 'undefined') module.exports = whatsappPhones;
