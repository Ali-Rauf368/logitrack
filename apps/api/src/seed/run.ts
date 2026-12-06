import mongoose from "mongoose";
import { connectDb } from "../infra/db";
import { syncPermissions } from "../modules/identity/setup";
import { seedDemo } from "./demo";

/** npm run seed: wipes the database and loads the demo data. */
(async () => {
  await connectDb();
  await mongoose.connection.dropDatabase();
  await mongoose.connection.syncIndexes();
  await syncPermissions();
  await seedDemo();
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
