import { expect, it } from 'vitest';
import { heardIn } from './voicemail';

it.each([
  "Hi, you've reached Rosa. Please leave a message.",
  'Your call has been forwarded to an automatic voice message system.',
  'The person you are trying to reach is not available. At the tone, please record your message.',
  'Sorry I can’t take your call right now',
  'The voice mailbox is full and cannot accept messages',
  "We're sorry, your call cannot be completed as dialed.",
  'The number you have dialed is not in service',
  'please leave. A message',
  '(555) 201-0001',
  '555-201-0001 is not available.',
  'The number 555 201 0001',
])('knows nobody answered: %s', (said) => expect(heardIn(said)).toBe('nobody'));

it.each([
  "Hi, if you record your name and reason for calling, I'll see if this person is available.",
  "The person you're calling is using a screening service from Google. Go ahead and say your name and why you're calling.",
  "I'll see if they're available. You can also leave a message.",
  'Please say your name after the tone.',
  'Hi, this is a call assistant. Who is calling?',
  'Hello, may I ask why you are calling?',
  'Please stay on the line while I see who this is.',
  'Hi, if you record your name',
])('knows call screening: %s', (said) => expect(heardIn(said)).toBe('screening'));

it.each([
  '', 'Hello?', "She's not available right now, do you want to leave a message?", 'Can I take a message?', 'I got your voicemail yesterday',
  // Either a greeting or a screener, so not decided by wording alone.
  'Please leave your name and reason for calling',
  'Please state your name and number and a brief message',
  '555', 'Hi, my number is 555 201 0001',
])('leaves the rest open: %s', (said) => expect(heardIn(said)).toBe(''));
