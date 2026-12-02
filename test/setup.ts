import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

const mongo = new MongoMemoryServer({
  instance: { storageEngine: 'wiredTiger', launchTimeout: 30_000 }
});

before(async function () {
  this.timeout(60_000);
  console.log('Setting up MONGO');
  await mongo.start();
  await mongoose.connect(mongo.getUri());
});

after(async () => {
  console.log('Tearing down Mongo');
  try {
    await mongoose.disconnect();
  } finally {
    await mongo.stop();
  }
});
