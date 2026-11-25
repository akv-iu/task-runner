const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function load(name, imports = {}, globals = {}) {
  const filename = path.resolve(__dirname, '..', name);
  const realRequire = createRequire(filename);
  const mod = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports,__dirname){${fs.readFileSync(filename, 'utf8').replace(/^#![^\r\n]*/, '')}\n})(require,module,module.exports,__dirname)`, {
    require: (id) => Object.hasOwn(imports, id) ? imports[id] : realRequire(id),
    module: mod, __dirname: path.dirname(filename), process, console,
    setTimeout, clearTimeout, setInterval, clearInterval, AbortController, AbortSignal, Buffer, URL,
    ...globals,
  }, { filename });
  return mod.exports;
}

function memoryFs() {
  const files = new Map(), dirs = new Set();
  return {
    files,
    existsSync: (f) => files.has(f) || dirs.has(f),
    readFileSync: (f) => { if (!files.has(f)) throw new Error(`missing ${f}`); return files.get(f); },
    writeFileSync: (f, v) => files.set(f, String(v)),
    mkdirSync: (f) => dirs.add(f), rmSync: (f) => files.delete(f),
    renameSync(from, to) {
      for (const [f, v] of [...files]) {
        if (f === from || f.startsWith(from + path.sep)) { files.set(to + f.slice(from.length), v); files.delete(f); }
      }
      if (dirs.delete(from)) dirs.add(to);
    },
  };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
module.exports = { load, memoryFs, flush };
