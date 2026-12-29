// Run only in a disposable install. Both Actions and the A1 verifier use this file.
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const file = 'node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js';
const source = readFileSync(file, 'utf8');
const chat = 'this.documentContainer.addChild(this.chatContainer);';
const extra = 'this.documentContainer.addChild(new Container());';
assert.equal(source.split(chat).length, 2, 'Expected one chat insertion point');
assert.ok(!source.includes(chat + extra), 'Drill already applied');
writeFileSync(file, source.replace(chat, chat + extra));
