// Run: npm test -- results
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { aggregateSwipes, toSwipeRows, type ResponseInput } from "../aggregate";
import { axisIndexes, buildSwipesByDay, dailyRows, labelIndexes, resolveTimeZone, yScale, type DailyRow } from "../daily";

const row = (iso: string, saidYes = false, joined = false): DailyRow => ({ at: new Date(iso), saidYes, joined });

describe("time zone", () => {
  it("accepts a real zone and falls back to Asia/Kolkata", () => {
    assert.equal(resolveTimeZone("America/New_York"), "America/New_York");
    assert.equal(resolveTimeZone("Not/AZone"), "Asia/Kolkata");
    assert.equal(resolveTimeZone(""), "Asia/Kolkata");
    assert.equal(resolveTimeZone(undefined), "Asia/Kolkata");
    assert.equal(resolveTimeZone("x".repeat(200)), "Asia/Kolkata");
  });
});

describe("swipes by day", () => {
  const now = new Date("2026-11-28T08:00:00Z");

  it("puts a swipe near midnight on the viewer's day, not UTC's", () => {
    // 2026-11-24 19:00Z is 00:30 on 25 Nov in Kolkata, but still 24 Nov in New York and UTC.
    const rows = [row("2026-11-24T19:00:00Z")];
    const ist = buildSwipesByDay(rows, now, "Asia/Kolkata");
    assert.equal(ist.days.find((d) => d.swipes === 1)?.date, "2026-11-25");
    const ny = buildSwipesByDay(rows, now, "America/New_York");
    assert.equal(ny.days.find((d) => d.swipes === 1)?.date, "2026-11-24");
    const fallback = buildSwipesByDay(rows, now, "bogus");
    assert.equal(fallback.timeZone, "Asia/Kolkata");
    assert.equal(fallback.days.find((d) => d.swipes === 1)?.date, "2026-11-25");
  });

  it("fills gaps with zeros from the first swipe day to today", () => {
    const v = buildSwipesByDay([row("2026-11-24T05:00:00Z", true), row("2026-11-24T06:00:00Z"), row("2026-11-26T05:00:00Z", true, true)], now, "UTC");
    assert.deepEqual(v.days.map((d) => [d.date, d.swipes, d.saidYes, d.joined]), [
      ["2026-11-24", 2, 1, 0],
      ["2026-11-25", 0, 0, 0],
      ["2026-11-26", 1, 1, 1],
      ["2026-11-27", 0, 0, 0],
      ["2026-11-28", 0, 0, 0],
    ]);
    assert.equal(v.days[0].label, "24 Nov");
    assert.equal(v.summary, "Busiest day: 24 Nov, 2 swipes");
    assert.equal(v.hasJoined, true);
    assert.equal(v.capped, false);
  });

  it("caps at the last 60 days", () => {
    const rows = [row("2026-08-01T05:00:00Z"), row("2026-11-20T05:00:00Z", true)];
    const v = buildSwipesByDay(rows, now, "UTC");
    assert.equal(v.days.length, 60);
    assert.equal(v.days[59].date, "2026-11-28");
    assert.equal(v.days[0].date, "2026-09-30");
    assert.equal(v.capped, true);
    assert.equal(v.totals.swipes, 1); // the August swipe is outside the window
  });

  it("adds up to the page totals using the same valid and counted filters", () => {
    const base = { source: "feed" as const, isTargetUser: false, interests: [], valid: true, counted: true };
    const inputs: ResponseInput[] = [
      { ...base, cardKey: "A", answer: "positive", joined: true, at: new Date("2026-11-26T10:00:00Z") },
      { ...base, cardKey: "A", answer: "negative", joined: false, at: new Date("2026-11-26T11:00:00Z") },
      { ...base, cardKey: "B", answer: "positive", joined: false, at: new Date("2026-11-27T23:30:00Z") },
      { ...base, cardKey: "B", answer: "positive", joined: false, valid: false, at: new Date("2026-11-27T10:00:00Z") },
      { ...base, cardKey: "B", answer: "positive", joined: true, counted: false, at: new Date("2026-11-27T10:00:00Z") },
    ];
    const total = aggregateSwipes(toSwipeRows(inputs), ["A", "B"]).total;
    const v = buildSwipesByDay(dailyRows(inputs), now, "Asia/Kolkata");
    assert.deepEqual(v.totals, { swipes: total.swipers, saidYes: total.saidYes, joined: total.joined });
    assert.equal(v.totals.swipes, 3);
    assert.equal(v.days.reduce((n, d) => n + d.swipes, 0), 3);
  });

  it("is empty with no swipes", () => {
    const v = buildSwipesByDay([], now, "UTC");
    assert.equal(v.days.length, 0);
    assert.equal(v.summary, "");
    assert.equal(v.busiest, null);
  });
});

describe("chart helpers", () => {
  it("labels every point when there is room", () => {
    assert.deepEqual([...labelIndexes([1, 2, 3, 4], 10)].sort(), [0, 1, 2, 3]);
  });
  it("labels the peak and keeps labels apart when there are many days", () => {
    const values = Array.from({ length: 60 }, (_, i) => (i === 17 ? 40 : i % 5));
    const picked = [...labelIndexes(values, 12)].sort((a, b) => a - b);
    assert.ok(picked.includes(17));
    assert.ok(picked.length <= 13);
    const gap = Math.ceil(60 / 12);
    for (let i = 1; i < picked.length; i++) assert.ok(picked[i] - picked[i - 1] >= gap);
  });
  it("gives round axes", () => {
    assert.deepEqual(yScale(38), { max: 40, ticks: [0, 10, 20, 30, 40] });
    assert.deepEqual(yScale(3), { max: 3, ticks: [0, 1, 2, 3] });
    assert.deepEqual(yScale(0), { max: 1, ticks: [0, 1] });
    assert.deepEqual(axisIndexes(60, 5), [0, 15, 30, 44, 59]);
    assert.deepEqual(axisIndexes(1, 5), [0]);
  });
});
