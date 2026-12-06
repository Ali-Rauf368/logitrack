// Starts only MongoDB and Redis and keeps them running (used by `npm run infra` and the Playwright tests).
import { startInfra, MONGO_URL, REDIS_URL } from "./infra.mjs";
const children = await startInfra();
console.log(`MONGO_URL=${MONGO_URL}\nREDIS_URL=${REDIS_URL}`);
const stop = () => { for (const p of children) p.kill("SIGTERM"); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
if (!children.length) process.exit(0);
