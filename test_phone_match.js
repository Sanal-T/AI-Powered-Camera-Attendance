const test = require('node:test');
const assert = require('node:assert/strict');
const phones = require('./public/phone-match');

test('linking an ID alone never treats it as a phone', () => {
  const employee = {id:'a',status:'active',phone:'9000000001'};
  const sender = {sender:'123456789012345',senderJid:'123456789012345@lid'};
  const patch = phones.linkContact(sender,employee,[employee]);
  assert.deepEqual(patch,{whatsappLid:sender.sender});
  const linked = {...employee,...patch};
  assert.equal(phones.unique(sender.sender,[linked],sender.senderJid),linked);
  assert.ok(phones.linkContact(sender,{id:'b'},[linked]).error);
  assert.ok(phones.linkContact(sender,{id:'b',whatsappLid:'456'},[]).error);
});

test('phone and WhatsApp ID can be linked together without duplicating contacts', () => {
  const employee = {id:'a',phone:'9000000001'};
  const sender = {sender:'+91 90000 00002',senderJid:'123456789012345@lid'};
  const patch = phones.linkContact(sender,employee,[employee]);
  assert.deepEqual(patch,{whatsappLid:'123456789012345',secondaryPhones:['9000000002']});
  const linked = {...employee,...patch};
  assert.equal(phones.linkContact(sender,linked,[linked]).secondaryPhones,undefined);
  assert.ok(phones.linkContact(sender,employee,[{id:'b',phone:'9000000002'}]).error);
});
