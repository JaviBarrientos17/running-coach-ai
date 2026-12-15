import assert from "node:assert/strict";
import { test } from "node:test";
import { activity, bests, recentRuns, summarize, trends } from "../lib/coach.ts";

const outdoor = {
  activityId: 1,
  activityType: { typeKey: "running" },
  startTimeLocal: "2025-11-28 17:00:00",
  startTimeGMT: "2025-11-28 16:00:00",
  distance: 5000,
  duration: 1800,
  fastestSplit_5000: 1800,
};
const treadmill = {
  activityId: 2,
  activityType: { typeKey: "treadmill_running" },
  startTimeLocal: "2025-11-29 09:00:00",
  startTimeGMT: "2025-11-29 08:00:00",
  distance: 5000,
  duration: 1500,
  fastestSplit_5000: 1500,
};

test("recent runs merge the Garmin queries, deduplicate IDs, sort and limit the result", async () => {
  const calls = [];
  const read = async (path, params) => {
    calls.push({path, ...params});
    return params.activitySubType
      ? [treadmill]
      : [outdoor, { ...treadmill, activityId: "2", distance: 4800 }];
  };

  assert.deepEqual(await recentRuns(read, 2), [treadmill, outdoor]);
  assert.deepEqual(await recentRuns(read, 1), [treadmill]);
  assert.deepEqual(calls.slice(0, 2), [
    { path: "/activitylist-service/activities/search/activities", activityType: "running", start: "0", limit: "2" },
    { path: "/activitylist-service/activities/search/activities", activityType: "running", activitySubType: "treadmill_running", start: "0", limit: "2" },
  ]);
});

test("treadmill-only queries request the Garmin subtype and filter out other activities", async () => {
  let calls = 0;
  const read = async (_path, params) => {
    calls++;
    assert.equal(params.activitySubType, "treadmill_running");
    return { activities: [outdoor, treadmill] };
  };
  assert.deepEqual(await recentRuns(read, 10, "treadmill"), [treadmill]);
  assert.equal(calls, 1);
});

test("an empty treadmill query preserves existing outdoor runs", async () => {
  const read = async (_path, params) => params.activitySubType ? [] : [outdoor];
  assert.deepEqual(await recentRuns(read, 5), [outdoor]);
  assert.deepEqual(await recentRuns(read, 5, "treadmill"), []);
});

test("training trends include treadmill runs and report their volume", async () => {
  const read = async () => [outdoor, treadmill];
  const result = await trends(read, "2025-11-30", 7);
  assert.equal(result.current.runningSessions, 2);
  assert.equal(result.current.runningKm, 10);
  assert.equal(result.current.runningMinutes, 55);
  assert.equal(result.current.treadmillSessions, 1);
  assert.equal(result.current.treadmillKm, 5);
  assert.equal(result.previous.treadmillSessions, 0);
});

test("treadmill runs without distance still count as sessions", () => {
  const result = summarize([activity({ ...treadmill, distance: null })]);
  assert.equal(result.treadmillSessions, 1);
  assert.equal(result.missingRunningDistance, 1);
  assert.equal(result.weightedPaceSecondsPerKm, null);
});

test("treadmill splits do not replace outdoor personal bests", () => {
  assert.deepEqual(bests([activity(treadmill), activity(outdoor)])[0], {
    distanceKm: 5,
    best: { seconds: 1800, id: "1", date: outdoor.startTimeLocal },
  });
});
