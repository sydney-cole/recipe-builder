import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "delete unverified users",
  { hourUTC: 9, minuteUTC: 0 },
  internal.users.deleteUnverifiedUsers,
  {},
);

crons.daily(
  "purge expired caches and removed recipes",
  { hourUTC: 9, minuteUTC: 30 },
  internal.cleanup.runDailyCleanup,
  {},
);

export default crons;
