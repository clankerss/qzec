// Tiny durable JSON store: one file, atomic writes (write temp file, fsync, rename).
import { promises as fs, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(dir, name = 'state.json') {
    this.dir = dir;
    this.file = path.join(dir, name);
    this.data = null;
    this.chain = Promise.resolve();
  }
  load(init) {
    if (existsSync(this.file)) {
      this.data = JSON.parse(readFileSync(this.file, 'utf8'));
    } else {
      this.data = init();
    }
    return this.data;
  }
  // Serialized so two saves never interleave.
  save() {
    const snapshot = JSON.stringify(this.data);
    this.chain = this.chain.then(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      const fh = await fs.open(tmp, 'w');
      try {
        await fh.writeFile(snapshot);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await fs.rename(tmp, this.file);
    });
    return this.chain;
  }
}

// One-at-a-time lock for anything that touches mint state or the wallet.
export class Lock {
  constructor() {
    this.p = Promise.resolve();
  }
  run(fn) {
    const next = this.p.then(() => fn());
    this.p = next.catch(() => {});
    return next;
  }
}
