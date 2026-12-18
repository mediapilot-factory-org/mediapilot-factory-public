import { seedPilotProfile } from "../seed/seed-pilot-profile.js";

seedPilotProfile().then(
  () => {
    console.log("Pilot profile seed recreated successfully");
  },
  (error: unknown) => {
    console.error(
      error instanceof Error ? error.message : String(error),
    );

    process.exitCode = 1;
  },
);
