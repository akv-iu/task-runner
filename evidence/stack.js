// Local test stack for evidence: runs a built HGNRest backend against an in-memory MongoDB,
// seeds test data, and writes a locally signed test token. Nothing touches a real database.
//
// Usage: node evidence/stack.js --backend <HGNRest worktree> --seed <seed.js> --out <run folder>
// Build the backend first: (cd <worktree> && npm run build && mkdir -p dist/data && cp -r src/data/* dist/data/)
// Then start the frontend separately: (cd <FE worktree> && npx vite --port 5173 --strictPort)
//
// A seed module exports: async function seed({ db, ObjectId, adminId }) { ... }
const path = require('node:path');
const fs = require('node:fs');

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing --${name}`);
  return path.resolve(process.argv[i + 1]);
};
const BE = arg('backend');
const SEED = arg('seed');
const OUT = arg('out');
const seed = require(SEED);
if (typeof seed !== 'function') throw new TypeError('seed.js must use module.exports = async function seed({ db, ObjectId, adminId }) { ... }');
const fromBackend = (m) => require(path.join(BE, 'node_modules', m));

const mongoose = fromBackend('mongoose');
const { MongoMemoryServer } = fromBackend('mongodb-memory-server');
const jwt = fromBackend('jsonwebtoken');

const SECRET = 'local-evidence-secret';
process.env.JWT_SECRET = SECRET;
process.env.PORT = String(require('./ports').ports().backend);
process.env.NODE_ENV = 'development';
const { ObjectId } = mongoose.Types;

async function seedAll() {
  const { db } = mongoose.connection;
  const adminId = new ObjectId();
  await db.collection('userProfiles').insertOne({
    _id: adminId,
    firstName: 'Test',
    lastName: 'Admin',
    email: 'test.admin@example.test',
    role: 'Owner',
    isActive: true,
    weeklycommittedHours: 10,
    permissions: { frontPermissions: [], backPermissions: [] },
    teams: [],
    projects: [],
    createdDate: new Date(),
    startDate: new Date(),
  });
  await seed({ db, ObjectId, adminId });

  // The frontend treats tokens expiring within two days as expired, so sign for 7 days.
  const token = jwt.sign(
    {
      userid: adminId,
      role: 'Owner',
      firstName: 'Test',
      lastName: 'Admin',
      permissions: { frontPermissions: [], backPermissions: [] },
      access: { canAccessBMPortal: true },
      email: 'test.admin@example.test',
      expiryTimestamp: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
    },
    SECRET,
  );
  fs.writeFileSync(path.join(OUT, 'token.txt'), token);
  console.log('SEEDED');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  // Cold Windows startup can exceed the library's ten-second default.
  const mem = await MongoMemoryServer.create({ binary: { version: '8.0.4' }, instance: { storageEngine: 'wiredTiger', launchTimeout: 120000 } });
  const uri = mem.getUri('evidence');
  const connect = mongoose.connect.bind(mongoose);
  // The server builds a mongodb+srv:// URI from env vars; send it to the in-memory server.
  mongoose.connect = (_ignored, opts, cb) => connect(uri, opts, cb);
  mongoose.connection.once('connected', () => seedAll().catch((e) => console.error('SEED ERR', e)));
  require(path.join(BE, 'dist', 'server.js'));
})();
