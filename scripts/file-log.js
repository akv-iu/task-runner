// Keep the scheduled Node process itself as the action, so stopping it cannot orphan the runner.
const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');
const { Console } = require('node:console');
const directory = path.resolve(__dirname, '../logs');
fs.mkdirSync(directory, { recursive: true });
const filename = path.join(directory, `${path.basename(process.argv[1], '.js')}.log`);
const output = new Writable({ write(chunk, encoding, callback) {
  try { fs.appendFileSync(filename, chunk); callback(); } catch (error) { callback(error); }
} });
global.console = new Console(output, output);
